import { normalizeDeepLinkLabId } from '../lib/deepLinks';
import { normalizeToolkitId } from '../lib/toolkitIds';
import type { CosmicObject, LayoutMode, RayGeometry, ScaleId, ThemeMode } from '../types';
import { isValidScale, isValidTheme } from './store';
import { newTabId, openPopoutWindow, WINDOW_GROUP } from '../lib/popoutWindow';

export type WorkspaceId = 'cgm' | 'fits' | 'spectra' | 'studio';

export interface WorkspaceMeta {
  id: WorkspaceId;
  label: string;
  description: string;
  shortcutHint: string;
}

export const WORKSPACES: readonly WorkspaceMeta[] = [
  {
    id: 'cgm',
    label: '3D View',
    description: 'Interactive 3D volume, multi-scale explorer, and sightline spectra',
    shortcutHint: 'Alt+Shift+1',
  },
  {
    id: 'fits',
    label: '2D Maps',
    description: 'Live 3D-synced 2D projections, FITS/WCS imaging, contours, apertures, and PV slits',
    shortcutHint: 'Alt+Shift+2',
  },
  {
    id: 'spectra',
    label: 'Spectra',
    description: 'Full-window 1D spectroscopy workbench and Voigt fitting',
    shortcutHint: 'Alt+Shift+3',
  },
  {
    id: 'studio',
    label: 'Studio',
    description: 'Workflows, agent runs, Python, HPC, and built-in labs',
    shortcutHint: 'Alt+Shift+4',
  },
] as const;

export const WORKSPACE_SYNC_CHANNEL = 'cgs-workspace-sync';

/**
 * Resolves which SplitPane layout is rendered for the active top-level workspace
 * without silently mutating the persisted `layoutMode` store state.
 *
 * - `spectra` workspace always displays the full-width Spectra pane in place.
 * - `cgm` workspace displays `3D + Spectra` side-by-side only when Split View
 *   (`layoutMode === 'split'`) is explicitly enabled; otherwise full-width 3D.
 * - Other workspaces (`fits`, `studio`) hide SplitPane and preserve `layoutMode`.
 */
function isValidLayoutMode(v: unknown): v is LayoutMode {
  return v === 'split' || v === '3d' || v === 'spectra';
}

export function resolveEffectiveSplitLayout(
  activeWorkspace: WorkspaceId,
  layoutMode: LayoutMode,
): LayoutMode {
  const ws = normalizeWorkspaceId(activeWorkspace) ?? 'cgm';
  const safeLayout: LayoutMode = isValidLayoutMode(layoutMode) ? layoutMode : '3d';
  if (ws === 'spectra') return 'spectra';
  if (ws === 'cgm') return safeLayout === 'split' ? 'split' : '3d';
  return safeLayout;
}

/**
 * Returns true iff side-by-side Split View (`3D + Spectra`) is actively visible.
 */
export function isSplitViewActive(
  activeWorkspace: WorkspaceId,
  layoutMode: LayoutMode,
): boolean {
  return activeWorkspace === 'cgm' && layoutMode === 'split';
}

export interface WorkspaceSyncPayload {
  objectId?: string;
  nativeSnapshot?: CosmicObject;
  scale?: ScaleId;
  theme?: ThemeMode;
  colorblindSafe?: boolean;
  ray?: RayGeometry;
  /** Which object and sightline `ray` belongs to: a tab on another object must not take it. */
  rayObjectId?: string;
  sightlineId?: string;
  customRay?: boolean;
  workspace?: WorkspaceId;
  toolkit?: string;
  fitsPath?: string;
}

export interface WorkspaceSyncMessage {
  senderId: string;
  /** The window and its pop-outs. Tabs of another group are not followed. */
  group: string;
  ts: number;
  kind: 'state-sync' | 'hello' | 'hello-ack' | 'bye';
  payload?: WorkspaceSyncPayload;
}

export interface BroadcastChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export type BroadcastChannelFactory = (name: string) => BroadcastChannelLike | null;

const FORBIDDEN_ROUTER_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty',
  'isprototypeof',
]);

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isForbiddenRouterKey(key: string): boolean {
  return FORBIDDEN_ROUTER_KEYS.has(key.toLowerCase());
}

function safeNormalizeToolkitId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || isForbiddenRouterKey(trimmed)) return null;
  return normalizeToolkitId(trimmed);
}

function splitUrlParts(rawHref: string): { pathPart: string; queryPart: string; hashPart?: string } {
  const hashIdx = rawHref.indexOf('#');
  const withoutHash = hashIdx >= 0 ? rawHref.slice(0, hashIdx) : rawHref;
  const hashPart = hashIdx >= 0 ? rawHref.slice(hashIdx + 1) : undefined;
  const qIdx = withoutHash.indexOf('?');
  const pathPart = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
  const queryPart = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : '';
  return { pathPart, queryPart, hashPart };
}

