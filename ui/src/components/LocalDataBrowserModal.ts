/**
 * Wave-75B: Universal Local Data Browser & HPC Picker Modal.
 *
 * Reusable modal wired to `GET /api/upstream/browse` (#989) enabling
 * researchers to interactively browse confined local and HPC directories
 * (`/home`, `/scratch`, `CGS_DATA_DIR`, etc.), filter by scientific formats
 * (`.h5`, `.hdf5`, `.fits`, `.csv`, `.dat`) or `yt`-loadable snapshot
 * directories, and launch directly into HaloSight workbenches in 1 click:
 *   - Open in yt Workbench
 *   - Open in Spectroscopy
 *   - Open in Dynamics
 *   - Open in JWST/SED
 *
 * Also supports reusable picker mode via `open({ onSelect })`.
 *
 * UI invariants:
 *   - Tactile Elevated UI with WCAG 2.2 AA contrast in dark and light themes
 *   - Zero middle dots, bullets, or emojis
 *   - Single unified `data-tooltip` attribute (no native `title` duplicates)
 */

import { API_BASE } from '../api/client';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard, isEditableKeyTarget } from '../lib/modalOverlayGuard';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';

export interface UpstreamBrowseEntry {
  name: string;
  path: string;
  is_dir: boolean;
  is_yt_loadable: boolean;
  kind: string;
  size_bytes: number | null;
}

export interface UpstreamBrowseResponse {
  dir: string;
  parent: string | null;
  allowed_roots: string[];
  entries: UpstreamBrowseEntry[];
  truncated: boolean;
  total_entries: number;
}

export type LocalDataFilterKind = 'all' | 'yt' | 'hdf5' | 'fits' | 'table';

export type WorkbenchTargetId = 'yt' | 'spectroscopy' | 'dynamics' | 'sed';

export interface LocalDataOpenOptions {
  initialDir?: string;
  initialFilter?: LocalDataFilterKind;
  onSelect?: (entry: UpstreamBrowseEntry) => void;
  selectLabel?: string;
}

export interface LocalDataBrowserModalOptions {
  onOpenYtWorkbench?: (path: string) => void;
  onOpenSpectroscopy?: (path: string) => void;
  onOpenDynamics?: (path: string) => void;
  onOpenSed?: (path: string) => void;
  onNotify?: (title: string, subtitle?: string) => void;
  fetcher?: typeof fetch;
}

export interface BreadcrumbSegment {
  label: string;
  path: string;
  navigable: boolean;
}

export interface EntryBadgeMeta {
  label: string;
  variant: 'yt' | 'dir' | 'hdf5' | 'fits' | 'table' | 'file';
}

export const LOCAL_DATA_FILTERS: ReadonlyArray<{
  id: LocalDataFilterKind;
  label: string;
  tooltip: string;
}> = [
  { id: 'all', label: 'All Supported', tooltip: 'Show all directories and supported scientific data files' },
  { id: 'yt', label: 'yt Snapshots', tooltip: 'Filter to yt-loadable simulation output directories' },
  { id: 'hdf5', label: 'HDF5 (.h5/.hdf5)', tooltip: 'Filter to HDF5 simulation snapshots and datasets' },
  { id: 'fits', label: 'FITS (.fits)', tooltip: 'Filter to FITS spectra, images, and photometry tables' },
  { id: 'table', label: 'Tables (.csv/.dat)', tooltip: 'Filter to ASCII CSV, DAT, and TXT data tables' },
];

export const WORKBENCH_LAUNCH_TARGETS: ReadonlyArray<{
  id: WorkbenchTargetId;
  label: string;
  tooltip: string;
}> = [
  {
    id: 'yt',
    label: 'Open in yt Workbench',
    tooltip: 'Load selected snapshot or HDF5 file in Native yt Workbench',
  },
  {
    id: 'spectroscopy',
    label: 'Open in Spectroscopy',
    tooltip: 'Load selected FITS, HDF5, or ASCII spectrum in Upstream Spectroscopy Pipeline',
  },
  {
    id: 'dynamics',
    label: 'Open in Dynamics',
    tooltip: 'Load selected CSV or FITS initial conditions in Upstream Dynamics Workbench',
  },
  {
    id: 'sed',
    label: 'Open in JWST/SED',
    tooltip: 'Load selected FITS or CSV photometry/1D spectrum in Upstream JWST and SED Workbench',
  },
];

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;
const MAX_BROWSE_PATH_LEN = 4096;
const MAX_ERROR_TEXT_LEN = 500;

function hasControlChars(raw: string): boolean {
  return raw.search(CONTROL_CHARS_RE) !== -1;
}

function hasParentTraversal(raw: string): boolean {
  return raw.replace(/\\/g, '/').split('/').some((seg) => seg === '..');
}

export function sanitizeBrowsePath(
  raw: string | null | undefined,
): { ok: true; path: string | undefined } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, path: undefined };
  if (typeof raw !== 'string') return { ok: false, error: 'Invalid directory path.' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, path: undefined };
  if (trimmed.length > MAX_BROWSE_PATH_LEN) {
    return { ok: false, error: 'Directory path exceeds maximum length.' };
  }
  if (hasControlChars(trimmed)) {
    return { ok: false, error: 'Directory path contains invalid control characters.' };
  }
  if (hasParentTraversal(trimmed)) {
    return { ok: false, error: 'Directory path must not contain parent traversal segments.' };
  }
  return { ok: true, path: trimmed };
}

