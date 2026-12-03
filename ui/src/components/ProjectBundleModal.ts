import { API_BASE } from '../api/client';
import { bindRovingTablist } from '../lib/rovingTablist';
import { APP_VERSION, CATALOG_OBJECTS, ensureFullCatalogLoaded, isFullCatalogLoaded } from '../data/catalog';
import {
  buildLocalFallbackQuery,
  buildProjectSlug,
  type CgsProjectBundle,
  isValidColormapId,
  isValidFieldId,
  isValidThemeMode,
  isValidUiMode,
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
  applyProjectBundle: (bundle: CgsProjectBundle, opts?: { openLab?: boolean }) => void;
  captureWorkspaceSession?: () => WorkspaceSessionBundleV1;
  applyWorkspaceSession?: (
    session: WorkspaceSessionBundleV1,
  ) => WorkspaceSessionRestoreSummary | Promise<WorkspaceSessionRestoreSummary>;
  onCopyText: (text: string) => Promise<boolean>;
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const RECENT_PROJECTS_STORAGE_KEY = 'cgs_recent_projects_v1';
const STYLE_ID = 'cgs-project-bundle-modal-styles';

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
  'gw-smbh': 'GW SMBH Binary Merger Studio',
  'proto-disk': 'Protoplanetary Disks & ALMA Lab',
  transients: 'Transients & Kilonovae Studio',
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

function buildAbsoluteDeepLink(query: string): string {
  const cleanQuery = query.startsWith('?') ? query : `?${query}`;
  if (typeof window === 'undefined') return cleanQuery;
  const origin =
    window.location.origin && window.location.origin !== 'null'
      ? window.location.origin
      : 'http://127.0.0.1:8795';
  const pathname = window.location.pathname || '/';
  return `${origin}${pathname}${cleanQuery}`;
}

function triggerFileDownload(filename: string, content: string, mime = 'application/json'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
      const savedAtUtc =
        typeof rec.savedAtUtc === 'string' && rec.savedAtUtc.trim().length > 0
          ? rec.savedAtUtc.trim()
          : bundle.created_utc || new Date(0).toISOString();
      const shortFnv1a =
        typeof rec.shortFnv1a === 'string' && rec.shortFnv1a.trim().length > 0
          ? rec.shortFnv1a.trim().slice(0, 32)
          : 'local';
      const deepLinkQuery =
        typeof rec.deepLinkQuery === 'string' && rec.deepLinkQuery.trim().length > 0
          ? rec.deepLinkQuery.trim()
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

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .pb-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal, 200);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 20px;
      background: rgba(6, 8, 14, 0.72);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
    }
    .pb-backdrop.open {
      display: flex;
    }
    [data-theme='light'] .pb-backdrop {
      background: var(--modal-scrim);
    }
    .pb-card {
      width: min(1040px, 95vw);
      max-height: min(860px, 92vh);
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      overflow: hidden;
      background: var(--bg-glass-strong);
      backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur);
      border: 1px solid var(--border-strong);
      box-shadow: var(--shadow-modal), var(--glass-specular);
      color: var(--text-primary);
    }

    .pb-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 14px 20px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      flex-shrink: 0;
    }
    .pb-header-left {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .pb-header-icon {
      width: 26px;
      height: 26px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .pb-title-wrap {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .pb-title {
      margin: 0;
      font-size: 16px;
      font-weight: 680;
      letter-spacing: -0.012em;
      line-height: 1.25;
      color: var(--text-primary);
    }
    .pb-subtitle {
      font-size: 11.5px;
      color: var(--text-muted);
    }
    .pb-header-right {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
    }
    .pb-schema-pill {
      font-size: 11px;
      font-weight: 600;
      padding: 3px 9px;
      border-radius: 999px;
      background: rgba(56, 189, 248, 0.12);
      border: 1px solid rgba(56, 189, 248, 0.3);
      color: #7dd3fc;
      white-space: nowrap;
    }
    [data-theme='light'] .pb-schema-pill {
      background: rgba(2, 132, 199, 0.09);
      border-color: rgba(2, 132, 199, 0.28);
      color: #0369a1;
    }
    .pb-close-btn {
      width: 30px;
      height: 30px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.13));
      background: transparent;
      color: var(--text-secondary, #cbd5e1);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }
    .pb-close-btn:hover {
      background: rgba(255, 255, 255, 0.08);
      color: #ffffff;
    }
    [data-theme='light'] .pb-close-btn {
      color: #334155;
      border-color: rgba(15, 23, 42, 0.15);
    }
    [data-theme='light'] .pb-close-btn:hover {
      background: rgba(15, 23, 42, 0.06);
      color: #0f172a;
    }

    .pb-tabs {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 10px 20px;
      border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.08));
      background: rgba(255, 255, 255, 0.015);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    [data-theme='light'] .pb-tabs {
      background: #f8fafc;
      border-bottom-color: rgba(15, 23, 42, 0.1);
    }
    .pb-tab-btn {
      height: 32px;
      padding: 0 13px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary, #cbd5e1);
      font-size: 12.5px;
      font-weight: 580;
      cursor: pointer;
      transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
    }
    .pb-tab-btn:hover {
      background: rgba(255, 255, 255, 0.05);
      color: var(--text-primary, #f8fafc);
    }
    .pb-tab-btn.active {
      background: rgba(234, 179, 8, 0.16);
      border-color: rgba(234, 179, 8, 0.45);
      color: var(--gold, #eab308);
      font-weight: 660;
    }
    [data-theme='light'] .pb-tab-btn {
      color: #475569;
    }
    [data-theme='light'] .pb-tab-btn:hover {
      background: rgba(15, 23, 42, 0.05);
      color: #0f172a;
    }
    [data-theme='light'] .pb-tab-btn.active {
      background: rgba(154, 101, 8, 0.12);
      border-color: rgba(154, 101, 8, 0.42);
      color: #8a5804;
    }

    .pb-body {
      padding: 18px 20px 20px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 16px;
      min-height: 0;
      flex: 1 1 auto;
    }
    .pb-pane[hidden] {
      display: none !important;
    }

    .pb-grid-2 {
      display: grid;
      grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
      gap: 16px;
    }
    @media (max-width: 820px) {
      .pb-grid-2 {
        grid-template-columns: 1fr;
      }
    }

    .pb-panel {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 14px 16px;
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.025);
      border: 1px solid rgba(255, 255, 255, 0.09);
    }
    [data-theme='light'] .pb-panel {
      background: #ffffff;
      border-color: rgba(15, 23, 42, 0.11);
      box-shadow: 0 2px 10px rgba(15, 23, 42, 0.04);
    }

    .pb-section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .pb-section-title {
      margin: 0;
      font-size: 13px;
      font-weight: 660;
      letter-spacing: 0.01em;
      color: var(--text-primary, #f8fafc);
    }
    [data-theme='light'] .pb-section-title {
      color: #0f172a;
    }
    .pb-kicker {
      font-size: 10.5px;
      font-weight: 660;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--gold, #eab308);
    }
    [data-theme='light'] .pb-kicker {
      color: #9a6508;
    }

    .pb-summary-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .pb-metric-card {
      padding: 8px 10px;
      border-radius: 9px;
      background: rgba(255, 255, 255, 0.03);
      border: 1px solid rgba(255, 255, 255, 0.08);
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    [data-theme='light'] .pb-metric-card {
      background: #f8fafc;
      border-color: rgba(15, 23, 42, 0.09);
    }
    .pb-metric-label {
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted, #94a3b8);
    }
    [data-theme='light'] .pb-metric-label {
      color: #64748b;
    }
    .pb-metric-val {
      font-size: 12px;
      font-weight: 620;
      color: var(--text-primary, #f1f5f9);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    [data-theme='light'] .pb-metric-val {
      color: #0f172a;
    }

    .pb-form-row {
      display: grid;
      grid-template-columns: 1.2fr 0.8fr;
      gap: 10px;
    }
    .pb-field {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .pb-label {
      font-size: 11px;
      font-weight: 600;
      color: var(--text-secondary, #cbd5e1);
    }
    [data-theme='light'] .pb-label {
      color: #334155;
    }
    .pb-input,
    .pb-textarea {
      width: 100%;
      box-sizing: border-box;
      border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(9, 11, 18, 0.72);
      color: var(--text-primary, #f8fafc);
      font-size: 12.5px;
      padding: 8px 10px;
      font-family: inherit;
    }
    .pb-textarea {
      resize: vertical;
      min-height: 58px;
    }
    .pb-input:focus,
    .pb-textarea:focus {
      border-color: var(--gold, #eab308);
    }
    .pb-input:focus:not(:focus-visible),
    .pb-textarea:focus:not(:focus-visible) {
      outline: none;
    }
    .pb-input:focus-visible,
    .pb-textarea:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 1px;
      box-shadow: 0 0 0 3px var(--focus-ring-soft);
    }
    [data-theme='light'] .pb-input,
    [data-theme='light'] .pb-textarea {
      background: #f8fafc;
      border-color: rgba(15, 23, 42, 0.16);
      color: #0f172a;
    }
    [data-theme='light'] .pb-input:focus,
    [data-theme='light'] .pb-textarea:focus {
      border-color: #9a6508;
      background: #ffffff;
    }

    .pb-btn-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
    .pb-btn {
      height: 34px;
      padding: 0 13px;
      border-radius: 8px;
      font-size: 12px;
      font-weight: 620;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: rgba(255, 255, 255, 0.05);
      color: var(--text-primary, #f8fafc);
      transition: transform 120ms ease, filter 120ms ease, border-color 120ms ease;
    }
    .pb-btn:hover {
      transform: translateY(-1px);
      border-color: var(--gold, #eab308);
    }
    [data-theme='light'] .pb-btn {
      background: #ffffff;
      border-color: rgba(15, 23, 42, 0.18);
      color: #0f172a;
    }
    [data-theme='light'] .pb-btn:hover {
      border-color: #9a6508;
    }
    .pb-btn-primary {
      background: var(--gold, #eab308);
      color: #090b10;
      border-color: rgba(255, 255, 255, 0.25);
    }
    .pb-btn-primary:hover {
      filter: brightness(1.06);
      border-color: rgba(255, 255, 255, 0.35);
    }
    [data-theme='light'] .pb-btn-primary {
      background: #9a6508;
      color: #ffffff;
      border-color: rgba(154, 101, 8, 0.5);
    }
    .pb-btn-sm {
      height: 28px;
      padding: 0 10px;
      font-size: 11.5px;
      border-radius: 7px;
    }
    .pb-btn-danger {
      color: #fca5a5;
      border-color: rgba(239, 68, 68, 0.32);
    }
    [data-theme='light'] .pb-btn-danger {
      color: #b91c1c;
      border-color: rgba(185, 28, 28, 0.28);
    }

    .pb-url-box {
      padding: 9px 11px;
      border-radius: 9px;
      background: rgba(9, 11, 18, 0.78);
      border: 1px solid rgba(255, 255, 255, 0.11);
      font-size: 11.5px;
      line-height: 1.45;
      color: #7dd3fc;
      word-break: break-all;
    }
    [data-theme='light'] .pb-url-box {
      background: #f1f5f9;
      border-color: rgba(15, 23, 42, 0.12);
      color: #0369a1;
    }

    .pb-dropzone {
      border: 1.5px dashed rgba(234, 179, 8, 0.42);
      border-radius: 11px;
      padding: 18px 14px;
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 7px;
      background: rgba(234, 179, 8, 0.04);
      transition: background 140ms ease, border-color 140ms ease;
      cursor: pointer;
    }
    .pb-dropzone.is-dragover {
      background: rgba(234, 179, 8, 0.14);
      border-color: var(--gold, #eab308);
    }
    [data-theme='light'] .pb-dropzone {
      border-color: rgba(154, 101, 8, 0.38);
      background: rgba(154, 101, 8, 0.04);
    }
    .pb-dropzone-title {
      font-size: 12.5px;
      font-weight: 640;
      color: var(--text-primary, #f8fafc);
    }
    [data-theme='light'] .pb-dropzone-title {
      color: #0f172a;
    }
    .pb-dropzone-sub {
      font-size: 11.5px;
      color: var(--text-muted, #94a3b8);
      max-width: 340px;
    }
    [data-theme='light'] .pb-dropzone-sub {
      color: #475569;
    }

    .pb-status-banner {
      padding: 9px 12px;
      border-radius: 9px;
      font-size: 12px;
      line-height: 1.45;
      border: 1px solid rgba(34, 197, 94, 0.35);
      background: rgba(34, 197, 94, 0.1);
      color: #bbf7d0;
    }
    .pb-status-banner.is-warn {
      border-color: rgba(234, 179, 8, 0.45);
      background: rgba(234, 179, 8, 0.11);
      color: #fef08a;
    }
    .pb-status-banner.is-error {
      border-color: rgba(239, 68, 68, 0.45);
      background: rgba(239, 68, 68, 0.12);
      color: #fecaca;
    }
    [data-theme='light'] .pb-status-banner {
      background: #ecfdf5;
      border-color: #86efac;
      color: #166534;
    }
    [data-theme='light'] .pb-status-banner.is-warn {
      background: #fefce8;
      border-color: #fde047;
      color: #854d0e;
    }
    [data-theme='light'] .pb-status-banner.is-error {
      background: #fef2f2;
      border-color: #fca5a5;
      color: #991b1b;
    }

    .pb-template-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
    }
    @media (max-width: 780px) {
      .pb-template-grid {
        grid-template-columns: 1fr;
      }
    }
    .pb-template-card {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 13px 14px;
      border-radius: 11px;
      background: rgba(255, 255, 255, 0.03);
      border: 1px solid rgba(255, 255, 255, 0.1);
      transition: border-color 140ms ease, transform 140ms ease;
    }
    .pb-template-card:hover {
      border-color: rgba(234, 179, 8, 0.5);
      transform: translateY(-1px);
    }
    [data-theme='light'] .pb-template-card {
      background: #ffffff;
      border-color: rgba(15, 23, 42, 0.12);
    }
    [data-theme='light'] .pb-template-card:hover {
      border-color: #9a6508;
    }
    .pb-card-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .pb-badge {
      font-size: 10.5px;
      font-weight: 660;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid rgba(234, 179, 8, 0.4);
      background: rgba(234, 179, 8, 0.12);
      color: var(--gold, #eab308);
      white-space: nowrap;
    }
    [data-theme='light'] .pb-badge {
      background: rgba(154, 101, 8, 0.1);
      border-color: rgba(154, 101, 8, 0.35);
      color: #8a5804;
    }
    .pb-card-cat {
      font-size: 11px;
      color: var(--text-muted, #94a3b8);
    }
    [data-theme='light'] .pb-card-cat {
      color: #64748b;
    }
    .pb-card-title {
      margin: 0;
      font-size: 13.5px;
      font-weight: 660;
      line-height: 1.3;
      color: var(--text-primary, #f8fafc);
    }
    [data-theme='light'] .pb-card-title {
      color: #0f172a;
    }
    .pb-card-desc {
      margin: 0;
      font-size: 12px;
      line-height: 1.46;
      color: var(--text-secondary, #cbd5e1);
    }
    [data-theme='light'] .pb-card-desc {
      color: #334155;
    }
    .pb-pill-row {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }
    .pb-pill {
      font-size: 10.5px;
      padding: 2px 7px;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.1);
      color: var(--text-secondary, #cbd5e1);
    }
    [data-theme='light'] .pb-pill {
      background: #f1f5f9;
      border-color: rgba(15, 23, 42, 0.1);
      color: #334155;
    }

    .pb-recent-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .pb-recent-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 12px;
      border-radius: 9px;
      background: rgba(255, 255, 255, 0.025);
      border: 1px solid rgba(255, 255, 255, 0.09);
      flex-wrap: wrap;
    }
    [data-theme='light'] .pb-recent-row {
      background: #f8fafc;
      border-color: rgba(15, 23, 42, 0.1);
    }
    .pb-recent-meta {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .pb-recent-title {
      font-size: 12.5px;
      font-weight: 640;
      color: var(--text-primary, #f8fafc);
    }
    [data-theme='light'] .pb-recent-title {
      color: #0f172a;
    }
    .pb-recent-sub {
      font-size: 11px;
      color: var(--text-muted, #94a3b8);
    }
    [data-theme='light'] .pb-recent-sub {
      color: #475569;
    }

    .pb-fp-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 12px 14px;
      border-radius: 10px;
      background: rgba(34, 197, 94, 0.08);
      border: 1px solid rgba(34, 197, 94, 0.3);
    }
    [data-theme='light'] .pb-fp-bar {
      background: #ecfdf5;
      border-color: #86efac;
    }
    .pb-fp-hash {
      font-size: 11.5px;
      word-break: break-all;
      color: #86efac;
    }
    [data-theme='light'] .pb-fp-hash {
      color: #166534;
    }
    .pb-code-block {
      margin: 0;
      padding: 12px 14px;
      border-radius: 10px;
      background: rgba(7, 9, 15, 0.85);
      border: 1px solid rgba(255, 255, 255, 0.1);
      color: #e2e8f0;
      font-size: 11.5px;
      line-height: 1.5;
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 220px;
      overflow-y: auto;
    }
    [data-theme='light'] .pb-code-block {
      background: #f8fafc;
      border-color: rgba(15, 23, 42, 0.12);
      color: #1e293b;
    }
    .pb-methods-box {
      padding: 12px 14px;
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.03);
      border: 1px solid rgba(255, 255, 255, 0.09);
      font-size: 12.5px;
      line-height: 1.58;
      color: var(--text-primary, #f1f5f9);
    }
    [data-theme='light'] .pb-methods-box {
      background: #f8fafc;
      border-color: rgba(15, 23, 42, 0.11);
      color: #1e293b;
    }
  
    @media (prefers-reduced-motion: reduce) {
      .pb-tab-btn,
      .pb-btn,
      .pb-dropzone,
      .pb-template-card {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export class ProjectBundleModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private openFlag = false;
  private activeTab: ProjectBundleTabId = 'save-restore';
  private draftBundle: CgsProjectBundle;
  private latestReport: ProjectValidationReport | null = null;
  private templates: ProjectTemplateEntry[] = [];
  private templatesLoaded = false;
  private recentProjects: RecentProjectRecord[] = [];
  private draftAbortCtrl: AbortController | null = null;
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
    ensureStyles();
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
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.openFlag = true;
    if (!isFullCatalogLoaded()) {
      void ensureFullCatalogLoaded();
    }
    this.activeTab = initialTab;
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

  close(opts?: { silent?: boolean }): void {
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.invalidateDraftRequests();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  dispose(): void {
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.openFlag = false;
    this.invalidateDraftRequests();
  }

  private invalidateDraftRequests(): number {
    this.draftAbortCtrl?.abort();
    this.draftAbortCtrl = null;
    this.draftGeneration += 1;
    return this.draftGeneration;
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="pb-card" role="dialog" aria-modal="true" aria-label="Project Bundler and Reproducibility Studio" tabindex="-1">
        <header class="pb-header">
          <div class="pb-header-left">
            <span class="pb-header-icon" aria-hidden="true">${renderShellGlassIcon('rail-layers', 24)}</span>
            <div class="pb-title-wrap">
              <h2 class="pb-title">Project Bundler &amp; Reproducibility Studio</h2>
              <span class="pb-subtitle">Versioned .cgsproj.json snapshots, shareable deep-link URLs, starter projects &amp; JOSS / ApJ citations</span>
            </div>
          </div>
          <div class="pb-header-right">
            <span class="pb-schema-pill mono">Schema v1.0 | CGS v${escapeHtml(APP_VERSION)}</span>
            <button type="button" class="pb-close-btn" data-action="close" aria-label="Close Project Bundler">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="pb-tabs" role="tablist" aria-label="Project Bundler sections">
          <button type="button" class="pb-tab-btn active" role="tab" data-pb-tab="save-restore" aria-selected="true">
            1. Save, Restore &amp; Deep Link
          </button>
          <button type="button" class="pb-tab-btn" role="tab" data-pb-tab="templates" aria-selected="false">
            2. Starter Templates &amp; Recent Projects
          </button>
          <button type="button" class="pb-tab-btn" role="tab" data-pb-tab="reproducibility" aria-selected="false">
            3. JOSS / ApJ Reproducibility Card
          </button>
        </nav>

        <div class="pb-body">
          <!-- Tab 1: Save, Restore & Deep Link -->
          <section class="pb-pane" data-pb-pane="save-restore">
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
          <section class="pb-pane" data-pb-pane="templates" hidden>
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
          <section class="pb-pane" data-pb-pane="reproducibility" hidden>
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
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.close();
    });

    bindRovingTablist(this.el.querySelector<HTMLElement>('.pb-tabs[role="tablist"]'));
    this.el.querySelectorAll<HTMLButtonElement>('[data-pb-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.pbTab as ProjectBundleTabId;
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
      void this.opts.onCopyText(fp).then((ok) => {
        uisfx.play(ok ? 'select' : 'click');
        this.opts.onNotify?.(ok ? 'Copied SHA-256 digest' : 'Digest ready', fp.slice(0, 16));
      });
    });

    this.el.querySelector('[data-action="copy-methods"]')?.addEventListener('click', () => {
      const text = this.latestReport?.reproducibility.methods_text ?? '';
      if (!text) return;
      void this.opts.onCopyText(text).then((ok) => {
        uisfx.play(ok ? 'select' : 'click');
        this.opts.onNotify?.(ok ? 'Copied JOSS / ApJ Methods paragraph' : 'Methods text ready');
      });
    });

    this.el.querySelector('[data-action="copy-bibtex"]')?.addEventListener('click', () => {
      const bib = this.latestReport?.reproducibility.bibtex ?? '';
      if (!bib) return;
      void this.opts.onCopyText(bib).then((ok) => {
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
    this.el.querySelectorAll<HTMLButtonElement>('[data-pb-tab]').forEach((btn) => {
      const active = btn.dataset.pbTab === this.activeTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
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
    this.statusBannerEl.hidden = false;
    this.statusBannerEl.className = `pb-status-banner${kind === 'warn' ? ' is-warn' : kind === 'error' ? ' is-error' : ''}`;
    this.statusBannerEl.textContent = text;
  }

  private renderLiveSummary(): void {
    const b = this.draftBundle;
    const ionsText =
      b.sightline.enabled && b.sightline.ions.length > 0
        ? `${b.sightline.impact_kpc.toFixed(1)} kpc (${b.sightline.ions.map(formatIonLabel).join(', ')})`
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
      { label: 'Mode & Theme', val: `${modeLabel} | ${themeLabel}` },
      { label: 'Sightline & Ions', val: ionsText },
      { label: 'Active Science Lab', val: labText },
    ];

    this.summaryGridEl.innerHTML = items
      .map(
        (it) => `
          <div class="pb-metric-card">
            <span class="pb-metric-label">${escapeHtml(it.label)}</span>
            <span class="pb-metric-val" title="${escapeHtml(it.val)}">${escapeHtml(it.val)}</span>
          </div>
        `,
      )
      .join('');
  }

  private renderValidationState(): void {
    const rep = this.latestReport;
    const query = rep?.deep_link_query ?? buildLocalFallbackQuery(this.draftBundle);
    this.deepLinkPreviewEl.textContent = buildAbsoluteDeepLink(query);

    if (rep) {
      this.fpHashEl.textContent = rep.computed_fingerprint;
      this.fpFnvEl.textContent = `FNV-1a 64-bit: ${rep.short_fnv1a} | Status: ${formatHumanLabel(rep.fingerprint_status)}`;
      this.methodsBoxEl.textContent = rep.reproducibility.methods_text;
      this.bibtexBoxEl.textContent = rep.reproducibility.bibtex;
    } else {
      this.fpHashEl.textContent = 'Connect to local Rust server for SHA-256 verification';
      this.fpFnvEl.textContent = 'FNV-1a 64-bit: pending server check';
    }
  }

  private async validateDraftWithServer(
    announce = false,
  ): Promise<{ status: 'ok'; report: ProjectValidationReport } | { status: 'aborted' } | { status: 'error' }> {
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
      if (ctrl.signal.aborted || gen !== this.draftGeneration) return { status: 'aborted' };
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const report = (await resp.json()) as ProjectValidationReport;
      if (ctrl.signal.aborted || gen !== this.draftGeneration) return { status: 'aborted' };
      this.latestReport = report;
      this.draftBundle = report.normalized;
      this.renderLiveSummary();
      this.renderValidationState();

      if (announce) {
        if (report.valid) {
          this.setStatus(
            'ok',
            `Verified schema v${report.normalized.schema_version} bundle (SHA-256 ${report.computed_fingerprint.slice(0, 12)}, FNV-1a ${report.short_fnv1a}).`,
          );
        } else {
          this.setStatus('error', `Validation issues: ${report.errors.join(' | ')}`);
        }
      }
      return { status: 'ok', report };
    } catch (err) {
      if (ctrl.signal.aborted || gen !== this.draftGeneration) return { status: 'aborted' };
      if (announce) {
        const msg = err instanceof Error ? err.message : String(err);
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
    if (res.status === 'aborted' || !this.openFlag) return;
    const report = res.status === 'ok' ? res.report : this.latestReport;
    const bundle = report?.normalized ?? this.draftBundle;
    const slug = buildProjectSlug(bundle.title, 'halosight-project');
    triggerFileDownload(`${slug}.cgsproj.json`, `${JSON.stringify(bundle, null, 2)}\n`, 'application/json');
    this.setStatus(
      'ok',
      `Downloaded ${slug}.cgsproj.json with fingerprint ${bundle.fingerprint.slice(0, 12) || 'local'}.`,
    );
    this.opts.onNotify?.('Exported .cgsproj.json bundle', `${slug}.cgsproj.json`);
  }

  private async saveCurrentToLocalLibrary(): Promise<void> {
    const res = await this.validateDraftWithServer(false);
    if (res.status === 'aborted' || !this.openFlag) return;
    const report = res.status === 'ok' ? res.report : this.latestReport;
    const bundle = report?.normalized ?? this.draftBundle;
    const shortFnv1a = report?.short_fnv1a ?? 'local';
    const deepLinkQuery = report?.deep_link_query ?? buildLocalFallbackQuery(bundle);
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

  private async copyCurrentDeepLink(): Promise<void> {
    const query = this.latestReport?.deep_link_query ?? buildLocalFallbackQuery(this.draftBundle);
    const fullUrl = buildAbsoluteDeepLink(query);
    const ok = await this.opts.onCopyText(fullUrl);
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
    triggerFileDownload(filename, serialized, 'application/json');
    this.renderWorkspaceSessionSummary();
    this.setStatus(
      'ok',
      `Exported ${filename} (schema v1, digest ${digest.slice(0, 10)}).`,
    );
    this.opts.onNotify?.('Exported workspace session bundle', filename);
  }

  private async handleImportWorkspaceSessionFile(file: File): Promise<void> {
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
      if (gen !== this.draftGeneration) return;
      await this.importWorkspaceSessionText(file.name, text, gen);
    } catch (err) {
      if (gen !== this.draftGeneration) return;
      const msg = err instanceof Error ? err.message : String(err);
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
    if (gen !== this.draftGeneration) return;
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
    if (file.name.trim().toLowerCase().endsWith('.halosight.json')) {
      await this.handleImportWorkspaceSessionFile(file);
      return;
    }
    const gen = this.invalidateDraftRequests();
    const ctrl = new AbortController();
    this.draftAbortCtrl = ctrl;
    try {
      const text = await file.text();
      if (ctrl.signal.aborted || gen !== this.draftGeneration) return;
      if (isWorkspaceSessionCandidate(file.name, text)) {
        await this.importWorkspaceSessionText(file.name, text, gen);
        return;
      }
      const parsed = JSON.parse(text) as CgsProjectBundle;
      const resp = await fetch(`${API_BASE}/api/project/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(parsed),
      });
      if (ctrl.signal.aborted || gen !== this.draftGeneration) return;
      if (!resp.ok) {
        throw new Error(`Server returned HTTP ${resp.status}`);
      }
      const report = (await resp.json()) as ProjectValidationReport;
      if (ctrl.signal.aborted || gen !== this.draftGeneration) return;
      if (!report || report.valid === false || (Array.isArray(report.errors) && report.errors.length > 0)) {
        const errDetail =
          Array.isArray(report?.errors) && report.errors.length > 0
            ? report.errors.join('; ')
            : 'Bundle failed schema validation';
        this.setStatus('error', `Rejected "${file.name}": ${errDetail}`);
        uisfx.play('click');
        this.opts.onNotify?.('Project bundle validation failed', errDetail);
        return;
      }
      const normalizedBundle = sanitizeProjectBundle(report.normalized).bundle;
      this.latestReport = { ...report, normalized: normalizedBundle };
      this.draftBundle = normalizedBundle;
      this.syncDraftInputs();
      this.renderLiveSummary();
      this.renderValidationState();

      if (report.tamper_detected) {
        this.setStatus(
          'warn',
          `Loaded "${normalizedBundle.title}" with integrity warning: fingerprint did not match file contents and was re-stamped (${report.computed_fingerprint.slice(0, 12)}).`,
        );
      } else if (report.warnings.length > 0) {
        this.setStatus(
          'warn',
          `Restored "${normalizedBundle.title}" with ${report.warnings.length} clamped field(s): ${report.warnings[0]}`,
        );
      } else {
        this.setStatus(
          'ok',
          `Verified & restored "${normalizedBundle.title}" (SHA-256 ${report.computed_fingerprint.slice(0, 12)}).`,
        );
      }

      this.opts.applyProjectBundle(normalizedBundle, { openLab: false });
      uisfx.play('select');
      this.opts.onNotify?.('Restored project bundle', normalizedBundle.title);
    } catch (err) {
      if (ctrl.signal.aborted || gen !== this.draftGeneration) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus('error', `Could not import "${file.name}": ${msg}`);
      uisfx.play('click');
    }
  }

  private async loadTemplatesFromServer(): Promise<void> {
    this.templatesGridEl.innerHTML = '<div class="pb-recent-sub">Loading curated starter projects...</div>';
    try {
      const resp = await fetch(`${API_BASE}/api/project/templates`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = (await resp.json()) as { templates?: ProjectTemplateEntry[] };
      this.templates = Array.isArray(payload.templates) ? payload.templates : [];
      this.templatesLoaded = true;
      this.renderTemplates();
    } catch {
      this.templatesGridEl.innerHTML =
        '<div class="pb-recent-sub">Starter project templates require a running HaloSight server.</div>';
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
        this.opts.applyProjectBundle(tpl.bundle, { openLab: shouldOpenLab });
        this.opts.onNotify?.('Loaded starter project', tpl.name);
        if (shouldOpenLab) {
          this.close({ silent: true });
        } else {
          void this.validateDraftWithServer(false);
          this.activeTab = 'save-restore';
          this.syncTabUi();
          this.setStatus('ok', `Loaded starter template "${tpl.name}" (SHA-256 ${tpl.bundle.fingerprint.slice(0, 12)}).`);
        }
      });
    });

    this.templatesGridEl.querySelectorAll<HTMLButtonElement>('[data-copy-template-link]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tid = btn.dataset.copyTemplateLink!;
        const tpl = this.templates.find((t) => t.template_id === tid);
        if (!tpl) return;
        const fullUrl = buildAbsoluteDeepLink(tpl.deep_link_query);
        void this.opts.onCopyText(fullUrl).then((ok) => {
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
        const savedDate = rec.savedAtUtc.slice(0, 19).replace('T', ' ') + ' UTC';
        const shortFp = rec.bundle.fingerprint ? rec.bundle.fingerprint.slice(0, 10) : rec.shortFnv1a;
        return `
          <div class="pb-recent-row" data-recent-idx="${idx}">
            <div class="pb-recent-meta">
              <span class="pb-recent-title">${escapeHtml(rec.bundle.title)}</span>
              <span class="pb-recent-sub mono">${escapeHtml(rec.bundle.dataset.halo_id)} | ${escapeHtml(formatHumanLabel(rec.bundle.viewport.layer, LAYER_LABELS))} | #${escapeHtml(shortFp)} | ${escapeHtml(savedDate)}</span>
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
        this.opts.applyProjectBundle(rec.bundle, { openLab: false });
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
        triggerFileDownload(`${slug}.cgsproj.json`, `${JSON.stringify(rec.bundle, null, 2)}\n`);
        this.opts.onNotify?.('Exported saved project', `${slug}.cgsproj.json`);
      });
    });

    this.recentListEl.querySelectorAll<HTMLButtonElement>('[data-recent-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.recentDelete);
        if (!Number.isInteger(idx) || idx < 0 || idx >= this.recentProjects.length) return;
        uisfx.play('click');
        this.recentProjects.splice(idx, 1);
        writeRecentProjects(this.recentProjects);
        this.renderRecentProjects();
      });
    });
  }

  private async exportCitationFile(format: 'bibtex' | 'markdown'): Promise<void> {
    try {
      const resp = await fetch(`${API_BASE}/api/project/export-citation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format,
          bundle: this.latestReport?.normalized ?? this.draftBundle,
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as { filename: string; content: string };
      triggerFileDownload(
        data.filename,
        data.content,
        format === 'bibtex' ? 'application/x-bibtex' : 'text/markdown',
      );
      this.opts.onNotify?.(
        format === 'bibtex' ? 'Downloaded BibTeX citations' : 'Downloaded Reproducibility Card',
        data.filename,
      );
    } catch {
      const fallback =
        format === 'bibtex'
          ? this.latestReport?.reproducibility.bibtex ?? ''
          : this.latestReport?.reproducibility.markdown ?? '';
      if (fallback) {
        triggerFileDownload(
          format === 'bibtex' ? 'halosight_reproducibility.bib' : 'halosight_reproducibility.md',
          fallback,
          'text/plain',
        );
      }
    }
  }

  destroy(): void {
    this.close({ silent: true });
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