const WORKSPACE_ALIAS_ENTRIES: ReadonlyArray<readonly [string, WorkspaceId]> = [
  ['cgm', 'cgm'],
  ['3d', 'cgm'],
  ['3dview', 'cgm'],
  ['3d-view', 'cgm'],
  ['halo', 'cgm'],
  ['cgm3d', 'cgm'],
  ['fits', 'fits'],
  ['2d', 'fits'],
  ['maps', 'fits'],
  ['2dmaps', 'fits'],
  ['2d-maps', 'fits'],
  ['imaging', 'fits'],
  ['image', 'fits'],
  ['ifu', 'fits'],
  ['spectra', 'spectra'],
  ['1d', 'spectra'],
  ['spec', 'spectra'],
  ['spectroscopy', 'spectra'],
  ['voigt', 'spectra'],
  ['studio', 'studio'],
  ['labs', 'studio'],
  ['agent', 'studio'],
  ['hub', 'studio'],
];

const WORKSPACE_ALIASES: ReadonlyMap<string, WorkspaceId> = new Map(WORKSPACE_ALIAS_ENTRIES);

export function normalizeWorkspaceId(raw: string | null | undefined): WorkspaceId | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || isForbiddenRouterKey(trimmed)) return null;
  const cleaned = trimmed.replace(/[\s_-]+/g, '');
  if (!cleaned || isForbiddenRouterKey(cleaned)) return null;
  return WORKSPACE_ALIASES.get(cleaned) ?? null;
}

function getRawWorkspaceParam(params: URLSearchParams): string | null {
  for (const key of ['workspace', 'ws', 'tab'] as const) {
    const val = params.get(key);
    if (val !== null && val.trim() !== '') return val;
  }
  return null;
}

export function hasExplicitWorkspaceInSearch(
  search: string = typeof window !== 'undefined' ? window.location.search : '',
): boolean {
  if (typeof search !== 'string' || !search) return false;
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const raw = getRawWorkspaceParam(params);
    return normalizeWorkspaceId(raw) !== null;
  } catch {
    return false;
  }
}

export function parseWorkspaceFromSearch(
  search: string = typeof window !== 'undefined' ? window.location.search : '',
): WorkspaceId {
  if (typeof search !== 'string' || !search) return 'cgm';
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const raw = getRawWorkspaceParam(params);
    return normalizeWorkspaceId(raw) ?? 'cgm';
  } catch {
    return 'cgm';
  }
}

export function isPopoutSearch(
  search: string = typeof window !== 'undefined' ? window.location.search : '',
): boolean {
  if (typeof search !== 'string' || !search) return false;
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const popoutRaw = (params.get('popout') ?? '').trim().toLowerCase();
    if (popoutRaw === '0' || popoutRaw === 'false' || popoutRaw === 'no') return false;
    if (popoutRaw === '1' || popoutRaw === 'true' || popoutRaw === 'yes') return true;
    return false;
  } catch {
    return false;
  }
}

export function buildWorkspaceUrl(
  workspace: WorkspaceId,
  baseHref: string = typeof window !== 'undefined' ? window.location.href : 'http://localhost/',
  opts?: { popout?: boolean },
): string {
  const safeWorkspace = normalizeWorkspaceId(workspace) ?? 'cgm';
  const safeBase = typeof baseHref === 'string' && baseHref ? baseHref : 'http://localhost/';
  try {
    const url = new URL(safeBase);
    url.searchParams.delete('live_token');
    url.searchParams.delete('code');
    url.searchParams.delete('toolkit');
    url.searchParams.delete('tk');
    url.searchParams.delete('ws');
    url.searchParams.delete('tab');
    url.searchParams.delete('window');
    url.searchParams.set('workspace', safeWorkspace);
    if (opts?.popout === true) {
      url.searchParams.set('popout', '1');
    } else if (opts?.popout === false) {
      url.searchParams.set('popout', '0');
    }
    return url.toString();
  } catch {
    const { pathPart, queryPart, hashPart } = splitUrlParts(safeBase);
    const params = new URLSearchParams(queryPart);
    params.delete('live_token');
    params.delete('code');
    params.delete('toolkit');
    params.delete('tk');
    params.delete('ws');
    params.delete('tab');
    params.delete('window');
    params.set('workspace', safeWorkspace);
    if (opts?.popout === true) {
      params.set('popout', '1');
    } else if (opts?.popout === false) {
      params.set('popout', '0');
    }
    const qs = params.toString();
    const hash = hashPart !== undefined ? `#${hashPart}` : '';
    return `${pathPart}${qs ? `?${qs}` : ''}${hash}`;
  }
}

