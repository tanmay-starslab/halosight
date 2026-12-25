import { API_BASE } from '../api/client';
import { readApiErrorMessage } from '../api/coreClient';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { copyTextToClipboard, downloadTextFile } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type FrbTabId = 'macquart' | 'halo' | 'partition' | 'catalog';

const FRB_TAB_IDS = new Set<FrbTabId>(['macquart', 'halo', 'partition', 'catalog']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function filterObjectArray<T>(val: unknown): T[] {
  return Array.isArray(val) ? val.filter((item): item is T => isPlainObject(item)) : [];
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clampFinite(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

function safeFixed(v: unknown, digits: number, fallback = '--'): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : fallback;
}

function isAbortError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'name' in err &&
      (err as { name?: unknown }).name === 'AbortError',
  );
}

function formatErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  let clean = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    clean += code <= 0x1f || code === 0x7f ? ' ' : raw[i];
  }
  const trimmed = clean.trim() || 'Unknown error';
  return trimmed.length > 240 ? `${trimmed.slice(0, 237)}...` : trimmed;
}

interface MacquartCurvePoint {
  z: number;
  dm_mean_cosmic: number;
  dm_host_obs: number;
  dm_median_ext: number;
  dm_p16_ext: number;
  dm_p84_ext: number;
  dm_p025_ext: number;
  dm_p975_ext: number;
  sigma_dm: number;
}

interface PdfSamplePoint {
  delta: number;
  pdf: number;
}

interface MacquartPdfParams {
  c0: number;
  norm_a: number;
  sigma_dm: number;
}

interface ReferenceConstraintBox {
  label: string;
  f_igm_med: number;
  f_igm_err_lo: number;
  f_igm_err_hi: number;
  f_cgm_med: number;
  f_cgm_err_lo: number;
  f_cgm_err_hi: number;
}

interface BaryonPartitionPosterior {
  n_igm: number;
  n_cgm: number;
  f_igm_axis: number[];
  f_cgm_axis: number[];
  grid: number[];
  level_68: number;
  level_95: number;
  f_igm_med: number;
  f_igm_p16: number;
  f_igm_p84: number;
  f_cgm_med: number;
  f_cgm_p16: number;
  f_cgm_p84: number;
  f_d_med: number;
  f_d_p16: number;
  f_d_p84: number;
  f_stars_ism_med: number;
  n_frbs_used: number;
  flimflam_dr1: ReferenceConstraintBox;
  connor25: ReferenceConstraintBox;
}

interface LocalizedFrbEntry {
  name: string;
  survey: string;
  z: number;
  dm_obs: number;
  dm_mw_ism: number;
  dm_mw_halo: number;
  dm_ext: number;
  rm_rad_m2: number | null;
  tau_sc_ms: number | null;
  freq_ghz_ref: number;
  log_mhalo_fg: number | null;
  impact_kpc: number | null;
  reference: string;
}

interface MacquartAnalysisResult {
  f_d: number;
  f_feedback: number;
  dm_host_rest: number;
  dm_cosmic_z1: number;
  ne0_cm3: number;
  pdf_z: number;
  pdf_params: MacquartPdfParams;
  pdf_integral: number;
  pdf_curve: PdfSamplePoint[];
  curve: MacquartCurvePoint[];
  posterior: BaryonPartitionPosterior;
  catalog: LocalizedFrbEntry[];
  elapsed_ms: number;
}

interface HaloImpactBin {
  rho_over_r200: number;
  rho_kpc: number;
  dm_pc_cm3: number;
  dm_p16: number;
  dm_p84: number;
  rm_abs_rad_m2: number | null;
  sm_kpc_m20_3: number;
  tau_sc_ms: number;
}

interface HaloProfileCurve {
  id: string;
  label: string;
  short_label: string;
  is_snapshot: boolean;
  f_cgm_retained: number;
  dm_at_02_r200: number;
  dm_at_05_r200: number;
  dm_at_10_r200: number;
  bins: HaloImpactBin[];
}

interface ForegroundHaloExcessPoint {
  name: string;
  survey: string;
  log_mhalo_fg: number;
  impact_kpc: number;
  rho_over_r200: number;
  dm_excess_pc_cm3: number;
  dm_excess_err: number;
  rm_abs_rad_m2: number | null;
}

interface HaloProfileResult {
  log_m200c: number;
  r200c_kpc: number;
  c200: number;
  z_halo: number;
  freq_ghz: number;
  snapshot_source: string;
  snapshot_has_bfield: boolean;
  /** null when no snapshot is open. */
  snapshot_curve: HaloProfileCurve | null;
  regime_curves: HaloProfileCurve[];
  observed_foreground_points: ForegroundHaloExcessPoint[];
  elapsed_ms: number;
}

interface FrbExportResponse {
  count: number;
  csv: string;
  latex: string;
  bibtex: string;
}

export interface FrbTomographyModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


const CMAP_POSTERIOR_DARK: readonly RgbStop[] = [
  [12, 16, 28],
  [27, 42, 82],
  [33, 95, 134],
  [34, 152, 138],
  [116, 206, 102],
  [240, 224, 92],
];

const CMAP_POSTERIOR_LIGHT: readonly RgbStop[] = [
  [248, 247, 242],
  [219, 234, 248],
  [146, 197, 222],
  [67, 147, 195],
  [33, 102, 172],
  [15, 52, 118],
];

function isLightTheme(): boolean {
  return store.get().theme === 'light' || document.documentElement.getAttribute('data-theme') === 'light';
}

function surveyColor(survey: string, light: boolean): string {
  switch (survey) {
    case 'Macquart+20':
      return light ? '#b45309' : '#f59e0b';
    case 'FLIMFLAM DR1':
      return light ? '#0369a1' : '#38bdf8';
    case 'DSA-110':
      return light ? '#047857' : '#34d399';
    case 'CHIME/FRB':
      return light ? '#7e22ce' : '#c084fc';
    case 'ASKAP/CRAFT':
      return light ? '#be123c' : '#fb7185';
    default:
      return light ? '#334155' : '#cbd5e1';
  }
}

function regimeColor(id: string, light: boolean): string {
  switch (id) {
    case 'no_feedback_nfw':
      return light ? '#b91c1c' : '#f87171';
    case 'modified_nfw':
      return light ? '#b45309' : '#fbbf24';
    case 'illustris_tng':
      return light ? '#0369a1' : '#38bdf8';
    case 'fire2':
      return light ? '#047857' : '#34d399';
    case 'simba_jet':
      return light ? '#6d28d9' : '#a78bfa';
    default:
      return light ? '#111827' : '#f8fafc';
  }
}

