import { normalizeDeepLinkLabId } from '../lib/deepLinks';
import { normalizeToolkitId } from '../lib/toolkitIds';
import type { CosmicObject, LayoutMode, RayGeometry, ScaleId, ThemeMode } from '../types';
import { isValidScale, isValidTheme } from './store';
import { openPopoutWindow } from '../lib/popoutWindow';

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
export function resolveEffectiveSplitLayout(
  activeWorkspace: WorkspaceId,
  layoutMode: LayoutMode,
): LayoutMode {
  if (activeWorkspace === 'spectra') return 'spectra';
  if (activeWorkspace === 'cgm') return layoutMode === 'split' ? 'split' : '3d';
  return layoutMode;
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
  workspace?: WorkspaceId;
  toolkit?: string;
  fitsPath?: string;
}

export interface WorkspaceSyncMessage {
  senderId: string;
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

const WORKSPACE_ALIASES: Record<string, WorkspaceId> = {
  cgm: 'cgm',
  '3d': 'cgm',
  '3dview': 'cgm',
  '3d-view': 'cgm',
  halo: 'cgm',
  'cgm3d': 'cgm',
  fits: 'fits',
  '2d': 'fits',
  maps: 'fits',
  '2dmaps': 'fits',
  '2d-maps': 'fits',
  imaging: 'fits',
  image: 'fits',
  ifu: 'fits',
  spectra: 'spectra',
  '1d': 'spectra',
  spec: 'spectra',
  spectroscopy: 'spectra',
  voigt: 'spectra',
  studio: 'studio',
  labs: 'studio',
  agent: 'studio',
  hub: 'studio',
};

export function normalizeWorkspaceId(raw: string | null | undefined): WorkspaceId | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
  return WORKSPACE_ALIASES[cleaned] ?? null;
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
  if (!search) return false;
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
  if (!search) return 'cgm';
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
  if (!search) return false;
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
  try {
    const url = new URL(baseHref);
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
    const [withoutHash, hashPart] = baseHref.split('#');
    const [pathPart, queryPart] = withoutHash.split('?');
    const params = new URLSearchParams(queryPart ?? '');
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
  try {
    const url = new URL(baseHref);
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
    const [withoutHash, hashPart] = baseHref.split('#');
    const [pathPart, queryPart] = withoutHash.split('?');
    const params = new URLSearchParams(queryPart ?? '');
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
    const nextUrl = buildWorkspaceUrl(workspace, window.location.href, opts);
    if (nextUrl !== window.location.href) {
      if (opts?.pushState && typeof window.history.pushState === 'function') {
        window.history.pushState({ cgsWorkspace: workspace }, '', nextUrl);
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
  if (!search) return null;
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const raw = params.get('toolkit') ?? params.get('tk');
    return normalizeToolkitId(raw);
  } catch {
    return null;
  }
}

export function buildToolkitUrl(
  toolkitId: string,
  baseHref: string = typeof window !== 'undefined' ? window.location.href : 'http://localhost/',
): string {
  const cleanId = normalizeToolkitId(toolkitId) ?? toolkitId.trim().toLowerCase();
  try {
    const url = new URL(baseHref);
    url.searchParams.delete('live_token');
    url.searchParams.delete('code');
    url.searchParams.delete('workspace');
    url.searchParams.delete('ws');
    url.searchParams.delete('tab');
    url.searchParams.delete('popout');
    url.searchParams.delete('window');
    url.searchParams.delete('tk');
    url.searchParams.set('toolkit', cleanId);
    return url.toString();
  } catch {
    const [withoutHash, hashPart] = baseHref.split('#');
    const [pathPart, queryPart] = withoutHash.split('?');
    const params = new URLSearchParams(queryPart ?? '');
    params.delete('live_token');
    params.delete('code');
    params.delete('workspace');
    params.delete('ws');
    params.delete('tab');
    params.delete('popout');
    params.delete('window');
    params.delete('tk');
    params.set('toolkit', cleanId);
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
    const url = new URL(window.location.href);
    if (toolkitId) {
      url.searchParams.delete('workspace');
      url.searchParams.delete('ws');
      url.searchParams.delete('popout');
      url.searchParams.delete('tk');
      url.searchParams.set('toolkit', toolkitId);
    } else {
      url.searchParams.delete('toolkit');
      url.searchParams.delete('tk');
    }
    const nextUrl = url.toString();
    if (nextUrl !== window.location.href) {
      if (opts?.pushState && typeof window.history.pushState === 'function') {
        window.history.pushState({ cgsToolkit: toolkitId }, '', nextUrl);
      } else {
        window.history.replaceState(window.history.state, '', nextUrl);
      }
    }
  } catch {
    // Ignore history API errors in restricted sandboxes
  }
}

function sanitizeRay(raw: unknown): RayGeometry | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const impactB = Number(r.impactB);
  const azimuthDeg = Number(r.azimuthDeg);
  const inclinationDeg = Number(r.inclinationDeg);
  if (!Number.isFinite(impactB) || !Number.isFinite(azimuthDeg) || !Number.isFinite(inclinationDeg)) {
    return undefined;
  }
  return {
    impactB: Math.max(0, Math.min(0.95, impactB)),
    azimuthDeg: ((azimuthDeg % 360) + 360) % 360,
    inclinationDeg: Math.max(0, Math.min(180, inclinationDeg)),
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
  if (!search) return null;
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const raw = (params.get('window') ?? '').trim();
    if (!raw) return null;
    const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
    return cleaned || null;
  } catch {
    return null;
  }
}

export function resolvePopoutWindowRoute(windowId: string): PopoutWindowRoute {
  const key = windowId.trim().toLowerCase();
  if (!key) return { kind: 'unknown', windowId: '' };
  if (key === 'docs-portal' || key === 'docs') return { kind: 'docs' };
  if (key === 'terminal-workbench' || key === 'terminal') return { kind: 'terminal' };
  if (key === 'agent-dashboard' || key === 'agents') return { kind: 'agent-dashboard' };
  if (key === 'labs-hub') return { kind: 'labs-hub' };
  if (key === 'settings') return { kind: 'settings' };
  if (key.startsWith('toolkit-')) {
    const tk = normalizeToolkitId(key.slice('toolkit-'.length));
    if (tk) return { kind: 'toolkit', toolkitId: tk };
  }
  const directTk = normalizeToolkitId(key);
  if (directTk) return { kind: 'toolkit', toolkitId: directTk };
  const labId = normalizeDeepLinkLabId(key);
  if (labId) return { kind: 'lab', labId };
  return { kind: 'unknown', windowId: key };
}

export function sanitizeSyncText(raw: string, maxLen: number): string {
  return raw
    .replace(/[\x00-\x1f\x7f]+/g, '')
    .trim()
    .slice(0, maxLen);
}

const VALID_OBJECT_UNITS = new Set<CosmicObject['unit']>(['AU', 'pc', 'kpc', 'Mpc']);

export function sanitizeNativeSnapshot(raw: unknown): CosmicObject | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.name !== 'string') return undefined;
  const id = sanitizeSyncText(r.id, MAX_SYNC_OBJECT_ID_LEN);
  const name = sanitizeSyncText(r.name, 160);
  if (!id || !name) return undefined;
  if (!isValidScale(r.scale)) return undefined;
  const unit = typeof r.unit === 'string' && VALID_OBJECT_UNITS.has(r.unit as CosmicObject['unit'])
    ? (r.unit as CosmicObject['unit'])
    : 'kpc';
  const redshift = Number(r.redshift);
  const boxSize = Number(r.boxSize);
  const cells = Number(r.cells);
  if (!Number.isFinite(redshift) || !Number.isFinite(boxSize) || !Number.isFinite(cells)) {
    return undefined;
  }
  const obj: CosmicObject = {
    id,
    name,
    scale: r.scale,
    suite: typeof r.suite === 'string' ? sanitizeSyncText(r.suite, 80) : 'Local HDF5',
    redshift,
    massLabel: typeof r.massLabel === 'string' ? sanitizeSyncText(r.massLabel, 80) : '',
    boxSize,
    unit,
    cells,
  };
  if (typeof r.rawId === 'string') obj.rawId = sanitizeSyncText(r.rawId, MAX_SYNC_OBJECT_ID_LEN);
  if (typeof r.hdf5Path === 'string') {
    const cleanedPath = sanitizeSyncText(r.hdf5Path, MAX_SYNC_FITS_PATH_LEN);
    if (cleanedPath) obj.hdf5Path = cleanedPath;
  }
  if (typeof r.isNativeBenchmark === 'boolean') obj.isNativeBenchmark = r.isNativeBenchmark;
  if (typeof r.m200c === 'number' && Number.isFinite(r.m200c)) obj.m200c = r.m200c;
  if (typeof r.mstar === 'number' && Number.isFinite(r.mstar)) obj.mstar = r.mstar;
  if (typeof r.r200c === 'number' && Number.isFinite(r.r200c)) obj.r200c = r.r200c;
  if (typeof r.sfr === 'number' && Number.isFinite(r.sfr)) obj.sfr = r.sfr;
  if (typeof r.central === 'boolean') obj.central = r.central;
  if (typeof r.nRays === 'number' && Number.isFinite(r.nRays)) obj.nRays = r.nRays;
  return obj;
}