export function buildMainWindowUrl(
  baseHref: string = typeof window !== 'undefined' ? window.location.href : 'http://localhost/',
): string {
  const safeBase = typeof baseHref === 'string' && baseHref ? baseHref : 'http://localhost/';
  try {
    const url = new URL(safeBase);
    url.searchParams.delete('live_token');
    url.searchParams.delete('code');
    url.searchParams.delete('workspace');
    url.searchParams.delete('ws');
    url.searchParams.delete('tab');
    url.searchParams.delete('popout');
    url.searchParams.delete('window');
    url.searchParams.delete('toolkit');
    url.searchParams.delete('tk');
    return url.toString();
  } catch {
    const { pathPart, queryPart, hashPart } = splitUrlParts(safeBase);
    const params = new URLSearchParams(queryPart);
    params.delete('live_token');
    params.delete('code');
    params.delete('workspace');
    params.delete('ws');
    params.delete('tab');
    params.delete('popout');
    params.delete('window');
    params.delete('toolkit');
    params.delete('tk');
    const qs = params.toString();
    const hash = hashPart !== undefined ? `#${hashPart}` : '';
    return `${pathPart}${qs ? `?${qs}` : ''}${hash}`;
  }
}

export function syncWorkspaceToUrl(
  workspace: WorkspaceId,
  opts?: { popout?: boolean; pushState?: boolean },
): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    const safeWorkspace = normalizeWorkspaceId(workspace) ?? 'cgm';
    const nextUrl = buildWorkspaceUrl(safeWorkspace, window.location.href, opts);
    if (nextUrl !== window.location.href) {
      if (opts?.pushState && typeof window.history.pushState === 'function') {
        window.history.pushState({ cgsWorkspace: safeWorkspace }, '', nextUrl);
      } else {
        window.history.replaceState(window.history.state, '', nextUrl);
      }
    }
  } catch {
    // Ignore history API errors in restricted sandboxes
  }
}

export function parseToolkitFromSearch(
  search: string = typeof window !== 'undefined' ? window.location.search : '',
): string | null {
  if (typeof search !== 'string' || !search) return null;
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const raw = params.get('toolkit') ?? params.get('tk');
    return safeNormalizeToolkitId(raw);
  } catch {
    return null;
  }
}

export function buildToolkitUrl(
  toolkitId: string,
  baseHref: string = typeof window !== 'undefined' ? window.location.href : 'http://localhost/',
): string {
  const cleanId = safeNormalizeToolkitId(toolkitId);
  const safeBase = typeof baseHref === 'string' && baseHref ? baseHref : 'http://localhost/';
  try {
    const url = new URL(safeBase);
    url.searchParams.delete('live_token');
    url.searchParams.delete('code');
    url.searchParams.delete('workspace');
    url.searchParams.delete('ws');
    url.searchParams.delete('tab');
    url.searchParams.delete('popout');
    url.searchParams.delete('window');
    url.searchParams.delete('tk');
    if (cleanId) {
      url.searchParams.set('toolkit', cleanId);
    } else {
      url.searchParams.delete('toolkit');
    }
    return url.toString();
  } catch {
    const { pathPart, queryPart, hashPart } = splitUrlParts(safeBase);
    const params = new URLSearchParams(queryPart);
    params.delete('live_token');
    params.delete('code');
    params.delete('workspace');
    params.delete('ws');
    params.delete('tab');
    params.delete('popout');
    params.delete('window');
    params.delete('tk');
    if (cleanId) {
      params.set('toolkit', cleanId);
    } else {
      params.delete('toolkit');
    }
    const qs = params.toString();
    const hash = hashPart !== undefined ? `#${hashPart}` : '';
    return `${pathPart}${qs ? `?${qs}` : ''}${hash}`;
  }
}

export function syncToolkitToUrl(
  toolkitId: string | null,
  opts?: { pushState?: boolean },
): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    const normalized = safeNormalizeToolkitId(toolkitId);
    let nextUrl: string;
    if (normalized) {
      nextUrl = buildToolkitUrl(normalized, window.location.href);
    } else {
      const url = new URL(window.location.href);
      url.searchParams.delete('toolkit');
      url.searchParams.delete('tk');
      nextUrl = url.toString();
    }
    if (nextUrl !== window.location.href) {
      if (opts?.pushState && typeof window.history.pushState === 'function') {
        window.history.pushState({ cgsToolkit: normalized }, '', nextUrl);
      } else {
        window.history.replaceState(window.history.state, '', nextUrl);
      }
    }
  } catch {
    // Ignore history API errors in restricted sandboxes
  }
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function sanitizeRay(raw: unknown): RayGeometry | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const impactB = hasOwn(r, 'impactB') ? r.impactB : undefined;
  const azimuthDeg = hasOwn(r, 'azimuthDeg') ? r.azimuthDeg : undefined;
  const inclinationDeg = hasOwn(r, 'inclinationDeg') ? r.inclinationDeg : undefined;
  if (
    typeof impactB !== 'number' ||
    !Number.isFinite(impactB) ||
    typeof azimuthDeg !== 'number' ||
    !Number.isFinite(azimuthDeg) ||
    typeof inclinationDeg !== 'number' ||
    !Number.isFinite(inclinationDeg)
  ) {
    return undefined;
  }
  return {
    impactB: normalizeZero(Math.max(0, Math.min(0.95, impactB))),
    azimuthDeg: normalizeZero(((azimuthDeg % 360) + 360) % 360),
    inclinationDeg: normalizeZero(Math.max(0, Math.min(180, inclinationDeg))),
  };
}

