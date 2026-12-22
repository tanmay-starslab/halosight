import '../styles/archive-collector-modal.css';
import { API_BASE } from '../api/client';
import { escapeCsvCell, sanitizeExportFilename, triggerBlobDownload as triggerDownload } from '../lib/exportUtils';
import { copyTextToClipboard } from '../lib/kinematics';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import type { ObsArchiveSpectrumPayload } from './SpectraPane';

import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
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
  let text = '';
  try {
    text = await resp.text();
  } catch (err) {
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    throw err instanceof Error ? err : new Error(`Unable to read archive API response (HTTP ${resp.status})`);
  }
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
        ? (parsed as { error: string }).error.trim().slice(0, 500)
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
  if (!Array.isArray(rasDeg) || rasDeg.length === 0) return 0;
  let sumSin = 0;
  let sumCos = 0;
  let count = 0;
  for (const ra of rasDeg) {
    if (typeof ra !== 'number' || !Number.isFinite(ra)) continue;
    const rad = (ra * Math.PI) / 180;
    sumSin += Math.sin(rad);
    sumCos += Math.cos(rad);
    count += 1;
  }
  if (count === 0 || (Math.abs(sumSin) < 1e-12 && Math.abs(sumCos) < 1e-12)) return 0;
  const meanDeg = (Math.atan2(sumSin, sumCos) * 180) / Math.PI;
  return ((meanDeg % 360) + 360) % 360;
}

/** Signed RA offset (ra - ra0) wrapped into [-180, +180) deg. */
export function wrapRaDeltaDeg(raDeg: number, ra0Deg: number): number {
  if (!Number.isFinite(raDeg) || !Number.isFinite(ra0Deg)) return 0;
  return ((((raDeg - ra0Deg + 540) % 360) + 360) % 360) - 180;
}

/** Normalize an export slug to lowercase ASCII alphanumerics and single hyphens. */
export function sanitizeArchiveSlug(raw: string | null | undefined, fallback = 'tap-archive'): string {
  const cleaned = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return cleaned || fallback;
}

export const DEFAULT_OBS_ARCHIVE_HOSTS: readonly string[] = [
  'skyserver.sdss.org',
  'dr17.sdss.org',
  'data.sdss.org',
  'mast.stsci.edu',
  'archive.stsci.edu',
  'archive.eso.org',
  'dataportal.eso.org',
  'koa.ipac.caltech.edu',
];

/**
 * Validate a custom observed-spectrum archive URL against the strict HTTPS,
 * no-credentials, standard-port, and host-allowlist policy.
 */
export function validateObsArchiveUrl(
  raw: string,
  allowlistedHosts: readonly string[] = DEFAULT_OBS_ARCHIVE_HOSTS,
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Archive URL must not be empty.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid archive URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTPS archive URLs are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Archive URL must not contain embedded credentials.' };
  }
  if (parsed.port && parsed.port !== '443') {
    return { ok: false, error: `Non-standard HTTPS port ${parsed.port} is forbidden.` };
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host) {
    return { ok: false, error: 'Archive URL is missing a host.' };
  }
  const normalizedAllowlist = allowlistedHosts
    .map((h) => String(h ?? '').trim().toLowerCase().replace(/\.+$/, ''))
    .filter(Boolean);
  if (normalizedAllowlist.length === 0) {
    return { ok: false, error: 'HTTPS archive host allowlist is empty.' };
  }
  if (!normalizedAllowlist.includes(host)) {
    return { ok: false, error: `Host "${host}" is not on the HTTPS archive allowlist.` };
  }
  // Normalize hostname (strip trailing dot / uppercase) so returned URL matches backend host check.
  parsed.hostname = host;
  return { ok: true, url: parsed.toString() };
}