function sanitizeErrorText(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(CONTROL_CHARS_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.length > MAX_ERROR_TEXT_LEN ? cleaned.slice(0, MAX_ERROR_TEXT_LEN) : cleaned;
}

function sanitizeBrowseResponse(raw: unknown): UpstreamBrowseResponse | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const dirCheck = sanitizeBrowsePath(typeof rec.dir === 'string' ? rec.dir : '');
  if (!dirCheck.ok || !dirCheck.path) return null;
  if (!Array.isArray(rec.entries) || !Array.isArray(rec.allowed_roots)) return null;

  const parentCheck = sanitizeBrowsePath(typeof rec.parent === 'string' ? rec.parent : null);
  const parent = parentCheck.ok && parentCheck.path ? parentCheck.path : null;

  const allowed_roots = rec.allowed_roots.filter((r): r is string => {
    if (typeof r !== 'string') return false;
    const checked = sanitizeBrowsePath(r);
    return checked.ok && Boolean(checked.path);
  });

  const entries: UpstreamBrowseEntry[] = [];
  for (const item of rec.entries) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const e = item as Record<string, unknown>;
    if (typeof e.name !== 'string' || typeof e.path !== 'string') continue;
    const pathCheck = sanitizeBrowsePath(e.path);
    if (!pathCheck.ok || !pathCheck.path) continue;
    const safeSize =
      typeof e.size_bytes === 'number' && Number.isFinite(e.size_bytes) && e.size_bytes >= 0
        ? e.size_bytes
        : null;
    entries.push({
      name: e.name.replace(CONTROL_CHARS_RE, ''),
      path: pathCheck.path,
      is_dir: Boolean(e.is_dir),
      is_yt_loadable: Boolean(e.is_yt_loadable),
      kind: typeof e.kind === 'string' ? e.kind : '',
      size_bytes: safeSize,
    });
  }

  const totalRaw = Number(rec.total_entries);
  const total_entries = Number.isFinite(totalRaw) && totalRaw >= 0 ? Math.trunc(totalRaw) : entries.length;

  return {
    dir: dirCheck.path,
    parent,
    allowed_roots,
    entries,
    truncated: Boolean(rec.truncated),
    total_entries,
  };
}

function lowerExtension(name: string): string {
  if (typeof name !== 'string') return '';
  const idx = name.lastIndexOf('.');
  if (idx < 0 || idx === name.length - 1) return '';
  return name.slice(idx + 1).toLowerCase();
}

export function classifyEntryFilterKind(entry: UpstreamBrowseEntry): LocalDataFilterKind | 'dir' {
  if (entry.is_yt_loadable || entry.kind === 'yt_directory') return 'yt';
  if (entry.is_dir || entry.kind === 'directory') return 'dir';
  const ext = lowerExtension(entry.name);
  if (entry.kind === 'hdf5' || ext === 'h5' || ext === 'hdf5') return 'hdf5';
  if (entry.kind === 'fits' || ext === 'fits' || ext === 'fit') return 'fits';
  if (entry.kind === 'table' || ext === 'csv' || ext === 'dat' || ext === 'txt' || ext === 'tsv') {
    return 'table';
  }
  return 'all';
}

export function filterBrowseEntries(
  entries: readonly UpstreamBrowseEntry[],
  filter: LocalDataFilterKind,
  query: string,
  showSubdirectories = true,
): UpstreamBrowseEntry[] {
  if (!Array.isArray(entries)) return [];
  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  return entries.filter((entry) => {
    if (!entry) return false;
    if (q) {
      const nameHit = typeof entry.name === 'string' && entry.name.toLowerCase().includes(q);
      const pathHit = typeof entry.path === 'string' && entry.path.toLowerCase().includes(q);
      if (!nameHit && !pathHit) return false;
    }

    if (filter === 'all') {
      if (!showSubdirectories && entry.is_dir && !entry.is_yt_loadable) {
        return false;
      }
      return true;
    }

    const kind = classifyEntryFilterKind(entry);
    if (kind === filter) return true;

    // Keep plain subdirectories navigable while filtering by file type (unless searching or hidden)
    if (kind === 'dir' && showSubdirectories && !q) {
      return true;
    }

    return false;
  });
}

export function recommendWorkbenchesForEntry(entry: UpstreamBrowseEntry | null): WorkbenchTargetId[] {
  if (!entry) return [];
  const kind = classifyEntryFilterKind(entry);
  switch (kind) {
    case 'yt':
      return ['yt'];
    case 'hdf5':
      return ['yt', 'spectroscopy'];
    case 'fits':
      return ['spectroscopy', 'sed', 'dynamics'];
    case 'table':
      return ['spectroscopy', 'dynamics', 'sed'];
    case 'dir':
      return [];
    default:
      return ['spectroscopy'];
  }
}

export function formatEntryBadge(entry: UpstreamBrowseEntry): EntryBadgeMeta {
  if (entry.is_yt_loadable || entry.kind === 'yt_directory') {
    return { label: 'yt Snapshot', variant: 'yt' };
  }
  if (entry.is_dir) {
    return { label: 'Folder', variant: 'dir' };
  }
  const ext = lowerExtension(entry.name);
  if (entry.kind === 'hdf5' || ext === 'h5' || ext === 'hdf5') {
    return { label: ext === 'h5' ? 'H5' : 'HDF5', variant: 'hdf5' };
  }
  if (entry.kind === 'fits' || ext === 'fits' || ext === 'fit') {
    return { label: 'FITS', variant: 'fits' };
  }
  if (ext === 'csv') return { label: 'CSV', variant: 'table' };
  if (ext === 'dat') return { label: 'DAT', variant: 'table' };
  if (ext === 'txt' || entry.kind === 'table') return { label: 'Table', variant: 'table' };
  return { label: 'File', variant: 'file' };
}