const MAX_SYNC_OBJECT_ID_LEN = 128;
const MAX_SYNC_FITS_PATH_LEN = 256;

export type PopoutWindowRoute =
  | { kind: 'toolkit'; toolkitId: string }
  | { kind: 'docs' }
  | { kind: 'terminal' }
  | { kind: 'agent-dashboard' }
  | { kind: 'labs-hub' }
  | { kind: 'settings' }
  | { kind: 'lab'; labId: string }
  | { kind: 'unknown'; windowId: string };

export function parsePopoutWindowFromSearch(
  search: string = typeof window !== 'undefined' ? window.location.search : '',
): string | null {
  if (typeof search !== 'string' || !search) return null;
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const raw = (params.get('window') ?? '').trim();
    if (!raw) return null;
    const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
    if (!cleaned || isForbiddenRouterKey(cleaned)) return null;
    return cleaned;
  } catch {
    return null;
  }
}

export function resolvePopoutWindowRoute(windowId: string): PopoutWindowRoute {
  if (typeof windowId !== 'string') return { kind: 'unknown', windowId: '' };
  const key = windowId.trim().toLowerCase();
  if (!key || isForbiddenRouterKey(key)) return { kind: 'unknown', windowId: '' };
  if (key === 'docs-portal' || key === 'docs') return { kind: 'docs' };
  if (key === 'terminal-workbench' || key === 'terminal') return { kind: 'terminal' };
  if (key === 'agent-dashboard' || key === 'agents') return { kind: 'agent-dashboard' };
  if (key === 'labs-hub') return { kind: 'labs-hub' };
  if (key === 'settings') return { kind: 'settings' };
  if (key.startsWith('toolkit-')) {
    const tk = safeNormalizeToolkitId(key.slice('toolkit-'.length));
    if (tk) return { kind: 'toolkit', toolkitId: tk };
  }
  const directTk = safeNormalizeToolkitId(key);
  if (directTk) return { kind: 'toolkit', toolkitId: directTk };
  const labId = normalizeDeepLinkLabId(key);
  if (labId) return { kind: 'lab', labId };
  return { kind: 'unknown', windowId: key };
}

export function sanitizeSyncText(raw: string, maxLen: number): string {
  if (typeof raw !== 'string' || !Number.isFinite(maxLen) || maxLen <= 0) return '';
  return raw
    .replace(/[\x00-\x1f\x7f]+/g, '')
    .trim()
    .slice(0, maxLen);
}

const VALID_OBJECT_UNITS = new Set<CosmicObject['unit']>(['AU', 'pc', 'kpc', 'Mpc']);

