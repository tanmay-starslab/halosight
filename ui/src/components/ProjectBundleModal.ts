import '../styles/project-bundle-modal.css';
import { API_BASE } from '../api/client';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { APP_VERSION, CATALOG_OBJECTS, ensureFullCatalogLoaded, isFullCatalogLoaded } from '../data/catalog';
import {
  buildLocalFallbackQuery,
  buildProjectSlug,
  type CgsProjectBundle,
  isValidColormapId,
  isValidFieldId,
  isValidThemeMode,
  isValidUiMode,
  MAX_PROJECT_BUNDLE_BYTES,
  type ProjectActiveLabSpec,
  type ProjectDatasetSpec,
  type ProjectReproducibilityCard,
  type ProjectSightlineSpec,
  type ProjectTemplateEntry,
  type ProjectValidationReport,
  type ProjectViewportSpec,
  sanitizeProjectBundle,
} from '../lib/projectBundle';
import {
  buildWorkspaceSessionFilename,
  computeWorkspaceSessionDigest,
  isWorkspaceSessionCandidate,
  MAX_WORKSPACE_SESSION_BYTES,
  parseWorkspaceSessionJson,
  serializeWorkspaceSession,
  type WorkspaceSessionBundleV1,
  type WorkspaceSessionRestoreSummary,
} from '../lib/workspaceSession';
import { store } from '../state/store';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { renderShellGlassIcon } from '../icons/shellGlassIcons';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
export {
  isValidColormapId,
  isValidFieldId,
  isValidThemeMode,
  isValidUiMode,
  type CgsProjectBundle,
  type ProjectActiveLabSpec,
  type ProjectDatasetSpec,
  type ProjectReproducibilityCard,
  type ProjectSightlineSpec,
  type ProjectTemplateEntry,
  type ProjectValidationReport,
  type ProjectViewportSpec,
};

interface RecentProjectRecord {
  savedAtUtc: string;
  shortFnv1a: string;
  deepLinkQuery: string;
  bundle: CgsProjectBundle;
}

export type ProjectBundleTabId = 'save-restore' | 'templates' | 'reproducibility';