function safeFinite(val: unknown, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function fmtFixed(val: unknown, digits: number, fallback = '—'): string {
  return typeof val === 'number' && Number.isFinite(val) ? val.toFixed(digits) : fallback;
}

function clampFinite(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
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

function fmtCell(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '—';
    if (Math.abs(val) >= 10000 || (Math.abs(val) > 0 && Math.abs(val) < 1e-3)) {
      return val.toExponential(2);
    }
    return Number.isInteger(val) ? String(val) : val.toFixed(4).replace(/\.?0+$/, '');
  }
  if (typeof val === 'symbol') return '—';
  try {
    return String(val);
  } catch {
    return '—';
  }
}

export function tableToCsv(table: TapTableResult): string {
  const columns = Array.isArray(table?.columns) ? table.columns : [];
  const rows = Array.isArray(table?.rows) ? table.rows : [];
  if (columns.length === 0) return '';
  const cols = columns.map((c) => c.name);
  const lines = [cols.map((c) => escapeCsvCell(c)).join(',')];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    lines.push(cols.map((c) => escapeCsvCell(row[c] as string | number | boolean | null | undefined)).join(','));
  }
  return `${lines.join('\n')}\n`;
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
  private destroyed = false;
  private backdropGuardCleanup: (() => void) | null = null;
  private shellAbort: AbortController | null = null;
  private pendingFocusRaf: number | null = null;
  private pendingDrawRaf: number | null = null;

  private bodyEl!: HTMLElement;
  private statusEl!: HTMLElement;

  constructor(opts: ArchiveCollectorModalOptions = {}) {
    this.opts = opts;

    this.el = document.createElement('div');
    this.el.id = 'archive-collector-modal';
    this.el.className = 'arch-backdrop';
    this.el.setAttribute('data-archive-collector-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.renderShell();
    const card = this.el.querySelector<HTMLElement>('.arch-card');
    this.focusTrap = new ModalFocusTrap(card ?? this.el, {
      onEscape: () => this.close(),
    });
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="arch-card" role="dialog" aria-modal="true" aria-labelledby="cgs-arch-title" tabindex="-1">
        <div class="arch-header">
          <div class="arch-title-wrap">
            <div class="arch-title-row">
              <h2 id="cgs-arch-title" class="arch-title">IVOA TAP Observational Archive Collector &amp; Galaxy–QSO</h2>
              <span
                class="arch-badge ok"
                data-tip-title="C5 Archive Security Policy"
                data-tip="Strict HTTPS allowlist (SIMBAD, VizieR, MAST, Gaia DR3, NED) with read-only ADQL SELECT sanitizer and SHA-256 disk cache."
              >${iconSvg('shield-check', 12)} C5 HTTPS Allowlist</span>
            </div>
            <div class="arch-subtitle">
              SIMBAD\u2003VizieR\u2003MAST (HST/COS &amp; JWST)\u2003Gaia DR3\u2003NED\u2003Planck18 <span class="cgs-math"><i>&rho;</i> = <i>D</i><sub>A</sub>(<i>z</i>)<i>&theta;</i></span>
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
            id="cgs-arch-tab-cone"
            class="arch-tab active"
            role="tab" tabindex="0"
            data-arch-tab="cone"
            aria-selected="true"
            aria-controls="cgs-arch-tabpanel"
            data-tip-title="Cone Search & Presets"
            data-tip="Query SIMBAD, VizieR, MAST, Gaia DR3, or NED around ICRS (RA, Dec, radius) or launch 6 curated CGM/JWST presets."
          >1. Cone Search &amp; Presets</button>
          <button
            type="button"
            id="cgs-arch-tab-adql"
            class="arch-tab"
            role="tab" tabindex="-1"
            data-arch-tab="adql"
            aria-selected="false"
            aria-controls="cgs-arch-tabpanel"
            data-tip-title="ADQL Query"
            data-tip="Write and execute read-only IVOA ADQL SELECT queries with automatic SQL injection protection."
          >2. ADQL Query</button>
          <button
            type="button"
            id="cgs-arch-tab-crossmatch"
            class="arch-tab"
            role="tab" tabindex="-1"
            data-arch-tab="crossmatch"
            aria-selected="false"
            aria-controls="cgs-arch-tabpanel"
            data-tip-title="Galaxy–QSO Pair Cross-Match"
            data-tip="Compute Planck18 impact parameters ρ [kpc], ρ/R₂₀₀, and absorber velocity offsets Δv [km s⁻¹]."
          >3. Galaxy–QSO Pair Cross-Match</button>
          <button
            type="button"
            id="cgs-arch-tab-cache"
            class="arch-tab"
            role="tab" tabindex="-1"
            data-arch-tab="cache"
            aria-selected="false"
            aria-controls="cgs-arch-tabpanel"
            data-tip-title="Cached Datasets & Ingest"
            data-tip="Inspect SHA-256 disk-cached TAP tables, ingest into CGS Scaling Explorer, export VOTable/CSV, and copy ADS BibTeX."
          >4. Cached Datasets &amp; Ingest</button>
          <button
            type="button"
            id="cgs-arch-tab-spectra"
            class="arch-tab"
            role="tab" tabindex="-1"
            data-arch-tab="spectra"
            aria-selected="false"
            aria-controls="cgs-arch-tabpanel"
            data-tip-title="Fetch Observed Spectrum"
            data-tip="Fetch public quasar/galaxy absorption spectra from MAST (HST/COS), KOA (Keck HIRES), ESO (VLT UVES), and SDSS DR17 directly into the 1D Spectra workspace."
          >5. Fetch Observed Spectrum</button>
        </div>

        <div id="cgs-arch-tabpanel" class="arch-body" role="tabpanel" aria-labelledby="cgs-arch-tab-cone" data-slot="body"></div>

        <div class="arch-footer">
          <span data-slot="status" role="status" aria-live="polite">Ready to query curated IVOA TAP archives.</span>
          <span>Planck18 Flat &Lambda;CDM, Read-Only ADQL, SHA-256 Disk Cache</span>
        </div>
      </div>
    `;

    this.bodyEl = this.el.querySelector<HTMLElement>('[data-slot="body"]')!;
    this.statusEl = this.el.querySelector<HTMLElement>('[data-slot="status"]')!;

    this.backdropGuardCleanup?.();
    this.backdropGuardCleanup = bindBackdropClickGuard(this.el, () => {
      this.close();
    });

    this.shellAbort?.abort();
    this.shellAbort = new AbortController();
    const signal = this.shellAbort.signal;

    this.el.querySelector<HTMLButtonElement>('[data-action="close"]')?.addEventListener(
      'click',
      () => {
        this.close();
      },
      { signal },
    );

    this.el.querySelectorAll<HTMLButtonElement>('[data-arch-tab]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const tab = btn.dataset.archTab as ArchiveCollectorTabId;
          if (tab && tab !== this.activeTab) {
            uisfx.play('select');
            this.setTab(tab);
          }
        },
        { signal },
      );
    });
  }

  private cancelPendingRafs(): void {
    if (typeof cancelAnimationFrame === 'function') {
      if (this.pendingFocusRaf !== null) {
        cancelAnimationFrame(this.pendingFocusRaf);
      }
      if (this.pendingDrawRaf !== null) {
        cancelAnimationFrame(this.pendingDrawRaf);
      }
    }
    this.pendingFocusRaf = null;
    this.pendingDrawRaf = null;
  }

  private scheduleCrossmatchDraw(): void {
    if (typeof requestAnimationFrame !== 'function') return;
    if (this.pendingDrawRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.pendingDrawRaf);
    }
    this.pendingDrawRaf = requestAnimationFrame(() => {
      this.pendingDrawRaf = null;
      if (this.destroyed || !this.openState || this.activeTab !== 'crossmatch') return;
      this.drawCrossmatchCanvases();
    });
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(tab?: ArchiveCollectorTabId): void {
    if (this.destroyed) return;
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
    if (typeof requestAnimationFrame === 'function') {
      if (this.pendingFocusRaf !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.pendingFocusRaf);
      }
      this.pendingFocusRaf = requestAnimationFrame(() => {
        this.pendingFocusRaf = null;
        if (this.destroyed || !this.openState) return;
        this.el.querySelector<HTMLElement>('.arch-card')?.focus({ preventScroll: true });
      });
    }
    void this.bootstrapData();
    this._bindRovingTablists();
  }

  close(opts: { silent?: boolean } = {}): void {
    this._unbindRovingTablists();
    this.cancelPendingRafs();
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
    this.destroyed = true;
    this.cancelPendingRafs();
    this._unbindRovingTablists();
    this.abortAllOps();
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.backdropGuardCleanup?.();
    this.backdropGuardCleanup = null;
    this.shellAbort?.abort();
    this.shellAbort = null;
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
    for (const key of this.opGenerations.keys()) {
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
        this.scheduleCrossmatchDraw();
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
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-arch-tab]')), (btn) => btn.dataset.archTab === this.activeTab);
    this.bodyEl?.setAttribute('aria-labelledby', `cgs-arch-tab-${this.activeTab}`);
  }

  private async bootstrapData(): Promise<void> {
    if (this.destroyed || !this.openState) return;
    if (this.activeTab === 'spectra' && this.obsTargets.length === 0) {
      await this.refreshObsCatalog();
      if (this.destroyed || !this.openState) return;
    }
    if (this.providers.length === 0) {
      await this.refreshProviders();
      if (this.destroyed || !this.openState) return;
    }
    if (!this.activeTable && this.activeTab !== 'spectra' && this.openState && !this.destroyed) {
      // Auto-load initial COS-Halos sample via offline mirror for immediate zero-wait inspection
      await this.runConeSearch({ forceOfflineOnInitial: true });
    }
  }

  private async refreshObsCatalog(): Promise<void> {
    const { controller, gen } = this.beginOp('obsCatalog');
    if (this.obsTargets.length === 0) {
      this.renderBody();
    }
    try {
      const resp = await fetch(`${API_BASE}/api/obs-archive/catalog`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!this.isOpCurrent('obsCatalog', gen, controller)) return;
      const data = await readJsonResponse<ObsArchiveCatalogResponse>(resp);
      if (!this.isOpCurrent('obsCatalog', gen, controller)) return;
      this.obsTargets = Array.isArray(data.targets) ? data.targets : [];
      this.obsAllowlistedHosts = Array.isArray(data.allowlisted_hosts) ? data.allowlisted_hosts : [];
    } catch (err) {
      if (this.isAbortErr(err, controller) || !this.isOpCurrent('obsCatalog', gen, controller)) return;
      this.errorMsg = err instanceof Error ? err.message : 'Unable to reach /api/obs-archive/catalog';
    } finally {
      if (this.finishOp('obsCatalog', controller, gen)) {
        this.renderBody();
      }
    }
  }

  private async fetchObsSpectrum(opts: { targetId?: string; url?: string }): Promise<void> {
    let validatedUrl: string | null = null;
    if (!opts.targetId && opts.url !== undefined) {
      const allowlist =
        this.obsAllowlistedHosts.length > 0 ? this.obsAllowlistedHosts : DEFAULT_OBS_ARCHIVE_HOSTS;
      const check = validateObsArchiveUrl(opts.url, allowlist);
      if (!check.ok) {
        this.errorMsg = check.error;
        if (this.statusEl) this.statusEl.textContent = 'Invalid archive URL';
        this.renderBody();
        return;
      }
      validatedUrl = check.url;
    }
    const { controller, gen, busyGen } = this.beginOp('obsSpectrum', { setsBusy: true });
    this.errorMsg = null;
    if (this.statusEl) this.statusEl.textContent = 'Fetching observed 1D spectrum...';
    this.renderBody();
    try {
      const body: Record<string, unknown> = {
        prefer_offline: this.obsPreferOffline,
      };
      if (opts.targetId) {
        body.target_id = opts.targetId;
      } else if (validatedUrl) {
        body.url = validatedUrl;
        body.z_abs = clampFinite(safeFinite(this.obsCustomZAbs, 0), 0, 14);
        const rawWave = safeFinite(this.obsCustomRestWave, 1215.6701);
        body.rest_wavelength_a = rawWave > 10 ? Math.min(100000, rawWave) : 1215.6701;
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
      const nPx = safeFinite(data.spectrum?.n_pixels, 0);
      if (this.statusEl) {
        this.statusEl.textContent = `Loaded ${data.name} (${nPx} px, ${data.source_mode}, ${fmtFixed(data.elapsed_ms, 1, '0.0')} ms)`;
      }
      this.opts.onLoadObservedSpectrum?.(data);
    } catch (err) {
      if (this.isAbortErr(err, controller) || !this.isOpCurrent('obsSpectrum', gen, controller)) return;
      this.errorMsg = err instanceof Error ? err.message : 'Observed spectrum fetch failed';
      if (this.statusEl) this.statusEl.textContent = 'Spectrum fetch error';
    } finally {
      if (this.finishOp('obsSpectrum', controller, gen, busyGen)) {
        this.renderBody();
      }
    }
  }

  private async refreshProviders(): Promise<void> {
    const { controller, gen } = this.beginOp('providers');
    if (this.presets.length === 0) {
      this.renderBody();
    }
    try {
      const resp = await fetch(`${API_BASE}/api/archive/providers`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!this.isOpCurrent('providers', gen, controller)) return;
      const data = await readJsonResponse<ArchiveProvidersResponse>(resp);
      if (!this.isOpCurrent('providers', gen, controller)) return;
      this.providers = Array.isArray(data.providers) ? data.providers : [];
      this.presets = Array.isArray(data.presets) ? data.presets : [];
      this.cachedDatasets = Array.isArray(data.cached_datasets) ? data.cached_datasets : [];
      this.cacheDir = typeof data.cache_dir === 'string' ? data.cache_dir : '';
      this.ingestedCount = safeFinite(data.ingested_survey_count, 0);
      if (!this.adqlText && this.presets.length > 0 && typeof this.presets[0]?.adql === 'string') {
        this.adqlText = this.presets[0].adql;
      }
    } catch (err) {
      if (this.isAbortErr(err, controller) || !this.isOpCurrent('providers', gen, controller)) return;
      this.errorMsg = err instanceof Error ? err.message : 'Unable to reach /api/archive/providers';
    } finally {
      if (this.finishOp('providers', controller, gen)) {
        this.renderBody();
      }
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
      if (typeof data.adql === 'string') {
        this.adqlText = data.adql;
      }
      if (typeof data.title === 'string' && data.title) {
        this.ingestName = data.title;
      }
      this.crossmatchResult = null;
      this.lastIngest = null;
      this.statusEl.textContent = `Loaded ${safeFinite(data.row_count, 0)} rows from ${data.provider_name} (${data.source_mode}, ${fmtFixed(data.elapsed_ms, 1, '0.0')} ms)`;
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
    if (typeof this.adqlText !== 'string' || !this.adqlText.trim()) {
      this.errorMsg = 'Enter a read-only ADQL SELECT query first.';
      if (this.statusEl) this.statusEl.textContent = 'ADQL query is empty';
      this.renderBody();
      return;
    }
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
      this.statusEl.textContent = `ADQL returned ${safeFinite(data.row_count, 0)} rows (${data.source_mode}, ${fmtFixed(data.elapsed_ms, 1, '0.0')} ms)`;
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
      if (this.activeTable && Array.isArray(this.activeTable.rows) && this.activeTable.rows.length > 0) {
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
      const pairCount = safeFinite(data.pair_count, Array.isArray(data.pairs) ? data.pairs.length : 0);
      const totalMatched = safeFinite(data.total_matched_pairs, pairCount);
      const truncSuffix = data.truncated
        ? ` (showing ${pairCount} of ${totalMatched} matched)`
        : '';
      if (this.statusEl) {
        this.statusEl.textContent = `Matched ${pairCount} Galaxy–QSO pairs (${safeFinite(data.inner_cgm_count, 0)} within R₂₀₀)${truncSuffix}`;
      }
    } catch (err) {
      if (this.isAbortErr(err, controller) || !this.isOpCurrent('crossmatch', gen, controller)) return;
      this.errorMsg = err instanceof Error ? err.message : 'Cross-match failed';
      if (this.statusEl) this.statusEl.textContent = 'Cross-match requires both galaxies and background QSOs';
    } finally {
      if (this.finishOp('crossmatch', controller, gen, busyGen)) {
        this.renderBody();
        this.scheduleCrossmatchDraw();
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
      if (usePairs && this.crossmatchResult && Array.isArray(this.crossmatchResult.pairs) && this.crossmatchResult.pairs.length > 0) {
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
      this.ingestedCount = safeFinite(data.total_custom_surveys, this.ingestedCount);
      const pointsIngested = safeFinite(data.points_ingested, 0);
      this.statusEl.textContent = `Ingested "${data.survey_name}" (${pointsIngested} points) into CGS Observational Surveys`;
      this.opts.onNotify?.(
        `Ingested ${data.survey_name}`,
        `${pointsIngested} measurements ready in Scaling Explorer & Observational Overlays`,
      );
      this.opts.onIngested?.(data.survey_id, data.survey_name, pointsIngested);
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
    if (!xml || this.destroyed) return;
    const slug = sanitizeArchiveSlug(this.ingestName, 'tap-archive');
    const filename = sanitizeExportFilename(`${slug}.votable.xml`, 'tap-archive.votable.xml');
    triggerDownload(new Blob([xml], { type: 'application/x-votable+xml' }), filename);
    this.opts.onNotify?.('Exported IVOA VOTable XML', filename);
  }

  private exportCsv(): void {
    const csv = this.lastIngest?.csv || (this.activeTable ? tableToCsv(this.activeTable) : '');
    if (!csv) return;
    const slug = sanitizeArchiveSlug(this.ingestName, 'tap-archive');
    const filename = sanitizeExportFilename(`${slug}.csv`, 'tap-archive.csv');
    triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename);
    this.opts.onNotify?.('Exported CSV table', filename);
  }

  private async copyBibtex(): Promise<void> {
    const bib =
      this.lastIngest?.bibtex ||
      this.activeTable?.bibtex ||
      this.providers.find((p) => p.id === this.selectedProviderId)?.bibtex ||
      '';
    if (!bib) return;
    try {
      const ok = await copyTextToClipboard(bib);
      if (this.destroyed) return;
      if (ok) {
        if (this.statusEl) this.statusEl.textContent = 'Copied ADS BibTeX to clipboard.';
        this.opts.onNotify?.('Copied ADS BibTeX', 'Ready to paste into your ApJ / MNRAS .bib file');
      } else {
        if (this.statusEl) this.statusEl.textContent = 'Clipboard copy unavailable; copy BibTeX from the citation box.';
        this.opts.onNotify?.('BibTeX copy unavailable', 'Copy directly from the citation box');
      }
    } catch {
      if (this.destroyed) return;
      if (this.statusEl) this.statusEl.textContent = 'Clipboard copy unavailable; copy BibTeX from the citation box.';
      this.opts.onNotify?.('BibTeX copy unavailable', 'Copy directly from the citation box');
    }
  }

  private renderResultTable(table: TapTableResult | null): string {
    if (!table) {
      return `<div class="arch-notice">Run a cone search or click any preset above to query observational rows.</div>`;
    }
    const cols = (Array.isArray(table.columns) ? table.columns : []).slice(0, 10);
    const rows = (Array.isArray(table.rows) ? table.rows : []).slice(0, 80);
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
            <span class="arch-subtitle">${safeFinite(table.row_count, rows.length)} rows</span>
            <span class="arch-badge">${fmtFixed(table.elapsed_ms, 1, '0.0')} ms</span>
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
        <div class="arch-table-wrap" tabindex="0" role="region" aria-label="${escapeHtml(table.title)} results table">
          <table class="arch-table">
            <thead>
              <tr>
                ${cols
                  .map(
                    (c) =>
                      `<th>${escapeHtml(c.name)}${c.unit ? ` <span style="font-weight:500;">[${escapeHtml(c.unit)}]</span>` : ''}</th>`,
                  )
                  .join('')}
              </tr>
            </thead>
            <tbody>
              ${rows
                .map(
                  (row) => `
                <tr>
                  ${cols.map((c) => `<td>${escapeHtml(fmtCell(row?.[c.name]))}</td>`).join('')}
                </tr>
              `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
        <div style="font-size:11.5px;color:var(--text-muted);">
          Citation: ${escapeHtml(table.citation)}\u2003Cache key: <code>${escapeHtml(String(table.cache_key ?? '').slice(0, 12))}</code>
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

      const presetCards =
        this.presets.length > 0
          ? this.presets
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
              .join('')
          : this.opAborts.has('providers')
            ? [0, 1, 2]
                .map(
                  () => `
          <div class="cgs-skeleton-card" role="status" aria-busy="true" aria-label="Loading archive preset">
            <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:58%"></div>
            <div class="cgs-skeleton-line cgs-skeleton-line--sm" style="width:88%"></div>
          </div>
        `,
                )
                .join('')
            : '';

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
      const xmPairs = xm && Array.isArray(xm.pairs) ? xm.pairs : [];
      const xmPairCount = xm ? safeFinite(xm.pair_count, xmPairs.length) : 0;
      const xmTotalMatched = xm ? safeFinite(xm.total_matched_pairs, xmPairCount) : 0;
      const pairsHtml =
        xm && xmPairs.length > 0
          ? `
          ${
            xm.truncated
              ? `<div class="arch-notice">Cross-match output truncated: showing ${xmPairCount.toLocaleString()} of ${xmTotalMatched.toLocaleString()} matched Galaxy–QSO pairs. Tighten Max &rho; or Max |&Delta;v| to inspect all pairs.</div>`
              : ''
          }
          <div class="arch-kpi-grid">
            <div class="arch-kpi">
              <span class="arch-kpi-label">Matched Galaxy–QSO Pairs</span>
              <span class="arch-kpi-val">${xmPairCount}</span>
            </div>
            <div class="arch-kpi">
              <span class="arch-kpi-label">Inner CGM (<span class="cgs-math"><i>&rho;</i> &le; <i>R</i><sub>200</sub></span>)</span>
              <span class="arch-kpi-val">${safeFinite(xm.inner_cgm_count, 0)}</span>
            </div>
            <div class="arch-kpi">
              <span class="arch-kpi-label">Median <span class="cgs-math"><i>&rho;</i></span> [kpc]</span>
              <span class="arch-kpi-val">${fmtFixed(xm.median_rho_kpc, 1)}</span>
            </div>
            <div class="arch-kpi">
              <span class="arch-kpi-label">Median <span class="cgs-math">|&Delta;<i>v</i>|</span> [km/s]</span>
              <span class="arch-kpi-val">${fmtFixed(xm.median_abs_dv_kms, 1)}</span>
            </div>
          </div>

          <div class="arch-canvas-grid">
            <div class="arch-canvas-box">
              <div class="arch-canvas-title">
                <span><span class="cgs-math"><i>&rho;</i> / <i>R</i><sub>200</sub></span> vs <span class="cgs-math">&Delta;<i>v</i></span> [km/s]</span>
                <span style="font-size:10.5px;color:var(--text-muted);">Dashed line: Virial ${formatMathHtml('R_200')}</span>
              </div>
              <canvas role="img" class="arch-canvas" data-canvas="rho-dv" aria-label="ρ / R 200 vs Δ v [km/s] Dashed line: Virial plot"></canvas>
            </div>
            <div class="arch-canvas-box">
              <div class="arch-canvas-title">
                <span>ICRS Sky-Cone Galaxy–QSO Pairs</span>
                <span style="font-size:10.5px;color:var(--text-muted);">Gold: Galaxy\u2003Cyan: QSO</span>
              </div>
              <canvas role="img" class="arch-canvas" data-canvas="sky-cone" aria-label="ICRS Sky-Cone Galaxy–QSO Pairs Gold: Galaxy\u2003Cyan: QSO plot"></canvas>
            </div>
          </div>

          <div class="arch-table-wrap" tabindex="0" role="region" aria-label="Cross-matched Galaxy-QSO pairs table">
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
                ${xmPairs
                  .map(
                    (p) => `
                  <tr>
                    <td>${escapeHtml(p.galaxy_id)}</td>
                    <td>${escapeHtml(p.qso_id)}</td>
                    <td>${fmtFixed(p.z_gal, 4)}</td>
                    <td>${fmtFixed(p.z_qso, 3)}</td>
                    <td>${fmtFixed(p.theta_arcsec, 1)}</td>
                    <td>${fmtFixed(p.rho_kpc, 1)}</td>
                    <td>${fmtFixed(p.rho_over_r200, 2)}</td>
                    <td>${fmtFixed(p.dv_kms, 1)}</td>
                    <td>${fmtFixed(p.log_n_hi, 2)}</td>
                    <td>${fmtFixed(p.log_n_ovi, 2)}</td>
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
              <button type="button" class="arch-btn" data-action="ingest-pairs" ${!xm || xmPairCount === 0 || xmPairs.length === 0 ? 'disabled' : ''}>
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
              <span class="cgs-math"><i>&rho;</i> = <i>D</i><sub>A</sub>(<i>z</i><sub>gal</sub>)<i>&theta;</i></span>\u2003<span class="cgs-math">&Delta;<i>v</i> = <i>c</i>(<i>z</i><sub>abs</sub> &minus; <i>z</i><sub>gal</sub>)/(1 + <i>z</i><sub>gal</sub>)</span>
            </div>
          </div>
        </div>
        ${pairsHtml}
      `;
    } else if (this.activeTab === 'spectra') {
      const surveys = ['ALL'];
      const seenSurveys = new Set<string>();
      for (const t of this.obsTargets) {
        if (t?.survey && !seenSurveys.has(t.survey)) {
          seenSurveys.add(t.survey);
          surveys.push(t.survey);
        }
      }
      const q = this.obsSearchQuery.trim().toLowerCase();
      const filtered = this.obsTargets.filter((t) => {
        if (!t) return false;
        if (this.obsSurveyFilter !== 'ALL' && t.survey !== this.obsSurveyFilter) return false;
        if (!q) return true;
        return (
          String(t.name ?? '').toLowerCase().includes(q) ||
          String(t.survey ?? '').toLowerCase().includes(q) ||
          String(t.instrument ?? '').toLowerCase().includes(q) ||
          String(t.featured_line ?? '').toLowerCase().includes(q) ||
          String(t.archive ?? '').toLowerCase().includes(q)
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
                  <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(t.survey)}\u2003${escapeHtml(t.archive)}</div>
                </td>
                <td>${fmtFixed(t.ra_deg, 3)}&deg;, ${safeFinite(t.dec_deg, 0) >= 0 ? '+' : ''}${fmtFixed(t.dec_deg, 3)}&deg;</td>
                <td>${fmtFixed(t.z_qso, 3)} / ${fmtFixed(t.z_abs, 4)}</td>
                <td>${escapeHtml(t.instrument)}<div style="font-size:11px;color:var(--text-muted);"><i>R</i> = ${Math.round(safeFinite(t.resolution_r, 0)).toLocaleString()}</div></td>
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
          : this.obsTargets.length === 0 && this.opAborts.has('obsCatalog')
            ? [72, 64, 78, 60]
                .map(
                  (w) => `
              <tr aria-busy="true">
                <td><div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:${w}%"></div></td>
                <td><div class="cgs-skeleton-line" style="width:68%"></div></td>
                <td><div class="cgs-skeleton-line" style="width:62%"></div></td>
                <td><div class="cgs-skeleton-line" style="width:74%"></div></td>
                <td><div class="cgs-skeleton-line" style="width:56%"></div></td>
                <td><div class="cgs-skeleton-line" style="width:72px;height:24px"></div></td>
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
              <span class="arch-badge ${fetched.source_mode === 'live_archive' ? 'ok' : ''}">${escapeHtml(String(fetched.source_mode ?? '').replace(/_/g, ' '))}</span>
              <span class="arch-badge">${safeFinite(fetched.spectrum?.n_pixels, 0)} px</span>
              <span class="arch-badge"><span class="cgs-math"><i>W</i><sub>r</sub></span> = ${fmtFixed(fetched.spectrum?.ew_milli_a, 1)} m&Aring;</span>
              <span class="arch-badge">S/N = ${fmtFixed(fetched.spectrum?.snr_median, 1)}</span>
            </div>
            <button type="button" class="arch-btn primary" data-action="open-fetched-in-spectra">Open in 1D Spectra</button>
          </div>
          ${fetched.notice ? `<div class="arch-notice">${escapeHtml(fetched.notice)}</div>` : ''}
          <div style="font-size:11.5px;color:var(--text-muted);">
            ${escapeHtml(fetched.citation)}\u2003${escapeHtml(fetched.instrument)} (<span class="cgs-math"><i>R</i></span> = ${Math.round(safeFinite(fetched.resolution_r, 0)).toLocaleString()})
          </div>
        </div>
      `
        : '';

      const hostList = (
        this.obsAllowlistedHosts.length > 0 ? this.obsAllowlistedHosts : DEFAULT_OBS_ARCHIVE_HOSTS
      ).join(', ');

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
          <div class="arch-table-wrap" tabindex="0" role="region" aria-label="Curated absorption spectra table">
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
              <input id="arch-obs-wave" class="arch-input" type="number" step="0.1" min="10.1" max="100000" value="${this.obsCustomRestWave}" data-bind="obs-custom-wave" />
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
                <td>${escapeHtml(String(c.provider_id ?? '').toUpperCase())}</td>
                <td>${escapeHtml(c.source_mode)}</td>
                <td>${safeFinite(c.row_count, 0)}</td>
                <td><code>${escapeHtml(String(c.cache_key ?? '').slice(0, 12))}</code></td>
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
            <span class="arch-subtitle">${this.ingestedCount} custom surveys in session</span>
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
          <div class="arch-table-wrap" tabindex="0" role="region" aria-label="Local SHA-256 cached datasets table">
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
      this.scheduleCrossmatchDraw();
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
      if (Number.isFinite(v)) this.raDeg = clampFinite(v, 0, 360);
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="dec"]')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) this.decDeg = clampFinite(v, -90, 90);
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="radius"]')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) this.radiusArcmin = clampFinite(v, 0.1, 120);
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="max-rows"]')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) this.maxRows = Math.round(clampFinite(v, 1, 2000));
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="prefer-offline"]')?.addEventListener('change', (e) => {
      this.preferOffline = (e.target as HTMLInputElement).checked;
    });
    this.bodyEl.querySelector<HTMLTextAreaElement>('[data-bind="adql"]')?.addEventListener('input', (e) => {
      this.adqlText = (e.target as HTMLTextAreaElement).value;
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="max-rho"]')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) this.maxRhoKpc = clampFinite(v, 10, 2000);
    });
    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="max-dv"]')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) this.maxDvKms = clampFinite(v, 25, 3000);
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
      const src = e.target as HTMLInputElement;
      const selStart = src.selectionStart;
      const selEnd = src.selectionEnd;
      this.obsSearchQuery = src.value;
      this.renderBody();
      const input = this.bodyEl.querySelector<HTMLInputElement>('[data-bind="obs-search"]');
      if (input) {
        input.focus();
        try {
          const start = typeof selStart === 'number' ? Math.min(selStart, input.value.length) : input.value.length;
          const end = typeof selEnd === 'number' ? Math.min(selEnd, input.value.length) : start;
          input.setSelectionRange(start, end);
        } catch {
          // Ignore setSelectionRange errors on unsupported input types in headless DOM
        }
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
      if (Number.isFinite(v)) this.obsCustomZAbs = clampFinite(v, 0, 14);
    });

    this.bodyEl.querySelector<HTMLInputElement>('[data-bind="obs-custom-wave"]')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v) && v > 10) this.obsCustomRestWave = clampFinite(v, 10.1, 100000);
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
    if (!xm || !Array.isArray(xm.pairs) || xm.pairs.length === 0 || !this.bodyEl) return;

    const isLight =
      typeof document !== 'undefined' &&
      document.documentElement?.getAttribute('data-theme') === 'light';
    const bg = isLight ? '#f4f4ef' : '#080a10';
    const gridColor = isLight ? 'rgba(17, 19, 24, 0.12)' : 'rgba(255, 255, 255, 0.10)';
    const textColor = isLight ? '#2c313c' : '#c0c6d2';
    const goldColor = isLight ? '#9a6508' : '#f2cf80';
    const cyanColor = isLight ? '#0369a1' : '#38bdf8';

    // 1. rho / R200 vs Delta v phase-space canvas
    const c1 = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="rho-dv"]');
    const phasePairs = xm.pairs.filter((p) => p && Number.isFinite(p.rho_over_r200));
    if (c1 && phasePairs.length > 0) {
      const dpr = Math.min(2, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1);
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

        let maxX = 1.3;
        let maxY = 200;
        for (const p of phasePairs) {
          const xBase = Math.max(0, p.rho_over_r200);
          const xScaled = Number.isFinite(xBase * 1.15) ? xBase * 1.15 : xBase;
          if (Number.isFinite(xScaled) && xScaled > maxX) maxX = xScaled;
          const yBase = Math.abs(safeFinite(p.dv_kms, 0));
          const yScaled = Number.isFinite(yBase * 1.25) ? yBase * 1.25 : yBase;
          if (Number.isFinite(yScaled) && yScaled > maxY) maxY = yScaled;
        }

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
        for (const p of phasePairs) {
          const px = toX(Math.max(0, p.rho_over_r200));
          const py = toY(safeFinite(p.dv_kms, 0));
          const strongOvi = safeFinite(p.log_n_ovi, 0) >= 14.2;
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
    const skyPairs = xm.pairs.filter(
      (p) =>
        p &&
        Number.isFinite(p.gal_ra_deg) &&
        Number.isFinite(p.gal_dec_deg) &&
        Number.isFinite(p.qso_ra_deg) &&
        Number.isFinite(p.qso_dec_deg),
    );
    if (c2 && skyPairs.length > 0) {
      const dpr = Math.min(2, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1);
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

        const ras = skyPairs.flatMap((p) => [p.gal_ra_deg, p.qso_ra_deg]);
        const decs = skyPairs.flatMap((p) => [p.gal_dec_deg, p.qso_dec_deg]);
        const ra0 = computeCircularMeanRaDeg(ras);
        const dec0 = decs.reduce((a, b) => a + b, 0) / decs.length;
        const cosDec = Math.max(0.1, Math.cos((dec0 * Math.PI) / 180));

        const pts = skyPairs.map((p) => ({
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