export function sanitizeNativeSnapshot(raw: unknown): CosmicObject | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (
    !hasOwn(r, 'id') ||
    typeof r.id !== 'string' ||
    !hasOwn(r, 'name') ||
    typeof r.name !== 'string'
  ) {
    return undefined;
  }
  const id = sanitizeSyncText(r.id, MAX_SYNC_OBJECT_ID_LEN);
  const name = sanitizeSyncText(r.name, 160);
  if (!id || !name || isForbiddenRouterKey(id)) return undefined;
  if (!hasOwn(r, 'scale') || !isValidScale(r.scale)) return undefined;
  const unit =
    hasOwn(r, 'unit') &&
    typeof r.unit === 'string' &&
    VALID_OBJECT_UNITS.has(r.unit as CosmicObject['unit'])
      ? (r.unit as CosmicObject['unit'])
      : 'kpc';
  const redshift = hasOwn(r, 'redshift') ? r.redshift : undefined;
  const boxSize = hasOwn(r, 'boxSize') ? r.boxSize : undefined;
  const cells = hasOwn(r, 'cells') ? r.cells : undefined;
  if (
    typeof redshift !== 'number' ||
    !Number.isFinite(redshift) ||
    typeof boxSize !== 'number' ||
    !Number.isFinite(boxSize) ||
    typeof cells !== 'number' ||
    !Number.isFinite(cells)
  ) {
    return undefined;
  }
  const obj: CosmicObject = {
    id,
    name,
    scale: r.scale,
    suite:
      hasOwn(r, 'suite') && typeof r.suite === 'string'
        ? sanitizeSyncText(r.suite, 80)
        : 'Local HDF5',
    redshift: normalizeZero(redshift),
    massLabel:
      hasOwn(r, 'massLabel') && typeof r.massLabel === 'string'
        ? sanitizeSyncText(r.massLabel, 80)
        : '',
    boxSize: normalizeZero(boxSize),
    unit,
    cells: normalizeZero(cells),
  };
  if (hasOwn(r, 'rawId') && typeof r.rawId === 'string') {
    const cleanedRawId = sanitizeSyncText(r.rawId, MAX_SYNC_OBJECT_ID_LEN);
    if (cleanedRawId && !isForbiddenRouterKey(cleanedRawId)) obj.rawId = cleanedRawId;
  }
  if (hasOwn(r, 'hdf5Path') && typeof r.hdf5Path === 'string') {
    const cleanedPath = sanitizeSyncText(r.hdf5Path, MAX_SYNC_FITS_PATH_LEN);
    if (cleanedPath) obj.hdf5Path = cleanedPath;
  }
  if (hasOwn(r, 'openedWith') && r.openedWith && typeof r.openedWith === 'object') {
    const { center_kpc: c, radius_kpc: rad, max_cells: max } = r.openedWith as Record<string, unknown>;
    obj.openedWith = {
      ...(Array.isArray(c) && c.length === 3 && c.every(Number.isFinite)
        ? { center_kpc: [c[0], c[1], c[2]] as [number, number, number] }
        : {}),
      ...(typeof rad === 'number' && rad > 0 ? { radius_kpc: rad } : {}),
      ...(typeof max === 'number' && max > 0 ? { max_cells: max } : {}),
    };
  }
  if (hasOwn(r, 'isNativeBenchmark') && typeof r.isNativeBenchmark === 'boolean') {
    obj.isNativeBenchmark = r.isNativeBenchmark;
  }
  if (hasOwn(r, 'm200c') && typeof r.m200c === 'number' && Number.isFinite(r.m200c)) {
    obj.m200c = normalizeZero(r.m200c);
  }
  if (hasOwn(r, 'mstar') && typeof r.mstar === 'number' && Number.isFinite(r.mstar)) {
    obj.mstar = normalizeZero(r.mstar);
  }
  if (hasOwn(r, 'r200c') && typeof r.r200c === 'number' && Number.isFinite(r.r200c)) {
    obj.r200c = normalizeZero(r.r200c);
  }
  if (hasOwn(r, 'sfr') && typeof r.sfr === 'number' && Number.isFinite(r.sfr)) {
    obj.sfr = normalizeZero(r.sfr);
  }
  if (hasOwn(r, 'central') && typeof r.central === 'boolean') {
    obj.central = r.central;
  }
  if (hasOwn(r, 'nRays') && typeof r.nRays === 'number' && Number.isFinite(r.nRays)) {
    obj.nRays = normalizeZero(r.nRays);
  }
  if (Array.isArray(r.centerKpc) && r.centerKpc.length === 3 && r.centerKpc.every((v) => Number.isFinite(v))) {
    obj.centerKpc = [r.centerKpc[0], r.centerKpc[1], r.centerKpc[2]];
    if (typeof r.centerSource === 'string') obj.centerSource = sanitizeSyncText(r.centerSource, 80);
  }
  return obj;
}

export function sanitizeSyncPayload(raw: unknown): WorkspaceSyncPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const out: WorkspaceSyncPayload = {};
  let hasAny = false;

  if (hasOwn(src, 'objectId') && typeof src.objectId === 'string') {
    const cleanedObjectId = sanitizeSyncText(src.objectId, MAX_SYNC_OBJECT_ID_LEN);
    if (cleanedObjectId.length > 0 && !isForbiddenRouterKey(cleanedObjectId)) {
      out.objectId = cleanedObjectId;
      hasAny = true;
    }
  }
  if (hasOwn(src, 'nativeSnapshot')) {
    const nativeSnapshot = sanitizeNativeSnapshot(src.nativeSnapshot);
    if (nativeSnapshot) {
      out.nativeSnapshot = nativeSnapshot;
      hasAny = true;
    }
  }
  if (hasOwn(src, 'scale') && isValidScale(src.scale)) {
    out.scale = src.scale;
    hasAny = true;
  }
  if (hasOwn(src, 'theme') && isValidTheme(src.theme)) {
    out.theme = src.theme;
    hasAny = true;
  }
  if (hasOwn(src, 'colorblindSafe') && typeof src.colorblindSafe === 'boolean') {
    out.colorblindSafe = src.colorblindSafe;
    hasAny = true;
  }
  if (hasOwn(src, 'ray')) {
    const ray = sanitizeRay(src.ray);
    if (ray) {
      out.ray = ray;
      hasAny = true;
      for (const key of ['rayObjectId', 'sightlineId'] as const) {
        const raw = hasOwn(src, key) ? src[key] : undefined;
        const id = typeof raw === 'string' ? sanitizeSyncText(raw, MAX_SYNC_OBJECT_ID_LEN) : '';
        if (id && !isForbiddenRouterKey(id)) out[key] = id;
      }
      if (hasOwn(src, 'customRay') && src.customRay === true) out.customRay = true;
    }
  }
  if (hasOwn(src, 'workspace') && typeof src.workspace === 'string') {
    const ws = normalizeWorkspaceId(src.workspace);
    if (ws) {
      out.workspace = ws;
      hasAny = true;
    }
  }
  if (hasOwn(src, 'toolkit') && typeof src.toolkit === 'string') {
    const tk = safeNormalizeToolkitId(src.toolkit);
    if (tk) {
      out.toolkit = tk;
      hasAny = true;
    }
  }
  if (hasOwn(src, 'fitsPath') && typeof src.fitsPath === 'string') {
    const cleanedFitsPath = sanitizeSyncText(src.fitsPath, MAX_SYNC_FITS_PATH_LEN);
    if (cleanedFitsPath.length > 0) {
      out.fitsPath = cleanedFitsPath;
      hasAny = true;
    }
  }
  return hasAny ? out : null;
}