export function formatByteSize(bytes: number | null): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return '';
  }
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let unitIdx = 0;
  while (val >= 1024 && unitIdx < units.length - 1) {
    val /= 1024;
    unitIdx += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[unitIdx]}`;
}

function normalizePosixPath(p: string): string {
  if (typeof p !== 'string' || hasControlChars(p)) return '';
  const replaced = p.replace(/\\/g, '/').trim();
  if (!replaced) return '';
  const isAbs = replaced.startsWith('/');
  const stack: string[] = [];
  for (const part of replaced.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbs) {
        stack.push('..');
      }
      continue;
    }
    stack.push(part);
  }
  if (isAbs) {
    return stack.length === 0 ? '/' : `/${stack.join('/')}`;
  }
  return stack.join('/');
}

export function isWithinAllowedRoots(path: string, allowedRoots: readonly string[]): boolean {
  if (typeof path !== 'string' || !Array.isArray(allowedRoots) || allowedRoots.length === 0) {
    return false;
  }
  if (hasControlChars(path)) return false;
  const normPath = normalizePosixPath(path);
  if (!normPath || !normPath.startsWith('/')) return false;
  return allowedRoots.some((rawRoot) => {
    if (typeof rawRoot !== 'string' || hasControlChars(rawRoot)) return false;
    const root = normalizePosixPath(rawRoot);
    if (!root || !root.startsWith('/')) return false;
    if (root === '/') return true;
    return normPath === root || normPath.startsWith(`${root}/`);
  });
}

export function buildBreadcrumbs(dir: string, allowedRoots: readonly string[]): BreadcrumbSegment[] {
  const norm = normalizePosixPath(dir);
  if (!norm || !norm.startsWith('/')) return [];
  if (norm === '/') {
    return [{ label: '/', path: '/', navigable: isWithinAllowedRoots('/', allowedRoots) }];
  }
  const parts = norm.split('/').filter(Boolean);
  const segments: BreadcrumbSegment[] = [];
  let acc = '';
  for (const part of parts) {
    acc += `/${part}`;
    segments.push({
      label: part,
      path: acc,
      navigable: isWithinAllowedRoots(acc, allowedRoots),
    });
  }
  return segments;
}

export function labelForAllowedRoot(rootPath: string): string {
  const norm = normalizePosixPath(rootPath);
  if (!norm) return 'Root';
  const lower = norm.toLowerCase();
  if (lower === '/tmp' || lower.startsWith('/private/tmp')) return 'Temp (/tmp)';
  if (lower.includes('/scratch')) {
    const parts = norm.split('/').filter(Boolean);
    return parts.length >= 2 ? `Scratch (${parts[parts.length - 1]})` : 'Scratch';
  }
  if (lower.startsWith('/home/') || lower.startsWith('/users/')) {
    const parts = norm.split('/').filter(Boolean);
    if (parts.length === 2) return `Home (${parts[1]})`;
    return parts[parts.length - 1] || norm;
  }
  if (lower.includes('cgs') || lower.includes('halosight') || lower.includes('data')) {
    const parts = norm.split('/').filter(Boolean);
    return parts[parts.length - 1] || 'Data Dir';
  }
  const parts = norm.split('/').filter(Boolean);
  return parts[parts.length - 1] || norm;
}

const STYLE_ID = 'halosight-local-data-browser-styles';

export function ensureLocalDataBrowserStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .ldb-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal, 1200);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 20px;
      background: rgba(6, 10, 18, 0.72);
      backdrop-filter: blur(8px);
    }
    .ldb-backdrop.open {
      display: flex;
    }
    .ldb-dialog {
      width: min(980px, 96vw);
      max-height: min(86vh, 780px);
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      background: var(--bg-elevated, #121826);
      color: var(--text-primary, #f1f5f9);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.24));
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.06);
      overflow: hidden;
      font-family: var(--font-sans, system-ui, -apple-system, sans-serif);
    }
    .ldb-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      padding: 16px 20px 14px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
      background: var(--bg-surface, #0e1420);
    }
    .ldb-title-wrap {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .ldb-title {
      margin: 0;
      font-size: 16px;
      font-weight: 700;
      letter-spacing: -0.01em;
      color: var(--text-primary, #f8fafc);
    }
    .ldb-subtitle {
      margin: 0;
      font-size: 12.5px;
      color: var(--text-secondary, #94a3b8);
    }
    .ldb-close {
      width: 32px;
      height: 32px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.24));
      background: var(--bg-elevated, #161f30);
      color: var(--text-primary, #f1f5f9);
      font-size: 18px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .ldb-close:hover {
      background: var(--bg-hover, #1e293b);
    }
    .ldb-close:focus-visible,
    .ldb-btn:focus-visible,
    .ldb-root-pill:focus-visible,
    .ldb-filter-pill:focus-visible,
    .ldb-crumb-btn:focus-visible,
    .ldb-entry-row:focus-visible,
    .ldb-input:focus-visible {
      outline: 2px solid var(--accent-primary-text, #38bdf8);
      outline-offset: 2px;
    }
    .ldb-toolbar {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 12px 20px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.16));
      background: var(--bg-elevated, #121826);
    }
    .ldb-roots-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
    }
    .ldb-section-label {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--text-secondary, #94a3b8);
      margin-right: 4px;
    }
    .ldb-root-pill,
    .ldb-filter-pill {
      min-width: 24px;
      min-height: 24px;
      padding: 5px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.24));
      background: var(--bg-surface, #0e1420);
      color: var(--text-primary, #e2e8f0);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: background 120ms ease, border-color 120ms ease;
    }
    .ldb-root-pill:hover,
    .ldb-filter-pill:hover {
      background: var(--bg-hover, #1e293b);
    }
    .ldb-root-pill.active,
    .ldb-filter-pill.active {
      background: rgba(56, 189, 248, 0.18);
      border-color: var(--accent-primary-text, #38bdf8);
      color: var(--text-primary, #f8fafc);
    }
    .ldb-nav-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .ldb-path-form {
      display: flex;
      align-items: center;
      gap: 6px;
      flex: 1;
      min-width: 220px;
    }
    .ldb-input {
      flex: 1;
      min-width: 0;
      padding: 7px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: var(--bg-canvas, #090e18);
      color: var(--text-primary, #f8fafc);
      font-size: 12.5px;
    }
    .ldb-mono {
      font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    }
    .ldb-btn {
      min-width: 24px;
      min-height: 24px;
      padding: 7px 12px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.26));
      background: var(--bg-surface, #151e30);
      color: var(--text-primary, #f1f5f9);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: background 120ms ease, border-color 120ms ease, opacity 120ms ease;
    }
    .ldb-btn:hover:not(:disabled) {
      background: var(--bg-hover, #1e293b);
    }
    .ldb-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .ldb-btn-primary {
      background: var(--accent-primary, #0284c7);
      border-color: var(--accent-primary, #0284c7);
      color: #ffffff;
    }
    .ldb-btn-primary:hover:not(:disabled) {
      filter: brightness(1.08);
      background: var(--accent-primary, #0284c7);
    }
    .ldb-btn-recommended {
      background: rgba(56, 189, 248, 0.16);
      border-color: var(--accent-primary-text, #38bdf8);
      color: var(--text-primary, #f8fafc);
    }
    .ldb-crumbs {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 4px;
      font-size: 12px;
      color: var(--text-secondary, #94a3b8);
    }
    .ldb-crumb-sep {
      color: var(--text-secondary, #64748b);
      user-select: none;
    }
    .ldb-crumb-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 24px;
      min-height: 24px;
      padding: 2px 6px;
      border-radius: 6px;
      border: none;
      background: transparent;
      color: var(--text-primary, #e2e8f0);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .ldb-crumb-btn:hover {
      background: var(--bg-hover, #1e293b);
    }
    .ldb-crumb-static {
      padding: 2px 4px;
      color: var(--text-secondary, #94a3b8);
    }
    .ldb-filters-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .ldb-filter-pills {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
    }
    .ldb-search-wrap {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 220px;
      flex: 0 1 320px;
    }
    .ldb-toggle-label {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--text-secondary, #cbd5e1);
      cursor: pointer;
      white-space: nowrap;
    }
    .ldb-body {
      flex: 1;
      min-height: 240px;
      overflow-y: auto;
      padding: 12px 20px;
      background: var(--bg-canvas, #0b1120);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .ldb-banner {
      padding: 10px 12px;
      border-radius: 10px;
      font-size: 12.5px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .ldb-banner-error {
      background: rgba(220, 38, 38, 0.14);
      border: 1px solid rgba(248, 113, 113, 0.42);
      color: var(--text-primary, #fecaca);
    }
    .ldb-banner-warn {
      background: rgba(217, 119, 6, 0.14);
      border: 1px solid rgba(251, 191, 36, 0.38);
      color: var(--text-primary, #fde68a);
    }
    .ldb-empty {
      padding: 36px 16px;
      text-align: center;
      color: var(--text-secondary, #94a3b8);
      font-size: 13px;
    }
    .ldb-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .ldb-entry-row {
      display: grid;
      grid-template-columns: 20px minmax(0, 1fr) auto auto;
      align-items: center;
      gap: 10px;
      width: 100%;
      padding: 8px 10px;
      border-radius: 9px;
      border: 1px solid transparent;
      background: var(--bg-elevated, #121826);
      color: var(--text-primary, #f1f5f9);
      text-align: left;
      cursor: pointer;
      font-size: 13px;
      transition: background 100ms ease, border-color 100ms ease;
    }
    .ldb-entry-row:hover {
      background: var(--bg-hover, #1b2538);
      border-color: var(--border-subtle, rgba(148, 163, 184, 0.24));
    }
    .ldb-entry-row.selected {
      background: rgba(56, 189, 248, 0.14);
      border-color: var(--accent-primary-text, #38bdf8);
    }
    .ldb-entry-icon {
      width: 18px;
      height: 18px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--text-secondary, #94a3b8);
      flex-shrink: 0;
    }
    .ldb-entry-row.selected .ldb-entry-icon {
      color: var(--accent-primary-text, #38bdf8);
    }
    .ldb-entry-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 600;
    }
    .ldb-entry-size {
      font-size: 11.5px;
      color: var(--text-secondary, #94a3b8);
      white-space: nowrap;
    }
    .ldb-badge {
      font-size: 11px;
      font-weight: 700;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: var(--bg-surface, #0e1420);
      color: var(--text-primary, #e2e8f0);
      white-space: nowrap;
    }
    .ldb-badge-yt {
      background: rgba(14, 165, 233, 0.2);
      border-color: rgba(56, 189, 248, 0.5);
    }
    .ldb-badge-hdf5 {
      background: rgba(16, 185, 129, 0.18);
      border-color: rgba(52, 211, 153, 0.45);
    }
    .ldb-badge-fits {
      background: rgba(139, 92, 246, 0.2);
      border-color: rgba(167, 139, 250, 0.48);
    }
    .ldb-badge-table {
      background: rgba(245, 158, 11, 0.18);
      border-color: rgba(251, 191, 36, 0.45);
    }
    .ldb-footer {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 14px 20px;
      border-top: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
      background: var(--bg-surface, #0e1420);
    }
    .ldb-selection-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .ldb-selected-path {
      font-size: 12px;
      color: var(--text-secondary, #cbd5e1);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 100%;
    }
    .ldb-actions-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .ldb-launch-group {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
    }
    .ldb-status-meta {
      font-size: 11.5px;
      color: var(--text-secondary, #94a3b8);
    }
    @media (prefers-reduced-motion: reduce) {
      .ldb-root-pill,
      .ldb-filter-pill,
      .ldb-btn,
      .ldb-entry-row {
        transition: none;
      }
    }
  `;
  document.head.appendChild(style);
}