function ensureStyles(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById('cgs-frb-tomography-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-frb-tomography-styles';
  style.textContent = `
    .frb-backdrop {
      align-items: center;
      padding: 12px;
      z-index: var(--z-modal, 200);
    }
    .frb-card {
      width: min(1340px, calc(100vw - 24px));
      height: min(820px, calc(var(--vh, 100vh) - 24px));
      max-height: calc(var(--vh, 100vh) - 24px);
      background: rgba(12, 16, 24, 0.985);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: 0 24px 68px rgba(0, 0, 0, 0.62);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--text-primary);
      font-family: ${UI_SANS};
    }
    [data-theme='light'] .frb-card {
      background: #faf9f5;
      border-color: rgba(17, 19, 24, 0.18);
      box-shadow: 0 20px 56px rgba(17, 19, 24, 0.22);
      color: #111318;
    }
    .frb-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
      flex-wrap: nowrap;
    }
    .frb-title-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 auto;
    }
    .frb-icon-badge {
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
    .frb-title {
      font-size: 13.5px;
      font-weight: 650;
      letter-spacing: -0.015em;
      margin: 0;
      white-space: nowrap;
    }
    .frb-badge-pill {
      font-size: 10.5px;
      color: var(--text-secondary);
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 280px;
    }
    [data-theme='light'] .frb-badge-pill {
      background: #efede6;
      color: #2f3545;
      border-color: rgba(17, 19, 24, 0.14);
    }
    .frb-header-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .frb-tabs {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: 7px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-hairline);
    }
    [data-theme='light'] .frb-tabs {
      background: #efede6;
      border-color: rgba(17, 19, 24, 0.14);
    }
    .frb-tab-btn {
      font-size: 11px;
      font-weight: 500;
      min-height: 24px;
      padding: 3px 9px;
      border-radius: 5px;
      color: var(--text-secondary);
      white-space: nowrap;
      cursor: pointer;
      border: 1px solid transparent;
      background: transparent;
      transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
    }
    .frb-tab-btn:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
    .frb-tab-btn.active {
      background: color-mix(in srgb, var(--gold) 22%, var(--bg-panel));
      border-color: color-mix(in srgb, var(--gold) 50%, transparent);
      color: var(--text-primary);
      font-weight: 650;
    }
    [data-theme='light'] .frb-tab-btn {
      color: #2f3545;
    }
    [data-theme='light'] .frb-tab-btn.active {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.18);
      color: #111318;
      box-shadow: 0 1px 2px rgba(17, 19, 24, 0.12);
    }
    .frb-btn {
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
    .frb-btn:hover {
      color: var(--text-primary);
      border-color: var(--border-strong);
      background: var(--bg-hover);
    }
    [data-theme='light'] .frb-btn {
      background: #f2f0ea;
      color: #1f2430;
      border-color: rgba(17, 19, 24, 0.18);
    }
    [data-theme='light'] .frb-btn:hover {
      background: #e6e3da;
      color: #111318;
    }
    .frb-subbar {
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
    [data-theme='light'] .frb-subbar {
      background: #f3f1ea;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .frb-controls {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .frb-slider {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      color: var(--text-secondary);
      white-space: nowrap;
    }
    [data-theme='light'] .frb-slider {
      color: #262c3a;
    }
    .frb-slider input[type='range'] {
      width: 84px;
      accent-color: var(--gold);
      cursor: pointer;
    }
    .frb-mono {
      font-family: ${UI_MONO};
      font-size: 10.8px;
      font-weight: 600;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
    }
    [data-theme='light'] .frb-mono {
      color: #111318;
    }
    .frb-body {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
      padding: 9px 12px 10px;
      gap: 8px;
      overflow: hidden;
    }
    .frb-kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
      flex-shrink: 0;
    }
    .frb-kpi-card {
      padding: 6px 9px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-panel);
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    [data-theme='light'] .frb-kpi-card {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.14);
    }
    .frb-kpi-k {
      font-size: 10px;
      font-weight: 650;
      letter-spacing: 0.02em;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    [data-theme='light'] .frb-kpi-k {
      color: #464e62;
    }
    .frb-kpi-v {
      font-size: 13.5px;
      font-weight: 700;
      font-family: ${UI_MONO};
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    [data-theme='light'] .frb-kpi-v {
      color: #111318;
    }
    .frb-kpi-sub {
      font-size: 10px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    [data-theme='light'] .frb-kpi-sub {
      color: #4b5563;
    }
    .frb-split {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(0, 1.38fr) minmax(0, 0.82fr);
      gap: 9px;
      overflow: hidden;
    }
    .frb-split-even {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 9px;
      overflow: hidden;
    }
    .frb-col {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
    }
    .frb-panel {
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
    [data-theme='light'] .frb-panel {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.14);
    }
    .frb-panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .frb-panel-title {
      font-size: 11px;
      font-weight: 650;
      letter-spacing: 0.015em;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    [data-theme='light'] .frb-panel-title {
      color: #262c3a;
    }
    .frb-canvas-wrap {
      flex: 1 1 auto;
      min-height: 0;
      position: relative;
      border-radius: 7px;
      overflow: hidden;
      background: rgba(6, 9, 16, 0.65);
      border: 1px solid var(--border-hairline);
    }
    [data-theme='light'] .frb-canvas-wrap {
      background: #fcfbf8;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .frb-canvas {
      width: 100%;
      height: 100%;
      display: block;
    }
    .frb-loading-overlay {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      pointer-events: none;
    }
    .frb-loading-overlay[hidden] {
      display: none !important;
    }
    .frb-chip-row {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
    }
    .frb-chip {
      font-size: 10px;
      font-weight: 600;
      min-height: 24px;
      padding: 2px 7px;
      border-radius: 999px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      color: var(--text-secondary);
      cursor: pointer;
      white-space: nowrap;
    }
    .frb-chip.active {
      border-color: var(--gold);
      background: color-mix(in srgb, var(--gold) 20%, transparent);
      color: var(--text-primary);
    }
    [data-theme='light'] .frb-chip {
      background: #f1efe9;
      color: #2f3545;
      border-color: rgba(17, 19, 24, 0.15);
    }
    [data-theme='light'] .frb-chip.active {
      background: #fef3c7;
      border-color: #b45309;
      color: #111318;
    }
    .frb-table-wrap {
      flex: 1 1 auto;
      min-height: 0;
      overflow: auto;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
    }
    .frb-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 10.6px;
      font-variant-numeric: tabular-nums;
    }
    .frb-table th {
      position: sticky;
      top: 0;
      z-index: 1;
      text-align: left;
      padding: 5px 7px;
      font-size: 9.8px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      background: var(--bg-elevated);
      color: var(--text-secondary);
      border-bottom: 1px solid var(--border-strong);
      white-space: nowrap;
    }
    [data-theme='light'] .frb-table th {
      background: #efede6;
      color: #1f2430;
      border-bottom-color: rgba(17, 19, 24, 0.18);
    }
    .frb-table td {
      padding: 4px 7px;
      border-bottom: 1px solid var(--border-hairline);
      color: var(--text-primary);
      white-space: nowrap;
    }
    [data-theme='light'] .frb-table td {
      color: #111318;
      border-bottom-color: rgba(17, 19, 24, 0.08);
    }
    .frb-table tr:hover td {
      background: var(--bg-hover);
    }
    .frb-search-input {
      font-size: 11px;
      padding: 3px 8px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      color: var(--text-primary);
      width: 168px;
    }
    [data-theme='light'] .frb-search-input {
      background: #ffffff;
      color: #111318;
      border-color: rgba(17, 19, 24, 0.2);
    }
    .frb-legend {
      display: flex;
      align-items: center;
      gap: 9px;
      flex-wrap: wrap;
      font-size: 10px;
      color: var(--text-secondary);
    }
    [data-theme='light'] .frb-legend {
      color: #2f3545;
    }
    .frb-legend-item {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      white-space: nowrap;
    }
    .frb-swatch {
      width: 9px;
      height: 9px;
      border-radius: 2px;
      display: inline-block;
      flex-shrink: 0;
    }
    .frb-note-box {
      font-size: 10.5px;
      line-height: 1.45;
      color: var(--text-secondary);
      padding: 6px 8px;
      border-radius: 7px;
      background: color-mix(in srgb, var(--bg-elevated) 75%, transparent);
      border: 1px solid var(--border-hairline);
    }
    [data-theme='light'] .frb-note-box {
      background: #f5f3ec;
      color: #262c3a;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .frb-status-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 12px;
      border-top: 1px solid var(--border-hairline);
      font-size: 10.3px;
      color: var(--text-muted);
      flex-shrink: 0;
    }
    [data-theme='light'] .frb-status-bar {
      color: #464e62;
      background: #f3f1ea;
    }
    .frb-hidden {
      display: none !important;
    }
  
    @media (prefers-reduced-motion: reduce) {
      .frb-tab-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export class FrbTomographyModal {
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
  private _unsubStore: (() => void) | null = null;
  private _unsubBackdropGuard: (() => void) | null = null;
  private _roTargetEl: Element | null = null;
  private _pendingRafIds = new Set<number>();
  readonly el: HTMLElement;
  private openState = false;
  private activeTab: FrbTabId = 'macquart';
  private opts: FrbTomographyModalOptions;

  // Model parameters
  private fD = 0.83;
  private fFeedback = 0.32;
  private dmHostRest = 100.0;
  private logM200c = 12.0;
  private zHalo = 0.0;
  private freqGhz = 1.0;

  // Catalog filters
  private surveyFilter = 'ALL';
  private catalogSearch = '';
  private fgOnly = false;

  // Cached server responses
  private macquartData: MacquartAnalysisResult | null = null;
  private haloData: HaloProfileResult | null = null;
  private bibtexCache = '';
  private fetchSeqMacquart = 0;
  private fetchSeqHalo = 0;
  private debounceTimer: number | null = null;
  private dirtyMacquart = false;
  private dirtyHalo = false;
  private resizeObserver: ResizeObserver | null = null;
  private hoverFrb: LocalizedFrbEntry | null = null;

  constructor(opts: FrbTomographyModalOptions = {}) {
    ensureStyles();
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.className = 'modal-backdrop frb-backdrop';
    this.el.setAttribute('data-modal', 'frb-tomography');
    this.renderShell();
    this.bindEvents();

    this._unsubStore = store.subscribe((_st, changed) => {
      if (!this.destroyed && this.openState && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this._scheduleRaf(() => this.redrawActiveTab());
      }
    });
  }

  private _scheduleRaf(fn: () => void): void {
    if (this.destroyed) return;
    if (typeof requestAnimationFrame !== 'function') {
      fn();
      return;
    }
    let id = 0;
    id = requestAnimationFrame(() => {
      this._pendingRafIds.delete(id);
      if (this.destroyed) return;
      fn();
    });
    this._pendingRafIds.add(id);
  }

  private _cancelPendingRafs(): void {
    if (typeof cancelAnimationFrame === 'function') {
      for (const id of this._pendingRafIds) {
        cancelAnimationFrame(id);
      }
    }
    this._pendingRafIds.clear();
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(tab?: FrbTabId): void {
    if (this.destroyed) return;
    if (tab && FRB_TAB_IDS.has(tab)) this.activeTab = tab;
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (this.resizeObserver && this._roTargetEl) this.resizeObserver.observe(this._roTargetEl);
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    uisfx.play('popover-open');
    this.syncTabVisibility();
    if (!this.macquartData || this.dirtyMacquart) {
      void this.fetchMacquart();
    }
    if (!this.haloData || this.dirtyHalo) {
      void this.fetchHaloProfile();
    }
    this._scheduleRaf(() => {
      if (!this.openState) return;
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      if (!active || !this.el.contains(active)) {
        this.el.querySelector<HTMLElement>('.frb-card')?.focus({ preventScroll: true });
      }
      this.redrawActiveTab();
    });
    this._bindRovingTablists();
  }

  private destroyed = false;
  private macquartAbortController: AbortController | null = null;
  private haloAbortController: AbortController | null = null;
  private exportAbortController: AbortController | null = null;

  private abortPendingRequests(): void {
    this.fetchSeqMacquart += 1;
    this.fetchSeqHalo += 1;
    this.macquartAbortController?.abort();
    this.macquartAbortController = null;
    this.haloAbortController?.abort();
    this.haloAbortController = null;
    this.exportAbortController?.abort();
    this.exportAbortController = null;
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._cancelPendingRafs();
    if (this.macquartAbortController !== null) this.dirtyMacquart = true;
    if (this.haloAbortController !== null) this.dirtyHalo = true;
    this.abortPendingRequests();
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.hoverFrb = null;
    this.el.setAttribute('aria-hidden', 'true');
    this.resizeObserver?.disconnect();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    if (!opts?.silent) {
      uisfx.play('popover-close');
    }
    this.opts.onClose?.();
  }

  private renderShell(): void {
    const fDStr = safeFixed(this.fD, 2, '0.83');
    const fFbStr = safeFixed(this.fFeedback, 2, '0.32');
    const dmHostStr = safeFixed(this.dmHostRest, 0, '100');
    const logMStr = safeFixed(this.logM200c, 1, '12.0');
    const zHaloStr = safeFixed(this.zHalo, 2, '0.00');
    const freqStr = safeFixed(this.freqGhz, 1, '1.0');
    this.el.innerHTML = `
      <div class="frb-card" tabindex="-1" role="dialog" aria-modal="true" aria-label="FRB Dispersion Measure, Macquart Relation and Missing Baryons Tomography Lab">
        <div class="frb-header">
          <div class="frb-title-group">
            <span class="frb-icon-badge" aria-hidden="true">${iconSvg('radio-dish', 14)}</span>
            <h2 class="frb-title">FRB Tomography &amp; Missing-Baryons Lab</h2>
            <span class="frb-badge-pill" data-slot="header-pill">Planck18\u2003Macquart+20\u2003FLIMFLAM DR1</span>
          </div>
          <div class="frb-header-right">
            <div class="frb-tabs" role="tablist" aria-label="FRB Tomography Lab Views">
              <button type="button" class="frb-tab-btn active" role="tab" id="frb-tab-macquart" aria-selected="true" aria-controls="frb-panel-macquart" tabindex="0" data-tab="macquart" data-cursor="pointer"
                data-tip-title="Macquart Relation"
                data-tip="Extragalactic DM vs redshift with exact Planck18 cosmic dispersion PDF scatter bands.">1. Macquart</button>
              <button type="button" class="frb-tab-btn" role="tab" id="frb-tab-halo" aria-selected="false" aria-controls="frb-panel-halo" tabindex="-1" data-tab="halo" data-cursor="pointer"
                data-tip-title="CGM Halo Excess and Feedback"
                data-tip="Ray-traced active snapshot DM(halo)(ρ/R₂₀₀) vs No-Feedback, mNFW, TNG, FIRE-2, and SIMBA-Jet.">2. CGM Halo</button>
              <button type="button" class="frb-tab-btn" role="tab" id="frb-tab-partition" aria-selected="false" aria-controls="frb-panel-partition" tabindex="-1" data-tab="partition" data-cursor="pointer"
                data-tip-title="Cosmic Baryon Partition"
                data-tip="2D Bayesian posterior over (f_IGM, f_CGM) with FLIMFLAM DR1 and Connor+25 constraints.">3. Baryon Partition</button>
              <button type="button" class="frb-tab-btn" role="tab" id="frb-tab-catalog" aria-selected="false" aria-controls="frb-panel-catalog" tabindex="-1" data-tab="catalog" data-cursor="pointer"
                data-tip-title="Localized FRBs and RM / Scattering"
                data-tip="Filterable benchmark catalog with Faraday RM vs DM, turbulent scattering vs frequency, and CSV/LaTeX/BibTeX export.">4. Catalog &amp; RM</button>
            </div>
            <button type="button" class="frb-btn" data-action="close" data-cursor="pointer" aria-label="Close FRB Tomography Lab"
              data-tip-title="Close Lab" data-tip="Dismiss FRB Tomography Lab (Escape).">
              ${iconSvg('close', 12)}
            </button>
          </div>
        </div>

        <!-- Tab 1: Macquart Relation -->
        <div class="frb-subbar" data-subbar="macquart">
          <div class="frb-controls">
            <label class="frb-slider" data-tip-title="Diffuse Baryon Fraction" data-tip="Total diffuse ionized baryon fraction f_d = f_IGM + f_CGM (Planck18 fiducial 0.83).">
              <span>${formatMathHtml('$f_d$')}</span>
              <input type="range" min="0.45" max="0.96" step="0.01" value="${fDStr}" data-slider="f_d" data-cursor="pointer" aria-label="Diffuse baryon fraction" />
              <span class="frb-mono" data-val="f_d">${fDStr}</span>
            </label>
            <label class="frb-slider" data-tip-title="Feedback Fluctuation Parameter F" data-tip="Macquart scatter sigma_DM = F / sqrt(z); larger F implies stronger halo clumping / weaker AGN expulsion.">
              <span>${formatMathHtml('$F$')}</span>
              <input type="range" min="0.06" max="0.60" step="0.01" value="${fFbStr}" data-slider="f_feedback" data-cursor="pointer" aria-label="Feedback fluctuation parameter" />
              <span class="frb-mono" data-val="f_feedback">${fFbStr}</span>
            </label>
            <label class="frb-slider" data-tip-title="Rest-Frame Host DM" data-tip="Median host-galaxy rest-frame dispersion measure divided by (1 + z) in observer frame.">
              <span>${formatMathHtml('$\\mathrm{DM}_{\\rm host}$')}</span>
              <input type="range" min="0" max="280" step="5" value="${dmHostStr}" data-slider="dm_host" data-cursor="pointer" aria-label="Rest-frame host dispersion measure" />
              <span class="frb-mono" data-val="dm_host">${dmHostStr}</span>
            </label>
          </div>
          <div class="frb-chip-row" data-slot="macquart-surveys">
            <button type="button" class="frb-chip active" aria-pressed="true" data-survey="ALL" data-cursor="pointer">All Surveys</button>
            <button type="button" class="frb-chip" aria-pressed="false" data-survey="Macquart+20" data-cursor="pointer">Macquart+20</button>
            <button type="button" class="frb-chip" aria-pressed="false" data-survey="FLIMFLAM DR1" data-cursor="pointer">FLIMFLAM DR1</button>
            <button type="button" class="frb-chip" aria-pressed="false" data-survey="DSA-110" data-cursor="pointer">DSA-110</button>
            <button type="button" class="frb-chip" aria-pressed="false" data-survey="ASKAP/CRAFT" data-cursor="pointer">CRAFT</button>
          </div>
        </div>

        <!-- Tab 2: CGM Halo Profile -->
        <div class="frb-subbar frb-hidden" data-subbar="halo">
          <div class="frb-controls">
            <label class="frb-slider" data-tip-title="Halo Virial Mass" data-tip="log₁₀(M₂₀₀c / M☉) for analytical feedback models (dwarf CGM to massive clusters).">
              <span>${formatMathHtml('$\\log M_{200c}$')}</span>
              <input type="range" min="11.2" max="14.8" step="0.1" value="${logMStr}" data-slider="log_m200c" data-cursor="pointer" aria-label="Halo virial mass log10 M200c" />
              <span class="frb-mono" data-val="log_m200c">${logMStr}</span>
            </label>
            <label class="frb-slider" data-tip-title="Foreground Halo Redshift" data-tip="Redshift z_h of intervening foreground halo (scales DM by 1/(1+z) and RM by 1/(1+z)^2).">
              <span>${formatMathHtml('$z_{\\rm halo}$')}</span>
              <input type="range" min="0.0" max="1.2" step="0.05" value="${zHaloStr}" data-slider="z_halo" data-cursor="pointer" aria-label="Foreground halo redshift" />
              <span class="frb-mono" data-val="z_halo">${zHaloStr}</span>
            </label>
            <label class="frb-slider" data-tip-title="Observing Frequency" data-tip="Radio frequency for turbulent scattering tau_sc(nu) proportional to SM^(6/5) nu^(-4.4).">
              <span>${formatMathHtml('$\\nu$')} [GHz]</span>
              <input type="range" min="0.4" max="2.0" step="0.1" value="${freqStr}" data-slider="freq_ghz" data-cursor="pointer" aria-label="Observing frequency in GHz" />
              <span class="frb-mono" data-val="freq_ghz">${freqStr}</span>
            </label>
          </div>
          <div class="frb-controls">
            <button type="button" class="frb-btn" data-action="refresh-halo" data-cursor="pointer"
              data-tip-title="Re-Raytrace Snapshot" data-tip="Re-integrate free-electron chords across the currently loaded 3D snapshot.">
              ${iconSvg('refresh', 12)}<span>Re-Trace Active Snapshot</span>
            </button>
          </div>
        </div>

        <!-- Tab 3: Baryon Partition -->
        <div class="frb-subbar frb-hidden" data-subbar="partition">
          <div class="frb-controls">
            <span class="frb-slider">Planck18 ${formatMathHtml('$\\Omega_b = 0.0493$')}, ${formatMathHtml('$H_0 = 67.4$')} km s<sup>−1</sup> Mpc<sup>−1</sup>\u2003Bayesian 2D Grid over (${formatMathHtml('$f_{\\rm IGM}$')}, ${formatMathHtml('$f_{\\rm CGM}$')})</span>
          </div>
          <div class="frb-controls">
            <button type="button" class="frb-btn" data-action="export-latex" data-cursor="pointer"
              data-tip-title="Export ApJ LaTeX Table" data-tip="Download ApJ deluxetable with baryon partition and localized FRB sightlines.">
              ${iconSvg('download', 12)}<span>ApJ LaTeX</span>
            </button>
            <button type="button" class="frb-btn" data-action="copy-bibtex" data-cursor="pointer"
              data-tip-title="Copy BibTeX Citations" data-tip="Copy Macquart+20, FLIMFLAM DR1, Connor+25, Prochaska+19, and Ryder+23 BibTeX entries.">
              ${iconSvg('file', 12)}<span>Copy BibTeX</span>
            </button>
          </div>
        </div>

        <!-- Tab 4: Catalog & RM / Scattering -->
        <div class="frb-subbar frb-hidden" data-subbar="catalog">
          <div class="frb-controls">
            <input type="text" class="frb-search-input" data-input="catalog-search" placeholder="Filter FRB name or reference..." aria-label="Search localized FRBs" />
            <label class="frb-slider" data-cursor="pointer">
              <input type="checkbox" data-check="fg-only" data-cursor="pointer" />
              <span>Foreground Halo Mapped Only</span>
            </label>
          </div>
          <div class="frb-controls">
            <button type="button" class="frb-btn" data-action="export-csv" data-cursor="pointer"
              data-tip-title="Download CSV" data-tip="Download full localized FRB tomography catalog with model Macquart DM column.">
              ${iconSvg('download', 12)}<span>Export CSV</span>
            </button>
            <button type="button" class="frb-btn" data-action="export-latex" data-cursor="pointer"
              data-tip-title="Download ApJ LaTeX" data-tip="Download ApJ deluxetable LaTeX source.">
              ${iconSvg('download', 12)}<span>ApJ LaTeX</span>
            </button>
            <button type="button" class="frb-btn" data-action="copy-bibtex" data-cursor="pointer"
              data-tip-title="Copy BibTeX" data-tip="Copy publication BibTeX block to clipboard.">
              ${iconSvg('file', 12)}<span>Copy BibTeX</span>
            </button>
          </div>
        </div>

        <!-- Body Container -->
        <div class="frb-body">
          <!-- Pane 1: Macquart Relation -->
          <div class="frb-col" role="tabpanel" id="frb-panel-macquart" aria-labelledby="frb-tab-macquart" data-pane="macquart" style="flex:1 1 auto;">
            <div class="frb-kpi-grid" data-slot="macquart-kpis">
              <div style="grid-column: 1 / -1;">
                ${renderSkeletonCardStack({
                  label: 'Loading Macquart relation KPIs',
                  cards: [{ titleWidth: 42, lineWidths: [74], compact: true }],
                })}
              </div>
            </div>
            <div class="frb-split">
              <div class="frb-panel">
                <div class="frb-panel-head">
                  <span class="frb-panel-title">Macquart Relation: ${formatMathHtml('$\\mathrm{DM}_{\\rm ext}$')} vs Redshift ${formatMathHtml('$z$')}</span>
                  <div class="frb-legend" data-slot="macquart-legend"></div>
                </div>
                <div class="frb-canvas-wrap">
                  <canvas role="img" class="frb-canvas" data-canvas="macquart" data-cursor="crosshair" aria-label="Frb Tomography macquart plot"></canvas>
                  <div class="frb-loading-overlay" data-slot="macquart-loading">
                    ${renderSkeletonCardStack({
                      label: 'Loading Planck18 Macquart relation plot',
                      cards: [{ titleWidth: 46, lineWidths: [80, 62] }],
                    })}
                  </div>
                </div>
              </div>
              <div class="frb-col">
                <div class="frb-panel" style="flex:1 1 56%;">
                  <div class="frb-panel-head">
                    <span class="frb-panel-title">Cosmic Dispersion PDF ${formatMathHtml('$P(\\Delta_{\\rm DM})$')} at ${formatMathHtml('$z = 0.50$')}</span>
                    <span class="frb-mono" data-slot="pdf-norm-pill">∫ P(Δ) dΔ = 1.0000</span>
                  </div>
                  <div class="frb-canvas-wrap">
                    <canvas role="img" class="frb-canvas" data-canvas="pdf" data-cursor="crosshair" aria-label="Frb Tomography pdf plot"></canvas>
                  </div>
                </div>
                <div class="frb-panel" style="flex:1 1 44%;">
                  <div class="frb-panel-head">
                    <span class="frb-panel-title">Sightline Hover &amp; Physics Readout</span>
                  </div>
                  <div class="frb-note-box" data-slot="macquart-readout">
                    Move cursor across the Macquart plot to inspect individual localized FRB sightlines, host residuals, and foreground halo impact parameters.
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- Pane 2: CGM Halo Profile & Feedback -->
          <div class="frb-col frb-hidden" role="tabpanel" id="frb-panel-halo" aria-labelledby="frb-tab-halo" data-pane="halo" style="flex:1 1 auto;">
            <div class="frb-kpi-grid" data-slot="halo-kpis">
              <div style="grid-column: 1 / -1;">
                ${renderSkeletonCardStack({
                  label: 'Loading CGM halo profile KPIs',
                  cards: [{ titleWidth: 44, lineWidths: [76], compact: true }],
                })}
              </div>
            </div>
            <div class="frb-split">
              <div class="frb-panel">
                <div class="frb-panel-head">
                  <span class="frb-panel-title">CGM Free-Electron Profile ${formatMathHtml('$\\mathrm{DM}_{\\rm halo}(\\rho / R_{200})$')} &amp; AGN Feedback</span>
                  <div class="frb-legend" data-slot="halo-legend"></div>
                </div>
                <div class="frb-canvas-wrap">
                  <canvas role="img" class="frb-canvas" data-canvas="halo" data-cursor="crosshair" aria-label="Frb Tomography halo plot"></canvas>
                  <div class="frb-loading-overlay" data-slot="halo-loading">
                    ${renderSkeletonCardStack({
                      label: 'Loading CGM halo free-electron profile',
                      cards: [{ titleWidth: 48, lineWidths: [82, 64] }],
                    })}
                  </div>
                </div>
              </div>
              <div class="frb-col">
                <div class="frb-panel" style="flex:1 1 62%;">
                  <div class="frb-panel-head">
                    <span class="frb-panel-title">Feedback Regime Scorecard</span>
                    <span class="frb-mono" data-slot="halo-source-pill">Active Snapshot</span>
                  </div>
                  <div class="frb-table-wrap">
                    <table class="frb-table">
                      <thead>
                        <tr>
                          <th>Model</th>
                          <th>${formatMathHtml('$f_{\\rm CGM}$')}</th>
                          <th>${formatMathHtml('$0.2\\,R_{200}$')}</th>
                          <th>${formatMathHtml('$0.5\\,R_{200}$')}</th>
                          <th>${formatMathHtml('$1.0\\,R_{200}$')}</th>
                        </tr>
                      </thead>
                      <tbody data-slot="halo-table-body">
                        <tr>
                          <td colspan="5">
                            ${renderSkeletonLines({
                              label: 'Loading CGM feedback regime scorecard',
                              widths: [70, 84, 58],
                            })}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
                <div class="frb-panel" style="flex:1 1 38%;">
                  <div class="frb-panel-head">
                    <span class="frb-panel-title">Feedback Expulsion Diagnostic</span>
                  </div>
                  <div class="frb-note-box" data-slot="halo-diagnostic">
                    Comparing active 3D snapshot ray-traced chords against No-Feedback NFW, Modified NFW, IllustrisTNG, FIRE-2, and SIMBA-Jet strong AGN expulsion.
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- Pane 3: Cosmic Baryon Partition -->
          <div class="frb-col frb-hidden" role="tabpanel" id="frb-panel-partition" aria-labelledby="frb-tab-partition" data-pane="partition" style="flex:1 1 auto;">
            <div class="frb-kpi-grid" data-slot="partition-kpis">
              <div style="grid-column: 1 / -1;">
                ${renderSkeletonCardStack({
                  label: 'Loading cosmic baryon partition KPIs',
                  cards: [{ titleWidth: 46, lineWidths: [78], compact: true }],
                })}
              </div>
            </div>
            <div class="frb-split">
              <div class="frb-panel">
                <div class="frb-panel-head">
                  <span class="frb-panel-title">2D Cosmic Baryon Posterior: ${formatMathHtml('$f_{\\rm IGM}$')} vs ${formatMathHtml('$f_{\\rm CGM}$')}</span>
                  <div class="frb-legend">
                    <span class="frb-legend-item"><span class="frb-swatch" style="background:#38bdf8;"></span>68% / 95% HPD</span>
                    <span class="frb-legend-item"><span class="frb-swatch" style="background:#f59e0b;"></span>FLIMFLAM DR1</span>
                    <span class="frb-legend-item"><span class="frb-swatch" style="background:#fb7185;"></span>Connor+25</span>
                  </div>
                </div>
                <div class="frb-canvas-wrap">
                  <canvas role="img" class="frb-canvas" data-canvas="posterior" data-cursor="crosshair" aria-label="Frb Tomography posterior plot"></canvas>
                </div>
              </div>
              <div class="frb-col">
                <div class="frb-panel" style="flex:1 1 54%;">
                  <div class="frb-panel-head">
                    <span class="frb-panel-title">Missing-Baryons Cosmic Census (Planck18)</span>
                  </div>
                  <div class="frb-canvas-wrap">
                    <canvas role="img" class="frb-canvas" data-canvas="budget" data-cursor="crosshair" aria-label="Frb Tomography budget plot"></canvas>
                  </div>
                </div>
                <div class="frb-panel" style="flex:1 1 46%;">
                  <div class="frb-panel-head">
                    <span class="frb-panel-title">Literature Comparison &amp; Inference Notes</span>
                  </div>
                  <div class="frb-note-box" data-slot="partition-notes">
                    Evaluating 2D likelihood over localized FRB sightlines with foreground-halo excess breaking the IGM/CGM degeneracy.
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- Pane 4: Localized FRBs & RM / Scattering -->
          <div class="frb-col frb-hidden" role="tabpanel" id="frb-panel-catalog" aria-labelledby="frb-tab-catalog" data-pane="catalog" style="flex:1 1 auto;">
            <div class="frb-split-even" style="flex:0 0 47%; min-height:220px;">
              <div class="frb-panel">
                <div class="frb-panel-head">
                  <span class="frb-panel-title">Faraday Rotation ${formatMathHtml('$|\\mathrm{RM}_{\\rm FRB}|$')} vs ${formatMathHtml('$\\mathrm{DM}_{\\rm ext}$')}</span>
                  <span class="frb-mono">${formatMathHtml('$|B_\\parallel| = 1.23\\,\\mathrm{RM}/\\mathrm{DM}$')} [μG]</span>
                </div>
                <div class="frb-canvas-wrap">
                  <canvas role="img" class="frb-canvas" data-canvas="rmdm" data-cursor="crosshair" aria-label="Frb Tomography rmdm plot"></canvas>
                </div>
              </div>
              <div class="frb-panel">
                <div class="frb-panel-head">
                  <span class="frb-panel-title">Turbulent Scattering ${formatMathHtml('$\\tau_{\\rm sc}(\\nu) \\propto \\mathrm{SM}^{6/5}\\nu^{-4.4}$')}</span>
                  <span class="frb-mono">0.3 to 3.0 GHz</span>
                </div>
                <div class="frb-canvas-wrap">
                  <canvas role="img" class="frb-canvas" data-canvas="scattering" data-cursor="crosshair" aria-label="Frb Tomography scattering plot"></canvas>
                </div>
              </div>
            </div>
            <div class="frb-panel" style="flex:1 1 53%;">
              <div class="frb-panel-head">
                <span class="frb-panel-title">Curated Localized FRB Benchmark Catalog</span>
                <span class="frb-mono" data-slot="catalog-count-pill">26 sightlines</span>
              </div>
              <div class="frb-table-wrap">
                <table class="frb-table">
                  <thead>
                    <tr>
                      <th>FRB Name</th>
                      <th>Survey</th>
                      <th>${formatMathHtml('$z$')}</th>
                      <th>${formatMathHtml('$\\mathrm{DM}_{\\rm obs}$')}</th>
                      <th>${formatMathHtml('$\\mathrm{DM}_{\\rm MW}$')}</th>
                      <th>${formatMathHtml('$\\mathrm{DM}_{\\rm ext}$')}</th>
                      <th>${formatMathHtml('$\\mathrm{RM}$')}</th>
                      <th>${formatMathHtml('$\\tau_{\\rm sc}$')} [ms]</th>
                      <th>${formatMathHtml('$\\log M_{\\rm fg},\\,b$')}</th>
                      <th>Reference</th>
                    </tr>
                  </thead>
                  <tbody data-slot="catalog-table-body">
                    <tr>
                      <td colspan="10">
                        ${renderSkeletonLines({
                          label: 'Loading localized FRB benchmark catalog',
                          widths: [76, 88, 62],
                        })}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

        <div class="frb-status-bar">
          <span data-slot="status-left" role="status" aria-live="polite">Pure-Rust Planck18 FRB Tomography Engine ready</span>
          <span class="frb-mono" data-slot="status-right">Esc to close</span>
        </div>
      </div>
    `;
  }

  private bindEvents(): void {
    this._unsubBackdropGuard?.();
    this._unsubBackdropGuard = bindBackdropClickGuard(this.el, () => {
      if (!this.destroyed) this.close();
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());

    this.el.querySelectorAll<HTMLButtonElement>('.frb-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const next = btn.dataset.tab as FrbTabId | undefined;
        if (!next || !FRB_TAB_IDS.has(next) || next === this.activeTab) return;
        uisfx.play('select');
        this.activeTab = next;
        this.syncTabVisibility();
        this._scheduleRaf(() => this.redrawActiveTab());
      });
    });

    const bindSlider = (
      key: string,
      min: number,
      max: number,
      onChange: (val: number) => void,
      fmt: (val: number) => string,
      target: 'macquart' | 'halo',
    ) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      const readout = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (!input) return;
      input.addEventListener('input', () => {
        if (this.destroyed) return;
        const raw = Number.parseFloat(input.value);
        if (!Number.isFinite(raw)) return;
        const v = clampFinite(raw, min, max, min);
        if (v !== raw) input.value = String(v);
        onChange(v);
        if (readout) readout.textContent = fmt(v);
        this.scheduleFetch(target);
      });
    };

    bindSlider('f_d', 0.45, 0.96, (v) => (this.fD = v), (v) => v.toFixed(2), 'macquart');
    bindSlider('f_feedback', 0.06, 0.6, (v) => (this.fFeedback = v), (v) => v.toFixed(2), 'macquart');
    bindSlider('dm_host', 0, 280, (v) => (this.dmHostRest = v), (v) => v.toFixed(0), 'macquart');
    bindSlider('log_m200c', 11.2, 14.8, (v) => (this.logM200c = v), (v) => v.toFixed(1), 'halo');
    bindSlider('z_halo', 0.0, 1.2, (v) => (this.zHalo = v), (v) => v.toFixed(2), 'halo');
    bindSlider('freq_ghz', 0.4, 2.0, (v) => (this.freqGhz = v), (v) => v.toFixed(1), 'halo');

    this.el.querySelectorAll<HTMLButtonElement>('[data-survey]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        uisfx.play('click');
        this.surveyFilter = btn.dataset.survey ?? 'ALL';
        this.el.querySelectorAll<HTMLButtonElement>('[data-survey]').forEach((b) => {
          const active = b.dataset.survey === this.surveyFilter;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        this.renderCatalogTable();
        this.redrawActiveTab();
      });
    });

    this.el.querySelector('[data-action="refresh-halo"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('click');
      void this.fetchHaloProfile();
    });

    const searchInput = this.el.querySelector<HTMLInputElement>('[data-input="catalog-search"]');
    searchInput?.addEventListener('input', () => {
      if (this.destroyed) return;
      this.catalogSearch = searchInput.value.trim().toLowerCase();
      this.renderCatalogTable();
      this.drawRmDmCanvas();
    });

    const fgCheck = this.el.querySelector<HTMLInputElement>('[data-check="fg-only"]');
    fgCheck?.addEventListener('change', () => {
      if (this.destroyed) return;
      this.fgOnly = fgCheck.checked;
      this.renderCatalogTable();
      this.drawRmDmCanvas();
    });

    this.el.querySelectorAll('[data-action="export-csv"]').forEach((el) => {
      el.addEventListener('click', () => {
        if (!this.destroyed) void this.handleExport('csv');
      });
    });
    this.el.querySelectorAll('[data-action="export-latex"]').forEach((el) => {
      el.addEventListener('click', () => {
        if (!this.destroyed) void this.handleExport('latex');
      });
    });
    this.el.querySelectorAll('[data-action="copy-bibtex"]').forEach((el) => {
      el.addEventListener('click', () => {
        if (!this.destroyed) void this.handleExport('bibtex');
      });
    });

    // Interactive hover on Macquart canvas
    const mqCanvas = this.el.querySelector<HTMLCanvasElement>('[data-canvas="macquart"]');
    if (mqCanvas) {
      mqCanvas.addEventListener('mousemove', (ev) => {
        if (!this.destroyed) this.handleMacquartHover(ev, mqCanvas);
      });
      mqCanvas.addEventListener('mouseleave', () => {
        if (this.destroyed) return;
        if (this.hoverFrb) {
          this.hoverFrb = null;
          this.drawMacquartCanvas();
        }
      });
    }

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.destroyed && this.openState) this.redrawActiveTab();
      });
      const card = this.el.querySelector('.frb-card');
      if (card) this._roTargetEl = card;
    }
  }

  private scheduleFetch(target: 'macquart' | 'halo'): void {
    if (this.destroyed) return;
    if (target === 'macquart') {
      this.dirtyMacquart = true;
    } else {
      this.dirtyHalo = true;
    }
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      if (this.destroyed) return;
      if (this.dirtyMacquart) {
        void this.fetchMacquart();
      }
      if (this.dirtyHalo) {
        void this.fetchHaloProfile();
      }
    }, 90);
  }

  private syncTabVisibility(): void {
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('.frb-tab-btn')), (btn) => btn.dataset.tab === this.activeTab);
    this.el.querySelectorAll<HTMLElement>('[data-subbar]').forEach((bar) => {
      bar.classList.toggle('frb-hidden', bar.dataset.subbar !== this.activeTab);
    });
    this.el.querySelectorAll<HTMLElement>('[data-pane]').forEach((pane) => {
      pane.classList.toggle('frb-hidden', pane.dataset.pane !== this.activeTab);
    });
  }

  private setStatus(left: string, right?: string): void {
    const l = this.el.querySelector('[data-slot="status-left"]');
    if (l) l.textContent = left;
    if (right !== undefined) {
      const r = this.el.querySelector('[data-slot="status-right"]');
      if (r) r.textContent = right;
    }
  }

  private setOverlayHidden(slot: 'macquart-loading' | 'halo-loading', hidden: boolean): void {
    const el = this.el.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
    if (el) el.hidden = hidden;
  }

  private clearColdSkeletons(scope: 'macquart' | 'halo'): void {
    if (scope === 'macquart' && !this.macquartData) {
      for (const slot of ['macquart-kpis', 'partition-kpis', 'catalog-table-body']) {
        const node = this.el.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
        if (node) node.innerHTML = '';
      }
    } else if (scope === 'halo' && !this.haloData) {
      for (const slot of ['halo-kpis', 'halo-table-body']) {
        const node = this.el.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
        if (node) node.innerHTML = '';
      }
    }
  }

  private async fetchMacquart(): Promise<void> {
    if (this.destroyed) return;
    this.dirtyMacquart = false;
    this.macquartAbortController?.abort();
    const controller = new AbortController();
    this.macquartAbortController = controller;
    const seq = ++this.fetchSeqMacquart;
    if (!this.macquartData) {
      this.setOverlayHidden('macquart-loading', false);
    }
    this.setStatus('Solving Planck18 Macquart relation and 2D (f_IGM, f_CGM) posterior...');
    try {
      const resp = await fetch(`${API_BASE}/api/frb/macquart`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          f_d: clampFinite(this.fD, 0.45, 0.96, 0.83),
          f_feedback: clampFinite(this.fFeedback, 0.06, 0.6, 0.32),
          dm_host_rest: clampFinite(this.dmHostRest, 0, 280, 100),
          z_max: 1.55,
          n_z: 64,
          pdf_z: 0.5,
        }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.fetchSeqMacquart) return;
      if (!resp.ok) throw new Error(await readApiErrorMessage(resp));
      const raw = (await resp.json()) as Partial<MacquartAnalysisResult> | null;
      if (this.destroyed || controller.signal.aborted || seq !== this.fetchSeqMacquart) return;
      if (!isPlainObject(raw)) throw new Error('Invalid Macquart response payload');
      const data = {
        ...raw,
        curve: filterObjectArray<MacquartCurvePoint>(raw.curve),
        pdf_curve: filterObjectArray<PdfSamplePoint>(raw.pdf_curve),
        catalog: filterObjectArray<LocalizedFrbEntry>(raw.catalog),
        pdf_params: isPlainObject(raw.pdf_params) ? raw.pdf_params : { c0: 0, norm_a: 0, sigma_dm: 0 },
        posterior: isPlainObject(raw.posterior) ? raw.posterior : null,
      } as MacquartAnalysisResult;
      this.macquartData = data;
      this.setOverlayHidden('macquart-loading', true);
      this.renderMacquartKpis();
      this.renderPartitionKpis();
      this.renderCatalogTable();
      this.redrawActiveTab();
      this.setStatus(
        `Macquart + 2D baryon posterior solved in ${safeFixed(data.elapsed_ms, 1, '0.0')} ms (${data.catalog.length} localized FRBs)`,
        `DM(z=1) = ${safeFixed(data.dm_cosmic_z1, 0, '--')} pc cm⁻³`,
      );
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || isAbortError(err) || seq !== this.fetchSeqMacquart) return;
      this.setOverlayHidden('macquart-loading', true);
      this.clearColdSkeletons('macquart');
      this.setStatus(`FRB Macquart request error: ${formatErrorMessage(err)}`);
    } finally {
      if (this.macquartAbortController === controller) {
        this.macquartAbortController = null;
      }
    }
  }

  private async fetchHaloProfile(): Promise<void> {
    if (this.destroyed) return;
    this.dirtyHalo = false;
    this.haloAbortController?.abort();
    const controller = new AbortController();
    this.haloAbortController = controller;
    const seq = ++this.fetchSeqHalo;
    if (!this.haloData) {
      this.setOverlayHidden('halo-loading', false);
    }
    this.setStatus('Ray-tracing free-electron CGM halo profiles across 5 feedback regimes...');
    try {
      const resp = await fetch(`${API_BASE}/api/frb/halo-profile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          log_m200c: clampFinite(this.logM200c, 11.2, 14.8, 12.0),
          z_halo: clampFinite(this.zHalo, 0.0, 1.2, 0.0),
          freq_ghz: clampFinite(this.freqGhz, 0.4, 2.0, 1.0),
          n_bins: 22,
          n_azimuth: 12,
        }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.fetchSeqHalo) return;
      if (!resp.ok) throw new Error(await readApiErrorMessage(resp));
      const raw = (await resp.json()) as Partial<HaloProfileResult> | null;
      if (this.destroyed || controller.signal.aborted || seq !== this.fetchSeqHalo) return;
      if (!isPlainObject(raw) || !Array.isArray(raw.regime_curves)) {
        throw new Error('Invalid halo profile response payload');
      }
      const data = {
        ...raw,
        snapshot_curve: isPlainObject(raw.snapshot_curve)
          ? { ...raw.snapshot_curve, bins: filterObjectArray<HaloImpactBin>(raw.snapshot_curve.bins) }
          : null,
        regime_curves: filterObjectArray<HaloProfileCurve>(raw.regime_curves).map((c) => ({
          ...c,
          bins: filterObjectArray<HaloImpactBin>(c.bins),
        })),
        observed_foreground_points: filterObjectArray<ForegroundHaloExcessPoint>(
          raw.observed_foreground_points,
        ),
      } as HaloProfileResult;
      this.haloData = data;
      this.setOverlayHidden('halo-loading', true);
      this.renderHaloKpisAndTable();
      this.redrawActiveTab();
      this.setStatus(
        data.snapshot_curve
          ? `Halo DM/RM/scattering profiles ray-traced in ${safeFixed(data.elapsed_ms, 1, '0.0')} ms (${data.snapshot_source ?? 'snapshot'})`
          : 'No snapshot is open: model curves only',
        `R₂₀₀c = ${safeFixed(data.r200c_kpc, 0, '--')} kpc`,
      );
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || isAbortError(err) || seq !== this.fetchSeqHalo) return;
      this.setOverlayHidden('halo-loading', true);
      this.clearColdSkeletons('halo');
      this.setStatus(`FRB halo profile request error: ${formatErrorMessage(err)}`);
    } finally {
      if (this.haloAbortController === controller) {
        this.haloAbortController = null;
      }
    }
  }

  private async handleExport(kind: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.destroyed) return;
    uisfx.play('click');
    this.exportAbortController?.abort();
    const controller = new AbortController();
    this.exportAbortController = controller;
    try {
      const resp = await fetch(`${API_BASE}/api/frb/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          f_d: clampFinite(this.fD, 0.45, 0.96, 0.83),
          f_feedback: clampFinite(this.fFeedback, 0.06, 0.6, 0.32),
          dm_host_rest: clampFinite(this.dmHostRest, 0, 280, 100),
          surveys: this.surveyFilter === 'ALL' ? [] : [this.surveyFilter],
        }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted) return;
      if (!resp.ok) throw new Error(await readApiErrorMessage(resp));
      const data = (await resp.json()) as Partial<FrbExportResponse> | null;
      if (this.destroyed || controller.signal.aborted) return;
      if (!isPlainObject(data)) throw new Error('Invalid export response payload');
      const countLabel = safeFixed(data.count, 0, '0');
      this.bibtexCache = typeof data.bibtex === 'string' ? data.bibtex : '';
      if (kind === 'csv') {
        if (typeof data.csv !== 'string' || data.csv.length === 0) throw new Error('Empty CSV export payload');
        downloadTextFile(data.csv, 'halosight_frb_tomography_catalog.csv', 'text/csv;charset=utf-8');
        this.opts.onNotify?.('Exported FRB catalog CSV', `${countLabel} localized FRB sightlines`);
      } else if (kind === 'latex') {
        if (typeof data.latex !== 'string' || data.latex.length === 0) throw new Error('Empty LaTeX export payload');
        downloadTextFile(data.latex, 'halosight_frb_tomography_apj.tex', 'application/x-tex;charset=utf-8');
        this.opts.onNotify?.('Exported ApJ LaTeX table', `${countLabel} rows (deluxetable*)`);
      } else {
        if (this.bibtexCache.length === 0) throw new Error('Empty BibTeX export payload');
        const copied = await copyTextToClipboard(this.bibtexCache);
        if (this.destroyed || controller.signal.aborted) return;
        if (copied) {
          this.opts.onNotify?.('Copied FRB BibTeX citations', 'Macquart+20, FLIMFLAM DR1, Connor+25');
        } else {
          downloadTextFile(this.bibtexCache, 'halosight_frb_tomography.bib');
          this.opts.onNotify?.('Downloaded FRB BibTeX file', 'halosight_frb_tomography.bib');
        }
      }
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || isAbortError(err)) return;
      this.opts.onNotify?.('FRB export failed', formatErrorMessage(err));
    } finally {
      if (this.exportAbortController === controller) {
        this.exportAbortController = null;
      }
    }
  }

  private filteredCatalog(): LocalizedFrbEntry[] {
    const all = filterObjectArray<LocalizedFrbEntry>(this.macquartData?.catalog);
    return all.filter((e) => {
      if (this.surveyFilter !== 'ALL' && e.survey !== this.surveyFilter) return false;
      if (this.fgOnly && (e.log_mhalo_fg === null || e.impact_kpc === null)) return false;
      if (this.catalogSearch) {
        const hay = `${e.name} ${e.survey} ${e.reference}`.toLowerCase();
        if (!hay.includes(this.catalogSearch)) return false;
      }
      return true;
    });
  }

  private renderMacquartKpis(): void {
    const d = this.macquartData;
    const host = this.el.querySelector('[data-slot="macquart-kpis"]');
    if (!d || !host) return;
    const catalogLen = Array.isArray(d.catalog) ? d.catalog.length : 0;
    const sigmaStr = safeFixed(d.pdf_params?.sigma_dm, 3);
    const c0Str = safeFixed(d.pdf_params?.c0, 2);
    const normStr = safeFixed(d.pdf_integral, 4);
    host.innerHTML = `
      <div class="frb-kpi-card">
        <span class="frb-kpi-k">⟨${formatMathHtml('$\\mathrm{DM}_{\\rm cosmic}(z=1)$')}⟩</span>
        <span class="frb-kpi-v">${safeFixed(d.dm_cosmic_z1, 1)} pc cm<sup>−3</sup></span>
        <span class="frb-kpi-sub">Planck18\u2003${formatMathHtml(`$f_d = ${safeFixed(d.f_d, 2)}$`)}</span>
      </div>
      <div class="frb-kpi-card">
        <span class="frb-kpi-k">Cosmic Scatter ${formatMathHtml('$\\sigma_{\\rm DM}(z=0.5)$')}</span>
        <span class="frb-kpi-v">${sigmaStr}</span>
        <span class="frb-kpi-sub">${formatMathHtml(`$F = ${safeFixed(d.f_feedback, 2)}$`)}, ${formatMathHtml(`$C_0 = ${c0Str}$`)}</span>
      </div>
      <div class="frb-kpi-card">
        <span class="frb-kpi-k">PDF Norm ∫ ${formatMathHtml('$P(\\Delta)\\,d\\Delta$')}</span>
        <span class="frb-kpi-v">${normStr}</span>
        <span class="frb-kpi-sub">${formatMathHtml('$\\alpha = \\beta = 3$')} exact quadrature</span>
      </div>
      <div class="frb-kpi-card">
        <span class="frb-kpi-k">Localized FRB Sample</span>
        <span class="frb-kpi-v">${catalogLen} bursts</span>
        <span class="frb-kpi-sub">z = 0.011 to 1.354\u20035 surveys</span>
      </div>
    `;
    const normPill = this.el.querySelector('[data-slot="pdf-norm-pill"]');
    if (normPill) {
      normPill.textContent = `∫ P(Δ) dΔ = ${normStr}`;
    }
    const leg = this.el.querySelector('[data-slot="macquart-legend"]');
    if (leg) {
      const light = isLightTheme();
      const surveys = ['Macquart+20', 'FLIMFLAM DR1', 'DSA-110', 'CHIME/FRB', 'ASKAP/CRAFT'];
      leg.innerHTML = surveys
        .map(
          (s) =>
            `<span class="frb-legend-item"><span class="frb-swatch" style="background:${surveyColor(s, light)};border-radius:50%;"></span>${escapeHtml(s)}</span>`,
        )
        .join('');
    }
  }

  private renderHaloKpisAndTable(): void {
    const d = this.haloData;
    if (!d) return;
    const regimeCurves = filterObjectArray<HaloProfileCurve>(d.regime_curves);
    const obsPoints = filterObjectArray<ForegroundHaloExcessPoint>(d.observed_foreground_points);
    const kpiHost = this.el.querySelector('[data-slot="halo-kpis"]');
    const noFb = regimeCurves.find((c) => c.id === 'no_feedback_nfw');
    const simba = regimeCurves.find((c) => c.id === 'simba_jet');
    const ratio =
      noFb &&
      simba &&
      Number.isFinite(noFb.dm_at_02_r200) &&
      Number.isFinite(simba.dm_at_02_r200) &&
      simba.dm_at_02_r200 > 0
        ? noFb.dm_at_02_r200 / simba.dm_at_02_r200
        : 1.0;

    if (kpiHost) {
      kpiHost.innerHTML = `
        <div class="frb-kpi-card">
          <span class="frb-kpi-k">Target Halo ${formatMathHtml('$M_{200c}$')} / ${formatMathHtml('$R_{200c}$')}</span>
          <span class="frb-kpi-v">10<sup>${safeFixed(d.log_m200c, 1)}</sup>\u2003${safeFixed(d.r200c_kpc, 0)} kpc</span>
          <span class="frb-kpi-sub">${formatMathHtml(`$c_{200} = ${safeFixed(d.c200, 2)}$`)}, ${formatMathHtml(`$z_h = ${safeFixed(d.z_halo, 2)}$`)}</span>
        </div>
        <div class="frb-kpi-card">
          <span class="frb-kpi-k">Active Sim ${formatMathHtml('$\\mathrm{DM}_{\\rm halo}(0.2\\,R_{200})$')}</span>
          <span class="frb-kpi-v">${safeFixed(d.snapshot_curve?.dm_at_02_r200, 1)} pc cm<sup>−3</sup></span>
          <span class="frb-kpi-sub">${escapeHtml(d.snapshot_source ?? 'Active Snapshot')}</span>
        </div>
        <div class="frb-kpi-card">
          <span class="frb-kpi-k">No-Feedback vs SIMBA-Jet (${formatMathHtml('$0.2\\,R_{200}$')})</span>
          <span class="frb-kpi-v">${safeFixed(ratio, 2)}× depletion</span>
          <span class="frb-kpi-sub">${safeFixed(noFb?.dm_at_02_r200, 1, '0.0')} vs ${safeFixed(simba?.dm_at_02_r200, 1, '0.0')} pc cm<sup>−3</sup></span>
        </div>
        <div class="frb-kpi-card">
          <span class="frb-kpi-k">Foreground-Mapped FRBs</span>
          <span class="frb-kpi-v">${obsPoints.length} sightlines</span>
          <span class="frb-kpi-sub">FLIMFLAM DR1 + Prochaska+19 + DSA-110</span>
        </div>
      `;
    }

    const srcPill = this.el.querySelector('[data-slot="halo-source-pill"]');
    if (srcPill) srcPill.textContent = !d.snapshot_curve ? 'Models only' : d.snapshot_has_bfield ? 'MHD B-Field Active' : 'No magnetic field';

    const tbody = this.el.querySelector('[data-slot="halo-table-body"]');
    if (tbody) {
      const light = isLightTheme();
      const rows = [d.snapshot_curve, ...regimeCurves].filter((c): c is HaloProfileCurve =>
        isPlainObject(c),
      );
      tbody.innerHTML = rows
        .map(
          (c) => `
          <tr>
            <td>
              <span class="frb-swatch" style="background:${c.is_snapshot ? (light ? '#111318' : '#ffffff') : regimeColor(c.id, light)};margin-right:5px;vertical-align:middle;"></span>
              <strong>${escapeHtml(c.short_label ?? '')}</strong>
            </td>
            <td class="frb-mono">${Number.isFinite(c.f_cgm_retained) ? `${(c.f_cgm_retained * 100).toFixed(0)}%` : '--'}</td>
            <td class="frb-mono">${safeFixed(c.dm_at_02_r200, 1)}</td>
            <td class="frb-mono">${safeFixed(c.dm_at_05_r200, 1)}</td>
            <td class="frb-mono">${safeFixed(c.dm_at_10_r200, 1)}</td>
          </tr>`,
        )
        .join('');
    }

    const leg = this.el.querySelector('[data-slot="halo-legend"]');
    if (leg) {
      const light = isLightTheme();
      leg.innerHTML = [
        `<span class="frb-legend-item"><span class="frb-swatch" style="background:${light ? '#111318' : '#ffffff'};"></span>Active Sim</span>`,
        ...regimeCurves.map(
          (c) =>
            `<span class="frb-legend-item"><span class="frb-swatch" style="background:${regimeColor(c.id, light)};"></span>${escapeHtml(c.short_label ?? '')}</span>`,
        ),
      ].join('');
    }

    const diag = this.el.querySelector('[data-slot="halo-diagnostic"]');
    if (diag && noFb && simba) {
      diag.innerHTML =
        `At ${formatMathHtml('$\\rho = 0.2\\,R_{200}$')}, strong AGN jet expulsion (SIMBA-Jet) lowers inner ${formatMathHtml('$\\mathrm{DM}_{\\rm halo}$')} from ${safeFixed(noFb.dm_at_02_r200, 1)} to ${safeFixed(simba.dm_at_02_r200, 1)} pc cm<sup>−3</sup> (${safeFixed(ratio, 1)}× reduction), redistributing ionized baryons beyond ${formatMathHtml('$R_{200}$')}.`;
    }
  }

  private renderPartitionKpis(): void {
    const p = this.macquartData?.posterior;
    if (!p) return;
    const fIgmMed = finiteOr(p.f_igm_med, 0);
    const fIgmP16 = finiteOr(p.f_igm_p16, fIgmMed);
    const fIgmP84 = finiteOr(p.f_igm_p84, fIgmMed);
    const fCgmMed = finiteOr(p.f_cgm_med, 0);
    const fCgmP16 = finiteOr(p.f_cgm_p16, fCgmMed);
    const fCgmP84 = finiteOr(p.f_cgm_p84, fCgmMed);
    const fDMed = finiteOr(p.f_d_med, fIgmMed + fCgmMed);
    const fDP16 = finiteOr(p.f_d_p16, fDMed);
    const fDP84 = finiteOr(p.f_d_p84, fDMed);
    const fStars = finiteOr(p.f_stars_ism_med, 0);
    const nFrbs = Number.isFinite(p.n_frbs_used) ? Math.max(0, Math.round(p.n_frbs_used)) : 0;
    const host = this.el.querySelector('[data-slot="partition-kpis"]');
    if (host) {
      host.innerHTML = `
        <div class="frb-kpi-card">
          <span class="frb-kpi-k">Diffuse IGM Fraction ${formatMathHtml('$f_{\\rm IGM}$')}</span>
          <span class="frb-kpi-v">${(fIgmMed * 100).toFixed(1)}% (+${((fIgmP84 - fIgmMed) * 100).toFixed(1)} / −${((fIgmMed - fIgmP16) * 100).toFixed(1)})</span>
          <span class="frb-kpi-sub">Marginalized 68% CI</span>
        </div>
        <div class="frb-kpi-card">
          <span class="frb-kpi-k">Halo CGM Fraction ${formatMathHtml('$f_{\\rm CGM}$')}</span>
          <span class="frb-kpi-v">${(fCgmMed * 100).toFixed(1)}% (+${((fCgmP84 - fCgmMed) * 100).toFixed(1)} / −${((fCgmMed - fCgmP16) * 100).toFixed(1)})</span>
          <span class="frb-kpi-sub">Broken via foreground halos</span>
        </div>
        <div class="frb-kpi-card">
          <span class="frb-kpi-k">Total Diffuse ${formatMathHtml('$f_d = f_{\\rm IGM} + f_{\\rm CGM}$')}</span>
          <span class="frb-kpi-v">${(fDMed * 100).toFixed(1)}%</span>
          <span class="frb-kpi-sub">68% range: ${(fDP16 * 100).toFixed(0)}% to ${(fDP84 * 100).toFixed(0)}%</span>
        </div>
        <div class="frb-kpi-card">
          <span class="frb-kpi-k">Stars + Cold ISM ${formatMathHtml('$f_{\\star + \\rm ISM}$')}</span>
          <span class="frb-kpi-v">${(fStars * 100).toFixed(1)}%</span>
          <span class="frb-kpi-sub">Closure to Planck18 ${formatMathHtml('$\\Omega_b = 0.0493$')}</span>
        </div>
      `;
    }
    const notes = this.el.querySelector('[data-slot="partition-notes"]');
    if (notes) {
      notes.innerHTML =
        `<strong>Joint Fit (${nFrbs} localized FRBs):</strong> ${formatMathHtml(`$f_{\\rm IGM} = ${fIgmMed.toFixed(2)}^{+${(fIgmP84 - fIgmMed).toFixed(2)}}_{-${(fIgmMed - fIgmP16).toFixed(2)}}$`)} and ${formatMathHtml(`$f_{\\rm CGM} = ${fCgmMed.toFixed(2)}^{+${(fCgmP84 - fCgmMed).toFixed(2)}}_{-${(fCgmMed - fCgmP16).toFixed(2)}}$`)}. Compare with <strong>FLIMFLAM DR1 (Khrykin+24)</strong> (${formatMathHtml('$f_{\\rm IGM} = 0.59$')}, ${formatMathHtml('$f_{\\rm CGM} = 0.25$')}) and <strong>DSA-110/CRAFT (Connor+25)</strong> (${formatMathHtml('$f_{\\rm IGM} = 0.76$')}, ${formatMathHtml('$f_{\\rm CGM} = 0.15$')}).`;
    }
  }

  private renderCatalogTable(): void {
    const tbody = this.el.querySelector('[data-slot="catalog-table-body"]');
    const pill = this.el.querySelector('[data-slot="catalog-count-pill"]');
    if (!tbody) return;
    const rows = this.filteredCatalog();
    if (pill) pill.textContent = `${rows.length} sightlines`;
    const light = isLightTheme();
    tbody.innerHTML = rows
      .map((e) => {
        const rmStr = safeFixed(e.rm_rad_m2, 1);
        const tauStr = safeFixed(e.tau_sc_ms, 3);
        const fgStr =
          typeof e.log_mhalo_fg === 'number' &&
          Number.isFinite(e.log_mhalo_fg) &&
          typeof e.impact_kpc === 'number' &&
          Number.isFinite(e.impact_kpc)
            ? `${e.log_mhalo_fg.toFixed(2)}, ${e.impact_kpc.toFixed(0)} kpc`
            : '--';
        return `
          <tr>
            <td class="frb-mono"><strong>${escapeHtml(e.name ?? '')}</strong></td>
            <td><span class="frb-swatch" style="background:${surveyColor(e.survey, light)};border-radius:50%;margin-right:5px;vertical-align:middle;"></span>${escapeHtml(e.survey ?? '')}</td>
            <td class="frb-mono">${safeFixed(e.z, 4)}</td>
            <td class="frb-mono">${safeFixed(e.dm_obs, 1)}</td>
            <td class="frb-mono">${safeFixed(e.dm_mw_ism, 1)}</td>
            <td class="frb-mono"><strong>${safeFixed(e.dm_ext, 1)}</strong></td>
            <td class="frb-mono">${rmStr}</td>
            <td class="frb-mono">${tauStr}</td>
            <td class="frb-mono">${fgStr}</td>
            <td>${escapeHtml(e.reference ?? '')}</td>
          </tr>
        `;
      })
      .join('');
  }

  private setupCanvas(selector: string): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
    const canvas = this.el.querySelector<HTMLCanvasElement>(selector);
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const rawW = Number.isFinite(rect.width) ? rect.width : 0;
    const rawH = Number.isFinite(rect.height) ? rect.height : 0;
    const w = Math.max(120, Math.floor(rawW));
    const h = Math.max(100, Math.floor(rawH));
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(2, rawDpr) : 1;
    const pw = Math.floor(w * dpr);
    const ph = Math.floor(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private redrawActiveTab(): void {
    if (this.destroyed || !this.openState) return;
    if (this.activeTab === 'macquart') {
      this.renderMacquartKpis();
      this.drawMacquartCanvas();
      this.drawPdfCanvas();
    } else if (this.activeTab === 'halo') {
      this.renderHaloKpisAndTable();
      this.drawHaloCanvas();
    } else if (this.activeTab === 'partition') {
      this.drawPosteriorCanvas();
      this.drawBudgetCanvas();
    } else if (this.activeTab === 'catalog') {
      this.drawRmDmCanvas();
      this.drawScatteringCanvas();
    }
  }

  private handleMacquartHover(ev: MouseEvent, canvas: HTMLCanvasElement): void {
    if (this.destroyed) return;
    const d = this.macquartData;
    if (!d) return;
    const rect = canvas.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    if (!Number.isFinite(mx) || !Number.isFinite(my)) return;
    const pad = { l: 58, r: 18, t: 18, b: 42 };
    const pw = rect.width - pad.l - pad.r;
    const ph = rect.height - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;
    const zMax = 1.55;
    const dmMax = 1650;

    let best: LocalizedFrbEntry | null = null;
    let bestDist = 18;
    for (const e of this.filteredCatalog()) {
      if (!Number.isFinite(e.z) || !Number.isFinite(e.dm_ext)) continue;
      const px = pad.l + (e.z / zMax) * pw;
      const py = pad.t + (1 - Math.min(dmMax, e.dm_ext) / dmMax) * ph;
      const dist = Math.hypot(mx - px, my - py);
      if (dist < bestDist) {
        bestDist = dist;
        best = e;
      }
    }
    if (best !== this.hoverFrb) {
      this.hoverFrb = best;
      const box = this.el.querySelector('[data-slot="macquart-readout"]');
      if (box) {
        if (best) {
          const fgLine =
            typeof best.log_mhalo_fg === 'number' &&
            Number.isFinite(best.log_mhalo_fg) &&
            typeof best.impact_kpc === 'number' &&
            Number.isFinite(best.impact_kpc)
              ? `\u2003Foreground halo: log M = ${best.log_mhalo_fg.toFixed(2)}, b = ${best.impact_kpc.toFixed(0)} kpc`
              : '';
          const rmDisplay = safeFixed(best.rm_rad_m2, 1);
          box.innerHTML =
            `<strong>${escapeHtml(best.name ?? '')}</strong> (${escapeHtml(best.survey ?? '')})\u2003${formatMathHtml(`$z = ${safeFixed(best.z, 4)}$`)}\u2003${formatMathHtml(`$\\mathrm{DM}_{\\rm obs} = ${safeFixed(best.dm_obs, 1)}$`)}, ${formatMathHtml(`$\\mathrm{DM}_{\\rm ext} = ${safeFixed(best.dm_ext, 1)}$`)} pc cm<sup>−3</sup>\u2003${formatMathHtml(`$\\mathrm{RM} = ${rmDisplay}$`)} rad m<sup>−2</sup>${escapeHtml(fgLine)}`;
        } else {
          box.textContent =
            'Move cursor across the Macquart plot to inspect individual localized FRB sightlines, host residuals, and foreground halo impact parameters.';
        }
      }
      this.drawMacquartCanvas();
    }
  }

  private drawMacquartCanvas(): void {
    const setup = this.setupCanvas('[data-canvas="macquart"]');
    if (!setup) return;
    const { ctx, w, h } = setup;
    const light = isLightTheme();
    const bg = light ? '#fcfbf8' : '#080c15';
    const grid = light ? 'rgba(17,19,24,0.10)' : 'rgba(148,163,184,0.14)';
    const axis = light ? '#262c3a' : '#cbd5e1';
    const muted = light ? '#4b5563' : '#94a3b8';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const d = this.macquartData;
    if (!d || !Array.isArray(d.curve) || d.curve.length === 0) return;

    const validCurve = filterObjectArray<MacquartCurvePoint>(d.curve).filter(
      (pt) =>
        Number.isFinite(pt.z) &&
        Number.isFinite(pt.dm_p975_ext) &&
        Number.isFinite(pt.dm_p025_ext) &&
        Number.isFinite(pt.dm_p84_ext) &&
        Number.isFinite(pt.dm_p16_ext) &&
        Number.isFinite(pt.dm_mean_cosmic) &&
        Number.isFinite(pt.dm_host_obs) &&
        Number.isFinite(pt.dm_median_ext),
    );
    if (validCurve.length === 0) return;

    const pad = { l: 58, r: 18, t: 18, b: 42 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);
    const zMax = 1.55;
    const dmMax = 1650;
    const xOf = (z: number) => pad.l + (z / zMax) * pw;
    const yOf = (dm: number) => pad.t + (1 - Math.max(0, Math.min(dmMax, dm)) / dmMax) * ph;

    // Gridlines
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.font = `10px ${UI_MONO}`;
    ctx.fillStyle = muted;
    ctx.textAlign = 'center';
    for (let z = 0; z <= 1.51; z += 0.25) {
      const x = xOf(z);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
      ctx.fillText(z.toFixed(2), x, pad.t + ph + 15);
    }
    ctx.textAlign = 'right';
    for (let dm = 0; dm <= 1600; dm += 250) {
      const y = yOf(dm);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      ctx.fillText(String(dm), pad.l - 7, y + 3.5);
    }

    // 95% scatter envelope
    ctx.beginPath();
    validCurve.forEach((pt, idx) => {
      const x = xOf(pt.z);
      const y = yOf(pt.dm_p975_ext);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    for (let i = validCurve.length - 1; i >= 0; i--) {
      ctx.lineTo(xOf(validCurve[i].z), yOf(validCurve[i].dm_p025_ext));
    }
    ctx.closePath();
    ctx.fillStyle = light ? 'rgba(3, 105, 161, 0.10)' : 'rgba(56, 189, 248, 0.12)';
    ctx.fill();

    // 68% scatter envelope
    ctx.beginPath();
    validCurve.forEach((pt, idx) => {
      const x = xOf(pt.z);
      const y = yOf(pt.dm_p84_ext);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    for (let i = validCurve.length - 1; i >= 0; i--) {
      ctx.lineTo(xOf(validCurve[i].z), yOf(validCurve[i].dm_p16_ext));
    }
    ctx.closePath();
    ctx.fillStyle = light ? 'rgba(3, 105, 161, 0.20)' : 'rgba(56, 189, 248, 0.24)';
    ctx.fill();

    // Mean cosmic + host dashed curve
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = light ? '#0f766e' : '#facc15';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    validCurve.forEach((pt, idx) => {
      const x = xOf(pt.z);
      const y = yOf(pt.dm_mean_cosmic + pt.dm_host_obs);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    // Median solid curve
    ctx.strokeStyle = light ? '#0369a1' : '#38bdf8';
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    validCurve.forEach((pt, idx) => {
      const x = xOf(pt.z);
      const y = yOf(pt.dm_median_ext);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Plot localized FRBs
    const frbs = this.filteredCatalog();
    for (const e of frbs) {
      if (!Number.isFinite(e.z) || !Number.isFinite(e.dm_ext)) continue;
      const x = xOf(e.z);
      const y = yOf(e.dm_ext);
      const col = surveyColor(e.survey, light);
      const isHover = this.hoverFrb?.name === e.name;
      ctx.beginPath();
      ctx.arc(x, y, isHover ? 6.2 : 4.2, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
      ctx.strokeStyle = light ? '#ffffff' : '#090d16';
      ctx.lineWidth = isHover ? 2 : 1.2;
      ctx.stroke();

      if (isHover || e.name === 'FRB 20220610A' || e.name === 'FRB 20230521B') {
        ctx.font = `600 9.5px ${UI_MONO}`;
        ctx.fillStyle = axis;
        ctx.textAlign = x > pad.l + pw * 0.72 ? 'right' : 'left';
        const dx = x > pad.l + pw * 0.72 ? -8 : 8;
        ctx.fillText(e.name, x + dx, y - 5);
      }
    }

    // Axes frame
    ctx.strokeStyle = axis;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    // Axis titles
    ctx.fillStyle = axis;
    drawMathText(ctx, 'Redshift z', pad.l + pw * 0.5, h - 10, {
      size: 11.5,
      color: axis,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'DM_{ext} [pc cm^{-3}]', 0, 0, {
      size: 11.5,
      color: axis,
      align: 'center',
    });
    ctx.restore();
  }

  private drawPdfCanvas(): void {
    const setup = this.setupCanvas('[data-canvas="pdf"]');
    if (!setup) return;
    const { ctx, w, h } = setup;
    const light = isLightTheme();
    const bg = light ? '#fcfbf8' : '#080c15';
    const grid = light ? 'rgba(17,19,24,0.09)' : 'rgba(148,163,184,0.13)';
    const axis = light ? '#262c3a' : '#cbd5e1';
    const muted = light ? '#4b5563' : '#94a3b8';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const d = this.macquartData;
    if (!d || !Array.isArray(d.pdf_curve) || d.pdf_curve.length === 0) return;

    const validPdf = filterObjectArray<PdfSamplePoint>(d.pdf_curve).filter(
      (pt) => Number.isFinite(pt.delta) && Number.isFinite(pt.pdf) && pt.pdf >= 0,
    );
    if (validPdf.length === 0) return;

    const pad = { l: 42, r: 14, t: 14, b: 34 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);
    const dMax = 2.8;
    let maxVal = 0.5;
    for (const pt of validPdf) {
      if (pt.pdf > maxVal) maxVal = pt.pdf;
    }
    const safeMaxVal = Math.min(maxVal, Number.MAX_VALUE / 2);
    const pMax = safeMaxVal * 1.15;
    const xOf = (dl: number) => pad.l + (Math.max(0, Math.min(dMax, finiteOr(dl, 0))) / dMax) * pw;
    const yOf = (pv: number) => pad.t + (1 - Math.max(0, Math.min(pMax, finiteOr(pv, 0))) / pMax) * ph;

    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.fillStyle = muted;
    ctx.textAlign = 'center';
    for (let dl = 0; dl <= 2.6; dl += 0.5) {
      const x = xOf(dl);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
      ctx.fillText(dl.toFixed(1), x, pad.t + ph + 13);
    }

    // Fill area under PDF
    ctx.beginPath();
    ctx.moveTo(xOf(validPdf[0].delta), yOf(0));
    for (const pt of validPdf) {
      if (pt.delta <= dMax) ctx.lineTo(xOf(pt.delta), yOf(pt.pdf));
    }
    ctx.lineTo(xOf(dMax), yOf(0));
    ctx.closePath();
    ctx.fillStyle = light ? 'rgba(180, 83, 9, 0.16)' : 'rgba(245, 158, 11, 0.22)';
    ctx.fill();

    // PDF curve stroke
    ctx.strokeStyle = light ? '#b45309' : '#f59e0b';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    let startedPdf = false;
    for (const pt of validPdf) {
      if (pt.delta > dMax) continue;
      const x = xOf(pt.delta);
      const y = yOf(pt.pdf);
      if (!startedPdf) {
        ctx.moveTo(x, y);
        startedPdf = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Mean Delta = 1 marker
    const x1 = xOf(1.0);
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = light ? '#0369a1' : '#38bdf8';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(x1, pad.t);
    ctx.lineTo(x1, pad.t + ph);
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    drawMathText(ctx, 'Δ_{DM} = DM_{cosmic} / ⟨DM_{cosmic}⟩', pad.l + pw * 0.5, h - 8, {
      size: 10.5,
      color: axis,
      align: 'center',
    });
  }

  private drawHaloCanvas(): void {
    const setup = this.setupCanvas('[data-canvas="halo"]');
    if (!setup) return;
    const { ctx, w, h } = setup;
    const light = isLightTheme();
    const bg = light ? '#fcfbf8' : '#080c15';
    const grid = light ? 'rgba(17,19,24,0.10)' : 'rgba(148,163,184,0.14)';
    const axis = light ? '#262c3a' : '#cbd5e1';
    const muted = light ? '#4b5563' : '#94a3b8';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const d = this.haloData;
    if (!d) return;

    const pad = { l: 58, r: 18, t: 18, b: 42 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    const xMin = Math.log10(0.05);
    const xMax = Math.log10(3.0);
    // Auto-scale Y log range from curves
    const regimeCurves = filterObjectArray<HaloProfileCurve>(d.regime_curves);
    let yLogMin = 0.0;
    let yLogMax = 3.0;
    let maxDm = 120;
    for (const c of [d.snapshot_curve, ...regimeCurves]) {
      if (!isPlainObject(c)) continue;
      const bins = filterObjectArray<HaloImpactBin>(c.bins);
      for (const b of bins) {
        if (Number.isFinite(b.dm_pc_cm3) && b.dm_pc_cm3 > maxDm) maxDm = b.dm_pc_cm3;
      }
    }
    yLogMax = Math.max(2.6, Math.ceil(Math.log10(maxDm * 1.45) * 2) / 2);
    yLogMin = Math.max(0.0, yLogMax - 3.2);

    const xOf = (rr: number) => {
      const safeR = Number.isFinite(rr) ? Math.max(0.05, rr) : 0.05;
      return pad.l + ((Math.log10(safeR) - xMin) / (xMax - xMin)) * pw;
    };
    const yOf = (dm: number) => {
      const floorVal = Math.pow(10, yLogMin);
      const safeDm = Number.isFinite(dm) ? Math.max(floorVal, dm) : floorVal;
      const ly = Math.log10(safeDm);
      return pad.t + (1 - Math.max(0, Math.min(1, (ly - yLogMin) / (yLogMax - yLogMin)))) * ph;
    };

    // Gridlines
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.font = `10px ${UI_MONO}`;
    ctx.fillStyle = muted;
    ctx.textAlign = 'center';
    for (const tick of [0.05, 0.1, 0.2, 0.5, 1.0, 2.0, 3.0]) {
      const x = xOf(tick);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
      ctx.fillText(tick.toString(), x, pad.t + ph + 15);
    }
    ctx.textAlign = 'right';
    for (let ly = Math.ceil(yLogMin); ly <= Math.floor(yLogMax); ly += 1) {
      const val = Math.pow(10, ly);
      const y = yOf(val);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      ctx.fillText(val >= 1000 ? `${(val / 1000).toFixed(0)}k` : String(val), pad.l - 7, y + 3.5);
    }

    // R_200 vertical reference
    const xVir = xOf(1.0);
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = light ? 'rgba(17,19,24,0.35)' : 'rgba(226,232,240,0.30)';
    ctx.beginPath();
    ctx.moveTo(xVir, pad.t);
    ctx.lineTo(xVir, pad.t + ph);
    ctx.stroke();
    ctx.restore();

    // Active snapshot 16-84% azimuthal ribbon
    const snapBins = filterObjectArray<HaloImpactBin>(d.snapshot_curve?.bins).filter(
      (b) =>
        Number.isFinite(b.rho_over_r200) &&
        Number.isFinite(b.dm_pc_cm3) &&
        Number.isFinite(b.dm_p16) &&
        Number.isFinite(b.dm_p84),
    );
    if (snapBins.length > 1) {
      ctx.beginPath();
      snapBins.forEach((b, idx) => {
        const x = xOf(b.rho_over_r200);
        const y = yOf(b.dm_p84);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = snapBins.length - 1; i >= 0; i--) {
        ctx.lineTo(xOf(snapBins[i].rho_over_r200), yOf(snapBins[i].dm_p16));
      }
      ctx.closePath();
      ctx.fillStyle = light ? 'rgba(17, 19, 24, 0.11)' : 'rgba(248, 250, 252, 0.14)';
      ctx.fill();
    }

    // Draw 5 analytical feedback regime curves
    for (const c of regimeCurves) {
      const validBins = filterObjectArray<HaloImpactBin>(c.bins).filter(
        (b) => Number.isFinite(b.rho_over_r200) && Number.isFinite(b.dm_pc_cm3),
      );
      if (validBins.length === 0) continue;
      ctx.strokeStyle = regimeColor(c.id, light);
      ctx.lineWidth = c.id === 'simba_jet' || c.id === 'no_feedback_nfw' ? 2.2 : 1.7;
      ctx.beginPath();
      validBins.forEach((b, idx) => {
        const x = xOf(b.rho_over_r200);
        const y = yOf(b.dm_pc_cm3);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    // Draw Active Snapshot bold solid curve on top
    if (snapBins.length > 0) {
      ctx.strokeStyle = light ? '#111318' : '#ffffff';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      snapBins.forEach((b, idx) => {
        const x = xOf(b.rho_over_r200);
        const y = yOf(b.dm_pc_cm3);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    // Observed foreground-halo DM excess points with error bars
    const obsPoints = filterObjectArray<ForegroundHaloExcessPoint>(d.observed_foreground_points);
    for (const pt of obsPoints) {
      if (
        !Number.isFinite(pt.rho_over_r200) ||
        !Number.isFinite(pt.dm_excess_pc_cm3) ||
        !Number.isFinite(pt.dm_excess_err)
      ) {
        continue;
      }
      const x = xOf(pt.rho_over_r200);
      const y = yOf(pt.dm_excess_pc_cm3);
      const yHi = yOf(pt.dm_excess_pc_cm3 + pt.dm_excess_err);
      const yLo = yOf(Math.max(2, pt.dm_excess_pc_cm3 - pt.dm_excess_err));
      const col = surveyColor(pt.survey, light);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, yHi);
      ctx.lineTo(x, yLo);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(x, y, 4.0, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
      ctx.strokeStyle = light ? '#ffffff' : '#080c15';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    ctx.strokeStyle = axis;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    drawMathText(ctx, 'Impact Parameter ρ / R_{200c}', pad.l + pw * 0.5, h - 10, {
      size: 11.5,
      color: axis,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'DM_{halo} [pc cm^{-3}]', 0, 0, {
      size: 11.5,
      color: axis,
      align: 'center',
    });
    ctx.restore();
  }

  private drawPosteriorCanvas(): void {
    const setup = this.setupCanvas('[data-canvas="posterior"]');
    if (!setup) return;
    const { ctx, w, h } = setup;
    const light = isLightTheme();
    const bg = light ? '#fcfbf8' : '#080c15';
    const axis = light ? '#262c3a' : '#cbd5e1';
    const muted = light ? '#4b5563' : '#94a3b8';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const p = this.macquartData?.posterior;
    if (
      !p ||
      !Array.isArray(p.grid) ||
      p.grid.length === 0 ||
      !Array.isArray(p.f_igm_axis) ||
      !Array.isArray(p.f_cgm_axis) ||
      !Number.isInteger(p.n_igm) ||
      !Number.isInteger(p.n_cgm) ||
      p.n_igm < 2 ||
      p.n_cgm < 2 ||
      p.f_igm_axis.length < p.n_igm ||
      p.f_cgm_axis.length < p.n_cgm ||
      p.grid.length < p.n_igm * p.n_cgm
    ) {
      return;
    }

    const pad = { l: 56, r: 22, t: 18, b: 42 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    const xMin = p.f_igm_axis[0];
    const xMax = p.f_igm_axis[p.n_igm - 1];
    const yMin = p.f_cgm_axis[0];
    const yMax = p.f_cgm_axis[p.n_cgm - 1];
    if (
      !Number.isFinite(xMin) ||
      !Number.isFinite(xMax) ||
      !Number.isFinite(yMin) ||
      !Number.isFinite(yMax) ||
      xMax <= xMin ||
      yMax <= yMin
    ) {
      return;
    }
    const xOf = (v: number) => pad.l + ((v - xMin) / (xMax - xMin)) * pw;
    const yOf = (v: number) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * ph;

    // Render 2D heatmap
    let maxP = 1e-12;
    const totalCells = p.n_igm * p.n_cgm;
    for (let idx = 0; idx < totalCells; idx += 1) {
      const val = p.grid[idx];
      if (Number.isFinite(val) && val > maxP) maxP = val;
    }
    const stops = light ? CMAP_POSTERIOR_LIGHT : CMAP_POSTERIOR_DARK;
    const cellW = pw / p.n_igm;
    const cellH = ph / p.n_cgm;

    for (let j = 0; j < p.n_cgm; j++) {
      for (let i = 0; i < p.n_igm; i++) {
        const rawVal = p.grid[j * p.n_igm + i];
        const safeVal = Number.isFinite(rawVal) && rawVal > 0 ? rawVal : 0;
        const t = Math.pow(Math.min(1, safeVal / maxP), 0.6);
        const [r, g, b] = sampleRgb(stops, t);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        const px = pad.l + i * cellW;
        const py = pad.t + (p.n_cgm - 1 - j) * cellH;
        ctx.fillRect(px, py, Math.ceil(cellW + 0.5), Math.ceil(cellH + 0.5));
      }
    }

    // Draw 68% and 95% HPD contour cell edges
    const drawContour = (thresh: number, color: string, lw: number, dashed: boolean) => {
      if (!Number.isFinite(thresh)) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (let j = 0; j < p.n_cgm - 1; j++) {
        for (let i = 0; i < p.n_igm - 1; i++) {
          const g00 = p.grid[j * p.n_igm + i];
          const g10 = p.grid[j * p.n_igm + (i + 1)];
          const g01 = p.grid[(j + 1) * p.n_igm + i];
          const v00 = typeof g00 === 'number' && Number.isFinite(g00) && g00 >= thresh;
          const v10 = typeof g10 === 'number' && Number.isFinite(g10) && g10 >= thresh;
          const v01 = typeof g01 === 'number' && Number.isFinite(g01) && g01 >= thresh;
          const cx = pad.l + (i + 1) * cellW;
          const cy = pad.t + (p.n_cgm - 1 - j) * cellH;
          if (v00 !== v10) {
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx, cy + cellH);
          }
          if (v00 !== v01) {
            ctx.moveTo(pad.l + i * cellW, cy);
            ctx.lineTo(pad.l + (i + 1) * cellW, cy);
          }
        }
      }
      ctx.stroke();
      ctx.restore();
    };
    drawContour(p.level_95, light ? '#1d4ed8' : '#7dd3fc', 1.4, true);
    drawContour(p.level_68, light ? '#0f172a' : '#ffffff', 2.0, false);

    // Physical baryon ceiling f_IGM + f_CGM = 0.91
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = light ? '#991b1b' : '#fca5a5';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    const x1 = Math.max(xMin, 0.91 - yMax);
    const y1 = 0.91 - x1;
    const x2 = Math.min(xMax, 0.91 - yMin);
    const y2 = 0.91 - x2;
    ctx.moveTo(xOf(x1), yOf(y1));
    ctx.lineTo(xOf(x2), yOf(y2));
    ctx.stroke();
    ctx.restore();

    // Draw FLIMFLAM DR1 and Connor+25 constraint boxes
    const drawRefBox = (ref: ReferenceConstraintBox | null | undefined, color: string) => {
      if (
        !ref ||
        !Number.isFinite(ref.f_igm_med) ||
        !Number.isFinite(ref.f_cgm_med) ||
        !Number.isFinite(ref.f_igm_err_lo) ||
        !Number.isFinite(ref.f_igm_err_hi) ||
        !Number.isFinite(ref.f_cgm_err_lo) ||
        !Number.isFinite(ref.f_cgm_err_hi)
      ) {
        return;
      }
      const bx0 = xOf(ref.f_igm_med - ref.f_igm_err_lo);
      const bx1 = xOf(ref.f_igm_med + ref.f_igm_err_hi);
      const by0 = yOf(ref.f_cgm_med + ref.f_cgm_err_hi);
      const by1 = yOf(ref.f_cgm_med - ref.f_cgm_err_lo);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.9;
      ctx.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(xOf(ref.f_igm_med), yOf(ref.f_cgm_med), 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = `600 9.5px ${UI_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(String(ref.label ?? '').split(' ')[0], bx0 + 3, by0 - 4);
      ctx.restore();
    };
    drawRefBox(p.flimflam_dr1, light ? '#b45309' : '#f59e0b');
    drawRefBox(p.connor25, light ? '#be123c' : '#fb7185');

    // Posterior median star
    if (Number.isFinite(p.f_igm_med) && Number.isFinite(p.f_cgm_med)) {
      const mx = xOf(p.f_igm_med);
      const my = yOf(p.f_cgm_med);
      ctx.strokeStyle = light ? '#111318' : '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(mx - 6, my);
      ctx.lineTo(mx + 6, my);
      ctx.moveTo(mx, my - 6);
      ctx.lineTo(mx, my + 6);
      ctx.stroke();
    }

    // Ticks & border
    ctx.strokeStyle = axis;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);
    ctx.font = `10px ${UI_MONO}`;
    ctx.fillStyle = muted;
    ctx.textAlign = 'center';
    for (let v = 0.2; v <= 0.91; v += 0.1) {
      ctx.fillText(v.toFixed(1), xOf(v), pad.t + ph + 15);
    }
    ctx.textAlign = 'right';
    for (let v = 0.05; v <= 0.56; v += 0.1) {
      ctx.fillText(v.toFixed(2), pad.l - 7, yOf(v) + 3.5);
    }

    drawMathText(ctx, 'Diffuse IGM Fraction f_{IGM}', pad.l + pw * 0.5, h - 10, {
      size: 11.5,
      color: axis,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Halo CGM Fraction f_{CGM}', 0, 0, {
      size: 11.5,
      color: axis,
      align: 'center',
    });
    ctx.restore();
  }

  private drawBudgetCanvas(): void {
    const setup = this.setupCanvas('[data-canvas="budget"]');
    if (!setup) return;
    const { ctx, w, h } = setup;
    const light = isLightTheme();
    const bg = light ? '#fcfbf8' : '#080c15';
    const axis = light ? '#1f2430' : '#e2e8f0';
    const muted = light ? '#4b5563' : '#94a3b8';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const p = this.macquartData?.posterior;
    if (!p) return;

    const fitIgm = clampFinite(p.f_igm_med, 0, 1, 0);
    const fitCgm = clampFinite(p.f_cgm_med, 0, 1, 0);
    const rows = [
      {
        title: 'This FRB Fit',
        igm: fitIgm,
        cgm: fitCgm,
        stars: Math.max(0.03, 1 - fitIgm - fitCgm),
      },
      {
        title: 'FLIMFLAM DR1',
        igm: 0.59,
        cgm: 0.25,
        stars: 0.16,
      },
      {
        title: 'Connor+25',
        igm: 0.76,
        cgm: 0.15,
        stars: 0.09,
      },
    ];

    const pad = { l: 102, r: 16, t: 28, b: 30 };
    const pw = Math.max(60, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);
    const barH = Math.min(28, ph / rows.length - 12);

    const colIgm = light ? '#0284c7' : '#38bdf8';
    const colCgm = light ? '#d97706' : '#f59e0b';
    const colStars = light ? '#059669' : '#34d399';

    // Top legend
    const legItems = [
      { label: 'IGM (Diffuse Web)', color: colIgm },
      { label: 'CGM / Halos', color: colCgm },
      { label: 'Stars + Cold ISM', color: colStars },
    ];
    let lx = pad.l;
    ctx.font = `600 9.8px ${UI_SANS}`;
    for (const item of legItems) {
      ctx.fillStyle = item.color;
      ctx.fillRect(lx, 9, 9, 9);
      ctx.fillStyle = axis;
      ctx.textAlign = 'left';
      ctx.fillText(item.label, lx + 13, 17);
      lx += ctx.measureText(item.label).width + 28;
    }

    rows.forEach((row, idx) => {
      const y = pad.t + idx * (ph / rows.length) + 6;
      const sum = row.igm + row.cgm + row.stars;
      if (!Number.isFinite(sum) || sum <= 0) return;
      const wIgm = (row.igm / sum) * pw;
      const wCgm = (row.cgm / sum) * pw;
      const wStars = pw - wIgm - wCgm;

      ctx.fillStyle = axis;
      ctx.font = `600 10.5px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText(row.title, pad.l - 9, y + barH * 0.65);

      ctx.fillStyle = colIgm;
      ctx.fillRect(pad.l, y, wIgm, barH);
      ctx.fillStyle = colCgm;
      ctx.fillRect(pad.l + wIgm, y, wCgm, barH);
      ctx.fillStyle = colStars;
      ctx.fillRect(pad.l + wIgm + wCgm, y, wStars, barH);

      ctx.font = `700 9.8px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillStyle = light ? '#ffffff' : '#06111c';
      if (wIgm > 34) ctx.fillText(`${Math.round(row.igm * 100)}%`, pad.l + wIgm * 0.5, y + barH * 0.64);
      if (wCgm > 28) ctx.fillText(`${Math.round(row.cgm * 100)}%`, pad.l + wIgm + wCgm * 0.5, y + barH * 0.64);
      if (wStars > 24) ctx.fillText(`${Math.round(row.stars * 100)}%`, pad.l + wIgm + wCgm + wStars * 0.5, y + barH * 0.64);
    });

    // Bottom percentage ticks
    ctx.fillStyle = muted;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let pct = 0; pct <= 100; pct += 25) {
      ctx.fillText(`${pct}%`, pad.l + (pct / 100) * pw, h - 10);
    }
  }

  private drawRmDmCanvas(): void {
    const setup = this.setupCanvas('[data-canvas="rmdm"]');
    if (!setup) return;
    const { ctx, w, h } = setup;
    const light = isLightTheme();
    const bg = light ? '#fcfbf8' : '#080c15';
    const grid = light ? 'rgba(17,19,24,0.09)' : 'rgba(148,163,184,0.13)';
    const axis = light ? '#262c3a' : '#cbd5e1';
    const muted = light ? '#4b5563' : '#94a3b8';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 16, t: 14, b: 36 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);
    const xMin = 1.0; // log10(10)
    const xMax = 3.3; // log10(2000)
    const yMin = -0.3; // log10(0.5)
    const yMax = 5.3; // log10(200000)
    const xOf = (dm: number) => pad.l + ((Math.log10(Math.max(10, dm)) - xMin) / (xMax - xMin)) * pw;
    const yOf = (rm: number) => pad.t + (1 - (Math.log10(Math.max(0.5, rm)) - yMin) / (yMax - yMin)) * ph;

    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.fillStyle = muted;
    ctx.textAlign = 'center';
    for (const dm of [10, 30, 100, 300, 1000]) {
      const x = xOf(dm);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
      ctx.fillText(String(dm), x, pad.t + ph + 13);
    }
    ctx.textAlign = 'right';
    for (const rm of [1, 10, 100, 1000, 10000, 100000]) {
      const y = yOf(rm);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      ctx.fillText(rm >= 1000 ? `1e${Math.round(Math.log10(rm))}` : String(rm), pad.l - 6, y + 3);
    }

    // Constant |B_par| iso-lines (RM = 0.812 * B_uG * DM)
    for (const bUg of [0.1, 1.0, 10.0]) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = light ? 'rgba(17,19,24,0.22)' : 'rgba(148,163,184,0.28)';
      ctx.beginPath();
      ctx.moveTo(xOf(15), yOf(0.812 * bUg * 15));
      ctx.lineTo(xOf(1800), yOf(0.812 * bUg * 1800));
      ctx.stroke();
      ctx.fillStyle = muted;
      ctx.textAlign = 'right';
      ctx.fillText(`${bUg} uG`, xOf(1650), yOf(0.812 * bUg * 1650) - 3);
      ctx.restore();
    }

    // Scatter localized FRBs
    for (const e of this.filteredCatalog()) {
      if (e.rm_rad_m2 === null || !Number.isFinite(e.rm_rad_m2) || !Number.isFinite(e.dm_ext)) {
        continue;
      }
      const x = xOf(e.dm_ext);
      const y = yOf(Math.abs(e.rm_rad_m2));
      ctx.beginPath();
      ctx.arc(x, y, 4.0, 0, Math.PI * 2);
      ctx.fillStyle = surveyColor(e.survey, light);
      ctx.fill();
      ctx.strokeStyle = light ? '#ffffff' : '#080c15';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }

    ctx.strokeStyle = axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    drawMathText(ctx, 'DM_{ext} [pc cm^{-3}]', pad.l + pw * 0.5, h - 8, {
      size: 10.5,
      color: axis,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, '|RM_{FRB}| [rad m^{-2}]', 0, 0, {
      size: 10.5,
      color: axis,
      align: 'center',
    });
    ctx.restore();
  }

  private drawScatteringCanvas(): void {
    const setup = this.setupCanvas('[data-canvas="scattering"]');
    if (!setup) return;
    const { ctx, w, h } = setup;
    const light = isLightTheme();
    const bg = light ? '#fcfbf8' : '#080c15';
    const grid = light ? 'rgba(17,19,24,0.09)' : 'rgba(148,163,184,0.13)';
    const axis = light ? '#262c3a' : '#cbd5e1';
    const muted = light ? '#4b5563' : '#94a3b8';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 16, t: 14, b: 36 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    const xMin = Math.log10(0.3);
    const xMax = Math.log10(3.0);
    const yMin = -4.0; // 1e-4 ms
    const yMax = 2.0;  // 100 ms
    const xOf = (nu: number) => pad.l + ((Math.log10(nu) - xMin) / (xMax - xMin)) * pw;
    const yOf = (tau: number) => {
      const ly = Math.log10(Math.max(1e-4, Math.min(100, tau)));
      return pad.t + (1 - (ly - yMin) / (yMax - yMin)) * ph;
    };

    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.fillStyle = muted;
    ctx.textAlign = 'center';
    for (const nu of [0.3, 0.5, 1.0, 1.5, 2.0, 3.0]) {
      const x = xOf(nu);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
      ctx.fillText(nu.toFixed(1), x, pad.t + ph + 13);
    }
    ctx.textAlign = 'right';
    for (let ly = -4; ly <= 2; ly += 1) {
      const y = yOf(Math.pow(10, ly));
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      ctx.fillText(ly >= 0 ? String(Math.pow(10, ly)) : `1e${ly}`, pad.l - 6, y + 3);
    }

    // Plot Kolmogorov nu^-4.4 curves scaled from halo profiles at 0.2, 0.5, 1.0 R_200
    const snap = this.haloData?.snapshot_curve;
    const rawBaseNu = this.haloData?.freq_ghz;
    const baseNu = typeof rawBaseNu === 'number' && Number.isFinite(rawBaseNu) && rawBaseNu > 0 ? rawBaseNu : 1.0;
    const refs = [
      { label: '0.2 R200', target: 0.2, color: light ? '#b91c1c' : '#f87171' },
      { label: '0.5 R200', target: 0.5, color: light ? '#0369a1' : '#38bdf8' },
      { label: '1.0 R200', target: 1.0, color: light ? '#047857' : '#34d399' },
    ];
    for (const r of refs) {
      const snapBins = filterObjectArray<HaloImpactBin>(snap?.bins).filter(
        (b) => Number.isFinite(b.rho_over_r200) && Number.isFinite(b.tau_sc_ms),
      );
      if (snapBins.length === 0) continue;
      const nearest = snapBins.reduce((best, b) =>
        Math.abs(b.rho_over_r200 - r.target) < Math.abs(best.rho_over_r200 - r.target) ? b : best,
      );
      if (!(nearest.tau_sc_ms > 1e-6)) continue;
      const tau1 = nearest.tau_sc_ms * Math.pow(baseNu, 4.4);
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      for (let i = 0; i <= 40; i++) {
        const nu = 0.3 * Math.pow(3.0 / 0.3, i / 40);
        const tau = tau1 * Math.pow(nu, -4.4);
        const x = xOf(nu);
        const y = yOf(tau);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.fillStyle = r.color;
      ctx.textAlign = 'left';
      ctx.fillText(r.label, xOf(0.32), yOf(tau1 * Math.pow(0.32, -4.4)) - 3);
    }

    // Plot localized FRB 1 GHz scattering measurements (jittered slightly around 1 GHz for legibility)
    const frbs = this.filteredCatalog().filter(
      (e) => typeof e.tau_sc_ms === 'number' && Number.isFinite(e.tau_sc_ms) && e.tau_sc_ms > 0,
    );
    frbs.forEach((e, idx) => {
      const jitterNu = 0.94 + ((idx % 9) / 8) * 0.13;
      const x = xOf(jitterNu);
      const y = yOf(e.tau_sc_ms!);
      ctx.beginPath();
      ctx.arc(x, y, 3.6, 0, Math.PI * 2);
      ctx.fillStyle = surveyColor(e.survey, light);
      ctx.fill();
      ctx.strokeStyle = light ? '#ffffff' : '#080c15';
      ctx.lineWidth = 1;
      ctx.stroke();
    });

    ctx.strokeStyle = axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    drawMathText(ctx, 'Observing Frequency ν [GHz]', pad.l + pw * 0.5, h - 8, {
      size: 10.5,
      color: axis,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'τ_{sc}(ν) [ms]', 0, 0, {
      size: 10.5,
      color: axis,
      align: 'center',
    });
    ctx.restore();
  }

  destroy(): void {
    this.destroyed = true;
    this._cancelPendingRafs();
    this._unbindRovingTablists();
    this.close({ silent: true });
    this.abortPendingRequests();
    this._unsubBackdropGuard?.();
    this._unsubBackdropGuard = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this._roTargetEl = null;
    this._unsubStore?.();
    this._unsubStore = null;
    this.hoverFrb = null;
    this.macquartData = null;
    this.haloData = null;
    this.bibtexCache = '';
    this.el.remove();
  }
}