function defaultChannelFactory(name: string): BroadcastChannelLike | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(name) as unknown as BroadcastChannelLike;
  } catch {
    return null;
  }
}

function isExplicitTauriDesktopWindow(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as Record<string, unknown>;
  const loc = window.location as Partial<Location> | undefined;
  return (
    '__TAURI_INTERNALS__' in win ||
    '__TAURI__' in win ||
    loc?.protocol === 'tauri:' ||
    loc?.hostname === 'tauri.localhost'
  );
}

export class WorkspaceRouter {
  private active: WorkspaceId;
  private activeToolkit: string | null;
  private readonly senderId: string;
  private readonly group: string;
  private readonly companion: boolean;
  private channel: BroadcastChannelLike | null = null;
  private readonly peers = new Set<string>();
  private readonly workspaceListeners = new Set<(ws: WorkspaceId) => void>();
  private readonly toolkitListeners = new Set<(toolkitId: string | null) => void>();
  private readonly syncListeners = new Set<(payload: WorkspaceSyncPayload) => void>();
  private readonly peerListeners = new Set<(peerCount: number) => void>();
  private readonly leftListeners = new Set<(origin: string) => void>();
  private stateProvider: (() => WorkspaceSyncPayload | null | undefined) | null = null;
  private unloadHandler: (() => void) | null = null;
  private applyingRemote = false;
  private externalRemoteSyncDepth = 0;
  /** The newest object pick seen on the channel, own or not; an older one arriving late is dropped. */
  private lastPick = { ts: 0, senderId: '' };

  constructor(opts?: {
    initialWorkspace?: WorkspaceId;
    initialToolkit?: string | null;
    channelFactory?: BroadcastChannelFactory;
    senderId?: string;
    group?: string;
    autoConnect?: boolean;
    /** A pop-out or toolkit window mirrors the window that opened it from the start. Read from the address if unset. */
    companion?: boolean;
  }) {
    this.active =
      opts?.initialWorkspace !== undefined
        ? (normalizeWorkspaceId(opts.initialWorkspace) ?? 'cgm')
        : parseWorkspaceFromSearch();
    this.activeToolkit =
      opts?.initialToolkit !== undefined
        ? safeNormalizeToolkitId(opts.initialToolkit)
        : parseToolkitFromSearch();
    this.senderId =
      typeof opts?.senderId === 'string' && opts.senderId.trim()
        ? opts.senderId.trim()
        : newTabId();
    this.group = opts?.group ?? WINDOW_GROUP;
    this.companion =
      opts?.companion ??
      (Boolean(this.activeToolkit) ||
        (typeof window !== 'undefined' && isPopoutSearch(window.location?.search ?? '')));
    const shouldAutoConnect =
      opts?.autoConnect === true ||
      (opts?.autoConnect !== false && (Boolean(opts?.channelFactory) || typeof window !== 'undefined'));
    if (shouldAutoConnect) {
      this.connectChannel(opts?.channelFactory ?? defaultChannelFactory);
    }
  }

  getSenderId(): string {
    return this.senderId;
  }

  /** How this page signs what it sends to the server. */
  getOrigin(): string {
    return `${this.group}/${this.senderId}`;
  }

  /** True for this page, its pop-outs and the window it was popped out of. */
  isSameWindow(origin: string): boolean {
    return origin.startsWith(`${this.group}/`);
  }

  isCompanion(): boolean {
    return this.companion;
  }

  getActive(): WorkspaceId {
    return this.active;
  }

  getActiveToolkit(): string | null {
    return this.activeToolkit;
  }

  getPeerCount(): number {
    return this.peers.size;
  }

  /** True when that page is on this window's channel, so its object and sightline arrive there. */
  hasPeer(origin: string): boolean {
    return this.isSameWindow(origin) && this.peers.has(origin.slice(this.group.length + 1));
  }

  runWithRemoteSyncSuppression(fn: () => void): void {
    if (typeof fn !== 'function') return;
    this.externalRemoteSyncDepth += 1;
    try {
      fn();
    } finally {
      this.externalRemoteSyncDepth = Math.max(0, this.externalRemoteSyncDepth - 1);
    }
  }

  isApplyingRemoteSync(): boolean {
    return this.applyingRemote || this.externalRemoteSyncDepth > 0;
  }

