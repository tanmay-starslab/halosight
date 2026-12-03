import { API_BASE } from '../api/client';
import { escapeCsvCell, triggerBlobDownload as triggerDownload } from '../lib/exportUtils';
import { copyTextToClipboard } from '../lib/kinematics';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import type { ObsArchiveSpectrumPayload } from './SpectraPane';

import { bindRovingTablist } from '../lib/rovingTablist';
export type ArchiveCollectorTabId = 'cone' | 'adql' | 'crossmatch' | 'cache' | 'spectra';

export interface ArchiveCollectorModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onIngested?: (surveyId: string, surveyName: string, points: number) => void;
  onLoadObservedSpectrum?: (payload: ObsArchiveSpectrumPayload) => void;
  onClose?: () => void;
}

interface ObsArchiveTarget {
  id: string;
  name: string;
  survey: string;
  archive: string;
  ra_deg: number;
  dec_deg: number;
  z_qso: number;
  z_abs: number;
  instrument: string;
  grating: string;
  resolution_r: number;
  snr_median: number;
  wavelength_min_a: number;
  wavelength_max_a: number;
  featured_line: string;
  rest_wavelength_a: number;
  band: string;
  fetch_url: string;
  citation: string;
  bibcode: string;
  description: string;
}

interface ObsArchiveCatalogResponse {
  targets: ObsArchiveTarget[];
  allowlisted_hosts: string[];
  max_fetch_bytes: number;
  cache_dir: string;
}

interface TapProviderSpec {
  id: string;
  name: string;
  short_name: string;
  host: string;
  tap_sync_url: string;
  default_table: string;
  ra_column: string;
  dec_column: string;
  default_columns: string[];
  description: string;
  bibcode: string;
  citation: string;
  bibtex: string;
}

interface TapPresetSpec {
  id: string;
  name: string;
  provider_id: string;
  category: string;
  description: string;
  table_name: string;
  ra_deg: number;
  dec_deg: number;
  radius_arcmin: number;
  max_rows: number;
  adql: string;
  bibcode: string;
  citation: string;
  bibtex: string;
}

interface TapColumnMeta {
  name: string;
  dtype: string;
  unit?: string;
  ucd?: string;
}

interface TapTableResult {
  query_id: string;
  provider_id: string;
  provider_name: string;
  preset_id: string | null;
  title: string;
  adql: string;
  source_mode: string;
  cache_hit: boolean;
  cache_key: string;
  columns: TapColumnMeta[];
  rows: Array<Record<string, unknown>>;
  row_count: number;
  citation: string;
  bibcode: string;
  bibtex: string;
  notice?: string | null;
  elapsed_ms: number;
}

interface CachedTapDatasetSummary {
  cache_key: string;
  title: string;
  provider_id: string;
  preset_id: string | null;
  source_mode: string;
  row_count: number;
  updated_at_ms: number;
  adql: string;
}

interface ArchiveProvidersResponse {
  providers: TapProviderSpec[];
  presets: TapPresetSpec[];
  cached_datasets: CachedTapDatasetSummary[];
  cache_dir: string;
  ingested_survey_count: number;
}

interface GalaxyQsoPairMatch {
  pair_id: string;
  galaxy_id: string;
  qso_id: string;
  gal_ra_deg: number;
  gal_dec_deg: number;
  qso_ra_deg: number;
  qso_dec_deg: number;
  z_gal: number;
  z_qso: number;
  z_abs?: number | null;
  theta_arcsec: number;
  da_mpc: number;
  rho_kpc: number;
  r200_kpc: number;
  rho_over_r200: number;
  dv_kms?: number | null;
  log_mstar?: number | null;
  log_n_hi?: number | null;
  log_n_ovi?: number | null;
  log_n_mgii?: number | null;
  log_n_civ?: number | null;
  regime_label: string;
  instrument?: string | null;
}

interface GalaxyQsoCrossmatchResult {
  galaxy_count: number;
  qso_count: number;
  pair_count: number;
  total_matched_pairs?: number;
  truncated?: boolean;
  inner_cgm_count: number;
  median_rho_kpc: number | null;
  median_rho_over_r200: number | null;
  median_abs_dv_kms: number | null;
  max_rho_kpc: number;
  max_dv_kms: number;
  cosmology: string;
  pairs: GalaxyQsoPairMatch[];
}

/**
 * Safely parse a fetch Response as JSON, preserving HTTP status codes and plain-text/HTML
 * error bodies instead of throwing a raw SyntaxError from `resp.json()`.
 */
export async function readJsonResponse<T>(resp: Response): Promise<T> {
  const text = await resp.text();
  let parsed: unknown = null;
  if (text.trim().length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!resp.ok) {
    const apiErr =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error.trim()
        : '';
    throw new Error(apiErr || text.trim().slice(0, 240) || `HTTP ${resp.status}`);
  }
  if (parsed === null || typeof parsed !== 'object') {
    throw new Error(`Expected JSON response from archive API (HTTP ${resp.status})`);
  }
  return parsed as T;
}

/** Circular mean right ascension in [0, 360) deg, safe across the RA = 0/360 wraparound. */
export function computeCircularMeanRaDeg(rasDeg: number[]): number {
  if (rasDeg.length === 0) return 0;
  let sumSin = 0;
  let sumCos = 0;
  for (const ra of rasDeg) {
    const rad = (ra * Math.PI) / 180;
    sumSin += Math.sin(rad);
    sumCos += Math.cos(rad);
  }
  const meanDeg = (Math.atan2(sumSin, sumCos) * 180) / Math.PI;
  return ((meanDeg % 360) + 360) % 360;
}

/** Signed RA offset (ra - ra0) wrapped into [-180, +180) deg. */
export function wrapRaDeltaDeg(raDeg: number, ra0Deg: number): number {
  return ((((raDeg - ra0Deg + 540) % 360) + 360) % 360) - 180;
}

interface ArchiveIngestResponse {
  status: string;
  survey_id: string;
  survey_name: string;
  points_ingested: number;
  total_custom_surveys: number;
  csv: string;
  votable_xml: string;
  bibtex: string;
}

const STYLE_ID = 'cgs-archive-collector-modal-styles';

function fmtCell(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '—';
    if (Math.abs(val) >= 10000 || (Math.abs(val) > 0 && Math.abs(val) < 1e-3)) {
      return val.toExponential(2);
    }
    return Number.isInteger(val) ? String(val) : val.toFixed(4).replace(/\.?0+$/, '');
  }
  return String(val);
}

export function tableToCsv(table: TapTableResult): string {
  const cols = table.columns.map((c) => c.name);
  const lines = [cols.map((c) => escapeCsvCell(c)).join(',')];
  for (const row of table.rows) {
    lines.push(cols.map((c) => escapeCsvCell(row[c] as string | number | boolean | null | undefined)).join(','));
  }
  return `${lines.join('\n')}\n`;
}

function ensureArchiveCollectorStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .arch-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal, 200);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 18px;
      background: var(--modal-scrim);
      backdrop-filter: blur(10px);
    }
    .arch-backdrop.open {
      display: flex;
    }
    .arch-card {
      width: min(1140px, 96vw);
      max-height: 92vh;
      display: flex;
      flex-direction: column;
      background: var(--bg-glass-strong);
      backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: var(--shadow-modal), var(--glass-specular);
      color: var(--text-primary);
      overflow: hidden;
    }
    .arch-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 13px 16px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }
    .arch-title-wrap {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .arch-title-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .arch-title {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--text-primary);
    }
    .arch-subtitle {
      font-size: 12px;
      color: var(--text-muted);
    }
    .arch-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      border: 1px solid var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-text);
      white-space: nowrap;
    }
    .arch-badge.ok {
      border-color: color-mix(in srgb, var(--emerald) 55%, transparent);
      background: color-mix(in srgb, var(--emerald) 14%, transparent);
      color: var(--emerald);
    }
    .arch-tabs {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 8px 16px;
      border-bottom: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 74%, transparent);
      flex-shrink: 0;
      overflow-x: auto;
    }
    .arch-tab {
      height: 30px;
      padding: 0 12px;
      border-radius: 8px;
      font-size: 12.5px;
      font-weight: 500;
      color: var(--text-secondary);
      border: 1px solid transparent;
      white-space: nowrap;
    }
    .arch-tab:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .arch-tab.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
      font-weight: 600;
    }
    .arch-body {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 14px 16px 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .arch-section {
      background: color-mix(in srgb, var(--bg-surface) 66%, transparent);
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    [data-theme='light'] .arch-section {
      background: color-mix(in srgb, var(--bg-canvas) 55%, #ffffff);
    }
    .arch-section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .arch-section-title {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--text-primary);
      margin: 0;
    }
    .arch-preset-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 860px) {
      .arch-preset-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .arch-preset-card {
      text-align: left;
      padding: 9px 10px;
      border-radius: 9px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      display: flex;
      flex-direction: column;
      gap: 4px;
      transition: border-color 140ms ease, background-color 140ms ease;
    }
    .arch-preset-card:hover {
      border-color: var(--border-strong);
      background: var(--bg-hover);
    }
    .arch-preset-card.active {
      border-color: var(--accent-border);
      background: var(--accent-soft);
    }
    .arch-preset-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .arch-preset-name {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--text-primary);
      line-height: 1.25;
    }
    .arch-preset-cat {
      font-size: 10.5px;
      font-weight: 600;
      color: var(--accent-text);
      padding: 1px 6px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--gold) 15%, transparent);
      white-space: nowrap;
    }
    .arch-preset-desc {
      font-size: 11.5px;
      color: var(--text-secondary);
      line-height: 1.35;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .arch-form-row {
      display: grid;
      grid-template-columns: 1.4fr 1fr 1fr 0.9fr 0.8fr auto;
      gap: 8px;
      align-items: end;
    }
    @media (max-width: 820px) {
      .arch-form-row {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .arch-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .arch-field label {
      font-size: 11px;
      font-weight: 600;
      color: var(--text-muted);
    }
    .arch-input,
    .arch-select,
    .arch-textarea {
      width: 100%;
      background: var(--bg-surface-solid);
      border: 1px solid var(--border-strong);
      border-radius: 7px;
      color: var(--text-primary);
      font-size: 12.5px;
      padding: 6px 9px;
      outline: none;
    }
    .arch-input:focus,
    .arch-select:focus,
    .arch-textarea:focus {
      border-color: var(--focus-ring);
      box-shadow: 0 0 0 2px var(--focus-ring-soft);
    }
    .arch-textarea {
      font-family: var(--font-mono);
      font-size: 12px;
      line-height: 1.5;
      min-height: 106px;
      resize: vertical;
      user-select: text;
    }
    .arch-btn {
      height: 31px;
      padding: 0 12px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 600;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2);
      color: var(--text-primary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      white-space: nowrap;
    }
    .arch-btn:hover {
      background: var(--bg-active);
    }
    .arch-btn.primary {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .arch-btn.primary:hover {
      background: color-mix(in srgb, var(--gold) 24%, transparent);
    }
    .arch-btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .arch-actions-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .arch-actions-group {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .arch-notice {
      font-size: 12px;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      color: var(--text-secondary);
      line-height: 1.4;
    }
    .arch-notice.error {
      border-color: rgba(244, 63, 94, 0.5);
      background: rgba(244, 63, 94, 0.12);
      color: #fda4af;
    }
    [data-theme='light'] .arch-notice.error {
      color: #9f1239;
    }
    .arch-table-wrap {
      overflow: auto;
      max-height: 270px;
      border: 1px solid var(--border-hairline);
      border-radius: 8px;
      background: var(--bg-surface-solid);
    }
    .arch-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      user-select: text;
    }
    .arch-table th {
      position: sticky;
      top: 0;
      z-index: 2;
      background: var(--bg-surface-2);
      color: var(--text-secondary);
      font-weight: 600;
      text-align: left;
      padding: 6px 9px;
      border-bottom: 1px solid var(--border-strong);
      white-space: nowrap;
    }
    .arch-table td {
      padding: 5px 9px;
      border-bottom: 1px solid var(--border-hairline);
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .arch-table tr:hover td {
      background: var(--bg-hover);
    }
    .arch-kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 720px) {
      .arch-kpi-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .arch-kpi {
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      border-radius: 8px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .arch-kpi-label {
      font-size: 11px;
      color: var(--text-muted);
    }
    .arch-kpi-val {
      font-size: 16px;
      font-weight: 600;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
    }
    .arch-canvas-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }
    @media (max-width: 820px) {
      .arch-canvas-grid {
        grid-template-columns: 1fr;
      }
    }
    .arch-canvas-box {
      border: 1px solid var(--border-hairline);
      border-radius: 9px;
      background: var(--canvas-bg);
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .arch-canvas-title {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text-secondary);
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .arch-canvas {
      width: 100%;
      height: 210px;
      display: block;
      border-radius: 6px;
    }
    .arch-code-box {
      margin: 0;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-solid);
      color: var(--text-secondary);
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.45;
      overflow-x: auto;
      max-height: 180px;
      user-select: text;
    }
    .arch-check-label {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--text-secondary);
      cursor: pointer;
    }
    .arch-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 16px;
      border-top: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 76%, transparent);
      font-size: 11.5px;
      color: var(--text-muted);
      flex-shrink: 0;
    }
  
    @media (prefers-reduced-motion: reduce) {
      .arch-preset-card {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

/**
 * Live IVOA TAP / ADQL Observational Archive Collector & Galaxy-QSO Cross-Match Studio
 * (Wave 47A — SIMBAD, VizieR, MAST, Gaia DR3, NED).
 */
export class ArchiveCollectorModal {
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
  readonly el: HTMLElement;
  private readonly opts: ArchiveCollectorModalOptions;
  private openState = false;
  private activeTab: ArchiveCollectorTabId = 'cone';

  private providers: TapProviderSpec[] = [];
  private presets: TapPresetSpec[] = [];
  private cachedDatasets: CachedTapDatasetSummary[] = [];
  private cacheDir = '';
  private ingestedCount = 0;

  private selectedProviderId = 'vizier';
  private selectedPresetId: string | null = 'cos_halos_pairs';
  private raDeg = 142.154;
  private decDeg = 40.021;
  private radiusArcmin = 18.0;
  private maxRows = 100;
  private preferOffline = false;
  private adqlText = '';

  private maxRhoKpc = 300;
  private maxDvKms = 500;
  private allowAssociated = false;
  private ingestIon = 'OVI';
  private ingestName = 'COS-Halos TAP Pairs';

  private activeTable: TapTableResult | null = null;
  private crossmatchResult: GalaxyQsoCrossmatchResult | null = null;
  private lastIngest: ArchiveIngestResponse | null = null;
  private obsTargets: ObsArchiveTarget[] = [];
  private obsAllowlistedHosts: string[] = [];
  private obsSurveyFilter = 'ALL';
  private obsSearchQuery = '';
  private obsCustomUrl = '';
  private obsCustomZAbs = 0.0;
  private obsCustomRestWave = 1215.6701;
  private obsPreferOffline = false;
  private obsFetchedSpectrum: ObsArchiveSpectrumPayload | null = null;
  private busy = false;
  private busyGeneration = 0;
  private busyOps = new Set<AbortController>();
  private errorMsg: string | null = null;
  private opAborts = new Map<string, AbortController>();
  private opGenerations = new Map<string, number>();
  private focusTrap!: ModalFocusTrap;

  private bodyEl!: HTMLElement;
  private statusEl!: HTMLElement;

  constructor(opts: ArchiveCollectorModalOptions = {}) {
    this.opts = opts;
    ensureArchiveCollectorStyles();

    this.el = document.createElement('div');
    this.el.id = 'archive-collector-modal';
    this.el.className = 'arch-backdrop';
    this.el.setAttribute('data-archive-collector-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.renderShell();
    const card = this.el.querySelector<HTMLElement>('.arch-card');
    this.focusTrap = new ModalFocusTrap(card ?? this.el);
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="arch-card" role="dialog" aria-modal="true" aria-labelledby="cgs-arch-title" tabindex="-1">
        <div class="arch-header">
          <div class="arch-title-wrap">
            <div class="arch-title-row">
              <h2 id="cgs-arch-title" class="arch-title">IVOA TAP Observational Archive Collector &amp; Galaxy–QSO Studio</h2>
              <span
                class="arch-badge ok"
                data-tip-title="C5 Archive Security Policy"
                data-tip="Strict HTTPS allowlist (SIMBAD, VizieR, MAST, Gaia DR3, NED) with read-only ADQL SELECT sanitizer and SHA-256 disk cache."
              >${iconSvg('shield-check', 12)} C5 HTTPS Allowlist</span>
            </div>
            <div class="arch-subtitle">
              SIMBAD | VizieR | MAST (HST/COS &amp; JWST) | Gaia DR3 | NED | Planck18 <span class="cgs-math"><i>&rho;</i> = <i>D</i><sub>A</sub>(<i>z</i>)<i>&theta;</i></span>
            </div>
          </div>
          <button
            type="button"
            class="icon-btn"
            data-action="close"
            aria-label="Close Archive Collector"
            data-tip-title="Close"
            data-tip="Dismiss the IVOA TAP Archive Collector."
            data-tip-shortcut="Esc"
          >${iconSvg('close', 14)}</button>
        </div>

        <div class="arch-tabs" role="tablist" aria-label="Archive Collector sections">
          <button
            type="button"
            class="arch-tab active"
            role="tab"
            data-arch-tab="cone"
            aria-selected="true"
            data-tip-title="Cone Search & Presets"
            data-tip="Query SIMBAD, VizieR, MAST, Gaia DR3, or NED around ICRS (RA, Dec, radius) or launch 6 curated CGM/JWST presets."
          >1. Cone Search &amp; Presets</button>
          <button
            type="button"
            class="arch-tab"
            role="tab"
            data-arch-tab="adql"
            aria-selected="false"
            data-tip-title="ADQL Query Studio"
            data-tip="Write and execute read-only IVOA ADQL SELECT queries with automatic SQL injection protection."
          >2. ADQL Query Studio</button>
          <button
            type="button"
            class="arch-tab"
            role="tab"
            data-arch-tab="crossmatch"
            aria-selected="false"
            data-tip-title="Galaxy–QSO Pair Cross-Match"
            data-tip="Compute Planck18 impact parameters ρ [kpc], ρ/R₂₀₀, and absorber velocity offsets Δv [km s⁻¹]."
          >3. Galaxy–QSO Pair Cross-Match</button>
          <button
            type="button"
            class="arch-tab"
            role="tab"
            data-arch-tab="cache"
            aria-selected="false"
            data-tip-title="Cached Datasets & Ingest"
            data-tip="Inspect SHA-256 disk-cached TAP tables, ingest into CGS Scaling Explorer, export VOTable/CSV, and copy ADS BibTeX."
          >4. Cached Datasets &amp; Ingest</button>
          <button
            type="button"
            class="arch-tab"
            role="tab"
            data-arch-tab="spectra"
            aria-selected="false"
            data-tip-title="Fetch Observed Spectrum"
            data-tip="Fetch public quasar/galaxy absorption spectra from MAST (HST/COS), KOA (Keck HIRES), ESO (VLT UVES), and SDSS DR17 directly into the 1D Spectra workspace."
          >5. Fetch Observed Spectrum</button>
        </div>

        <div class="arch-body" data-slot="body"></div>

        <div class="arch-footer">
          <span data-slot="status">Ready to query curated IVOA TAP archives.</span>
          <span>Planck18 Flat &Lambda;CDM | Read-Only ADQL | SHA-256 Disk Cache</span>
        </div>
      </div>
    `;

    this.bodyEl = this.el.querySelector<HTMLElement>('[data-slot="body"]')!;
    this.statusEl = this.el.querySelector<HTMLElement>('[data-slot="status"]')!;

    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector<HTMLButtonElement>('[data-action="close"]')?.addEventListener('click', () => {
      this.close();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-arch-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.archTab as ArchiveCollectorTabId;
        if (tab && tab !== this.activeTab) {
          uisfx.play('select');
          this.setTab(tab);
        }
      });
    });
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(tab?: ArchiveCollectorTabId): void {
    if (!this.el.isConnected && typeof document !== 'undefined' && document.body) {
      document.body.appendChild(this.el);
    }
    if (tab) {
      this.activeTab = tab;
    }
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.focusTrap.activate({ focusFirst: false });
    uisfx.play('popover-open');
    this.syncTabs();
    this.renderBody();
    requestAnimationFrame(() => {
      this.el.querySelector<HTMLElement>('.arch-card')?.focus({ preventScroll: true });
    });
    void this.bootstrapData();
      this._bindRovingTablists();
  }

  close(opts: { silent?: boolean } = {}): void {
    this._unbindRovingTablists();
    if (!this.openState) return;
    this.openState = false;
    this.abortAllOps();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.focusTrap.deactivate({ restoreFocus: !opts.silent });
    if (!opts.silent) {
      uisfx.play('popover-close');
    }
    this.opts.onClose?.();
  }

  destroy(): void {
    this._unbindRovingTablists();
    this.abortAllOps();
    this.focusTrap.destroy();
    this.el.remove();
  }

  private beginOp(
    key: 'obsCatalog' | 'obsSpectrum' | 'providers' | 'coneSearch' | 'adql' | 'crossmatch' | 'ingest',
    opts?: { setsBusy?: boolean; supersede?: Array<'coneSearch' | 'adql'> },
  ): { controller: AbortController; gen: number; busyGen: number } {
    const prevKeyCtrl = this.opAborts.get(key);
    if (prevKeyCtrl) {
      prevKeyCtrl.abort();
      this.busyOps.delete(prevKeyCtrl);
    }
    if (opts?.supersede) {
      for (const other of opts.supersede) {
        const prevOtherCtrl = this.opAborts.get(other);
        if (prevOtherCtrl) {
          prevOtherCtrl.abort();
          this.busyOps.delete(prevOtherCtrl);
        }
        this.opAborts.delete(other);
        this.opGenerations.set(other, (this.opGenerations.get(other) ?? 0) + 1);
      }
    }
    const controller = new AbortController();
    this.opAborts.set(key, controller);
    const gen = (this.opGenerations.get(key) ?? 0) + 1;
    this.opGenerations.set(key, gen);
    let busyGen = this.busyGeneration;
    if (opts?.setsBusy) {
      busyGen = ++this.busyGeneration;
      this.busyOps.add(controller);
      this.busy = true;
    }
    return { controller, gen, busyGen };
  }

  private isOpCurrent(key: string, gen: number, controller: AbortController): boolean {
    return this.opGenerations.get(key) === gen && !controller.signal.aborted;
  }

  private finishOp(
    key: string,
    controller: AbortController,
    gen?: number,
    busyGen?: number,
  ): boolean {
    if (this.opAborts.get(key) === controller) {
      this.opAborts.delete(key);
    }
    const wasBusyOp = this.busyOps.delete(controller);
    if (wasBusyOp || (busyGen !== undefined && busyGen === this.busyGeneration)) {
      this.busy = this.busyOps.size > 0;
    }
    if (gen !== undefined) {
      return this.isOpCurrent(key, gen, controller);
    }
    return busyGen !== undefined && busyGen === this.busyGeneration;
  }

  private isAbortErr(err: unknown, controller: AbortController): boolean {
    return controller.signal.aborted || (err instanceof Error && err.name === 'AbortError');
  }

  private abortAllOps(): void {
    for (const ctrl of this.opAborts.values()) {
      ctrl.abort();
    }
    this.opAborts.clear();
    this.busyOps.clear();
    for (const key of Array.from(this.opGenerations.keys())) {
      this.opGenerations.set(key, (this.opGenerations.get(key) ?? 0) + 1);
    }
    this.busyGeneration += 1;
    this.busy = false;
  }

  private setTab(tab: ArchiveCollectorTabId): void {
    this.activeTab = tab;
    this.syncTabs();
    this.renderBody();
    if (tab === 'crossmatch') {
      if (!this.crossmatchResult) {
        void this.runCrossmatch();
      } else {
        requestAnimationFrame(() => this.drawCrossmatchCanvases());
      }
    } else if (tab === 'cache') {
      void this.refreshProviders();
    } else if (tab === 'spectra') {
      if (this.obsTargets.length === 0) {
        void this.refreshObsCatalog();
      }
    }
  }

  private syncTabs(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-arch-tab]').forEach((btn) => {
      const isActive = btn.dataset.archTab === this.activeTab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });
  }

  private async bootstrapData(): Promise<void> {
    if (this.activeTab === 'spectra' && this.obsTargets.length === 0) {
      await this.refreshObsCatalog();
      if (!this.openState) return;
    }
    if (this.providers.length === 0) {
      await this.refreshProviders();
      if (!this.openState) return;
    }
    if (!this.activeTable && this.activeTab !== 'spectra' && this.openState) {
      // Auto-load initial COS-Halos sample via offline mirror for immediate zero-wait inspection
      await this.runConeSearch({ forceOfflineOnInitial: true });
    }
  }

  private async refreshObsCatalog(): Promise<void> {
    const { controller, gen } = this.beginOp('obsCatalog');
    try {
      const resp = await fetch(`${API_BASE}/api/obs-archive/catalog`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!this.isOpCurrent('obsCatalog', gen, controller)) return;
      const data = await readJsonResponse<ObsArchiveCatalogResponse>(resp);
      if (!this.isOpCurrent('obsCatalog', gen, controller)) return;
      this.obsTargets = data.targets ?? [];
      this.obsAllowlistedHosts = data.allowlisted_hosts ?? [];
      this.renderBody();
    } catch (err) {
      if (this.isAbortErr(err, controller) || !this.isOpCurrent('obsCatalog', gen, controller)) return;
      this.errorMsg = err instanceof Error ? err.message : 'Unable to reach /api/obs-archive/catalog';
      this.renderBody();
    } finally {
      this.finishOp('obsCatalog', controller);
    }
  }

  private async fetchObsSpectrum(opts: { targetId?: string; url?: string }): Promise<void> {
    const { controller, gen, busyGen } = this.beginOp('obsSpectrum', { setsBusy: true });
    this.errorMsg = null;
    this.statusEl.textContent = 'Fetching observed 1D spectrum...';
    this.renderBody();
    try {
      const body: Record<string, unknown> = {
        prefer_offline: this.obsPreferOffline,
      };
      if (opts.targetId) {
        body.target_id = opts.targetId;
      } else if (opts.url) {
        body.url = opts.url.trim();
        body.z_abs = this.obsCustomZAbs;
        body.rest_wavelength_a = this.obsCustomRestWave;
      }
      const resp = await fetch(`${API_BASE}/api/obs-archive/fetch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(body),
      });
      const data = await readJsonResponse<ObsArchiveSpectrumPayload>(resp);
      if (!this.isOpCurrent('obsSpectrum', gen, controller)) return;
      this.obsFetchedSpectrum = data;
      this.statusEl.textContent = `Loaded ${data.name} (${data.spectrum.n_pixels} px, ${data.source_mode}, ${data.elapsed_ms.toFixed(1)} ms)`;
      this.opts.onLoadObservedSpectrum?.(data);
    } catch (err) {
      if (this.isAbortErr(err, controller) || !this.isOpCurrent('obsSpectrum', gen, controller)) return;
      this.errorMsg = err instanceof Error ? err.message : 'Observed spectrum fetch failed';
      this.statusEl.textContent = 'Spectrum fetch error';
    } finally {
      if (this.finishOp('obsSpectrum', controller, gen, busyGen)) {
        this.renderBody();
      }
    }
  }

  private async refreshProviders(): Promise<void> {
    const { controller, gen } = this.beginOp('providers');
    try {
      const resp = await fetch(`${API_BASE}/api/archive/providers`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!this.isOpCurrent('providers', gen, controller)) return;
      const data = await readJsonResponse<ArchiveProvidersResponse>(resp);
      if (!this.isOpCurrent('providers', gen, controller)) return;
      this.providers = data.providers ?? [];
      this.presets = data.presets ?? [];
      this.cachedDatasets = data.cached_datasets ?? [];
      this.cacheDir = data.cache_dir ?? '';
      this.ingestedCount = data.ingested_survey_count ?? 0;
      if (!this.adqlText && this.presets.length > 0) {
        this.adqlText = this.presets[0].adql;
      }
      this.renderBody();
    } catch (err) {
      if (this.isAbortErr(err, controller) || !this.isOpCurrent('providers', gen, controller)) return;
      this.errorMsg = err instanceof Error ? err.message : 'Unable to reach /api/archive/providers';
      this.renderBody();
    } finally {
      this.finishOp('providers', controller);
    }
  }

  private applyPreset(preset: TapPresetSpec): void {
    this.selectedPresetId = preset.id;
    this.selectedProviderId = preset.provider_id;
    this.raDeg = preset.ra_deg;
    this.decDeg = preset.dec_deg;
    this.radiusArcmin = preset.radius_arcmin;
    this.maxRows = preset.max_rows;
    this.adqlText = preset.adql;
    this.ingestName = preset.name;
    this.lastIngest = null;
    this.errorMsg = null;
    this.renderBody();
    void this.runConeSearch();
  }

  private async runConeSearch(opts?: { forceOfflineOnInitial?: boolean }): Promise<void> {
    const { controller, gen, busyGen } = this.beginOp('coneSearch', {
      setsBusy: true,
      supersede: ['adql'],
    });
    this.errorMsg = null;
    this.statusEl.textContent = 'Querying IVOA TAP archive...';
    this.renderBody();
    try {
      const resp = await fetch(`${API_BASE}/api/archive/cone-search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          provider_id: this.selectedProviderId,
          preset_id: this.selectedPresetId,
          ra_deg: this.raDeg,
          dec_deg: this.decDeg,
          radius_arcmin: this.radiusArcmin,
          max_rows: this.maxRows,
          prefer_offline: this.preferOffline || Boolean(opts?.forceOfflineOnInitial),
        }),
      });
      const data = await readJsonResponse<TapTableResult>(resp);
      if (!this.isOpCurrent('coneSearch', gen, controller)) return;
      this.activeTable = data;
      this.adqlText = data.adql;
      this.ingestName = data.title;
      this.crossmatchResult = null;
      this.lastIngest = null;
      this.statusEl.textContent = `Loaded ${data.row_count} rows from ${data.provider_name} (${data.source_mode}, ${data.elapsed_ms.toFixed(1)} ms)`;
      await this.refreshProviders();
    } catch (err) {
      if (this.isAbortErr(err, controller) || !this.isOpCurrent('coneSearch', gen, controller)) return;
      this.errorMsg = err instanceof Error ? err.message : 'Cone search failed';
      this.statusEl.textContent = 'Cone search error';
    } finally {
      if (this.finishOp('coneSearch', controller, gen, busyGen)) {
        this.renderBody();
      }
    }
  }

  private async runAdqlQuery(): Promise<void> {
    const { controller, gen, busyGen } = this.beginOp('adql', {
      setsBusy: true,
      supersede: ['coneSearch'],
    });
    this.errorMsg = null;
    this.statusEl.textContent = 'Validating and executing ADQL query...';
    this.renderBody();
    try {
      const resp = await fetch(`${API_BASE}/api/archive/adql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          provider_id: this.selectedProviderId,
          preset_id: this.selectedPresetId,
          adql: this.adqlText,
          max_rows: this.maxRows,
          prefer_offline: this.preferOffline,
        }),
      });
      const data = await readJsonResponse<TapTableResult>(resp);
      if (!this.isOpCurrent('adql', gen, controller)) return;
      this.activeTable = data;
      this.crossmatchResult = null;
      this.lastIngest = null;
      this.statusEl.textContent = `ADQL returned ${data.row_count} rows (${data.source_mode}, ${data.elapsed_ms.toFixed(1)} ms)`;
      await this.refreshProviders();
    } catch (err) {
      if (this.isAbortErr(err, controller) || !this.isOpCurrent('adql', gen, controller)) return;
      this.errorMsg = err instanceof Error ? err.message : 'ADQL query blocked or failed';
      this.statusEl.textContent = 'ADQL validation / execution error';
    } finally {
      if (this.finishOp('adql', controller, gen, busyGen)) {
        this.renderBody();
      }
    }
  }

  private async runCrossmatch(): Promise<void> {
    const { controller, gen, busyGen } = this.beginOp('crossmatch', { setsBusy: true });
    this.errorMsg = null;
    this.statusEl.textContent = 'Cross-matching Galaxy–QSO pairs under Planck18 cosmology...';
    this.renderBody();
    try {
      const body: Record<string, unknown> = {
        max_rho_kpc: this.maxRhoKpc,
        max_dv_kms: this.maxDvKms,
        allow_associated: this.allowAssociated,
      };
      if (this.activeTable && this.activeTable.rows.length > 0) {
        body.rows = this.activeTable.rows;
      } else {
        body.preset_id = this.selectedPresetId ?? 'cos_halos_pairs';
      }
      const resp = await fetch(`${API_BASE}/api/archive/crossmatch-pairs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(body),
      });
      const data = await readJsonResponse<GalaxyQsoCrossmatchResult>(resp);
      if (!this.isOpCurrent('crossmatch', gen, controller)) return;
      this.crossmatchResult = data;
      this.lastIngest = null;
      const truncSuffix = data.truncated
        ? ` (showing ${data.pair_count} of ${data.total_matched_pairs ?? data.pair_count} matched)`
        : '';
      this.statusEl.textContent = `Matched ${data.pair_count} Galaxy–QSO pairs (${data.inner_cgm_count} within R₂₀₀)${truncSuffix}`;
    } catch (err) {
      if (this.isAbortErr(err, controller) || !this.isOpCurrent('crossmatch', gen, controller)) return;
      this.errorMsg = err instanceof Error ? err.message : 'Cross-match failed';
      this.statusEl.textContent = 'Cross-match requires both galaxies and background QSOs';
    } finally {
      if (this.finishOp('crossmatch', controller, gen, busyGen)) {
        this.renderBody();
        requestAnimationFrame(() => this.drawCrossmatchCanvases());
      }
    }
  }

  private async ingestActiveDataset(usePairs = false): Promise<ArchiveIngestResponse | null> {
    const { controller, gen, busyGen } = this.beginOp('ingest', { setsBusy: true });
    this.errorMsg = null;
    this.statusEl.textContent = 'Ingesting dataset into HaloSight...';
    this.renderBody();
    try {
      const payload: Record<string, unknown> = {
        name: this.ingestName.trim() || this.activeTable?.title || 'TAP Archive Dataset',
        provider_id: this.activeTable?.provider_id ?? this.selectedProviderId,
        citation: this.activeTable?.citation,
        bibcode: this.activeTable?.bibcode,
        bibtex: this.activeTable?.bibtex,
        ion: this.ingestIon,
      };
      if (usePairs && this.crossmatchResult && this.crossmatchResult.pairs.length > 0) {
        payload.pairs = this.crossmatchResult.pairs;
      } else if (this.activeTable) {
        payload.table = this.activeTable;
      } else {
        throw new Error('Run a cone search, ADQL query, or cross-match first.');
      }

      const resp = await fetch(`${API_BASE}/api/archive/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(payload),
      });
      const data = await readJsonResponse<ArchiveIngestResponse>(resp);
      if (!this.isOpCurrent('ingest', gen, controller)) return null;
      this.lastIngest = data;
      this.ingestedCount = data.total_custom_surveys;
      this.statusEl.textContent = `Ingested "${data.survey_name}" (${data.points_ingested} points) into CGS Observational Surveys`;
      this.opts.onNotify?.(
        `Ingested ${data.survey_name}`,
        `${data.points_ingested} measurements ready in Scaling Explorer & Observational Overlays`,
      );
      this.opts.onIngested?.(data.survey_id, data.survey_name, data.points_ingested);
      return data;
    } catch (err) {
      if (this.isAbortErr(err, controller) || !this.isOpCurrent('ingest', gen, controller)) return null;
      this.errorMsg = err instanceof Error ? err.message : 'Ingest failed';
      this.statusEl.textContent = 'Ingest failed';
      return null;
    } finally {
      if (this.finishOp('ingest', controller, gen, busyGen)) {
        this.renderBody();
      }
    }
  }

  private async exportVotable(): Promise<void> {
    let xml = this.lastIngest?.votable_xml;
    if (!xml) {
      const res = await this.ingestActiveDataset(Boolean(this.crossmatchResult));
      xml = res?.votable_xml;
    }
    if (!xml) return;
    const slug = (this.ingestName || 'tap-archive').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    triggerDownload(new Blob([xml], { type: 'application/x-votable+xml' }), `${slug}.votable.xml`);
    this.opts.onNotify?.('Exported IVOA VOTable XML', `${slug}.votable.xml`);
  }

  private exportCsv(): void {
    const csv = this.lastIngest?.csv || (this.activeTable ? tableToCsv(this.activeTable) : '');
    if (!csv) return;
    const slug = (this.ingestName || 'tap-archive').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${slug}.csv`);
    this.opts.onNotify?.('Exported CSV table', `${slug}.csv`);
  }

  private async copyBibtex(): Promise<void> {
    const bib =
      this.lastIngest?.bibtex ||
      this.activeTable?.bibtex ||
      this.providers.find((p) => p.id === this.selectedProviderId)?.bibtex ||
      '';
    if (!bib) return;
    await copyTextToClipboard(bib);
    this.opts.onNotify?.('Copied ADS BibTeX', 'Ready to paste into your ApJ / MNRAS .bib file');
  }

  private renderResultTable(table: TapTableResult | null): string {
    if (!table) {
      return `<div class="arch-notice">Run a cone search or click any preset above to query observational rows.</div>`;
    }
    const cols = table.columns.slice(0, 10);
    const modeLabel =
      table.source_mode === 'live_tap'
        ? 'Live TAP'
        : table.source_mode === 'disk_cache'
          ? 'SHA-256 Disk Cache'
          : 'Curated Offline Mirror';

    return `
      <div class="arch-section">
        <div class="arch-section-head">
          <div class="arch-actions-group">
            <h3 class="arch-section-title">${escapeHtml(table.title)}</h3>
            <span class="arch-badge ${table.source_mode === 'live_tap' ? 'ok' : ''}">${escapeHtml(modeLabel)}</span>
            <span class="arch-badge">${table.row_count} rows</span>
            <span class="arch-badge">${table.elapsed_ms.toFixed(1)} ms</span>
          </div>
          <div class="arch-actions-group">
            <button type="button" class="arch-btn primary" data-action="go-crossmatch">Cross-Match Pairs →</button>
            <button type="button" class="arch-btn" data-action="send-catalog">Send to Catalog</button>
            <button type="button" class="arch-btn" data-action="export-csv">CSV</button>
            <button type="button" class="arch-btn" data-action="export-votable">VOTable</button>
            <button type="button" class="arch-btn" data-action="copy-bibtex">BibTeX</button>
          </div>
        </div>
        ${table.notice ? `<div class="arch-notice">${escapeHtml(table.notice)}</div>` : ''}
        <div class="arch-table-wrap">
          <table class="arch-table">
            <thead>
              <tr>
                ${cols
                  .map(
                    (c) =>
                      `<th>${escapeHtml(c.name)}${c.unit ? ` <span style="opacity:0.7;">[${escapeHtml(c.unit)}]</span>` : ''}</th>`,
                  )
                  .join('')}
              </tr>
            </thead>
            <tbody>
              ${table.rows
                .slice(0, 80)
                .map(
                  (row) => `
                <tr>
                  ${cols.map((c) => `<td>${escapeHtml(fmtCell(row[c.name]))}</td>`).join('')}
                </tr>
              `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
        <div style="font-size:11.5px;color:var(--text-muted);">
          Citation: ${escapeHtml(table.citation)} | Cache key: <code>${escapeHtml(table.cache_key.slice(0, 12))}</code>
        </div>
      </div>
    `;
  }

  private renderBody(): void {
    const errHtml = this.errorMsg
      ? `<div class="arch-notice error" role="alert">${escapeHtml(this.errorMsg)}</div>`
      : '';

    if (this.activeTab === 'cone') {
      const providerOptions = this.providers
        .map(
          (p) =>
            `<option value="${escapeHtml(p.id)}" ${p.id === this.selectedProviderId ? 'selected' : ''}>${escapeHtml(p.short_name)} (${escapeHtml(p.host)})</option>`,
        )
        .join('');

      const presetCards = this.presets
        .map(
          (p) => `
          <button
            type="button"
            class="arch-preset-card ${this.selectedPresetId === p.id ? 'active' : ''}"
            data-preset-id="${escapeHtml(p.id)}"
            data-tip-title="${escapeHtml(p.name)}"
            data-tip="${escapeHtml(p.description)}"
          >
            <div class="arch-preset-top">
              <span class="arch-preset-name">${escapeHtml(p.name)}</span>
              <span class="arch-preset-cat">${escapeHtml(p.category)}</span>
            </div>
            <div class="arch-preset-desc">${escapeHtml(p.description)}</div>
          </button>
        `,
        )
        .join('');

      this.bodyEl.innerHTML = `
        ${errHtml}
        <div class="arch-section">
          <div class="arch-section-head">
            <h3 class="arch-section-title">Curated Observational TAP Presets (6 Real-Catalog Targets)</h3>
            <label class="arch-check-label" data-tip-title="Offline Mirror Mode" data-tip="Use built-in curated observational mirrors immediately (ideal for air-gapped HPC compute nodes).">
              <input type="checkbox" data-bind="prefer-offline" ${this.preferOffline ? 'checked' : ''} />
              <span>Prefer Offline Mirror</span>
            </label>
          </div>
          <div class="arch-preset-grid">${presetCards}</div>
        </div>

        <div class="arch-section">
          <div class="arch-section-head">
            <h3 class="arch-section-title">ICRS Cone Search Parameters</h3>
            <span style="font-size:11.5px;color:var(--text-muted);">
              ${formatMathHtml('CONTAINS(POINT(ICRS, ra, dec), CIRCLE(ICRS, ra_0, dec_0, r)) = 1')}
            </span>
          </div>
          <div class="arch-form-row">
            <div class="arch-field">
              <label for="arch-provider">IVOA TAP Provider</label>
              <select id="arch-provider" class="arch-select" data-bind="provider">${providerOptions}</select>
            </div>
            <div class="arch-field">
              <label for="arch-ra">RA [deg]</label>
              <input id="arch-ra" class="arch-input" type="number" step="0.001" min="0" max="360" value="${this.raDeg}" data-bind="ra" />
            </div>
            <div class="arch-field">
              <label for="arch-dec">Dec [deg]</label>
              <input id="arch-dec" class="arch-input" type="number" step="0.001" min="-90" max="90" value="${this.decDeg}" data-bind="dec" />
            </div>
            <div class="arch-field">
              <label for="arch-rad">Radius [arcmin]</label>
              <input id="arch-rad" class="arch-input" type="number" step="0.5" min="0.1" max="120" value="${this.radiusArcmin}" data-bind="radius" />
            </div>
            <div class="arch-field">
              <label for="arch-rows">Max Rows</label>
              <input id="arch-rows" class="arch-input" type="number" step="10" min="1" max="2000" value="${this.maxRows}" data-bind="max-rows" />
            </div>
            <button type="button" class="arch-btn primary" data-action="run-cone" ${this.busy ? 'disabled' : ''}>
              ${this.busy ? 'Querying...' : 'Run Cone Search'}
            </button>
          </div>
        </div>

        ${this.renderResultTable(this.activeTable)}
      `;
    } else if (this.activeTab === 'adql') {
      const providerOptions = this.providers
        .map(
          (p) =>
            `<option value="${escapeHtml(p.id)}" ${p.id === this.selectedProviderId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`,
        )
        .join('');
      const quickPresets = this.presets
        .map(
          (p) =>
            `<button type="button" class="arch-btn" data-load-adql="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button>`,
        )
        .join('');

      this.bodyEl.innerHTML = `
        ${errHtml}
        <div class="arch-section">
          <div class="arch-section-head">
            <h3 class="arch-section-title">Read-Only IVOA ADQL SELECT Editor</h3>
            <span class="arch-badge ok">Mutating SQL &amp; Multi-Statement Blocked</span>
          </div>
          <div class="arch-actions-bar">
            <div class="arch-field" style="min-width:260px;flex:1;">
              <label for="arch-adql-provider">Target TAP Service</label>
              <select id="arch-adql-provider" class="arch-select" data-bind="provider">${providerOptions}</select>
            </div>
            <label class="arch-check-label">
              <input type="checkbox" data-bind="prefer-offline" ${this.preferOffline ? 'checked' : ''} />
              <span>Offline Mirror</span>
            </label>
            <button type="button" class="arch-btn primary" data-action="run-adql" ${this.busy ? 'disabled' : ''}>
              ${this.busy ? 'Executing...' : 'Execute ADQL'}
            </button>
          </div>
          <textarea class="arch-textarea" data-bind="adql" spellcheck="false" aria-label="ADQL query editor">${escapeHtml(this.adqlText)}</textarea>
          <div class="arch-actions-group">${quickPresets}</div>
        </div>
        ${this.renderResultTable(this.activeTable)}
      `;
    } else if (this.activeTab === 'crossmatch') {
      const xm = this.crossmatchResult;
      const pairsHtml =
        xm && xm.pairs.length > 0
          ? `
          ${
            xm.truncated
              ? `<div class="arch-notice">Cross-match output truncated: showing ${xm.pair_count.toLocaleString()} of ${(xm.total_matched_pairs ?? xm.pair_count).toLocaleString()} matched Galaxy–QSO pairs. Tighten Max &rho; or Max |&Delta;v| to inspect all pairs.</div>`
              : ''
          }
          <div class="arch-kpi-grid">
            <div class="arch-kpi">
              <span class="arch-kpi-label">Matched Galaxy–QSO Pairs</span>
              <span class="arch-kpi-val">${xm.pair_count}</span>
            </div>
            <div class="arch-kpi">
              <span class="arch-kpi-label">Inner CGM (<span class="cgs-math"><i>&rho;</i> &le; <i>R</i><sub>200</sub></span>)</span>
              <span class="arch-kpi-val">${xm.inner_cgm_count}</span>
            </div>
            <div class="arch-kpi">
              <span class="arch-kpi-label">Median <span class="cgs-math"><i>&rho;</i></span> [kpc]</span>
              <span class="arch-kpi-val">${xm.median_rho_kpc !== null ? xm.median_rho_kpc.toFixed(1) : '—'}</span>
            </div>
            <div class="arch-kpi">
              <span class="arch-kpi-label">Median <span class="cgs-math">|&Delta;<i>v</i>|</span> [km/s]</span>
              <span class="arch-kpi-val">${xm.median_abs_dv_kms !== null ? xm.median_abs_dv_kms.toFixed(1) : '—'}</span>
            </div>
          </div>

          <div class="arch-canvas-grid">
            <div class="arch-canvas-box">
              <div class="arch-canvas-title">
                <span><span class="cgs-math"><i>&rho;</i> / <i>R</i><sub>200</sub></span> vs <span class="cgs-math">&Delta;<i>v</i></span> [km/s]</span>
                <span style="font-size:10.5px;color:var(--text-muted);">Dashed line: Virial ${formatMathHtml('R_200')}</span>
              </div>
              <canvas class="arch-canvas" data-canvas="rho-dv"></canvas>
            </div>
            <div class="arch-canvas-box">
              <div class="arch-canvas-title">
                <span>ICRS Sky-Cone Galaxy–QSO Pairs</span>
                <span style="font-size:10.5px;color:var(--text-muted);">Gold: Galaxy | Cyan: QSO</span>
              </div>
              <canvas class="arch-canvas" data-canvas="sky-cone"></canvas>
            </div>
          </div>

          <div class="arch-table-wrap">
            <table class="arch-table">
              <thead>
                <tr>
                  <th>Galaxy</th>
                  <th>QSO Sightline</th>
                  <th><span class="cgs-math"><i>z</i><sub>gal</sub></span></th>
                  <th><span class="cgs-math"><i>z</i><sub>qso</sub></span></th>
                  <th><span class="cgs-math"><i>&theta;</i></span> ["]</th>
                  <th><span class="cgs-math"><i>&rho;</i></span> [kpc]</th>
                  <th><span class="cgs-math"><i>&rho;</i> / <i>R</i><sub>200</sub></span></th>
                  <th><span class="cgs-math">&Delta;<i>v</i></span> [km/s]</th>
                  <th>${formatMathHtml('log N(H I)')}</th>
                  <th>${formatMathHtml('log N(O VI)')}</th>
                  <th>Regime</th>
                </tr>
              </thead>
              <tbody>
                ${xm.pairs
                  .map(
                    (p) => `
                  <tr>
                    <td>${escapeHtml(p.galaxy_id)}</td>
                    <td>${escapeHtml(p.qso_id)}</td>
                    <td>${p.z_gal.toFixed(4)}</td>
                    <td>${p.z_qso.toFixed(3)}</td>
                    <td>${p.theta_arcsec.toFixed(1)}</td>
                    <td>${p.rho_kpc.toFixed(1)}</td>
                    <td>${p.rho_over_r200.toFixed(2)}</td>
                    <td>${p.dv_kms !== null && p.dv_kms !== undefined ? p.dv_kms.toFixed(1) : '—'}</td>
                    <td>${p.log_n_hi !== null && p.log_n_hi !== undefined ? p.log_n_hi.toFixed(2) : '—'}</td>
                    <td>${p.log_n_ovi !== null && p.log_n_ovi !== undefined ? p.log_n_ovi.toFixed(2) : '—'}</td>
                    <td>${escapeHtml(p.regime_label)}</td>
                  </tr>
                `,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        `
          : `<div class="arch-notice">Click <strong>Run Planck18 Cross-Match</strong> to pair foreground galaxies with background QSOs from the active TAP table (or COS-Halos mirror).</div>`;

      this.bodyEl.innerHTML = `
        ${errHtml}
        <div class="arch-section">
          <div class="arch-section-head">
            <h3 class="arch-section-title">Planck18 Galaxy–QSO Impact-Parameter Cross-Matcher</h3>
            <div class="arch-actions-group">
              <button type="button" class="arch-btn primary" data-action="run-crossmatch" ${this.busy ? 'disabled' : ''}>
                ${this.busy ? 'Matching...' : 'Run Planck18 Cross-Match'}
              </button>
              <button type="button" class="arch-btn" data-action="ingest-pairs" ${!xm || xm.pair_count === 0 ? 'disabled' : ''}>
                Send Pairs to Catalog
              </button>
            </div>
          </div>
          <div class="arch-actions-bar">
            <div class="arch-actions-group">
              <div class="arch-field" style="width:130px;">
                <label for="arch-max-rho">Max <span class="cgs-math"><i>&rho;</i></span> [kpc]</label>
                <input id="arch-max-rho" class="arch-input" type="number" min="10" max="2000" step="10" value="${this.maxRhoKpc}" data-bind="max-rho" />
              </div>
              <div class="arch-field" style="width:140px;">
                <label for="arch-max-dv">Max <span class="cgs-math">|&Delta;<i>v</i>|</span> [km/s]</label>
                <input id="arch-max-dv" class="arch-input" type="number" min="25" max="3000" step="25" value="${this.maxDvKms}" data-bind="max-dv" />
              </div>
              <label class="arch-check-label" style="margin-top:16px;">
                <input type="checkbox" data-bind="allow-associated" ${this.allowAssociated ? 'checked' : ''} />
                <span>Include Associated QSOs</span>
              </label>
            </div>
            <div style="font-size:11.5px;color:var(--text-muted);">
              <span class="cgs-math"><i>&rho;</i> = <i>D</i><sub>A</sub>(<i>z</i><sub>gal</sub>)<i>&theta;</i></span> | <span class="cgs-math">&Delta;<i>v</i> = <i>c</i>(<i>z</i><sub>abs</sub> &minus; <i>z</i><sub>gal</sub>)/(1 + <i>z</i><sub>gal</sub>)</span>
            </div>
          </div>
        </div>
        ${pairsHtml}
      `;
    } else if (this.activeTab === 'spectra') {
      const surveys = ['ALL', ...Array.from(new Set(this.obsTargets.map((t) => t.survey)))];
      const q = this.obsSearchQuery.trim().toLowerCase();
      const filtered = this.obsTargets.filter((t) => {
        if (this.obsSurveyFilter !== 'ALL' && t.survey !== this.obsSurveyFilter) return false;
        if (!q) return true;
        return (
          t.name.toLowerCase().includes(q) ||
          t.survey.toLowerCase().includes(q) ||
          t.instrument.toLowerCase().includes(q) ||
          t.featured_line.toLowerCase().includes(q) ||
          t.archive.toLowerCase().includes(q)
        );
      });

      const targetRows =
        filtered.length > 0
          ? filtered
              .map(
                (t) => `
              <tr>
                <td>
                  <div style="font-weight:600;color:var(--text-primary);">${escapeHtml(t.name)}</div>
                  <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(t.survey)} | ${escapeHtml(t.archive)}</div>
                </td>
                <td>${t.ra_deg.toFixed(3)}&deg;, ${t.dec_deg >= 0 ? '+' : ''}${t.dec_deg.toFixed(3)}&deg;</td>
                <td>${t.z_qso.toFixed(3)} / ${t.z_abs.toFixed(4)}</td>
                <td>${escapeHtml(t.instrument)}<div style="font-size:11px;color:var(--text-muted);"><i>R</i> = ${Math.round(t.resolution_r).toLocaleString()}</div></td>
                <td>${escapeHtml(t.featured_line)}</td>
                <td>
                  <button
                    type="button"
                    class="arch-btn primary"
                    style="height:26px;padding:0 10px;font-size:11.5px;"
                    data-fetch-obs-target="${escapeHtml(t.id)}"
                    ${this.busy ? 'disabled' : ''}
                  >Fetch &amp; Load</button>
                </td>
              </tr>
            `,
              )
              .join('')
          : `<tr><td colspan="6" style="color:var(--text-muted);">No matching curated targets.</td></tr>`;

      const fetched = this.obsFetchedSpectrum;
      const fetchedHtml = fetched
        ? `
        <div class="arch-section">
          <div class="arch-section-head">
            <div class="arch-actions-group">
              <h3 class="arch-section-title">${escapeHtml(fetched.name)}</h3>
              <span class="arch-badge ${fetched.source_mode === 'live_archive' ? 'ok' : ''}">${escapeHtml(fetched.source_mode.replace('_', ' '))}</span>
              <span class="arch-badge">${fetched.spectrum.n_pixels} px</span>
              <span class="arch-badge"><span class="cgs-math"><i>W</i><sub>r</sub></span> = ${fetched.spectrum.ew_milli_a.toFixed(1)} m&Aring;</span>
              <span class="arch-badge">S/N = ${fetched.spectrum.snr_median.toFixed(1)}</span>
            </div>
            <button type="button" class="arch-btn primary" data-action="open-fetched-in-spectra">Open in 1D Spectra</button>
          </div>
          ${fetched.notice ? `<div class="arch-notice">${escapeHtml(fetched.notice)}</div>` : ''}
          <div style="font-size:11.5px;color:var(--text-muted);">
            ${escapeHtml(fetched.citation)} | ${escapeHtml(fetched.instrument)} (<span class="cgs-math"><i>R</i></span> = ${Math.round(fetched.resolution_r).toLocaleString()})
          </div>
        </div>
      `
        : '';

      const hostList =
        this.obsAllowlistedHosts.length > 0
          ? this.obsAllowlistedHosts.join(' | ')
          : 'skyserver.sdss.org | dr17.sdss.org | data.sdss.org | mast.stsci.edu | archive.stsci.edu | archive.eso.org | dataportal.eso.org | koa.ipac.caltech.edu';

      this.bodyEl.innerHTML = `
        ${errHtml}
        <div class="arch-section">
          <div class="arch-section-head">
            <h3 class="arch-section-title">Curated Public Quasar &amp; Galaxy Spectra</h3>
            <label class="arch-check-label">
              <input type="checkbox" data-bind="obs-prefer-offline" ${this.obsPreferOffline ? 'checked' : ''} />
              <span>Offline Curated Mode</span>
            </label>
          </div>
          <div class="arch-actions-bar">
            <div class="arch-actions-group">
              ${surveys
                .map(
                  (sv) => `
                <button
                  type="button"
                  class="arch-btn ${this.obsSurveyFilter === sv ? 'primary' : ''}"
                  style="height:26px;padding:0 10px;font-size:11.5px;"
                  data-obs-survey="${escapeHtml(sv)}"
                >${escapeHtml(sv === 'ALL' ? 'All Surveys' : sv)}</button>
              `,
                )
                .join('')}
            </div>
            <input
              class="arch-input"
              style="width:210px;"
              type="search"
              placeholder="Filter target, ion, instrument..."
              value="${escapeHtml(this.obsSearchQuery)}"
              data-bind="obs-search"
              aria-label="Filter curated spectra"
            />
          </div>
          <div class="arch-table-wrap">
            <table class="arch-table">
              <thead>
                <tr>
                  <th>Target</th>
                  <th>ICRS (RA, Dec)</th>
                  <th><span class="cgs-math"><i>z</i><sub>QSO</sub> / <i>z</i><sub>abs</sub></span></th>
                  <th>Instrument</th>
                  <th>Line</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>${targetRows}</tbody>
            </table>
          </div>
        </div>

        <div class="arch-section">
          <div class="arch-section-head">
            <h3 class="arch-section-title">Direct Allowlisted HTTPS Fetch (FITS / CSV / JSON)</h3>
            <span class="arch-badge ok">16 MiB Cap</span>
          </div>
          <div class="arch-actions-bar">
            <div class="arch-field" style="flex:1;min-width:240px;">
              <label for="arch-obs-url">Allowlisted HTTPS URL</label>
              <input
                id="arch-obs-url"
                class="arch-input"
                type="url"
                placeholder="https://mast.stsci.edu/... or https://skyserver.sdss.org/..."
                value="${escapeHtml(this.obsCustomUrl)}"
                data-bind="obs-custom-url"
              />
            </div>
            <div class="arch-field" style="width:105px;">
              <label for="arch-obs-z"><span class="cgs-math"><i>z</i><sub>abs</sub></span></label>
              <input id="arch-obs-z" class="arch-input" type="number" step="0.001" min="0" max="14" value="${this.obsCustomZAbs}" data-bind="obs-custom-z" />
            </div>
            <div class="arch-field" style="width:120px;">
              <label for="arch-obs-wave"><span class="cgs-math">&lambda;<sub>0</sub></span> [&Aring;]</label>
              <input id="arch-obs-wave" class="arch-input" type="number" step="0.1" min="10" max="100000" value="${this.obsCustomRestWave}" data-bind="obs-custom-wave" />
            </div>
            <button
              type="button"
              class="arch-btn primary"
              style="margin-top:16px;"
              data-action="fetch-obs-custom-url"
              ${this.busy || !this.obsCustomUrl.trim() ? 'disabled' : ''}
            >Fetch URL</button>
          </div>
          <div style="font-size:11px;color:var(--text-muted);">
            Allowed hosts: <code>${escapeHtml(hostList)}</code>
          </div>
        </div>
        ${fetchedHtml}
      `;
    } else {
      const bibtexText =
        this.lastIngest?.bibtex ||
        this.activeTable?.bibtex ||
        this.providers.find((p) => p.id === this.selectedProviderId)?.bibtex ||
        '% Run a query to generate ADS BibTeX provenance';

      const cacheRows =
        this.cachedDatasets.length > 0
          ? this.cachedDatasets
              .map(
                (c) => `
              <tr>
                <td>${escapeHtml(c.title)}</td>
                <td>${escapeHtml(c.provider_id.toUpperCase())}</td>
                <td>${escapeHtml(c.source_mode)}</td>
                <td>${c.row_count}</td>
                <td><code>${escapeHtml(c.cache_key.slice(0, 12))}</code></td>
                <td><button type="button" class="arch-btn" style="height:24px;padding:0 8px;font-size:11px;" data-reload-cache="${escapeHtml(c.cache_key)}">Load</button></td>
              </tr>
            `,
              )
              .join('')
          : `<tr><td colspan="6" style="color:var(--text-muted);">No cached TAP queries yet. Run a Cone Search or ADQL query to populate the SHA-256 disk cache.</td></tr>`;

      this.bodyEl.innerHTML = `
        ${errHtml}
        <div class="arch-section">
          <div class="arch-section-head">
            <h3 class="arch-section-title">Ingest Active Archive Dataset into CGS Catalog &amp; Scaling Explorer</h3>
            <span class="arch-badge ok">${this.ingestedCount} custom surveys in session</span>
          </div>
          <div class="arch-actions-bar">
            <div class="arch-field" style="flex:1;min-width:220px;">
              <label for="arch-ingest-name">Survey / Catalog Name</label>
              <input id="arch-ingest-name" class="arch-input" type="text" value="${escapeHtml(this.ingestName)}" data-bind="ingest-name" />
            </div>
            <div class="arch-field" style="width:120px;">
              <label for="arch-ingest-ion">Primary Ion</label>
              <select id="arch-ingest-ion" class="arch-select" data-bind="ingest-ion">
                ${['OVI', 'HI', 'MgII', 'CIV']
                  .map(
                    (ion) =>
                      `<option value="${ion}" ${this.ingestIon === ion ? 'selected' : ''}>${ion}</option>`,
                  )
                  .join('')}
              </select>
            </div>
            <div class="arch-actions-group" style="margin-top:16px;">
              <button type="button" class="arch-btn primary" data-action="send-catalog" ${this.busy ? 'disabled' : ''}>Send to Catalog</button>
              <button type="button" class="arch-btn" data-action="export-votable">Export VOTable</button>
              <button type="button" class="arch-btn" data-action="export-csv">Export CSV</button>
              <button type="button" class="arch-btn" data-action="copy-bibtex">Copy BibTeX</button>
            </div>
          </div>
        </div>

        <div class="arch-section">
          <div class="arch-section-head">
            <h3 class="arch-section-title">Local SHA-256 Disk Cache</h3>
            <span style="font-size:11px;color:var(--text-muted);"><code>${escapeHtml(this.cacheDir || 'CGS_CACHE_DIR/tap')}</code></span>
          </div>
          <div class="arch-table-wrap">
            <table class="arch-table">
              <thead>
                <tr>
                  <th>Dataset</th>
                  <th>Provider</th>
                  <th>Mode</th>
                  <th>Rows</th>
                  <th>SHA-256</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>${cacheRows}</tbody>
            </table>
          </div>
        </div>

        <div class="arch-section">
          <div class="arch-section-head">
            <h3 class="arch-section-title">Auto-BibTeX Citation Provenance</h3>
            <button type="button" class="arch-btn" data-action="copy-bibtex">Copy BibTeX</button>
          </div>
          <pre class="arch-code-box">${escapeHtml(bibtexText)}</pre>
        </div>
      `;
    }

    this.bindBodyEvents();
    if (this.activeTab === 'crossmatch' && this.crossmatchResult) {
      requestAnimationFrame(() => this.drawCrossmatchCanvases());
    }
  }

  private bindBodyEvents(): void {
    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-preset-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = this.presets.find((item) => item.id === btn.dataset.presetId);
        if (p) {
          uisfx.play('select');
          this.applyPreset(p);
        }
      });
    });

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-load-adql]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = this.presets.find((item) => item.id === btn.dataset.loadAdql);
        if (p) {
          uisfx.play('select');
          this.selectedPresetId = p.id;
          this.selectedProviderId = p.provider_id;
          this.adqlText = p.adql;
          this.renderBody();
        }
      });
    });

    this.bodyEl.querySelector<HTMLSelectElement>('[data-bind="provider"]')?.addEventListener('change', (e) => {
      this.selectedProviderId = (e.target as HTMLSelectElement).value;
      this.selectedPresetId = null;
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="ra"]')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) this.raDeg = v;
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="dec"]')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) this.decDeg = v;
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="radius"]')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) this.radiusArcmin = v;
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="max-rows"]')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) this.maxRows = Math.round(v);
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="prefer-offline"]')?.addEventListener('change', (e) => {
      this.preferOffline = (e.target as HTMLInputElement).checked;
    });
    this.bodyEl.querySelector<HTMLTextAreaElement>('[data-bind="adql"]')?.addEventListener('input', (e) => {
      this.adqlText = (e.target as HTMLTextAreaElement).value;
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="max-rho"]')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) this.maxRhoKpc = v;
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="max-dv"]')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) this.maxDvKms = v;
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="allow-associated"]')?.addEventListener('change', (e) => {
      this.allowAssociated = (e.target as HTMLInputElement).checked;
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="ingest-name"]')?.addEventListener('input', (e) => {
      this.ingestName = (e.target as HTMLInputElement).value;
    });
    this.bodyEl.querySelector<HTMLSelectElement>('[data-bind="ingest-ion"]')?.addEventListener('change', (e) => {
      this.ingestIon = (e.target as HTMLSelectElement).value;
    });

    this.bodyEl.querySelector<HTMLButtonElement>('[data-action="run-cone"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.runConeSearch();
    });
    this.bodyEl.querySelector<HTMLButtonElement>('[data-action="run-adql"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.runAdqlQuery();
    });
    this.bodyEl.querySelector<HTMLButtonElement>('[data-action="run-crossmatch"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.runCrossmatch();
    });
    this.bodyEl.querySelector<HTMLButtonElement>('[data-action="go-crossmatch"]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.setTab('crossmatch');
    });
    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-action="send-catalog"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        uisfx.play('select');
        void this.ingestActiveDataset(false);
      });
    });
    this.bodyEl.querySelector<HTMLButtonElement>('[data-action="ingest-pairs"]')?.addEventListener('click', () => {
      uisfx.play('select');
      void this.ingestActiveDataset(true);
    });
    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-action="export-csv"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        uisfx.play('click');
        this.exportCsv();
      });
    });
    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-action="export-votable"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        uisfx.play('click');
        void this.exportVotable();
      });
    });
    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-action="copy-bibtex"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        uisfx.play('click');
        void this.copyBibtex();
      });
    });

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-reload-cache]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.reloadCache;
        const item = this.cachedDatasets.find((c) => c.cache_key === key);
        if (!item) return;
        this.selectedProviderId = item.provider_id;
        this.selectedPresetId = item.preset_id;
        this.adqlText = item.adql;
        this.lastIngest = null;
        this.activeTab = 'adql';
        this.syncTabs();
        void this.runAdqlQuery();
      });
    });

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-obs-survey]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sv = btn.dataset.obsSurvey;
        if (sv && sv !== this.obsSurveyFilter) {
          uisfx.play('select');
          this.obsSurveyFilter = sv;
          this.renderBody();
        }
      });
    });

    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="obs-search"]')?.addEventListener('input', (e) => {
      this.obsSearchQuery = (e.target as HTMLInputElement).value;
      this.renderBody();
      const input = this.bodyEl.querySelector<HTMLInputElement>('[data-bind="obs-search"]');
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    });

    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="obs-prefer-offline"]')?.addEventListener('change', (e) => {
      this.obsPreferOffline = (e.target as HTMLInputElement).checked;
    });

    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="obs-custom-url"]')?.addEventListener('input', (e) => {
      this.obsCustomUrl = (e.target as HTMLInputElement).value;
      const btn = this.bodyEl.querySelector<HTMLButtonElement>('[data-action="fetch-obs-custom-url"]');
      if (btn) btn.disabled = this.busy || !this.obsCustomUrl.trim();
    });

    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="obs-custom-z"]')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) this.obsCustomZAbs = v;
    });

    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="obs-custom-wave"]')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v) && v > 10) this.obsCustomRestWave = v;
    });

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-fetch-obs-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tid = btn.dataset.fetchObsTarget;
        if (tid) {
          uisfx.play('select');
          void this.fetchObsSpectrum({ targetId: tid });
        }
      });
    });

    this.bodyEl.querySelector<HTMLButtonElement>('[data-action="fetch-obs-custom-url"]')?.addEventListener('click', () => {
      if (this.obsCustomUrl.trim()) {
        uisfx.play('click');
        void this.fetchObsSpectrum({ url: this.obsCustomUrl.trim() });
      }
    });

    this.bodyEl.querySelector<HTMLButtonElement>('[data-action="open-fetched-in-spectra"]')?.addEventListener('click', () => {
      if (this.obsFetchedSpectrum) {
        uisfx.play('select');
        this.opts.onLoadObservedSpectrum?.(this.obsFetchedSpectrum);
        this.close();
      }
    });
  }

  private drawCrossmatchCanvases(): void {
    const xm = this.crossmatchResult;
    if (!xm || xm.pairs.length === 0) return;

    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const bg = isLight ? '#f4f4ef' : '#080a10';
    const gridColor = isLight ? 'rgba(17, 19, 24, 0.12)' : 'rgba(255, 255, 255, 0.10)';
    const textColor = isLight ? '#2c313c' : '#c0c6d2';
    const goldColor = isLight ? '#9a6508' : '#f2cf80';
    const cyanColor = isLight ? '#0369a1' : '#38bdf8';

    // 1. rho / R200 vs Delta v phase-space canvas
    const c1 = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="rho-dv"]');
    if (c1) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = c1.getBoundingClientRect();
      const w = Math.max(280, Math.round(rect.width || 440));
      const h = Math.max(180, Math.round(rect.height || 210));
      const pxW = Math.round(w * dpr);
      const pxH = Math.round(h * dpr);
      if (c1.width !== pxW || c1.height !== pxH) {
        c1.width = pxW;
        c1.height = pxH;
      }
      const ctx = c1.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        const padL = 46;
        const padR = 16;
        const padT = 16;
        const padB = 30;
        const pw = w - padL - padR;
        const ph = h - padT - padB;

        const maxX = Math.max(1.3, ...xm.pairs.map((p) => p.rho_over_r200 * 1.15));
        const maxY = Math.max(200, ...xm.pairs.map((p) => Math.abs(p.dv_kms ?? 0) * 1.25));

        const toX = (x: number) => padL + (x / maxX) * pw;
        const toY = (dv: number) => padT + (0.5 - dv / (2 * maxY)) * ph;

        ctx.strokeStyle = gridColor;
        ctx.lineWidth = 1;
        ctx.strokeRect(padL, padT, pw, ph);

        // Zero velocity line
        ctx.beginPath();
        ctx.moveTo(padL, toY(0));
        ctx.lineTo(padL + pw, toY(0));
        ctx.stroke();

        // R200 dashed line
        if (maxX >= 1.0) {
          ctx.save();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = goldColor;
          ctx.beginPath();
          ctx.moveTo(toX(1.0), padT);
          ctx.lineTo(toX(1.0), padT + ph);
          ctx.stroke();
          ctx.restore();
        }

        // Data points
        for (const p of xm.pairs) {
          const px = toX(p.rho_over_r200);
          const py = toY(p.dv_kms ?? 0);
          const strongOvi = (p.log_n_ovi ?? 0) >= 14.2;
          ctx.beginPath();
          ctx.arc(px, py, strongOvi ? 5.5 : 4.2, 0, Math.PI * 2);
          ctx.fillStyle = strongOvi ? goldColor : cyanColor;
          ctx.fill();
          ctx.strokeStyle = bg;
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }

        ctx.fillStyle = textColor;
        ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText('0', padL - 3, h - 10);
        ctx.fillText('1.0 R200', toX(1.0) - 22, h - 10);
        ctx.fillText(`${maxX.toFixed(1)}`, padL + pw - 18, h - 10);
        ctx.fillText(`+${Math.round(maxY)}`, 6, padT + 10);
        ctx.fillText('0', 22, toY(0) + 4);
        ctx.fillText(`-${Math.round(maxY)}`, 6, padT + ph);
      }
    }

    // 2. ICRS Sky-Cone Pair Map
    const c2 = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="sky-cone"]');
    if (c2) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = c2.getBoundingClientRect();
      const w = Math.max(280, Math.round(rect.width || 440));
      const h = Math.max(180, Math.round(rect.height || 210));
      const pxW = Math.round(w * dpr);
      const pxH = Math.round(h * dpr);
      if (c2.width !== pxW || c2.height !== pxH) {
        c2.width = pxW;
        c2.height = pxH;
      }
      const ctx = c2.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        const ras = xm.pairs.flatMap((p) => [p.gal_ra_deg, p.qso_ra_deg]);
        const decs = xm.pairs.flatMap((p) => [p.gal_dec_deg, p.qso_dec_deg]);
        const ra0 = computeCircularMeanRaDeg(ras);
        const dec0 = decs.reduce((a, b) => a + b, 0) / decs.length;
        const cosDec = Math.max(0.1, Math.cos((dec0 * Math.PI) / 180));

        const pts = xm.pairs.map((p) => ({
          gx: wrapRaDeltaDeg(p.gal_ra_deg, ra0) * cosDec * 60,
          gy: (p.gal_dec_deg - dec0) * 60,
          qx: wrapRaDeltaDeg(p.qso_ra_deg, ra0) * cosDec * 60,
          qy: (p.qso_dec_deg - dec0) * 60,
          rho: p.rho_kpc,
        }));
        let maxAbs = 1.5;
        for (const p of pts) {
          maxAbs = Math.max(maxAbs, Math.abs(p.gx), Math.abs(p.gy), Math.abs(p.qx), Math.abs(p.qy));
        }
        const span = maxAbs * 1.25;

        const cx = w * 0.5;
        const cy = h * 0.5;
        const radPx = Math.min(w, h) * 0.40;
        const toX = (arcmin: number) => cx - (arcmin / span) * radPx; // East left
        const toY = (arcmin: number) => cy - (arcmin / span) * radPx;

        // Concentric sky-cone rings
        ctx.strokeStyle = gridColor;
        ctx.lineWidth = 1;
        for (const frac of [0.5, 1.0]) {
          ctx.beginPath();
          ctx.arc(cx, cy, radPx * frac, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Chords & markers
        for (const pt of pts) {
          const gx = toX(pt.gx);
          const gy = toY(pt.gy);
          const qx = toX(pt.qx);
          const qy = toY(pt.qy);

          ctx.strokeStyle = isLight ? 'rgba(3, 105, 161, 0.45)' : 'rgba(56, 189, 248, 0.45)';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(gx, gy);
          ctx.lineTo(qx, qy);
          ctx.stroke();

          // Galaxy circle
          ctx.beginPath();
          ctx.arc(gx, gy, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = goldColor;
          ctx.fill();

          // QSO diamond
          ctx.beginPath();
          ctx.moveTo(qx, qy - 5);
          ctx.lineTo(qx + 5, qy);
          ctx.lineTo(qx, qy + 5);
          ctx.lineTo(qx - 5, qy);
          ctx.closePath();
          ctx.fillStyle = cyanColor;
          ctx.fill();
        }

        ctx.fillStyle = textColor;
        ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(`r = ${span.toFixed(1)}'`, cx + radPx - 36, h - 10);
        ctx.fillText('N', cx - 4, 14);
        ctx.fillText('E', 10, cy + 4);
      }
    }
  }
}