export interface ProjectBundleModalOptions {
  captureCurrentBundle: () => CgsProjectBundle;
  applyProjectBundle: (bundle: CgsProjectBundle, opts?: { openLab?: boolean }) => void | Promise<void>;
  captureWorkspaceSession?: () => WorkspaceSessionBundleV1;
  applyWorkspaceSession?: (
    session: WorkspaceSessionBundleV1,
  ) => WorkspaceSessionRestoreSummary | Promise<WorkspaceSessionRestoreSummary>;
  onCopyText: (text: string) => Promise<boolean>;
  onSavePicture?: () => void;
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const RECENT_PROJECTS_STORAGE_KEY = 'cgs_recent_projects_v1';

const LAYER_LABELS: Record<string, string> = {
  nH: 'Hydrogen Density (nH)',
  T: 'Gas Temperature (T)',
  Z: 'Metallicity (Z)',
  Pth: 'Thermal Pressure (Pth)',
  K: 'Gas Entropy (K)',
  EM: 'Emission Measure (EM)',
  tcool: 'Cooling Time (tcool)',
  Mach: 'Shock Mach Number',
  HI: 'Neutral Hydrogen (H I)',
  MgII: 'Magnesium II (Mg II)',
  CIV: 'Carbon IV (C IV)',
  OVI: 'Oxygen VI (O VI)',
  NeVIII: 'Neon VIII (Ne VIII)',
  OVII: 'Oxygen VII (O VII)',
  OVIII: 'Oxygen VIII (O VIII)',
  density: 'Gas Density',
  temperature: 'Temperature',
  starlight: 'Starlight',
  metals: 'Heavy Elements',
  velocity: 'Gas Velocity',
  magnetic: 'Magnetic Fields',
};

const PALETTE_LABELS: Record<string, string> = {
  inferno: 'Inferno',
  viridis: 'Viridis',
  plasma: 'Plasma',
  magma: 'Magma',
  cividis: 'Cividis (Colorblind Safe)',
  tng_dusk: 'TNG Dusk',
  ice: 'Ice Blue',
  coolwarm: 'Cool Warm',
  grayscale: 'Grayscale',
};

const LAB_LABELS: Record<string, string> = {
  'scale-ladder': 'Cosmic Scale Ladder',
  'project-bundler': 'Project Bundler',
  reionization: 'Cosmic Dawn & Reionization Lab',
  'exoplanet-spec': 'Exoplanet JWST Spectroscopy Lab',
  'lss-bao': 'DESI / Euclid LSS BAO Lab',
  'starforge-gmc': 'STARFORGE GMC & Protostars Lab',
  'outflows-lab': 'Galactic Outflows & Winds Lab',
  'adaptive-lod': 'Adaptive Spatial LOD (SVO)',
  'bayesian-lab': 'Bayesian Photoionization MCMC',
  'voigt-lab': 'Voigt & AOD Fitting Lab',
  'agn-smbh': 'AGN & SMBH Reverberation Lab',
  'gw-smbh': 'GW SMBH Binary Merger',
  'proto-disk': 'Protoplanetary Disks & ALMA Lab',
  transients: 'Transients & Kilonovae',
  'xrism-sz': 'XRISM Fe-K & SZ Lab',
  'dust-polarization': 'Dust Polarization & Zeeman Lab',
  'mhd-topology': '3D MHD Topology & RM Lab',
  'frb-tomography': 'FRB Tomography Lab',
  'workflow-workbench': 'Guided Science Workflows',
};

function formatHumanLabel(raw: string, lookup?: Record<string, string>): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'None';
  if (lookup && lookup[trimmed]) return lookup[trimmed];
  if (lookup && lookup[trimmed.toLowerCase()]) return lookup[trimmed.toLowerCase()];
  return trimmed
    .replace(/[_-]+/g, ' ')
    .replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

function formatIonLabel(raw: string): string {
  const clean = raw.trim();
  const map: Record<string, string> = {
    HI: 'H I',
    MgII: 'Mg II',
    CIV: 'C IV',
    OVI: 'O VI',
    SiII: 'Si II',
    SiIII: 'Si III',
    SiIV: 'Si IV',
    CII: 'C II',
    CIII: 'C III',
    NV: 'N V',
    NeVIII: 'Ne VIII',
    OVII: 'O VII',
    OVIII: 'O VIII',
    FeXVII: 'Fe XVII',
  };
  return map[clean] ?? clean.replace(/[_-]+/g, ' ');
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;
const UNSAFE_URL_SCHEME_RE = /^\s*(?:javascript|data|vbscript|file):/i;
const FORBIDDEN_JSON_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);
const VALID_TAB_IDS: ReadonlySet<string> = new Set<ProjectBundleTabId>([
  'save-restore',
  'templates',
  'reproducibility',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function sanitizeTemplateEntry(raw: unknown): ProjectTemplateEntry | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.template_id !== 'string' ||
    typeof raw.name !== 'string' ||
    typeof raw.category !== 'string' ||
    typeof raw.scale_badge !== 'string' ||
    typeof raw.summary !== 'string' ||
    typeof raw.deep_link_query !== 'string'
  ) {
    return null;
  }
  const templateId = raw.template_id.trim();
  if (!templateId) return null;
  const b = raw.bundle;
  if (!isPlainObject(b) || !isPlainObject(b.dataset) || !isPlainObject(b.viewport)) {
    return null;
  }
  if (
    typeof b.dataset.simulation_code !== 'string' ||
    typeof b.viewport.layer !== 'string' ||
    typeof b.viewport.palette !== 'string'
  ) {
    return null;
  }
  const sanitizedBundle = sanitizeProjectBundle(b).bundle;
  return {
    template_id: templateId,
    name: sanitizeTextLine(raw.name, templateId, 160),
    category: sanitizeTextLine(raw.category, 'General', 80),
    scale_badge: sanitizeTextLine(raw.scale_badge, 'Project', 40),
    summary: sanitizeTextLine(raw.summary, '', 600),
    deep_link_query: raw.deep_link_query,
    bundle: sanitizedBundle,
  };
}

function sanitizeTextLine(raw: unknown, fallback: string, maxLen: number): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(CONTROL_CHARS_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

export function sanitizeDownloadFilename(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const stripped = raw.replace(CONTROL_CHARS_RE, '').trim();
  if (!stripped) return fallback;
  const segments = stripped.split(/[\\/]+/).filter(Boolean);
  const tail = segments[segments.length - 1] ?? '';
  const cleaned = tail
    .replace(/[:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.\-\s]+|[.\-\s]+$/g, '')
    .slice(0, 120)
    .replace(/[.\-\s]+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

export function buildSafeDeepLinkUrl(query: string): string {
  const cleaned = typeof query === 'string' ? query.replace(CONTROL_CHARS_RE, '').trim() : '';
  const safeQuery = !cleaned || UNSAFE_URL_SCHEME_RE.test(cleaned)
    ? '?'
    : cleaned.startsWith('?')
      ? cleaned
      : `?${cleaned}`;
  if (typeof window === 'undefined' || !window.location) return safeQuery;
  let origin = 'http://127.0.0.1:8795';
  const rawOrigin = window.location.origin;
  if (rawOrigin && rawOrigin !== 'null') {
    try {
      const parsed = new URL(rawOrigin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        origin = parsed.origin;
      }
    } catch {
      // Fallback to default local origin
    }
  }
  const rawPath = (window.location.pathname || '/').replace(CONTROL_CHARS_RE, '');
  const pathname = rawPath.startsWith('/') ? `/${rawPath.replace(/^\/+/, '')}` : `/${rawPath}`;
  return `${origin}${pathname}${safeQuery}`;
}

export function parseRecentProjectsPayload(raw: string | null): RecentProjectRecord[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: RecentProjectRecord[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      if (!rec.bundle || typeof rec.bundle !== 'object' || Array.isArray(rec.bundle)) continue;
      const rawBundle = rec.bundle as Record<string, unknown>;
      if (typeof rawBundle.title !== 'string' || !rawBundle.title.trim()) continue;
      const { bundle } = sanitizeProjectBundle(rawBundle);
      const savedAtUtc = sanitizeTextLine(
        rec.savedAtUtc,
        bundle.created_utc || new Date(0).toISOString(),
        64,
      );
      const shortFnv1a = sanitizeTextLine(rec.shortFnv1a, 'local', 32);
      const rawQuery = typeof rec.deepLinkQuery === 'string'
        ? rec.deepLinkQuery.replace(CONTROL_CHARS_RE, '').trim()
        : '';
      const deepLinkQuery =
        rawQuery && !UNSAFE_URL_SCHEME_RE.test(rawQuery)
          ? rawQuery
          : buildLocalFallbackQuery(bundle);
      out.push({ savedAtUtc, shortFnv1a, deepLinkQuery, bundle });
      if (out.length >= 16) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function readRecentProjects(): RecentProjectRecord[] {
  try {
    return parseRecentProjectsPayload(localStorage.getItem(RECENT_PROJECTS_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function writeRecentProjects(records: RecentProjectRecord[]): boolean {
  try {
    localStorage.setItem(RECENT_PROJECTS_STORAGE_KEY, JSON.stringify(records.slice(0, 16)));
    return true;
  } catch (err) {
    console.warn('[ProjectBundleModal] Failed to persist recent projects to localStorage:', err);
    return false;
  }
}

export class ProjectBundleModal {
  private _focusTrap: ModalFocusTrap | null = null;
  private unbindBackdropGuard: (() => void) | null = null;
  readonly el: HTMLElement;
  private openFlag = false;
  private destroyed = false;
  private activeTab: ProjectBundleTabId = 'save-restore';
  private draftBundle: CgsProjectBundle;
  private latestReport: ProjectValidationReport | null = null;
  private templates: ProjectTemplateEntry[] = [];
  private templatesLoaded = false;
  private recentProjects: RecentProjectRecord[] = [];
  private draftAbortCtrl: AbortController | null = null;
  private templatesAbortCtrl: AbortController | null = null;
  private citationAbortCtrl: AbortController | null = null;
  private revokeTimers = new Map<ReturnType<typeof setTimeout>, string>();
  private draftGeneration = 0;

  private titleInput!: HTMLInputElement;
  private authorInput!: HTMLInputElement;
  private notesInput!: HTMLTextAreaElement;
  private summaryGridEl!: HTMLElement;
  private deepLinkPreviewEl!: HTMLElement;
  private statusBannerEl!: HTMLElement;
  private dropzoneEl!: HTMLElement;
  private fileInputEl!: HTMLInputElement;
  private sessionFileInputEl!: HTMLInputElement;
  private sessionMetaEl!: HTMLElement;
  private templatesGridEl!: HTMLElement;
  private recentListEl!: HTMLElement;
  private fpHashEl!: HTMLElement;
  private fpFnvEl!: HTMLElement;
  private methodsBoxEl!: HTMLElement;
  private bibtexBoxEl!: HTMLElement;

  constructor(private opts: ProjectBundleModalOptions) {
    this.draftBundle = this.opts.captureCurrentBundle();
    this.recentProjects = readRecentProjects();

    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop pb-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(initialTab: ProjectBundleTabId = 'save-restore'): void {
    if (this.destroyed) return;
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    this.openFlag = true;
    if (!isFullCatalogLoaded()) {
      void ensureFullCatalogLoaded().catch(() => {});
    }
    this.activeTab = VALID_TAB_IDS.has(initialTab) ? initialTab : 'save-restore';
    this.invalidateDraftRequests();
    this.latestReport = null;
    this.draftBundle = this.opts.captureCurrentBundle();
    this.recentProjects = readRecentProjects();
    this.statusBannerEl.hidden = true;

    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');

    this.syncTabUi();
    this.syncDraftInputs();
    this.renderLiveSummary();
    this.renderWorkspaceSessionSummary();
    this.renderRecentProjects();
    void this.validateDraftWithServer();
    if (!this.templatesLoaded) {
      void this.loadTemplatesFromServer();
    } else {
      this.renderTemplates();
    }
  }

  /** Apply recorded macro BibTeX/reproducibility parameters and re-validate with server. */
  applyMacroParams(params: {
    suite?: string;
    scale?: string;
    cloudyModel?: string;
    activeOverlays?: string[];
  }): void {
    const nextDataset = { ...this.draftBundle.dataset };
    if (typeof params.suite === 'string' && params.suite.trim()) {
      nextDataset.simulation_code = params.suite.trim();
    }
    const sc =
      typeof params.scale === 'string' && params.scale.trim()
        ? params.scale.trim().toUpperCase()
        : '';
    const nextViewport = { ...this.draftBundle.viewport };
    const nextNotes = [
      typeof this.draftBundle.notes === 'string' ? this.draftBundle.notes.trim() : '',
      sc ? `Scale=${sc}` : '',
      typeof params.cloudyModel === 'string' && params.cloudyModel.trim()
        ? `CLOUDY=${params.cloudyModel.trim()}`
        : '',
      Array.isArray(params.activeOverlays) && params.activeOverlays.length > 0
        ? `Overlays=${params.activeOverlays.join(',')}`
        : '',
    ]
      .filter(Boolean)
      .join(', ');
    const nextTags = Array.isArray(this.draftBundle.tags) ? [...this.draftBundle.tags] : [];
    if (sc && !nextTags.includes(sc)) {
      nextTags.push(sc);
    }
    this.draftBundle = sanitizeProjectBundle({
      ...this.draftBundle,
      dataset: nextDataset,
      viewport: nextViewport,
      notes: nextNotes,
      tags: nextTags,
      fingerprint: '',
    }).bundle;
    this.latestReport = null;
    this.syncDraftInputs();
    this.renderLiveSummary();
    if (this.openFlag && !this.destroyed) {
      void this.validateDraftWithServer();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.invalidateDraftRequests();
    this.abortAuxRequests();
    if (!this.openFlag) return;
    this.openFlag = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  dispose(): void {
    this.destroy();
  }

  private invalidateDraftRequests(): number {
    this.draftAbortCtrl?.abort();
    this.draftAbortCtrl = null;
    this.draftGeneration += 1;
    return this.draftGeneration;
  }

  private abortAuxRequests(): void {
    this.templatesAbortCtrl?.abort();
    this.templatesAbortCtrl = null;
    this.citationAbortCtrl?.abort();
    this.citationAbortCtrl = null;
  }

  private clearRevokeTimers(): void {
    if (!this.revokeTimers) return;
    for (const [timer, url] of this.revokeTimers) {
      clearTimeout(timer);
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore teardown revoke failures
      }
    }
    this.revokeTimers.clear();
  }

  private triggerTrackedDownload(
    filename: string,
    content: string,
    mime = 'application/json',
    fallbackFilename = 'halosight-export.json',
  ): string {
    const safeName = sanitizeDownloadFilename(filename, fallbackFilename);
    if (
      typeof document === 'undefined' ||
      !document.body ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      return safeName;
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    document.body.appendChild(a);
    try {
      a.click();
    } finally {
      a.remove();
    }
    const revoke = () => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revoke errors during teardown
      }
    };
    const timerFn =
      typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout.bind(window)
        : setTimeout;
    const timer = timerFn(() => {
      this.revokeTimers?.delete(timer);
      revoke();
    }, 1000);
    this.revokeTimers?.set(timer, url);
    return safeName;
  }

  private copyTextSafely(text: string): Promise<boolean> {
    return Promise.resolve()
      .then(() => this.opts.onCopyText(text))
      .then((ok) => Boolean(ok))
      .catch(() => false);
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="pb-card" role="dialog" aria-modal="true" aria-label="Project Bundler and Reproducibility" tabindex="-1">
        <header class="pb-header">
          <div class="pb-header-left">
            <span class="pb-header-icon" aria-hidden="true">${renderShellGlassIcon('rail-layers', 24)}</span>
            <div class="pb-title-wrap">
              <h2 class="pb-title">Project Bundle</h2>
              <span class="pb-subtitle">Versioned .cgsproj.json snapshots, shareable deep-link URLs, starter projects &amp; JOSS / ApJ citations</span>
            </div>
          </div>
          <div class="pb-header-right">
            <span class="pb-schema-pill mono">Schema v1.0, CGS v${escapeHtml(APP_VERSION)}</span>
            <button type="button" class="pb-close-btn" data-action="close" aria-label="Close Project Bundler">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="pb-tabs" role="tablist" aria-label="Project Bundler sections">
          <button type="button" id="pb-tab-save-restore" class="pb-tab-btn active" role="tab" tabindex="0" data-pb-tab="save-restore" aria-controls="pb-pane-save-restore" aria-selected="true">
            1. Save, Restore &amp; Deep Link
          </button>
          <button type="button" id="pb-tab-templates" class="pb-tab-btn" role="tab" tabindex="-1" data-pb-tab="templates" aria-controls="pb-pane-templates" aria-selected="false">
            2. Starter Templates &amp; Recent Projects
          </button>
          <button type="button" id="pb-tab-reproducibility" class="pb-tab-btn" role="tab" tabindex="-1" data-pb-tab="reproducibility" aria-controls="pb-pane-reproducibility" aria-selected="false">
            3. JOSS / ApJ Reproducibility Card
          </button>
        </nav>

        <div class="pb-body">
          <!-- Tab 1: Save, Restore & Deep Link -->
          <section id="pb-pane-save-restore" class="pb-pane" role="tabpanel" aria-labelledby="pb-tab-save-restore" data-pb-pane="save-restore">
            <div class="pb-grid-2">
              <div class="pb-panel">
                <div class="pb-section-head">
                  <h3 class="pb-section-title">Active Studio Session Snapshot</h3>
                  <span class="pb-kicker">Live State</span>
                </div>
                <div class="pb-summary-grid" data-slot="summary-grid"></div>

                <div class="pb-form-row">
                  <label class="pb-field">
                    <span class="pb-label">Project Title</span>
                    <input type="text" class="pb-input" data-slot="title-input" maxlength="160" placeholder="Enter project title" />
                  </label>
                  <label class="pb-field">
                    <span class="pb-label">Author / Team</span>
                    <input type="text" class="pb-input" data-slot="author-input" maxlength="120" placeholder="Researcher name" />
                  </label>
                </div>

                <label class="pb-field">
                  <span class="pb-label">Reproducibility Notes</span>
                  <textarea class="pb-textarea" data-slot="notes-input" placeholder="Document sightline selection, CLOUDY assumptions, or figure parameters..."></textarea>
                </label>

                <div class="pb-btn-row">
                  <button type="button" class="pb-btn pb-btn-primary" data-action="download-bundle">
                    <span>Download .cgsproj.json</span>
                  </button>
                  <button type="button" class="pb-btn" data-action="save-local">
                    <span>Save to Local Library</span>
                  </button>
                  <button type="button" class="pb-btn" data-action="revalidate">
                    <span>Validate &amp; Stamp</span>
                  </button>
                </div>
              </div>

              <div class="pb-panel">
                <div class="pb-section-head">
                  <h3 class="pb-section-title">Shareable Deep-Link URL</h3>
                  <span class="pb-kicker">1-Click Hydrate</span>
                </div>
                <div class="pb-url-box mono" data-slot="deeplink-preview">Loading canonical deep link...</div>
                <div class="pb-btn-row">
                  <button type="button" class="pb-btn pb-btn-primary" data-action="copy-deeplink">
                    <span>Copy Shareable Deep-Link URL</span>
                  </button>
                  <button type="button" class="pb-btn" data-action="save-picture">
                    <span>Save Picture</span>
                  </button>
                </div>

                <div class="pb-section-head" style="margin-top: 6px;">
                  <h3 class="pb-section-title">Restore Project Bundle</h3>
                  <span class="pb-kicker">Server Verified</span>
                </div>
                <div class="pb-dropzone" data-slot="dropzone" tabindex="0" role="button" aria-label="Import or drag and drop a .cgsproj.json or .halosight.json file">
                  <div class="pb-dropzone-title">Drop .cgsproj.json or .halosight.json here or click to browse</div>
                  <div class="pb-dropzone-sub">
                    Validates schema v1, verifies integrity, and restores your workspace immediately.
                  </div>
                  <input type="file" accept=".json,.cgsproj.json,.halosight.json,application/json" data-slot="file-input" hidden />
                </div>

                <div class="pb-status-banner" data-slot="status-banner" role="status" aria-live="polite" hidden></div>
              </div>
            </div>

            <div class="pb-panel" style="margin-top: 14px;">
              <div class="pb-section-head">
                <h3 class="pb-section-title">Portable Workspace Session Bundle (.halosight.json)</h3>
                <span class="pb-kicker">Schema v1</span>
              </div>
              <div class="pb-pill-row" data-slot="session-meta"></div>
              <div class="pb-btn-row">
                <button
                  type="button"
                  class="pb-btn pb-btn-primary"
                  data-action="export-workspace-session"
                  data-tooltip="Export deterministic .halosight.json v1 bundle capturing active object, workspace tab, layout, theme, icon and logo style, sightline, colormap, and backend mode overrides"
                >
                  <span>Export .halosight.json</span>
                </button>
                <button
                  type="button"
                  class="pb-btn"
                  data-action="import-workspace-session"
                  data-tooltip="Import and strictly validate a portable .halosight.json v1 workspace session bundle"
                >
                  <span>Import .halosight.json</span>
                </button>
                <input
                  type="file"
                  accept=".halosight.json,.json,application/json"
                  data-slot="session-file-input"
                  hidden
                />
              </div>
            </div>
          </section>

          <!-- Tab 2: Starter Templates & Recent Projects -->
          <section id="pb-pane-templates" class="pb-pane" role="tabpanel" aria-labelledby="pb-tab-templates" data-pb-pane="templates" hidden>
            <div class="pb-panel">
              <div class="pb-section-head">
                <h3 class="pb-section-title">Curated Starter Project Templates (5 Cosmic Scales)</h3>
                <span class="pb-kicker">Reproducible Benchmarks</span>
              </div>
              <div class="pb-template-grid" data-slot="templates-grid"></div>
            </div>

            <div class="pb-panel" style="margin-top: 14px;">
              <div class="pb-section-head">
                <h3 class="pb-section-title">Local Recent Projects Library</h3>
                <span class="pb-kicker">Browser Storage</span>
              </div>
              <div class="pb-recent-list" data-slot="recent-list"></div>
            </div>
          </section>

          <!-- Tab 3: JOSS / ApJ Reproducibility Card -->
          <section id="pb-pane-reproducibility" class="pb-pane" role="tabpanel" aria-labelledby="pb-tab-reproducibility" data-pb-pane="reproducibility" hidden>
            <div class="pb-panel">
              <div class="pb-section-head">
                <h3 class="pb-section-title">Deterministic Integrity Fingerprint</h3>
                <span class="pb-kicker">SHA-256 + FNV-1a</span>
              </div>
              <div class="pb-fp-bar">
                <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
                  <span class="pb-metric-label">Canonical SHA-256 Digest</span>
                  <code class="pb-fp-hash mono" data-slot="fp-hash">Computing...</code>
                  <span class="pb-recent-sub mono" data-slot="fp-fnv">FNV-1a 64-bit: pending</span>
                </div>
                <button type="button" class="pb-btn pb-btn-sm" data-action="copy-fingerprint">
                  <span>Copy Digest</span>
                </button>
              </div>
            </div>

            <div class="pb-panel" style="margin-top: 14px;">
              <div class="pb-section-head">
                <h3 class="pb-section-title">JOSS / ApJ Methods Paragraph</h3>
                <button type="button" class="pb-btn pb-btn-sm" data-action="copy-methods">
                  <span>Copy Methods</span>
                </button>
              </div>
              <div class="pb-methods-box" data-slot="methods-box">Generating reproducibility snippet...</div>
            </div>

            <div class="pb-panel" style="margin-top: 14px;">
              <div class="pb-section-head">
                <h3 class="pb-section-title">ADS / JOSS BibTeX References</h3>
                <div class="pb-btn-row">
                  <button type="button" class="pb-btn pb-btn-sm" data-action="copy-bibtex">
                    <span>Copy BibTeX</span>
                  </button>
                  <button type="button" class="pb-btn pb-btn-sm pb-btn-primary" data-action="download-bibtex">
                    <span>Download .bib</span>
                  </button>
                  <button type="button" class="pb-btn pb-btn-sm" data-action="download-markdown">
                    <span>Download Card (.md)</span>
                  </button>
                </div>
              </div>
              <pre class="pb-code-block mono" data-slot="bibtex-box">Loading BibTeX references...</pre>
            </div>
          </section>
        </div>
      </div>
    `;

    this.titleInput = this.el.querySelector('[data-slot="title-input"]')!;
    this.authorInput = this.el.querySelector('[data-slot="author-input"]')!;
    this.notesInput = this.el.querySelector('[data-slot="notes-input"]')!;
    this.summaryGridEl = this.el.querySelector('[data-slot="summary-grid"]')!;
    this.deepLinkPreviewEl = this.el.querySelector('[data-slot="deeplink-preview"]')!;
    this.statusBannerEl = this.el.querySelector('[data-slot="status-banner"]')!;
    this.dropzoneEl = this.el.querySelector('[data-slot="dropzone"]')!;
    this.fileInputEl = this.el.querySelector('[data-slot="file-input"]')!;
    this.sessionFileInputEl = this.el.querySelector('[data-slot="session-file-input"]')!;
    this.sessionMetaEl = this.el.querySelector('[data-slot="session-meta"]')!;
    this.templatesGridEl = this.el.querySelector('[data-slot="templates-grid"]')!;
    this.recentListEl = this.el.querySelector('[data-slot="recent-list"]')!;
    this.fpHashEl = this.el.querySelector('[data-slot="fp-hash"]')!;
    this.fpFnvEl = this.el.querySelector('[data-slot="fp-fnv"]')!;
    this.methodsBoxEl = this.el.querySelector('[data-slot="methods-box"]')!;
    this.bibtexBoxEl = this.el.querySelector('[data-slot="bibtex-box"]')!;
  }

  private bindEvents(): void {
    this.unbindBackdropGuard?.();
    this.unbindBackdropGuard = bindBackdropClickGuard(this.el, () => this.close());

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.close();
    });

    bindRovingTablist(this.el.querySelector<HTMLElement>('.pb-tabs[role="tablist"]'));
    this.el.querySelectorAll<HTMLButtonElement>('[data-pb-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rawNext = btn.dataset.pbTab ?? '';
        if (!VALID_TAB_IDS.has(rawNext)) return;
        const next = rawNext as ProjectBundleTabId;
        if (next === this.activeTab) return;
        uisfx.play('click');
        this.activeTab = next;
        this.syncTabUi();
        if (next === 'templates' && !this.templatesLoaded) {
          void this.loadTemplatesFromServer();
        }
        if (next === 'reproducibility') {
          void this.validateDraftWithServer();
        }
      });
    });

    const syncMeta = () => {
      this.invalidateDraftRequests();
      this.latestReport = null;
      this.draftBundle.title = this.titleInput.value.trim() || 'Untitled HaloSight Project';
      this.draftBundle.author = this.authorInput.value.trim();
      this.draftBundle.notes = this.notesInput.value.trim();
      this.draftBundle.fingerprint = '';
    };
    this.titleInput.addEventListener('input', syncMeta);
    this.authorInput.addEventListener('input', syncMeta);
    this.notesInput.addEventListener('input', syncMeta);

    this.el.querySelector('[data-action="revalidate"]')?.addEventListener('click', () => {
      uisfx.play('click');
      syncMeta();
      void this.validateDraftWithServer(true);
    });

    this.el.querySelector('[data-action="download-bundle"]')?.addEventListener('click', () => {
      uisfx.play('select');
      syncMeta();
      void this.downloadCurrentBundle();
    });

    this.el.querySelector('[data-action="save-local"]')?.addEventListener('click', () => {
      uisfx.play('select');
      syncMeta();
      void this.saveCurrentToLocalLibrary();
    });

    this.el.querySelector('[data-action="save-picture"]')?.addEventListener('click', () => {
      this.close();
      this.opts.onSavePicture?.();
    });
    this.el.querySelector('[data-action="copy-deeplink"]')?.addEventListener('click', () => {
      void this.copyCurrentDeepLink();
    });

    this.el
      .querySelector('[data-action="export-workspace-session"]')
      ?.addEventListener('click', () => {
        uisfx.play('select');
        this.exportWorkspaceSessionBundle();
      });

    this.el
      .querySelector('[data-action="import-workspace-session"]')
      ?.addEventListener('click', () => {
        uisfx.play('click');
        this.sessionFileInputEl.click();
      });

    this.sessionFileInputEl.addEventListener('change', () => {
      const file = this.sessionFileInputEl.files?.[0];
      if (file) {
        void this.handleImportWorkspaceSessionFile(file);
        this.sessionFileInputEl.value = '';
      }
    });

    this.el.querySelector('[data-action="copy-fingerprint"]')?.addEventListener('click', () => {
      const fp = this.latestReport?.computed_fingerprint ?? this.draftBundle.fingerprint;
      if (!fp) return;
      void this.copyTextSafely(fp).then((ok) => {
        if (this.destroyed) return;
        uisfx.play(ok ? 'select' : 'click');
        this.opts.onNotify?.(ok ? 'Copied SHA-256 digest' : 'Digest ready', fp.slice(0, 16));
      });
    });

    this.el.querySelector('[data-action="copy-methods"]')?.addEventListener('click', () => {
      const text = this.latestReport?.reproducibility?.methods_text ?? '';
      if (!text) return;
      void this.copyTextSafely(text).then((ok) => {
        if (this.destroyed) return;
        uisfx.play(ok ? 'select' : 'click');
        this.opts.onNotify?.(ok ? 'Copied JOSS / ApJ Methods paragraph' : 'Methods text ready');
      });
    });

    this.el.querySelector('[data-action="copy-bibtex"]')?.addEventListener('click', () => {
      const bib = this.latestReport?.reproducibility?.bibtex ?? '';
      if (!bib) return;
      void this.copyTextSafely(bib).then((ok) => {
        if (this.destroyed) return;
        uisfx.play(ok ? 'select' : 'click');
        this.opts.onNotify?.(ok ? 'Copied BibTeX citations' : 'BibTeX ready');
      });
    });

    this.el.querySelector('[data-action="download-bibtex"]')?.addEventListener('click', () => {
      uisfx.play('select');
      void this.exportCitationFile('bibtex');
    });

    this.el.querySelector('[data-action="download-markdown"]')?.addEventListener('click', () => {
      uisfx.play('select');
      void this.exportCitationFile('markdown');
    });

    // Dropzone click & drag-drop
    this.dropzoneEl.addEventListener('click', () => {
      this.fileInputEl.click();
    });
    this.dropzoneEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.fileInputEl.click();
      }
    });
    this.dropzoneEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.dropzoneEl.classList.add('is-dragover');
    });
    this.dropzoneEl.addEventListener('dragleave', () => {
      this.dropzoneEl.classList.remove('is-dragover');
    });
    this.dropzoneEl.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.dropzoneEl.classList.remove('is-dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void this.handleImportFile(file);
      }
    });
    this.fileInputEl.addEventListener('change', () => {
      const file = this.fileInputEl.files?.[0];
      if (file) {
        void this.handleImportFile(file);
        this.fileInputEl.value = '';
      }
    });
  }

  private syncTabUi(): void {
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-pb-tab]')), (btn) => btn.dataset.pbTab === this.activeTab);
    this.el.querySelectorAll<HTMLElement>('[data-pb-pane]').forEach((pane) => {
      pane.hidden = pane.dataset.pbPane !== this.activeTab;
    });
  }

  private syncDraftInputs(): void {
    this.titleInput.value = this.draftBundle.title;
    this.authorInput.value = this.draftBundle.author;
    this.notesInput.value = this.draftBundle.notes;
  }

  private setStatus(kind: 'ok' | 'warn' | 'error', text: string): void {
    if (!this.statusBannerEl) return;
    this.statusBannerEl.hidden = false;
    this.statusBannerEl.className = `pb-status-banner${kind === 'warn' ? ' is-warn' : kind === 'error' ? ' is-error' : ''}`;
    this.statusBannerEl.textContent = sanitizeTextLine(text, 'Status updated.', 600);
  }

  private renderLiveSummary(): void {
    const b = this.draftBundle;
    // A picture can only be taken while the 3D View is on screen behind this window, as it always is in Explorer.
    this.el.querySelector<HTMLElement>('[data-action="save-picture"]')!.style.display =
      this.opts.onSavePicture && b.ui_mode === 'explorer' ? '' : 'none';
    const ions = Array.isArray(b.sightline?.ions) ? b.sightline.ions : [];
    const impactVal = Number.isFinite(b.sightline?.impact_kpc) ? b.sightline.impact_kpc : 0;
    const ionsText =
      b.sightline?.enabled && ions.length > 0
        ? `${impactVal.toFixed(1)} kpc (${ions.map(formatIonLabel).join(', ')})`
        : 'Sightline Disabled';
    const labText = b.active_lab?.lab_id
      ? formatHumanLabel(b.active_lab.lab_id, LAB_LABELS)
      : 'Main 3D Stage';
    const modeLabel = b.ui_mode === 'explorer' ? 'Explorer' : 'Research';
    const themeLabel = b.theme === 'light' ? 'Light' : 'Dark';

    const items = [
      { label: 'Active Dataset', val: `${b.dataset.halo_id} (${b.dataset.simulation_code})` },
      { label: '3D Layer', val: formatHumanLabel(b.viewport.layer, LAYER_LABELS) },
      { label: 'Color Palette', val: formatHumanLabel(b.viewport.palette, PALETTE_LABELS) },
      { label: 'Mode & Theme', val: `${modeLabel}, ${themeLabel}` },
      { label: 'Sightline & Ions', val: ionsText },
      { label: 'Active Science Lab', val: labText },
    ];

    this.summaryGridEl.innerHTML = items
      .map(
        (it) => `
          <div class="pb-metric-card">
            <span class="pb-metric-label">${escapeHtml(it.label)}</span>
            <span class="pb-metric-val" data-tooltip="${escapeHtml(it.val)}">${escapeHtml(it.val)}</span>
          </div>
        `,
      )
      .join('');
  }

  private renderValidationState(): void {
    const rep = this.latestReport;
    const query = rep?.deep_link_query ?? buildLocalFallbackQuery(this.draftBundle);
    this.deepLinkPreviewEl.textContent = this.currentDeepLinkUrl(query);

    if (rep) {
      const fp = typeof rep.computed_fingerprint === 'string' ? rep.computed_fingerprint : '';
      const fnv = typeof rep.short_fnv1a === 'string' ? rep.short_fnv1a : 'local';
      const status = typeof rep.fingerprint_status === 'string' ? rep.fingerprint_status : 'unknown';
      this.fpHashEl.textContent = fp || 'Unavailable';
      this.fpFnvEl.textContent = `FNV-1a 64-bit: ${fnv}, Status: ${formatHumanLabel(status)}`;
      this.methodsBoxEl.textContent =
        typeof rep.reproducibility?.methods_text === 'string'
          ? rep.reproducibility.methods_text
          : '';
      this.bibtexBoxEl.textContent =
        typeof rep.reproducibility?.bibtex === 'string' ? rep.reproducibility.bibtex : '';
    } else {
      this.fpHashEl.textContent = 'Connect to local Rust server for SHA-256 verification';
      this.fpFnvEl.textContent = 'FNV-1a 64-bit: pending server check';
    }
  }

  private async validateDraftWithServer(
    announce = false,
  ): Promise<{ status: 'ok'; report: ProjectValidationReport } | { status: 'aborted' } | { status: 'error' }> {
    if (this.destroyed) return { status: 'aborted' };
    const gen = this.invalidateDraftRequests();
    const ctrl = new AbortController();
    this.draftAbortCtrl = ctrl;
    this.renderValidationState();
    try {
      const resp = await fetch(`${API_BASE}/api/project/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.draftBundle),
      });
      if (this.destroyed || ctrl.signal.aborted || gen !== this.draftGeneration) {
        return { status: 'aborted' };
      }
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const report = (await resp.json()) as ProjectValidationReport;
      if (this.destroyed || ctrl.signal.aborted || gen !== this.draftGeneration) {
        return { status: 'aborted' };
      }
      if (
        !report ||
        typeof report !== 'object' ||
        Array.isArray(report) ||
        !report.normalized ||
        typeof report.normalized !== 'object' ||
        Array.isArray(report.normalized)
      ) {
        throw new Error('Invalid validation response');
      }
      this.latestReport = report;
      this.draftBundle = report.normalized;
      this.renderLiveSummary();
      this.renderValidationState();

      if (announce) {
        if (report.valid) {
          const shortFp =
            typeof report.computed_fingerprint === 'string'
              ? report.computed_fingerprint.slice(0, 12)
              : 'local';
          const shortFnv = typeof report.short_fnv1a === 'string' ? report.short_fnv1a : 'local';
          this.setStatus(
            'ok',
            `Verified schema v${report.normalized.schema_version} bundle (SHA-256 ${shortFp}, FNV-1a ${shortFnv}).`,
          );
        } else {
          const errs = Array.isArray(report.errors) ? report.errors.join(', ') : 'Schema validation failed';
          this.setStatus('error', `Validation issues: ${errs}`);
        }
      }
      return { status: 'ok', report };
    } catch (err) {
      if (this.destroyed || ctrl.signal.aborted || gen !== this.draftGeneration) {
        return { status: 'aborted' };
      }
      if (announce) {
        const msg = sanitizeTextLine(err instanceof Error ? err.message : String(err), 'Network error', 240);
        this.setStatus('warn', `Server validation offline (${msg}); local deep-link preview remains active.`);
      }
      return { status: 'error' };
    } finally {
      if (this.draftAbortCtrl === ctrl) {
        this.draftAbortCtrl = null;
      }
    }
  }

  private async downloadCurrentBundle(): Promise<void> {
    const res = await this.validateDraftWithServer(false);
    if (res.status === 'aborted' || !this.openFlag || this.destroyed) return;
    const report = res.status === 'ok' ? res.report : this.latestReport;
    const bundle = report?.normalized ?? this.draftBundle;
    const slug = buildProjectSlug(bundle.title, 'halosight-project');
    const safeName = this.triggerTrackedDownload(
      `${slug}.cgsproj.json`,
      `${JSON.stringify(bundle, null, 2)}\n`,
      'application/json',
      'halosight-project.cgsproj.json',
    );
    const shortFp = typeof bundle.fingerprint === 'string' ? bundle.fingerprint.slice(0, 12) : '';
    this.setStatus(
      'ok',
      `Downloaded ${safeName} with fingerprint ${shortFp || 'local'}.`,
    );
    this.opts.onNotify?.('Exported .cgsproj.json bundle', safeName);
  }

  private async saveCurrentToLocalLibrary(): Promise<void> {
    const res = await this.validateDraftWithServer(false);
    if (res.status === 'aborted' || !this.openFlag || this.destroyed) return;
    const report = res.status === 'ok' ? res.report : this.latestReport;
    const bundle = report?.normalized ?? this.draftBundle;
    const shortFnv1a = typeof report?.short_fnv1a === 'string' ? report.short_fnv1a : 'local';
    const deepLinkQuery =
      typeof report?.deep_link_query === 'string'
        ? report.deep_link_query
        : buildLocalFallbackQuery(bundle);
    const record: RecentProjectRecord = {
      savedAtUtc: new Date().toISOString(),
      shortFnv1a,
      deepLinkQuery,
      bundle,
    };
    const filtered = this.recentProjects.filter(
      (r) => r.bundle.fingerprint !== bundle.fingerprint || r.bundle.title !== bundle.title,
    );
    this.recentProjects = [record, ...filtered].slice(0, 16);
    const persisted = writeRecentProjects(this.recentProjects);
    this.renderRecentProjects();
    if (persisted) {
      this.setStatus('ok', `Saved "${bundle.title}" to Local Recent Projects library.`);
      this.opts.onNotify?.('Saved project to Local Library', bundle.title);
    } else {
      this.setStatus(
        'warn',
        `Browser storage quota exceeded: "${bundle.title}" could not be persisted to Local Recent Projects. Download .cgsproj.json instead.`,
      );
      this.opts.onNotify?.('Local storage full', 'Download .cgsproj.json to save your project');
    }
  }

  /** The project link with the address fields of File, Copy Link: sightline, R, S/N, redshift. */
  private currentDeepLinkUrl(query: string): string {
    // a project picked from the library is not what the workspace shows: its link stays its own
    const live = this.draftBundle.dataset.halo_id === this.opts.captureCurrentBundle().dataset.halo_id;
    return buildSafeDeepLinkUrl(query) + (live ? store.getShareableHash() : '');
  }

  private async copyCurrentDeepLink(): Promise<void> {
    if (this.destroyed) return;
    const query = this.latestReport?.deep_link_query ?? buildLocalFallbackQuery(this.draftBundle);
    const fullUrl = this.currentDeepLinkUrl(query);
    const ok = await this.copyTextSafely(fullUrl);
    if (this.destroyed) return;
    uisfx.play(ok ? 'select' : 'click');
    this.setStatus('ok', ok ? `Copied shareable deep-link URL: ${query}` : `Shareable deep-link URL ready: ${query}`);
    this.opts.onNotify?.(ok ? 'Copied shareable deep-link URL' : 'Deep-link URL ready', query);
  }

  private renderWorkspaceSessionSummary(): void {
    if (!this.sessionMetaEl) return;
    const capture = this.opts.captureWorkspaceSession;
    if (!capture) {
      this.sessionMetaEl.innerHTML =
        '<span class="pb-pill">Workspace session capture unavailable</span>';
      return;
    }
    const session = capture();
    const digest = computeWorkspaceSessionDigest(session);
    const overrideCount = Object.keys(session.backendModeByToolkit).length;
    const pills = [
      `Object: ${session.object.name || session.object.id}`,
      `Tab: ${session.workspaceTab}`,
      `Layout: ${session.layoutMode}`,
      `Theme: ${session.theme}`,
      `Icons: ${session.iconStyle}`,
      `Logo: ${session.brandLogo}`,
      `Colormap: ${formatHumanLabel(session.colormap, PALETTE_LABELS)}`,
      `Backend Overrides: ${overrideCount}`,
      `Digest: ${digest.slice(0, 10)}`,
    ];
    this.sessionMetaEl.innerHTML = pills
      .map((label) => `<span class="pb-pill">${escapeHtml(label)}</span>`)
      .join('');
  }

  private exportWorkspaceSessionBundle(): void {
    if (!this.opts.captureWorkspaceSession) {
      this.setStatus('error', 'Workspace session export is not configured in this view.');
      return;
    }
    const session = this.opts.captureWorkspaceSession();
    const filename = buildWorkspaceSessionFilename(session);
    const serialized = serializeWorkspaceSession(session);
    const digest = computeWorkspaceSessionDigest(session);
    const safeName = this.triggerTrackedDownload(
      filename,
      serialized,
      'application/json',
      'halosight-session.halosight.json',
    );
    this.renderWorkspaceSessionSummary();
    this.setStatus(
      'ok',
      `Exported ${safeName} (schema v1, digest ${digest.slice(0, 10)}).`,
    );
    this.opts.onNotify?.('Exported workspace session bundle', safeName);
  }

  private async handleImportWorkspaceSessionFile(file: File): Promise<void> {
    if (this.destroyed) return;
    if (file.size > MAX_WORKSPACE_SESSION_BYTES) {
      const msg = `Workspace session exceeds maximum allowed size of ${Math.round(MAX_WORKSPACE_SESSION_BYTES / 1024)} KiB (${file.size} bytes).`;
      this.setStatus('error', `Rejected "${file.name}": ${msg}`);
      uisfx.play('click');
      this.opts.onNotify?.('Workspace session rejected', msg);
      return;
    }
    const gen = this.invalidateDraftRequests();
    try {
      const text = await file.text();
      if (this.destroyed || gen !== this.draftGeneration) return;
      const textBytes = new TextEncoder().encode(text).byteLength;
      if (textBytes > MAX_WORKSPACE_SESSION_BYTES) {
        const msg = `Workspace session exceeds maximum allowed size of ${Math.round(MAX_WORKSPACE_SESSION_BYTES / 1024)} KiB (${textBytes} bytes).`;
        this.setStatus('error', `Rejected "${file.name}": ${msg}`);
        uisfx.play('click');
        this.opts.onNotify?.('Workspace session rejected', msg);
        return;
      }
      await this.importWorkspaceSessionText(file.name, text, gen);
    } catch (err) {
      if (this.destroyed || gen !== this.draftGeneration) return;
      const msg = sanitizeTextLine(err instanceof Error ? err.message : String(err), 'Read error', 240);
      this.setStatus('error', `Could not read "${file.name}": ${msg}`);
      uisfx.play('click');
    }
  }

  private async importWorkspaceSessionText(
    filename: string,
    rawText: string,
    gen: number,
  ): Promise<void> {
    const parsed = parseWorkspaceSessionJson(rawText);
    if (!parsed.ok) {
      this.setStatus('error', `Rejected "${filename}": ${parsed.error}`);
      uisfx.play('click');
      this.opts.onNotify?.('Workspace session validation failed', parsed.error);
      return;
    }
    if (!this.opts.applyWorkspaceSession) {
      this.setStatus('error', 'Workspace session restore is not configured in this view.');
      return;
    }
    const summary = await this.opts.applyWorkspaceSession(parsed.session);
    if (this.destroyed || gen !== this.draftGeneration) return;
    this.latestReport = null;
    this.draftBundle = this.opts.captureCurrentBundle();
    this.syncDraftInputs();
    this.renderLiveSummary();
    this.renderValidationState();
    this.renderWorkspaceSessionSummary();
    uisfx.play('select');

    if (summary.warnings.length > 0) {
      this.setStatus(
        'warn',
        `Restored workspace session "${filename}" (digest ${parsed.digest.slice(0, 10)}) with notice: ${summary.warnings[0]}`,
      );
    } else {
      this.setStatus(
        'ok',
        `Restored workspace session "${filename}" (tab ${summary.workspaceTab}, layout ${summary.layoutMode}, digest ${parsed.digest.slice(0, 10)}).`,
      );
    }
    this.opts.onNotify?.('Restored workspace session', filename);
  }

  private async handleImportFile(file: File): Promise<void> {
    if (this.destroyed) return;
    if (file.name.trim().toLowerCase().endsWith('.halosight.json')) {
      await this.handleImportWorkspaceSessionFile(file);
      return;
    }
    if (file.size > MAX_PROJECT_BUNDLE_BYTES) {
      const msg = `Project bundle exceeds maximum allowed size of ${Math.round(MAX_PROJECT_BUNDLE_BYTES / (1024 * 1024))} MiB (${file.size} bytes).`;
      this.setStatus('error', `Rejected "${file.name}": ${msg}`);
      uisfx.play('click');
      this.opts.onNotify?.('Project bundle rejected', msg);
      return;
    }
    const gen = this.invalidateDraftRequests();
    const ctrl = new AbortController();
    this.draftAbortCtrl = ctrl;
    try {
      const text = await file.text();
      if (this.destroyed || ctrl.signal.aborted || gen !== this.draftGeneration) return;
      const textBytes = new TextEncoder().encode(text).byteLength;
      if (textBytes > MAX_PROJECT_BUNDLE_BYTES) {
        const msg = `Project bundle exceeds maximum allowed size of ${Math.round(MAX_PROJECT_BUNDLE_BYTES / (1024 * 1024))} MiB (${textBytes} bytes).`;
        this.setStatus('error', `Rejected "${file.name}": ${msg}`);
        uisfx.play('click');
        this.opts.onNotify?.('Project bundle rejected', msg);
        return;
      }
      if (isWorkspaceSessionCandidate(file.name, text)) {
        await this.importWorkspaceSessionText(file.name, text, gen);
        return;
      }
      const parsed = JSON.parse(text, (key, value) => {
        if (FORBIDDEN_JSON_KEYS.has(key)) {
          throw new Error(`Forbidden key "${key}"`);
        }
        return value;
      }) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Project bundle root must be a JSON object');
      }
      const resp = await fetch(`${API_BASE}/api/project/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(parsed),
      });
      if (this.destroyed || ctrl.signal.aborted || gen !== this.draftGeneration) return;
      if (!resp.ok) {
        throw new Error(`Server returned HTTP ${resp.status}`);
      }
      const report = (await resp.json()) as ProjectValidationReport;
      if (this.destroyed || ctrl.signal.aborted || gen !== this.draftGeneration) return;
      if (
        !report ||
        typeof report !== 'object' ||
        Array.isArray(report) ||
        report.valid === false ||
        (Array.isArray(report.errors) && report.errors.length > 0) ||
        !report.normalized ||
        typeof report.normalized !== 'object' ||
        Array.isArray(report.normalized)
      ) {
        const errDetail =
          Array.isArray(report?.errors) && report.errors.length > 0
            ? report.errors.join('; ')
            : 'Bundle failed schema validation';
        this.setStatus('error', `Rejected "${file.name}": ${errDetail}`);
        uisfx.play('click');
        this.opts.onNotify?.('Project bundle validation failed', errDetail);
        return;
      }
      const normalizedBundle = report.normalized;
      const warnings = Array.isArray(report.warnings) ? report.warnings : [];
      const shortFp =
        typeof report.computed_fingerprint === 'string'
          ? report.computed_fingerprint.slice(0, 12)
          : 'local';
      this.latestReport = report;
      this.draftBundle = normalizedBundle;
      this.syncDraftInputs();
      this.renderLiveSummary();
      this.renderValidationState();

      if (report.tamper_detected) {
        this.setStatus(
          'warn',
          `Loaded "${normalizedBundle.title}" with integrity warning: fingerprint did not match file contents and was re-stamped (${shortFp}).`,
        );
      } else if (warnings.length > 0) {
        this.setStatus(
          'warn',
          `Restored "${normalizedBundle.title}" with ${warnings.length} clamped field(s): ${warnings[0]}`,
        );
      } else {
        this.setStatus(
          'ok',
          `Verified & restored "${normalizedBundle.title}" (SHA-256 ${shortFp}).`,
        );
      }

      await this.opts.applyProjectBundle(normalizedBundle, { openLab: false });
      if (this.destroyed || ctrl.signal.aborted || gen !== this.draftGeneration) return;
      uisfx.play('select');
      this.opts.onNotify?.('Restored project bundle', normalizedBundle.title);
    } catch (err) {
      if (this.destroyed || ctrl.signal.aborted || gen !== this.draftGeneration) return;
      const msg = sanitizeTextLine(err instanceof Error ? err.message : String(err), 'Import error', 240);
      this.setStatus('error', `Could not import "${file.name}": ${msg}`);
      uisfx.play('click');
    } finally {
      if (this.draftAbortCtrl === ctrl) {
        this.draftAbortCtrl = null;
      }
    }
  }

  private async loadTemplatesFromServer(): Promise<void> {
    if (this.destroyed || !this.openFlag) return;
    this.templatesAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.templatesAbortCtrl = ctrl;
    this.templatesGridEl.innerHTML = '<div class="pb-recent-sub">Loading curated starter projects...</div>';
    try {
      const resp = await fetch(`${API_BASE}/api/project/templates`, {
        signal: ctrl.signal,
      });
      if (this.destroyed || ctrl.signal.aborted || this.templatesAbortCtrl !== ctrl || !this.openFlag) {
        return;
      }
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = (await resp.json()) as { templates?: unknown };
      if (this.destroyed || ctrl.signal.aborted || this.templatesAbortCtrl !== ctrl || !this.openFlag) {
        return;
      }
      this.templates = Array.isArray(payload?.templates)
        ? payload.templates
            .map((t) => sanitizeTemplateEntry(t))
            .filter((t): t is ProjectTemplateEntry => t !== null)
        : [];
      this.templatesLoaded = true;
      this.renderTemplates();
    } catch {
      if (this.destroyed || ctrl.signal.aborted || this.templatesAbortCtrl !== ctrl || !this.openFlag) {
        return;
      }
      this.templatesGridEl.innerHTML =
        '<div class="pb-recent-sub">Starter project templates require a running HaloSight server.</div>';
    } finally {
      if (this.templatesAbortCtrl === ctrl) {
        this.templatesAbortCtrl = null;
      }
    }
  }

  private renderTemplates(): void {
    if (this.templates.length === 0) {
      this.templatesGridEl.innerHTML = '<div class="pb-recent-sub">No starter project templates available.</div>';
      return;
    }

    this.templatesGridEl.innerHTML = this.templates
      .map((tpl) => {
        const b = tpl.bundle;
        const pills: string[] = [
          b.dataset.simulation_code,
          formatHumanLabel(b.viewport.layer, LAYER_LABELS),
          formatHumanLabel(b.viewport.palette, PALETTE_LABELS),
        ];
        if (b.viewport.adaptive_svo_enabled) pills.push('Adaptive SVO');
        if (b.active_lab?.lab_id) pills.push(formatHumanLabel(b.active_lab.lab_id, LAB_LABELS));

        return `
          <article class="pb-template-card" data-template-card="${escapeHtml(tpl.template_id)}">
            <div class="pb-card-top">
              <span class="pb-badge">${escapeHtml(tpl.scale_badge)}</span>
              <span class="pb-card-cat">${escapeHtml(tpl.category)}</span>
            </div>
            <h4 class="pb-card-title">${escapeHtml(tpl.name)}</h4>
            <p class="pb-card-desc">${escapeHtml(tpl.summary)}</p>
            <div class="pb-pill-row">
              ${pills.map((p) => `<span class="pb-pill">${escapeHtml(p)}</span>`).join('')}
            </div>
            <div class="pb-btn-row" style="margin-top:auto;padding-top:4px;">
              <button type="button" class="pb-btn pb-btn-sm pb-btn-primary" data-load-template="${escapeHtml(tpl.template_id)}">
                <span>Load Project</span>
              </button>
              <button type="button" class="pb-btn pb-btn-sm" data-copy-template-link="${escapeHtml(tpl.template_id)}">
                <span>Copy Deep Link</span>
              </button>
            </div>
          </article>
        `;
      })
      .join('');

    this.templatesGridEl.querySelectorAll<HTMLButtonElement>('[data-load-template]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tid = btn.dataset.loadTemplate!;
        const tpl = this.templates.find((t) => t.template_id === tid);
        if (!tpl) return;
        uisfx.play('select');
        this.invalidateDraftRequests();
        this.latestReport = null;
        this.draftBundle = structuredClone(tpl.bundle);
        this.syncDraftInputs();
        this.renderLiveSummary();
        const shouldOpenLab = Boolean(tpl.bundle.active_lab?.lab_id);
        void Promise.resolve(this.opts.applyProjectBundle(tpl.bundle, { openLab: shouldOpenLab })).catch(
          (err) => {
            if (!this.destroyed) {
              this.setStatus(
                'error',
                `Could not load starter template "${tpl.name}": ${sanitizeTextLine(err instanceof Error ? err.message : String(err), 'Apply failed', 240)}`,
              );
            }
          },
        );
        this.opts.onNotify?.('Loaded starter project', tpl.name);
        if (shouldOpenLab) {
          this.close({ silent: true });
        } else {
          void this.validateDraftWithServer(false);
          this.activeTab = 'save-restore';
          this.syncTabUi();
          const shortFp =
            typeof tpl.bundle.fingerprint === 'string' ? tpl.bundle.fingerprint.slice(0, 12) : 'local';
          this.setStatus('ok', `Loaded starter template "${tpl.name}" (SHA-256 ${shortFp}).`);
        }
      });
    });

    this.templatesGridEl.querySelectorAll<HTMLButtonElement>('[data-copy-template-link]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tid = btn.dataset.copyTemplateLink!;
        const tpl = this.templates.find((t) => t.template_id === tid);
        if (!tpl) return;
        const fullUrl = buildSafeDeepLinkUrl(tpl.deep_link_query);
        void this.copyTextSafely(fullUrl).then((ok) => {
          if (this.destroyed) return;
          uisfx.play(ok ? 'select' : 'click');
          this.opts.onNotify?.(ok ? 'Copied template deep link' : 'Deep link ready', tpl.name);
        });
      });
    });
  }

  private renderRecentProjects(): void {
    if (this.recentProjects.length === 0) {
      this.recentListEl.innerHTML =
        '<div class="pb-recent-sub">No local saved projects yet. Click "Save to Local Library" in Tab 1 to bookmark your current Studio session.</div>';
      return;
    }

    this.recentListEl.innerHTML = this.recentProjects
      .map((rec, idx) => {
        const savedIso = typeof rec.savedAtUtc === 'string' ? rec.savedAtUtc : '';
        const savedDate = savedIso ? savedIso.slice(0, 19).replace('T', ' ') + ' UTC' : 'Unknown date';
        const shortFp =
          typeof rec.bundle.fingerprint === 'string' && rec.bundle.fingerprint
            ? rec.bundle.fingerprint.slice(0, 10)
            : rec.shortFnv1a;
        return `
          <div class="pb-recent-row" data-recent-idx="${idx}">
            <div class="pb-recent-meta">
              <span class="pb-recent-title">${escapeHtml(rec.bundle.title)}</span>
              <span class="pb-recent-sub mono">${escapeHtml(rec.bundle.dataset.halo_id)}, ${escapeHtml(formatHumanLabel(rec.bundle.viewport.layer, LAYER_LABELS))}, #${escapeHtml(shortFp)}, ${escapeHtml(savedDate)}</span>
            </div>
            <div class="pb-btn-row">
              <button type="button" class="pb-btn pb-btn-sm pb-btn-primary" data-recent-restore="${idx}">Restore</button>
              <button type="button" class="pb-btn pb-btn-sm" data-recent-export="${idx}">Export</button>
              <button type="button" class="pb-btn pb-btn-sm pb-btn-danger" data-recent-delete="${idx}">Delete</button>
            </div>
          </div>
        `;
      })
      .join('');

    this.recentListEl.querySelectorAll<HTMLButtonElement>('[data-recent-restore]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.recentRestore);
        const rec = this.recentProjects[idx];
        if (!rec) return;
        uisfx.play('select');
        this.invalidateDraftRequests();
        this.latestReport = null;
        this.draftBundle = structuredClone(rec.bundle);
        this.syncDraftInputs();
        this.renderLiveSummary();
        void this.validateDraftWithServer(false);
        void Promise.resolve(this.opts.applyProjectBundle(rec.bundle, { openLab: false })).catch(
          (err) => {
            if (!this.destroyed) {
              this.setStatus(
                'error',
                `Could not restore local project "${rec.bundle.title}": ${sanitizeTextLine(err instanceof Error ? err.message : String(err), 'Restore failed', 240)}`,
              );
            }
          },
        );
        this.activeTab = 'save-restore';
        this.syncTabUi();
        this.setStatus('ok', `Restored local project "${rec.bundle.title}".`);
        this.opts.onNotify?.('Restored local project', rec.bundle.title);
      });
    });

    this.recentListEl.querySelectorAll<HTMLButtonElement>('[data-recent-export]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.recentExport);
        const rec = this.recentProjects[idx];
        if (!rec) return;
        uisfx.play('click');
        const slug = buildProjectSlug(rec.bundle.title, 'saved-project');
        const safeName = this.triggerTrackedDownload(
          `${slug}.cgsproj.json`,
          `${JSON.stringify(rec.bundle, null, 2)}\n`,
          'application/json',
          'saved-project.cgsproj.json',
        );
        this.opts.onNotify?.('Exported saved project', safeName);
      });
    });

    this.recentListEl.querySelectorAll<HTMLButtonElement>('[data-recent-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.recentDelete);
        if (!Number.isInteger(idx) || idx < 0 || idx >= this.recentProjects.length) return;
        uisfx.play('click');
        this.recentProjects.splice(idx, 1);
        const persisted = writeRecentProjects(this.recentProjects);
        this.renderRecentProjects();
        if (!persisted) {
          this.setStatus('warn', 'Could not persist deletion to browser storage.');
        }
      });
    });
  }

  private async exportCitationFile(format: 'bibtex' | 'markdown'): Promise<void> {
    if (this.destroyed || !this.openFlag) return;
    this.citationAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.citationAbortCtrl = ctrl;
    const fallbackFilename =
      format === 'bibtex' ? 'halosight_reproducibility.bib' : 'halosight_reproducibility.md';
    try {
      const resp = await fetch(`${API_BASE}/api/project/export-citation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          format,
          bundle: this.latestReport?.normalized ?? this.draftBundle,
        }),
      });
      if (this.destroyed || ctrl.signal.aborted || this.citationAbortCtrl !== ctrl || !this.openFlag) {
        return;
      }
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as { filename?: unknown; content?: unknown };
      if (this.destroyed || ctrl.signal.aborted || this.citationAbortCtrl !== ctrl || !this.openFlag) {
        return;
      }
      if (!data || typeof data !== 'object' || typeof data.content !== 'string') {
        throw new Error('Invalid citation export response');
      }
      const safeName = this.triggerTrackedDownload(
        data.filename as string,
        data.content,
        format === 'bibtex' ? 'application/x-bibtex' : 'text/markdown',
        fallbackFilename,
      );
      this.opts.onNotify?.(
        format === 'bibtex' ? 'Downloaded BibTeX citations' : 'Downloaded Reproducibility Card',
        safeName,
      );
    } catch {
      if (this.destroyed || ctrl.signal.aborted || this.citationAbortCtrl !== ctrl || !this.openFlag) {
        return;
      }
      const fallback =
        format === 'bibtex'
          ? this.latestReport?.reproducibility?.bibtex ?? ''
          : this.latestReport?.reproducibility?.markdown ?? '';
      if (fallback) {
        this.triggerTrackedDownload(
          fallbackFilename,
          fallback,
          'text/plain',
          fallbackFilename,
        );
      } else {
        this.setStatus('warn', `Could not export ${format === 'bibtex' ? 'BibTeX' : 'Markdown'} citation file while server is offline.`);
      }
    } finally {
      if (this.citationAbortCtrl === ctrl) {
        this.citationAbortCtrl = null;
      }
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.close({ silent: true });
    this.abortAuxRequests();
    this.clearRevokeTimers();
    this.unbindBackdropGuard?.();
    this.unbindBackdropGuard = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.el.remove();
  }
}

export function resolveCatalogObjectById(id: string | null | undefined) {
  if (!id) return null;
  const clean = id.trim();
  if (!clean) return null;
  const st = store.get();
  const all = [...st.nativeSnapshots, ...CATALOG_OBJECTS];
  return (
    all.find((o) => o.id === clean) ??
    all.find((o) => o.id.toLowerCase() === clean.toLowerCase()) ??
    all.find((o) => o.rawId?.toLowerCase() === clean.toLowerCase()) ??
    null
  );
}