export function sanitizeSyncPayload(raw: unknown): WorkspaceSyncPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Record<string, unknown>;
  const out: WorkspaceSyncPayload = {};
  let hasAny = false;

  if (typeof src.objectId === 'string') {
    const cleanedObjectId = sanitizeSyncText(src.objectId, MAX_SYNC_OBJECT_ID_LEN);
    if (cleanedObjectId.length > 0) {
      out.objectId = cleanedObjectId;
      hasAny = true;
    }
  }
  const nativeSnapshot = sanitizeNativeSnapshot(src.nativeSnapshot);
  if (nativeSnapshot) {
    out.nativeSnapshot = nativeSnapshot;
    hasAny = true;
  }
  if (isValidScale(src.scale)) {
    out.scale = src.scale;
    hasAny = true;
  }
  if (isValidTheme(src.theme)) {
    out.theme = src.theme;
    hasAny = true;
  }
  if (typeof src.colorblindSafe === 'boolean') {
    out.colorblindSafe = src.colorblindSafe;
    hasAny = true;
  }
  const ray = sanitizeRay(src.ray);
  if (ray) {
    out.ray = ray;
    hasAny = true;
  }
  if (typeof src.workspace === 'string') {
    const ws = normalizeWorkspaceId(src.workspace);
    if (ws) {
      out.workspace = ws;
      hasAny = true;
    }
  }
  if (typeof src.toolkit === 'string') {
    const tk = normalizeToolkitId(src.toolkit);
    if (tk) {
      out.toolkit = tk;
      hasAny = true;
    }
  }
  if (typeof src.fitsPath === 'string') {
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

function generateTabId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `cgs-tab-${Date.now().toString(36)}-${rand}`;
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
  private channel: BroadcastChannelLike | null = null;
  private readonly peers = new Set<string>();
  private readonly workspaceListeners = new Set<(ws: WorkspaceId) => void>();
  private readonly toolkitListeners = new Set<(toolkitId: string | null) => void>();
  private readonly syncListeners = new Set<(payload: WorkspaceSyncPayload) => void>();
  private readonly peerListeners = new Set<(peerCount: number) => void>();
  private stateProvider: (() => WorkspaceSyncPayload | null | undefined) | null = null;
  private unloadHandler: (() => void) | null = null;
  private applyingRemote = false;
  private externalRemoteSyncDepth = 0;

  constructor(opts?: {
    initialWorkspace?: WorkspaceId;
    initialToolkit?: string | null;
    channelFactory?: BroadcastChannelFactory;
    senderId?: string;
    autoConnect?: boolean;
  }) {
    this.active =
      opts?.initialWorkspace !== undefined
        ? (normalizeWorkspaceId(opts.initialWorkspace) ?? 'cgm')
        : parseWorkspaceFromSearch();
    this.activeToolkit =
      opts?.initialToolkit !== undefined
        ? normalizeToolkitId(opts.initialToolkit)
        : parseToolkitFromSearch();
    this.senderId = opts?.senderId ?? generateTabId();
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

  getActive(): WorkspaceId {
    return this.active;
  }

  getActiveToolkit(): string | null {
    return this.activeToolkit;
  }

  getPeerCount(): number {
    return this.peers.size;
  }

  runWithRemoteSyncSuppression(fn: () => void): void {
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
      for (const fn of this.workspaceListeners) {
        try {
          fn(resolved);
        } catch {
          // isolate subscriber failures
        }
      }
    }
  }

  subscribe(fn: (ws: WorkspaceId) => void): () => void {
    this.workspaceListeners.add(fn);
    return () => {
      this.workspaceListeners.delete(fn);
    };
  }

  setActiveToolkit(
    next: string | null,
    opts?: { updateUrl?: boolean; pushState?: boolean },
  ): void {
    const normalized = next ? normalizeToolkitId(next) : null;
    const changed = this.activeToolkit !== normalized;
    this.activeToolkit = normalized;
    if (opts?.updateUrl !== false) {
      syncToolkitToUrl(
        normalized,
        changed && opts?.pushState ? { pushState: true } : undefined,
      );
    }
    if (changed) {
      for (const fn of this.toolkitListeners) {
        try {
          fn(normalized);
        } catch {
          // isolate subscriber failures
        }
      }
    }
  }

  subscribeToolkit(fn: (toolkitId: string | null) => void): () => void {
    this.toolkitListeners.add(fn);
    return () => {
      this.toolkitListeners.delete(fn);
    };
  }

  onRemoteSync(fn: (payload: WorkspaceSyncPayload) => void): () => void {
    this.syncListeners.add(fn);
    return () => {
      this.syncListeners.delete(fn);
    };
  }

  onPeerCountChange(fn: (peerCount: number) => void): () => void {
    this.peerListeners.add(fn);
    return () => {
      this.peerListeners.delete(fn);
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
    if (this.applyingRemote) return false;
    const clean = sanitizeSyncPayload(payload);
    if (!clean) return false;
    return this.postRaw({
      senderId: this.senderId,
      ts: Date.now(),
      kind: 'state-sync',
      payload: clean,
    });
  }

  popOut(workspace: WorkspaceId = this.active): { url: string; opened: boolean } {
    const url = buildWorkspaceUrl(workspace, undefined, { popout: true });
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
    const normalized = normalizeToolkitId(toolkitId) ?? toolkitId.trim().toLowerCase();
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
    for (const fn of this.peerListeners) {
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
      for (const fn of this.syncListeners) {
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

  private postRaw(msg: WorkspaceSyncMessage): boolean {
    if (!this.channel) return false;
    try {
      this.channel.postMessage(msg);
      return true;
    } catch {
      return false;
    }
  }

  private handleIncomingMessage(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as Partial<WorkspaceSyncMessage>;
    if (typeof msg.senderId !== 'string' || !msg.senderId || msg.senderId === this.senderId) {
      return;
    }

    if (msg.kind === 'bye') {
      if (this.peers.delete(msg.senderId)) {
        this.notifyPeerListeners();
      }
      return;
    }

    const prevPeers = this.peers.size;
    this.peers.add(msg.senderId);
    if (this.peers.size !== prevPeers) {
      this.notifyPeerListeners();
    }

    if (msg.kind === 'hello') {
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

    if (msg.kind === 'hello-ack') {
      const payload = sanitizeSyncPayload(msg.payload);
      if (payload) {
        this.applyRemotePayload(payload);
      }
      return;
    }

    if (msg.kind !== 'state-sync') return;
    const payload = sanitizeSyncPayload(msg.payload);
    if (!payload) return;

    this.applyRemotePayload(payload);
  }
}

export const workspaceRouter = new WorkspaceRouter();