  setActive(
    next: WorkspaceId,
    opts?: { updateUrl?: boolean; popout?: boolean; pushState?: boolean },
  ): void {
    const resolved = normalizeWorkspaceId(next) ?? 'cgm';
    const changed = this.active !== resolved;
    this.active = resolved;
    if (opts?.updateUrl !== false) {
      syncWorkspaceToUrl(resolved, {
        ...(opts?.popout !== undefined ? { popout: opts.popout } : {}),
        ...(changed && opts?.pushState ? { pushState: true } : {}),
      });
    }
    if (changed) {
      for (const fn of Array.from(this.workspaceListeners)) {
        try {
          fn(resolved);
        } catch {
          // isolate subscriber failures
        }
      }
    }
  }

  subscribe(fn: (ws: WorkspaceId) => void): () => void {
    if (typeof fn !== 'function') return () => {};
    this.workspaceListeners.add(fn);
    return () => {
      this.workspaceListeners.delete(fn);
    };
  }

  setActiveToolkit(
    next: string | null,
    opts?: { updateUrl?: boolean; pushState?: boolean },
  ): void {
    const normalized = safeNormalizeToolkitId(next);
    const changed = this.activeToolkit !== normalized;
    this.activeToolkit = normalized;
    if (opts?.updateUrl !== false) {
      syncToolkitToUrl(
        normalized,
        changed && opts?.pushState ? { pushState: true } : undefined,
      );
    }
    if (changed) {
      for (const fn of Array.from(this.toolkitListeners)) {
        try {
          fn(normalized);
        } catch {
          // isolate subscriber failures
        }
      }
    }
  }

  subscribeToolkit(fn: (toolkitId: string | null) => void): () => void {
    if (typeof fn !== 'function') return () => {};
    this.toolkitListeners.add(fn);
    return () => {
      this.toolkitListeners.delete(fn);
    };
  }

  onRemoteSync(fn: (payload: WorkspaceSyncPayload) => void): () => void {
    if (typeof fn !== 'function') return () => {};
    this.syncListeners.add(fn);
    return () => {
      this.syncListeners.delete(fn);
    };
  }

  onPeerCountChange(fn: (peerCount: number) => void): () => void {
    if (typeof fn !== 'function') return () => {};
    this.peerListeners.add(fn);
    return () => {
      this.peerListeners.delete(fn);
    };
  }

  /** Called with the origin of any page of this browser that is closed, whichever window it belonged to. */
  onPageLeft(fn: (origin: string) => void): () => void {
    this.leftListeners.add(fn);
    return () => {
      this.leftListeners.delete(fn);
    };
  }

  setStateProvider(fn: (() => WorkspaceSyncPayload | null | undefined) | null): void {
    this.stateProvider = fn;
  }

  announcePresence(): boolean {
    return this.postRaw({
      senderId: this.senderId,
      ts: Date.now(),
      kind: 'hello',
    });
  }

  connectChannel(factory: BroadcastChannelFactory = defaultChannelFactory): boolean {
    this.disconnectChannel();
    let ch: BroadcastChannelLike | null = null;
    try {
      ch = factory(WORKSPACE_SYNC_CHANNEL);
    } catch {
      ch = null;
    }
    if (!ch) return false;
    this.channel = ch;
    ch.onmessage = (event: { data: unknown }) => {
      this.handleIncomingMessage(event?.data);
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this.unloadHandler = () => {
        this.disconnectChannel();
      };
      window.addEventListener('pagehide', this.unloadHandler);
      window.addEventListener('beforeunload', this.unloadHandler);
    }
    this.announcePresence();
    return true;
  }

  disconnectChannel(): void {
    if (this.unloadHandler && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('pagehide', this.unloadHandler);
      window.removeEventListener('beforeunload', this.unloadHandler);
      this.unloadHandler = null;
    }
    if (this.channel) {
      this.postRaw({
        senderId: this.senderId,
        ts: Date.now(),
        kind: 'bye',
      });
      try {
        this.channel.onmessage = null;
        this.channel.close();
      } catch {
        // ignore close errors
      }
      this.channel = null;
    }
    if (this.peers.size > 0) {
      this.peers.clear();
      this.notifyPeerListeners();
    }
  }

  broadcastState(payload: WorkspaceSyncPayload): boolean {
    if (this.isApplyingRemoteSync()) return false;
    const clean = sanitizeSyncPayload(payload);
    if (!clean) return false;
    const ts = Date.now();
    if (clean.objectId) this.lastPick = { ts, senderId: this.senderId };
    return this.postRaw({
      senderId: this.senderId,
      ts,
      kind: 'state-sync',
      payload: clean,
    });
  }