function entrySvgIcon(entry: UpstreamBrowseEntry): string {
  if (entry.is_yt_loadable || entry.kind === 'yt_directory') {
    return '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3 6.5L10 3l7 3.5-7 3.5-7-3.5Z"/><path d="M3 10.5L10 14l7-3.5"/><path d="M3 14.5L10 18l7-3.5"/></svg>';
  }
  if (entry.is_dir) {
    return '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h4l1.6 1.8H16A1.5 1.5 0 0 1 17.5 7.3v7.2A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5v-9Z"/></svg>';
  }
  return '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M5 2.5h6.5L15.5 6.5V17.5H5v-15Z"/><path d="M11.5 2.5v4h4"/></svg>';
}

export class LocalDataBrowserModal {
  public readonly el: HTMLDivElement;

  private readonly opts: LocalDataBrowserModalOptions;
  private isOpenFlag = false;
  private destroyed = false;
  private domBuilt = false;

  private browseData: UpstreamBrowseResponse | null = null;
  private activeFilter: LocalDataFilterKind = 'all';
  private searchQuery = '';
  private showSubdirectories = true;
  private selectedPath: string | null = null;
  private isLoading = false;
  private errorMessage: string | null = null;
  private activePickerCallback: ((entry: UpstreamBrowseEntry) => void) | null = null;
  private activePickerLabel = 'Select Path';
  private fetchAbort: AbortController | null = null;
  private unbindBackdropGuard: (() => void) | null = null;
  private readonly focusTrap: ModalFocusTrap;

