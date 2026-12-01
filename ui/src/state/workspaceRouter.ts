import type { RayGeometry, ScaleId, ThemeMode } from '../types';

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
    label: 'CGM & 3D',
    description: '3D halo volume and multi-ion absorption spectra',
    shortcutHint: 'Alt+Shift+1',
  },
  {
    id: 'fits',
    label: '2D FITS',
    description: 'Full-window 2D FITS image inspector, WCS, contours, and regions',
    shortcutHint: 'Alt+Shift+2',
  },
  {
    id: 'spectra',
    label: '1D Spectra',
    description: 'Full-window 1D spectroscopy workbench and Voigt fitting',
    shortcutHint: 'Alt+Shift+3',
  },
  {
    id: 'studio',
    label: 'Studio',
    description: 'Labs Hub and Agent Workspace',
    shortcutHint: 'Alt+Shift+4',
  },
] as const;

export const WORKSPACE_SYNC_CHANNEL = 'cgs-workspace-sync';

export interface WorkspaceSyncPayload {
  objectId?: string;
  scale?: ScaleId;
  theme?: ThemeMode;
  colorblindSafe?: boolean;
  ray?: RayGeometry;
  workspace?: WorkspaceId;
}

export interface WorkspaceSyncMessage {
  senderId: string;
  ts: number;
  kind: 'state-sync' | 'hello' | 'hello-ack';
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
  halo: 'cgm',
  'cgm3d': 'cgm',
  fits: 'fits',
  '2d': 'fits',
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

export function parseWorkspaceFromSearch(
  search: string = typeof window !== 'undefined' ? window.location.search : '',
): WorkspaceId {
  if (!search) return 'cgm';
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const raw = params.get('workspace') ?? params.get('ws');
    return normalizeWorkspaceId(raw) ?? 'cgm';
  } catch {
    return 'cgm';
  }
}

export function buildWorkspaceUrl(
  workspace: WorkspaceId,
  baseHref: string = typeof window !== 'undefined' ? window.location.href : 'http://localhost/',
): string {
  try {
    const url = new URL(baseHref);
    url.searchParams.set('workspace', workspace);
    return url.toString();
  } catch {
    const [withoutHash, hashPart] = baseHref.split('#');
    const [pathPart, queryPart] = withoutHash.split('?');
    const params = new URLSearchParams(queryPart ?? '');
    params.set('workspace', workspace);
    const qs = params.toString();
    const hash = hashPart !== undefined ? `#${hashPart}` : '';
    return `${pathPart}${qs ? `?${qs}` : ''}${hash}`;
  }
}

export function syncWorkspaceToUrl(workspace: WorkspaceId): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    const nextUrl = buildWorkspaceUrl(workspace, window.location.href);
    if (nextUrl !== window.location.href) {
      window.history.replaceState(window.history.state, '', nextUrl);
    }
  } catch {
    // Ignore history API errors in restricted sandboxes
  }
}

function isValidScale(v: unknown): v is ScaleId {
  return v === 'ISM' || v === 'CGM' || v === 'ICM' || v === 'IGM';
}

function isValidTheme(v: unknown): v is ThemeMode {
  return v === 'dark' || v === 'light';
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

export function sanitizeSyncPayload(raw: unknown): WorkspaceSyncPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Record<string, unknown>;
  const out: WorkspaceSyncPayload = {};
  let hasAny = false;

  if (typeof src.objectId === 'string' && src.objectId.trim().length > 0) {
    out.objectId = src.objectId.trim();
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

export class WorkspaceRouter {
  private active: WorkspaceId;
  private readonly senderId: string;
  private channel: BroadcastChannelLike | null = null;
  private readonly peers = new Set<string>();
  private readonly workspaceListeners = new Set<(ws: WorkspaceId) => void>();
  private readonly syncListeners = new Set<(payload: WorkspaceSyncPayload) => void>();
  private readonly peerListeners = new Set<(peerCount: number) => void>();
  private applyingRemote = false;

  constructor(opts?: {
    initialWorkspace?: WorkspaceId;
    channelFactory?: BroadcastChannelFactory;
    senderId?: string;
    autoConnect?: boolean;
  }) {
    this.active = opts?.initialWorkspace ?? parseWorkspaceFromSearch();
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

  getPeerCount(): number {
    return this.peers.size;
  }

  isApplyingRemoteSync(): boolean {
    return this.applyingRemote;
  }

  setActive(next: WorkspaceId, opts?: { updateUrl?: boolean }): void {
    const changed = this.active !== next;
    this.active = next;
    if (opts?.updateUrl !== false) {
      syncWorkspaceToUrl(next);
    }
    if (changed) {
      for (const fn of this.workspaceListeners) {
        try {
          fn(next);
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
    this.postRaw({
      senderId: this.senderId,
      ts: Date.now(),
      kind: 'hello',
    });
    return true;
  }

  disconnectChannel(): void {
    if (this.channel) {
      try {
        this.channel.onmessage = null;
        this.channel.close();
      } catch {
        // ignore close errors
      }
      this.channel = null;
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
    const url = buildWorkspaceUrl(workspace);
    if (typeof window === 'undefined' || typeof window.open !== 'function') {
      return { url, opened: false };
    }
    try {
      const win = window.open(url, '_blank', 'noopener');
      return { url, opened: Boolean(win) };
    } catch {
      return { url, opened: false };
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

    const prevPeers = this.peers.size;
    this.peers.add(msg.senderId);
    if (this.peers.size !== prevPeers) {
      for (const fn of this.peerListeners) {
        try {
          fn(this.peers.size);
        } catch {
          // ignore
        }
      }
    }

    if (msg.kind === 'hello') {
      this.postRaw({
        senderId: this.senderId,
        ts: Date.now(),
        kind: 'hello-ack',
      });
      return;
    }

    if (msg.kind !== 'state-sync') return;
    const payload = sanitizeSyncPayload(msg.payload);
    if (!payload) return;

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
}

export const workspaceRouter = new WorkspaceRouter();