  popOut(workspace: WorkspaceId = this.active): { url: string; opened: boolean } {
    const targetWorkspace = normalizeWorkspaceId(workspace) ?? 'cgm';
    const url = buildWorkspaceUrl(targetWorkspace, undefined, { popout: true });
    if (typeof window === 'undefined' || typeof window.open !== 'function') {
      return { url, opened: false };
    }
    try {
      const win = openPopoutWindow(url, true);
      if (win) {
        try {
          win.opener = null;
        } catch {
          // ignore restricted opener setter errors
        }
        return { url, opened: true };
      }
      // On Windows WebView2 (wry NewWindowRequested deferral), window.open returns null
      // synchronously even when Tauri's on_new_window handler spawns the pop-out window.
      if (isExplicitTauriDesktopWindow()) {
        return { url, opened: true };
      }
      return { url, opened: false };
    } catch {
      return { url, opened: false };
    }
  }

  popOutToolkit(toolkitId: string): { url: string; opened: boolean } {
    const normalized = safeNormalizeToolkitId(toolkitId);
    if (!normalized) {
      return { url: buildMainWindowUrl(), opened: false };
    }
    const url = buildToolkitUrl(normalized);
    if (typeof window === 'undefined' || typeof window.open !== 'function') {
      return { url, opened: false };
    }
    try {
      const win = openPopoutWindow(url, true);
      if (win) {
        try {
          win.opener = null;
        } catch {
          // ignore restricted opener setter errors
        }
        return { url, opened: true };
      }
      // Same Windows WebView2 deferral semantics as popOut().
      if (isExplicitTauriDesktopWindow()) {
        return { url, opened: true };
      }
      return { url, opened: false };
    } catch {
      return { url, opened: false };
    }
  }

  private notifyPeerListeners(): void {
    for (const fn of Array.from(this.peerListeners)) {
      try {
        fn(this.peers.size);
      } catch {
        // ignore
      }
    }
  }

  private applyRemotePayload(payload: WorkspaceSyncPayload): void {
    this.applyingRemote = true;
    try {
      for (const fn of Array.from(this.syncListeners)) {
        try {
          fn(payload);
        } catch {
          // isolate listener errors
        }
      }
    } finally {
      this.applyingRemote = false;
    }
  }

  private postRaw(msg: Omit<WorkspaceSyncMessage, 'group'>): boolean {
    if (!this.channel) return false;
    try {
      this.channel.postMessage({ ...msg, group: this.group } satisfies WorkspaceSyncMessage);
      return true;
    } catch {
      return false;
    }
  }

  private handleIncomingMessage(raw: unknown): void {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const msg = raw as Record<string, unknown>;
    const rawSenderId = hasOwn(msg, 'senderId') ? msg.senderId : undefined;
    const kind = hasOwn(msg, 'kind') ? msg.kind : undefined;
    if (typeof rawSenderId !== 'string') return;
    const senderId = sanitizeSyncText(rawSenderId, MAX_SYNC_OBJECT_ID_LEN);
    if (
      !senderId ||
      senderId !== rawSenderId ||
      isForbiddenRouterKey(senderId) ||
      senderId === this.senderId
    ) {
      return;
    }
    if (kind !== 'bye' && kind !== 'hello' && kind !== 'hello-ack' && kind !== 'state-sync') {
      return;
    }

    if (kind === 'bye') {
      if (this.peers.delete(senderId)) {
        this.notifyPeerListeners();
      }
      if (typeof msg.group === 'string') for (const fn of this.leftListeners) fn(`${msg.group}/${senderId}`);
      return;
    }

    const sameWindow = hasOwn(msg, 'group') && msg.group === this.group;
    const prevPeers = this.peers.size;
    if (sameWindow) this.peers.add(senderId);
    if (this.peers.size !== prevPeers) {
      this.notifyPeerListeners();
    }

    if (kind === 'hello') {
      let snapshot: WorkspaceSyncPayload | null = null;
      if (this.stateProvider) {
        try {
          snapshot = sanitizeSyncPayload(this.stateProvider());
        } catch {
          snapshot = null;
        }
      }
      this.postRaw({
        senderId: this.senderId,
        ts: Date.now(),
        kind: 'hello-ack',
        ...(snapshot ? { payload: snapshot } : {}),
      });
      return;
    }

    const rawPayload = hasOwn(msg, 'payload') ? msg.payload : undefined;
    let payload = sanitizeSyncPayload(rawPayload);
    if (!payload) return;

    if (!sameWindow || (kind === 'hello-ack' && !this.companion)) {
      // Another tab, or a tab just opened, keeps what it shows; it only learns which file the server holds.
      if (!payload.nativeSnapshot) return;
      payload = { nativeSnapshot: payload.nativeSnapshot };
    }
    if (kind === 'state-sync' && payload.objectId && typeof msg.ts === 'number') {
      const last = this.lastPick;
      if (msg.ts < last.ts || (msg.ts === last.ts && senderId < last.senderId)) return;
      this.lastPick = { ts: msg.ts, senderId };
    }

    this.applyRemotePayload(payload);
  }
}

export const workspaceRouter = new WorkspaceRouter();