  constructor(opts: LocalDataBrowserModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'ldb-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.focusTrap = new ModalFocusTrap(this.el, { onEscape: () => this.close() });
  }

  public isOpen(): boolean {
    return this.isOpenFlag;
  }

  public open(openOpts?: LocalDataOpenOptions): void {
    if (this.destroyed) return;
    ensureLocalDataBrowserStyles();
    if (!this.domBuilt) {
      this.buildDom();
      this.domBuilt = true;
    }
    this.activePickerCallback = openOpts?.onSelect ?? null;
    this.activePickerLabel = openOpts?.selectLabel ?? 'Select Path';
    if (openOpts?.initialFilter) {
      this.activeFilter = openOpts.initialFilter;
    }
    this.selectedPath = null;
    this.errorMessage = null;

    if (!this.el.isConnected && typeof document !== 'undefined' && document.body) {
      document.body.appendChild(this.el);
    }
    this.isOpenFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.focusTrap.activate();
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', this.onKeyDown, true);
    }
    uisfx.play('popover-open');

    this.render();
    void this.browseDirectory(openOpts?.initialDir);
  }

  public close(opts?: { silent?: boolean }): void {
    this.fetchAbort?.abort();
    this.fetchAbort = null;
    this.isLoading = false;
    this.activePickerCallback = null;
    if (!this.isOpenFlag) return;
    this.isOpenFlag = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.focusTrap.deactivate({ restoreFocus: !opts?.silent });
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', this.onKeyDown, true);
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.close({ silent: true });
    this.unbindBackdropGuard?.();
    this.unbindBackdropGuard = null;
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', this.onKeyDown, true);
    }
    this.focusTrap.destroy();
    this.el.remove();
    this.domBuilt = false;
  }

  public getSelectedEntry(): UpstreamBrowseEntry | null {
    if (!this.browseData || !this.selectedPath) return null;
    return this.browseData.entries.find((e) => e.path === this.selectedPath) ?? null;
  }

  public async browseDirectory(dir?: string): Promise<void> {
    if (this.destroyed) return;
    this.fetchAbort?.abort();
    this.fetchAbort = null;

    const checked = sanitizeBrowsePath(dir);
    if (!checked.ok) {
      this.isLoading = false;
      this.errorMessage = checked.error;
      this.render();
      return;
    }

    const controller = new AbortController();
    this.fetchAbort = controller;

    this.isLoading = true;
    this.errorMessage = null;
    this.render();

    const fetcher = this.opts.fetcher ?? globalThis.fetch;
    if (typeof fetcher !== 'function') {
      if (this.fetchAbort === controller && !this.destroyed) {
        this.isLoading = false;
        this.errorMessage = 'Fetch API is unavailable in this environment.';
        this.render();
      }
      return;
    }
    const qs = checked.path ? `?dir=${encodeURIComponent(checked.path)}` : '';

    try {
      const resp = await fetcher(`${API_BASE}/api/upstream/browse${qs}`, {
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || this.fetchAbort !== controller) return;

      let rawPayload: unknown = null;
      try {
        rawPayload = await resp.json();
      } catch {
        rawPayload = null;
      }
      if (this.destroyed || controller.signal.aborted || this.fetchAbort !== controller) return;

      if (!resp.ok) {
        const errField =
          rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)
            ? (rawPayload as { error?: unknown }).error
            : undefined;
        throw new Error(
          sanitizeErrorText(errField, `Directory browse failed (HTTP ${resp.status})`),
        );
      }

      const sanitized = sanitizeBrowseResponse(rawPayload);
      if (!sanitized) {
        throw new Error('Invalid directory listing response from server.');
      }

      this.browseData = sanitized;
      this.selectedPath = null;
      this.errorMessage = null;
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || this.fetchAbort !== controller) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      this.errorMessage = sanitizeErrorText(
        err instanceof Error ? err.message : String(err),
        'Directory browse failed.',
      );
    } finally {
      if (!this.destroyed && !controller.signal.aborted && this.fetchAbort === controller) {
        this.isLoading = false;
        this.render();
      }
    }
  }

  private buildDom(): void {
    this.el.innerHTML = `
      <div class="ldb-dialog" role="dialog" aria-modal="true" aria-labelledby="ldb-title" tabindex="-1">
        <div class="ldb-header">
          <div class="ldb-title-wrap">
            <h2 class="ldb-title" id="ldb-title">Universal Local Data Browser</h2>
            <p class="ldb-subtitle">Browse confined local and HPC directories and open datasets in HaloSight workbenches with one click.</p>
          </div>
          <button type="button" class="ldb-close" data-action="close" aria-label="Close local data browser" data-tooltip="Close local data browser">&times;</button>
        </div>

        <div class="ldb-toolbar">
          <div class="ldb-roots-row" data-slot="roots"></div>

          <div class="ldb-nav-row">
            <button type="button" class="ldb-btn" data-action="parent" data-tooltip="Navigate to parent directory">Up</button>
            <button type="button" class="ldb-btn" data-action="refresh" data-tooltip="Reload current directory listing">Refresh</button>
            <form class="ldb-path-form" data-form="path">
              <input type="text" class="ldb-input ldb-mono" data-input="dir-path" aria-label="Confined directory path" placeholder="/scratch/user or /home/user" maxlength="4096" autocomplete="off" spellcheck="false" />
              <button type="submit" class="ldb-btn" data-tooltip="Navigate to entered directory path">Go</button>
            </form>
          </div>

          <nav class="ldb-crumbs" aria-label="Directory breadcrumb" data-slot="crumbs"></nav>

          <div class="ldb-filters-row">
            <div class="ldb-filter-pills" role="group" aria-label="File type filters" data-slot="filters"></div>
            <div class="ldb-search-wrap">
              <input type="search" class="ldb-input" data-input="search" aria-label="Filter files by name" placeholder="Filter by filename..." maxlength="256" autocomplete="off" />
              <label class="ldb-toggle-label" data-tooltip="Keep subdirectories visible while filtering by file format">
                <input type="checkbox" data-input="show-dirs" checked />
                <span>Folders</span>
              </label>
            </div>
          </div>
        </div>

        <div class="ldb-body" data-slot="body"></div>

        <div class="ldb-footer" data-slot="footer"></div>
      </div>
    `;

    this.unbindBackdropGuard?.();
    this.unbindBackdropGuard = bindBackdropClickGuard(this.el, () => this.close());

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.el.querySelector('[data-action="parent"]')?.addEventListener('click', () => {
      if (this.browseData?.parent) {
        void this.browseDirectory(this.browseData.parent);
      }
    });
    this.el.querySelector('[data-action="refresh"]')?.addEventListener('click', () => {
      void this.browseDirectory(this.browseData?.dir);
    });

    this.el.querySelector('[data-form="path"]')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = this.el.querySelector<HTMLInputElement>('[data-input="dir-path"]');
      if (input?.value.trim()) {
        void this.browseDirectory(input.value.trim());
      }
    });

    this.el.querySelector<HTMLInputElement>('[data-input="search"]')?.addEventListener('input', (e) => {
      this.searchQuery = (e.target as HTMLInputElement).value;
      this.renderBodyAndFooter();
    });

    this.el.querySelector<HTMLInputElement>('[data-input="show-dirs"]')?.addEventListener('change', (e) => {
      this.showSubdirectories = (e.target as HTMLInputElement).checked;
      this.renderBodyAndFooter();
    });
  }

  private getVisibleEntries(): UpstreamBrowseEntry[] {
    if (!this.browseData) return [];
    return filterBrowseEntries(
      this.browseData.entries,
      this.activeFilter,
      this.searchQuery,
      this.showSubdirectories,
    );
  }

  private render(): void {
    if (!this.domBuilt) return;

    const dirInput = this.el.querySelector<HTMLInputElement>('[data-input="dir-path"]');
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (dirInput && this.browseData && activeEl !== dirInput) {
      dirInput.value = this.browseData.dir;
    }

    const parentBtn = this.el.querySelector<HTMLButtonElement>('[data-action="parent"]');
    if (parentBtn) {
      parentBtn.disabled = !this.browseData?.parent || this.isLoading;
    }

    const rootsSlot = this.el.querySelector<HTMLDivElement>('[data-slot="roots"]');
    if (rootsSlot) {
      const roots = this.browseData?.allowed_roots ?? [];
      if (roots.length === 0) {
        rootsSlot.innerHTML = '<span class="ldb-section-label">Allowed Roots</span><span class="ldb-status-meta">Loading roots...</span>';
      } else {
        const currentNorm = this.browseData ? normalizePosixPath(this.browseData.dir) : '';
        rootsSlot.innerHTML =
          '<span class="ldb-section-label">Quick Roots</span>' +
          roots
            .map((root) => {
              const norm = normalizePosixPath(root);
              const isActive =
                Boolean(norm) &&
                Boolean(currentNorm) &&
                (norm === '/' || currentNorm === norm || currentNorm.startsWith(`${norm}/`));
              return `<button type="button" class="ldb-root-pill${isActive ? ' active' : ''}" aria-pressed="${isActive}" data-root="${escapeHtml(root)}" data-tooltip="${escapeHtml(root)}">${escapeHtml(labelForAllowedRoot(root))}</button>`;
            })
            .join('');
        rootsSlot.querySelectorAll<HTMLButtonElement>('[data-root]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const target = btn.dataset.root;
            if (target) void this.browseDirectory(target);
          });
        });
      }
    }

    const crumbsSlot = this.el.querySelector<HTMLElement>('[data-slot="crumbs"]');
    if (crumbsSlot) {
      if (!this.browseData) {
        crumbsSlot.innerHTML = '';
      } else {
        const crumbs = buildBreadcrumbs(this.browseData.dir, this.browseData.allowed_roots);
        crumbsSlot.innerHTML = crumbs
          .map((seg, idx) => {
            const sep = idx > 0 ? '<span class="ldb-crumb-sep" aria-hidden="true">/</span>' : '';
            if (seg.navigable) {
              return `${sep}<button type="button" class="ldb-crumb-btn ldb-mono" data-crumb="${escapeHtml(seg.path)}" data-tooltip="Open ${escapeHtml(seg.path)}">${escapeHtml(seg.label)}</button>`;
            }
            return `${sep}<span class="ldb-crumb-static ldb-mono">${escapeHtml(seg.label)}</span>`;
          })
          .join('');
        crumbsSlot.querySelectorAll<HTMLButtonElement>('[data-crumb]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const target = btn.dataset.crumb;
            if (target) void this.browseDirectory(target);
          });
        });
      }
    }

    const filtersSlot = this.el.querySelector<HTMLDivElement>('[data-slot="filters"]');
    if (filtersSlot) {
      filtersSlot.innerHTML = LOCAL_DATA_FILTERS.map(
        (f) =>
          `<button type="button" class="ldb-filter-pill${this.activeFilter === f.id ? ' active' : ''}" data-filter="${f.id}" aria-pressed="${this.activeFilter === f.id}" data-tooltip="${escapeHtml(f.tooltip)}">${escapeHtml(f.label)}</button>`,
      ).join('');
      filtersSlot.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.dataset.filter;
          const valid = LOCAL_DATA_FILTERS.find((f) => f.id === next);
          if (!valid) return;
          this.activeFilter = valid.id;
          this.render();
        });
      });
    }

    this.renderBodyAndFooter();
  }

  private renderBodyAndFooter(): void {
    const bodySlot = this.el.querySelector<HTMLDivElement>('[data-slot="body"]');
    const footerSlot = this.el.querySelector<HTMLDivElement>('[data-slot="footer"]');
    if (!bodySlot || !footerSlot) return;

    const banners: string[] = [];
    if (this.errorMessage) {
      banners.push(`
        <div class="ldb-banner ldb-banner-error" role="alert">
          <span>${escapeHtml(this.errorMessage)}</span>
          <button type="button" class="ldb-btn" data-action="reset-root" data-tooltip="Return to default allowed data root">Reset Root</button>
        </div>
      `);
    }
    if (this.browseData?.truncated) {
      const safeTotal = Math.max(0, Math.trunc(Number(this.browseData.total_entries) || 0));
      banners.push(`
        <div class="ldb-banner ldb-banner-warn" role="status" aria-live="polite">
          <span>Directory listing capped at the first ${safeTotal} entries; additional entries are omitted. Open a subdirectory or enter a direct path above to access omitted files.</span>
        </div>
      `);
    }

    const visible = this.getVisibleEntries();
    if (this.isLoading) {
      bodySlot.innerHTML = `${banners.join('')}<div class="ldb-empty" role="status" aria-live="polite">Scanning directory...</div>`;
    } else if (!this.browseData) {
      bodySlot.innerHTML = `${banners.join('')}<div class="ldb-empty">No directory loaded.</div>`;
    } else if (visible.length === 0) {
      bodySlot.innerHTML = `${banners.join('')}<div class="ldb-empty">No matching files or directories in this folder.</div>`;
    } else {
      const hasSelectedVisible = visible.some((entry) => entry.path === this.selectedPath);
      const rowsHtml = visible
        .map((entry, idx) => {
          const badge = formatEntryBadge(entry);
          const isSelected = entry.path === this.selectedPath;
          const isFocusable = isSelected || (!hasSelectedVisible && idx === 0);
          const sizeText = entry.is_dir ? '' : formatByteSize(entry.size_bytes);
          return `
            <button type="button"
              role="option"
              class="ldb-entry-row${isSelected ? ' selected' : ''}"
              data-entry-path="${escapeHtml(entry.path)}"
              aria-selected="${isSelected}"
              tabindex="${isFocusable ? '0' : '-1'}"
              data-tooltip="${escapeHtml(entry.path)}">
              <span class="ldb-entry-icon">${entrySvgIcon(entry)}</span>
              <span class="ldb-entry-name ldb-mono">${escapeHtml(entry.name)}</span>
              <span class="ldb-entry-size ldb-mono">${escapeHtml(sizeText)}</span>
              <span class="ldb-badge ldb-badge-${badge.variant}">${escapeHtml(badge.label)}</span>
            </button>
          `;
        })
        .join('');
      bodySlot.innerHTML = `${banners.join('')}<div class="ldb-list" role="listbox" aria-label="Local directory entries">${rowsHtml}</div>`;
    }

    bodySlot.querySelector('[data-action="reset-root"]')?.addEventListener('click', () => {
      void this.browseDirectory();
    });

    bodySlot.querySelectorAll<HTMLButtonElement>('[data-entry-path]').forEach((row) => {
      row.addEventListener('click', () => {
        const path = row.dataset.entryPath;
        if (!path || !this.browseData) return;
        const entry = this.browseData.entries.find((e) => e.path === path);
        if (!entry) return;
        if (entry.is_dir && !entry.is_yt_loadable) {
          void this.browseDirectory(entry.path);
          return;
        }
        this.selectedPath = entry.path;
        this.renderBodyAndFooter();
      });

      row.addEventListener('dblclick', () => {
        const path = row.dataset.entryPath;
        if (!path || !this.browseData) return;
        const entry = this.browseData.entries.find((e) => e.path === path);
        if (!entry) return;
        if (entry.is_dir && !entry.is_yt_loadable) {
          void this.browseDirectory(entry.path);
          return;
        }
        this.selectedPath = entry.path;
        if (this.activePickerCallback) {
          this.confirmPickerSelection(entry);
        } else {
          const recommended = recommendWorkbenchesForEntry(entry);
          this.launchInWorkbench(recommended[0] ?? 'yt', entry);
        }
      });
    });

    const selected = this.getSelectedEntry();
    const recommended = recommendWorkbenchesForEntry(selected);
    const totalCount = this.browseData?.entries.length ?? 0;

    const selectionSummary = selected
      ? `<span class="ldb-selected-path ldb-mono" data-slot="selected-path">${escapeHtml(selected.path)}</span>`
      : `<span class="ldb-selected-path" data-slot="selected-path">Select a scientific file or yt-loadable directory to launch.</span>`;

    const browseInsideBtn =
      selected && selected.is_dir
        ? `<button type="button" class="ldb-btn" data-action="browse-selected-dir" data-tooltip="Open this directory to inspect files inside">Browse Inside</button>`
        : '';

    let actionButtonsHtml = '';
    if (this.activePickerCallback) {
      actionButtonsHtml = `
        <div class="ldb-launch-group">
          ${browseInsideBtn}
          <button type="button" class="ldb-btn ldb-btn-primary" data-action="confirm-pick" ${selected ? '' : 'disabled'} data-tooltip="Use selected local dataset path">${escapeHtml(this.activePickerLabel)}</button>
          <button type="button" class="ldb-btn" data-action="cancel-pick" data-tooltip="Cancel selection">Cancel</button>
        </div>
      `;
    } else {
      const targetBtns = WORKBENCH_LAUNCH_TARGETS.map((target, idx) => {
        const isPrimary = recommended.length > 0 && recommended[0] === target.id;
        const isRecommended = recommended.includes(target.id);
        const cls = isPrimary
          ? 'ldb-btn ldb-btn-primary'
          : isRecommended
            ? 'ldb-btn ldb-btn-recommended'
            : 'ldb-btn';
        return `<button type="button" class="${cls}" data-launch="${target.id}" ${selected ? '' : 'disabled'} data-order="${idx}" data-tooltip="${escapeHtml(target.tooltip)}">${escapeHtml(target.label)}</button>`;
      }).join('');
      actionButtonsHtml = `<div class="ldb-launch-group">${browseInsideBtn}${targetBtns}</div>`;
    }

    footerSlot.innerHTML = `
      <div class="ldb-selection-row">
        ${selectionSummary}
        <span class="ldb-status-meta">${visible.length} of ${totalCount} shown</span>
      </div>
      <div class="ldb-actions-row">
        ${actionButtonsHtml}
      </div>
    `;

    footerSlot.querySelector('[data-action="browse-selected-dir"]')?.addEventListener('click', () => {
      if (selected?.is_dir) {
        void this.browseDirectory(selected.path);
      }
    });

    footerSlot.querySelector('[data-action="confirm-pick"]')?.addEventListener('click', () => {
      if (selected) this.confirmPickerSelection(selected);
    });

    footerSlot.querySelector('[data-action="cancel-pick"]')?.addEventListener('click', () => {
      this.close();
    });

    footerSlot.querySelectorAll<HTMLButtonElement>('[data-launch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rawTarget = btn.dataset.launch;
        const validTarget = WORKBENCH_LAUNCH_TARGETS.find((t) => t.id === rawTarget);
        if (!validTarget || !selected) return;
        this.launchInWorkbench(validTarget.id, selected);
      });
    });
  }

  private confirmPickerSelection(entry: UpstreamBrowseEntry): void {
    const pathCheck = sanitizeBrowsePath(entry.path);
    if (!pathCheck.ok || !pathCheck.path) {
      this.errorMessage = pathCheck.ok ? 'Invalid dataset path.' : pathCheck.error;
      this.renderBodyAndFooter();
      return;
    }
    const cb = this.activePickerCallback;
    this.close();
    cb?.({ ...entry, path: pathCheck.path });
  }

  private launchInWorkbench(target: WorkbenchTargetId, entry: UpstreamBrowseEntry): void {
    const pathCheck = sanitizeBrowsePath(entry.path);
    if (!pathCheck.ok || !pathCheck.path) {
      this.errorMessage = pathCheck.ok ? 'Invalid dataset path.' : pathCheck.error;
      this.renderBodyAndFooter();
      return;
    }
    const safePath = pathCheck.path;
    this.close();
    switch (target) {
      case 'yt':
        this.opts.onOpenYtWorkbench?.(safePath);
        this.opts.onNotify?.('Opening in yt Workbench', entry.name);
        break;
      case 'spectroscopy':
        this.opts.onOpenSpectroscopy?.(safePath);
        this.opts.onNotify?.('Opening in Spectroscopy Pipeline', entry.name);
        break;
      case 'dynamics':
        this.opts.onOpenDynamics?.(safePath);
        this.opts.onNotify?.('Opening in Dynamics Workbench', entry.name);
        break;
      case 'sed':
        this.opts.onOpenSed?.(safePath);
        this.opts.onNotify?.('Opening in JWST / SED Workbench', entry.name);
        break;
    }
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!this.isOpenFlag || this.destroyed) return;
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (isEditableKeyTarget(e.target)) return;
    if (typeof document !== 'undefined' && isEditableKeyTarget(document.activeElement)) return;
    if (this.isLoading) return;

    if (e.key === 'Backspace' && this.browseData?.parent) {
      e.preventDefault();
      void this.browseDirectory(this.browseData.parent);
      return;
    }

    const visible = this.getVisibleEntries();
    if (visible.length === 0) return;

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = visible.findIndex((item) => item.path === this.selectedPath);
      const nextIdx =
        e.key === 'ArrowDown'
          ? idx < 0
            ? 0
            : (idx + 1) % visible.length
          : idx <= 0
            ? visible.length - 1
            : idx - 1;
      const nextPath = visible[nextIdx].path;
      this.selectedPath = nextPath;
      this.renderBodyAndFooter();
      const rows = this.el.querySelectorAll<HTMLButtonElement>('[data-entry-path]');
      for (const row of rows) {
        if (row.dataset.entryPath === nextPath) {
          try {
            row.focus({ preventScroll: true });
          } catch {
            // Ignore in mock DOM
          }
          row.scrollIntoView?.({ block: 'nearest' });
          break;
        }
      }
      return;
    }

    if (e.key === 'Enter') {
      const targetEl = e.target instanceof Element ? e.target : null;
      const activeEl =
        typeof document !== 'undefined' && document.activeElement instanceof Element
          ? document.activeElement
          : null;
      const isNonOptionControl = (el: Element | null): boolean =>
        Boolean(el?.closest('button:not([role="option"]), a[href], [role="button"]'));
      if (isNonOptionControl(targetEl) || isNonOptionControl(activeEl)) {
        return;
      }
      const selected = this.getSelectedEntry();
      if (!selected) return;
      e.preventDefault();
      if (selected.is_dir && !selected.is_yt_loadable) {
        void this.browseDirectory(selected.path);
      } else if (this.activePickerCallback) {
        this.confirmPickerSelection(selected);
      } else {
        const rec = recommendWorkbenchesForEntry(selected);
        this.launchInWorkbench(rec[0] ?? 'yt', selected);
      }
    }
  };
}
