/**
 * Lightweight browser WebSocket client syncing `/ws/live` JSON-RPC 2.0 commands
 * between external Python / Jupyter / MCP controllers and the open HaloSight UI.
 */

import {
  API_BASE,
  getDesktopAuthToken,
  getDesktopBackendError,
  isTauriRuntime,
  sanitizeApiErrorText,
  scheduleManagedTimeout,
} from './client';
import { CATALOG_OBJECTS } from '../data/catalog';
import { resolveViewportExpectedOrigin } from '../lib/mainLifecycleGuards';
import { store } from '../state/store';
import { workspaceRouter } from '../state/workspaceRouter';
import type { FieldId, ScaleId } from '../types';

export interface LiveProjectionBounds {
  start_dist: number;
  dist_max: number;
}

export interface LiveCameraState {
  preset?: string | null;
  projection: 'perspective' | 'ortho';
  fov: number;
  azimuth: number;
  elevation: number;
  distance: number;
  start_dist: number;
  dist_max: number;
}

export interface LiveCapabilities {
  projection_bounds_supported: boolean;
  roi_bundle_supported: boolean;
  live_projection_stream_supported?: boolean;
  max_live_projection_resolution?: number;
  ions_supported: number;
  auth_enabled: boolean;
  protocol: string;
  engine: string;
  version: string;
}

export interface LiveSessionState {
  sequence: number;
  scale: string;
  halo: string;
  object_id: string;
  field: string;
  projection: 'perspective' | 'ortho';
  camera: LiveCameraState;
  depth_bounds: LiveProjectionBounds;
  capabilities: LiveCapabilities;
  connected_clients: number;
}

export interface LiveRpcErrorData {
  code: number;
  message: string;
  data?: unknown;
}

export class LiveRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(err: LiveRpcErrorData) {
    super(err.message);
    this.name = 'LiveRpcError';
    this.code = err.code;
    this.data = err.data;
  }

  get isSuperseded(): boolean {
    return this.code === -32001 || this.message === 'Superseded';
  }
}

type StateUpdateListener = (change: string, state: LiveSessionState) => void;

const VALID_SCALES = new Set<ScaleId>(['ISM', 'CGM', 'ICM', 'IGM']);
const scrubbedLiveTokens = new WeakMap<object, string>();
const MAX_CONSECUTIVE_HANDSHAKE_FAILURES = 5;
/** How long a change made here outranks changes from others while its own echo is on the way. */
const OWN_CHANGE_WAIT_MS = 2000;
const RPC_SENSITIVE_DATA_KEY_RE =
  /^(?:token|secret|password|api[-_]?key|auth(?:orization)?|credential|session|cookie)$/i;

/** Recursively sanitize JSON-RPC `error.data` values so nested objects/arrays cannot echo secrets. */
function sanitizeRpcErrorData(
  value: unknown,
  secrets: readonly string[],
  depth = 0,
): unknown {
  if (
    value === undefined ||
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'number'
  ) {
    return value;
  }
  if (typeof value === 'string') {
    return sanitizeApiErrorText(value, secrets);
  }
  if (depth >= 4) {
    return '[truncated]';
  }
  if (Array.isArray(value)) {
    return value.slice(0, 32).map((item) => sanitizeRpcErrorData(item, secrets, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 32)) {
      if (RPC_SENSITIVE_DATA_KEY_RE.test(k)) {
        out[k] = '[redacted]';
      } else {
        out[k] = sanitizeRpcErrorData(v, secrets, depth + 1);
      }
    }
    return out;
  }
  return undefined;
}

function clearStaleStoredLiveTokens(): void {
  if (typeof window === 'undefined') return;
  scrubbedLiveTokens.delete(window);
  try {
    window.localStorage?.removeItem?.('cgs_live_token');
  } catch {
    // ignore storage access errors in restricted frames
  }
}

export function resolveLiveWsUrl(explicitToken?: string): string {
  if (typeof window === 'undefined') {
    return 'ws://127.0.0.1:8790/ws/live';
  }
  if (!API_BASE && isTauriRuntime()) {
    return '';
  }
  const base = API_BASE
    ? API_BASE.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:')
    : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`;

  // The desktop server's /ws/live token is the per-launch token, so it must win over URL or
  // localStorage values: a stale stored token would otherwise fail the upgrade with 401.
  let token = explicitToken?.trim() || getDesktopAuthToken();
  if (!token) {
    try {
      const q = new URLSearchParams(window.location.search).get('live_token');
      if (q && q.trim()) {
        token = q.trim();
        scrubbedLiveTokens.set(window, token);
        try {
          const cleanedUrl = new URL(window.location.href);
          cleanedUrl.searchParams.delete('live_token');
          window.history?.replaceState?.(
            {},
            typeof document !== 'undefined' ? document.title : '',
            cleanedUrl.toString(),
          );
        } catch {
          // Ignore history errors in restricted frames
        }
      }
    } catch {
      // ignore
    }
  }
  if (!token) {
    token = scrubbedLiveTokens.get(window) ?? '';
  }
  if (!token) {
    try {
      const saved = window.localStorage.getItem('cgs_live_token');
      if (saved && saved.trim()) token = saved.trim();
    } catch {
      // ignore
    }
  }

  return token ? `${base}/ws/live?token=${encodeURIComponent(token)}` : `${base}/ws/live`;
}

function postTo3DStage(payload: Record<string, unknown>): void {
  if (typeof document === 'undefined') return;
  const iframe = document.querySelector<HTMLIFrameElement>('iframe.local3d-iframe');
  if (iframe?.contentWindow) {
    try {
      const hostOrigin =
        typeof window !== 'undefined' && window.location ? window.location.origin : '';
      const iframeSrc = iframe.getAttribute?.('src') ?? iframe.src;
      const targetOrigin = resolveViewportExpectedOrigin(hostOrigin, iframeSrc, API_BASE);
      const safeOrigin = targetOrigin && targetOrigin !== 'null' ? targetOrigin : '/';
      iframe.contentWindow.postMessage(payload, safeOrigin);
    } catch {
      // ignore cross-frame posting errors during teardown
    }
  }
}

export class LiveRpcClient {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private reconnectDelayMs = 1500;
  private clearReconnectTimer: (() => void) | null = null;
  private stopped = true;
  private token?: string;
  private isReconnectAttempt = false;
  private consecutiveHandshakeFailures = 0;
  private lastState: LiveSessionState | null = null;
  private applyingRemoteStateDepth = 0;
  private awaitedEchoes = 0;
  private lastPushAt = 0;
  private wasConnected = false;
  private listeners = new Set<StateUpdateListener>();
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (reason: unknown) => void;
      clearTimer: () => void;
    }
  >();

  private cancelReconnectTimer(): void {
    if (this.clearReconnectTimer !== null) {
      const cancel = this.clearReconnectTimer;
      this.clearReconnectTimer = null;
      cancel();
    }
  }

  connect(token?: string): void {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    if (isTauriRuntime() && (getDesktopBackendError() || !API_BASE)) {
      this.stopped = true;
      return;
    }
    if (token !== undefined) {
      const trimmed = token.trim();
      this.token = trimmed || undefined;
    }
    this.cancelReconnectTimer();
    this.stopped = false;
    this.isReconnectAttempt = false;
    this.consecutiveHandshakeFailures = 0;
    this.reconnectDelayMs = 1500;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.openSocket();
  }

  disconnect(): void {
    this.stopped = true;
    this.cancelReconnectTimer();
    if (this.ws) {
      const activeSock = this.ws;
      this.ws = null;
      try {
        activeSock.close(1000, 'client_disconnect');
      } catch {
        // ignore
      }
    }
    this.rejectAllPending(new Error('LiveRpcClient disconnected'));
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  isApplyingRemoteState(): boolean {
    return this.applyingRemoteStateDepth > 0;
  }

  getLastState(): LiveSessionState | null {
    return this.lastState;
  }

  onStateUpdate(listener: StateUpdateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 10000,
  ): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error(`LiveRpcClient is not connected (method=${method})`);
    }
    const id = this.nextId++;
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params,
    });

    const safeTimeoutMs =
      typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs >= 0
        ? Math.min(Math.floor(timeoutMs), 2_147_483_647)
        : 10000;

    return new Promise<T>((resolve, reject) => {
      const clearTimer = scheduleManagedTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`JSON-RPC timeout after ${safeTimeoutMs}ms (${method})`));
      }, safeTimeoutMs);

      this.pending.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
        clearTimer,
      });

      try {
        this.ws!.send(payload);
      } catch (err) {
        clearTimer();
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  getState(): Promise<LiveSessionState> {
    return this.call<LiveSessionState>('get_state', {});
  }

  setProjectionBounds(
    startDist: number,
    distMax: number,
    sequence?: number,
  ): Promise<{ status: string; sequence: number; depth_bounds: LiveProjectionBounds }> {
    const params: Record<string, unknown> = {
      start_dist: startDist,
      dist_max: distMax,
    };
    if (sequence !== undefined) params.sequence = sequence;
    return this.call('set_projection_bounds', params);
  }

  setCamera(params: {
    preset?: string;
    projection?: 'perspective' | 'ortho';
    fov?: number;
    azimuth?: number;
    elevation?: number;
    distance?: number;
    sequence?: number;
  }): Promise<{ status: string; sequence: number; projection: string; camera: LiveCameraState }> {
    return this.call('set_camera', params as Record<string, unknown>);
  }

  getFrame(params: {
    nx?: number;
    ny?: number;
    field?: string;
    components?: ('value' | 'weight')[];
    sequence?: number;
    include_data?: boolean;
  } = {}): Promise<Record<string, unknown>> {
    return this.call('get_frame', params as Record<string, unknown>);
  }

  pushUiState(partial: {
    scale?: string;
    halo?: string;
    object_id?: string;
    field?: string;
    projection?: string;
    start_dist?: number;
    dist_max?: number;
  }): void {
    if (!this.isConnected()) return;
    try {
      this.ws!.send(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'sync_ui_state',
          params: { ...partial, origin: workspaceRouter.getSenderId() },
        }),
      );
      this.awaitedEchoes += 1;
      this.lastPushAt = Date.now();
    } catch {
      // ignore transient socket errors
    }
  }

  private openSocket(): void {
    const desktopTok = getDesktopAuthToken();
    // On reconnect, prefer the current rotated desktop launch token over a previously pinned token.
    const effectiveToken = this.isReconnectAttempt && desktopTok ? desktopTok : this.token;
    const url = resolveLiveWsUrl(effectiveToken);
    if (!url) {
      this.stopped = true;
      return;
    }
    let sock: WebSocket;
    try {
      sock = new WebSocket(url);
    } catch {
      this.consecutiveHandshakeFailures += 1;
      clearStaleStoredLiveTokens();
      this.token = undefined;
      if (this.consecutiveHandshakeFailures >= MAX_CONSECUTIVE_HANDSHAKE_FAILURES) {
        this.stopped = true;
        this.dispatchAuthFailed();
        return;
      }
      this.scheduleReconnect();
      return;
    }
    this.ws = sock;
    this.awaitedEchoes = 0;
    let opened = false;

    sock.addEventListener('open', () => {
      if (this.ws !== sock) return;
      opened = true;
      this.consecutiveHandshakeFailures = 0;
      this.reconnectDelayMs = 1500;
      if (this.wasConnected) void this.checkLocalFile();
      this.wasConnected = true;
      const cur = store.get();
      // Announcing a stand-in would move every other window to it and drop their sightline.
      if (store.isStandInShown()) return;
      this.pushUiState({
        scale: cur.activeScale,
        halo: cur.activeObject.id,
        object_id: cur.activeObject.id,
        field: cur.activeField,
      });
    });

    sock.addEventListener('message', (ev) => {
      if (this.ws !== sock) return;
      if (typeof ev.data !== 'string') return;
      this.handleMessage(ev.data);
    });

    sock.addEventListener('close', () => {
      if (this.ws !== sock) return;
      this.ws = null;
      this.rejectAllPending(new Error('LiveRpcClient socket closed'));
      if (this.stopped) return;
      if (!opened) {
        // Handshake failed before open (e.g. HTTP 401 after token rotation).
        this.consecutiveHandshakeFailures += 1;
        clearStaleStoredLiveTokens();
        if (getDesktopAuthToken() || this.consecutiveHandshakeFailures >= 1) {
          this.token = undefined;
        }
        // A server that answered before may only be restarting: keep trying, at the longest delay.
        if (!this.wasConnected && this.consecutiveHandshakeFailures >= MAX_CONSECUTIVE_HANDSHAKE_FAILURES) {
          this.stopped = true;
          this.dispatchAuthFailed();
          return;
        }
      }
      this.scheduleReconnect();
    });

    sock.addEventListener('error', () => {
      // Close event handles reconnect cleanly without noisy console errors
    });
  }

  private dispatchAuthFailed(): void {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('cgs:live-auth-failed', {
          detail: { attempts: this.consecutiveHandshakeFailures },
        }),
      );
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.clearReconnectTimer !== null) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(15000, Math.round(this.reconnectDelayMs * 1.6));
    this.clearReconnectTimer = scheduleManagedTimeout(() => {
      this.clearReconnectTimer = null;
      if (!this.stopped) {
        this.isReconnectAttempt = true;
        this.openSocket();
      }
    }, delay);
  }

  private rejectAllPending(err: Error): void {
    for (const [, entry] of this.pending) {
      entry.clearTimer();
      entry.reject(err);
    }
    this.pending.clear();
  }

  private handleMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return;
    }
    const msg = parsed as Record<string, unknown>;

    // Response to an outbound request
    if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      entry.clearTimer();
      if (msg.error !== undefined && msg.error !== null) {
        if (typeof msg.error === 'object' && !Array.isArray(msg.error)) {
          const rawErr = msg.error as Record<string, unknown>;
          const secrets = this.token ? [this.token] : [];
          const code =
            typeof rawErr.code === 'number' && Number.isFinite(rawErr.code) ? rawErr.code : -32603;
          const rawMessage = typeof rawErr.message === 'string' ? rawErr.message : 'JSON-RPC error';
          const message = sanitizeApiErrorText(rawMessage, secrets) || 'JSON-RPC error';
          const data = sanitizeRpcErrorData(rawErr.data, secrets);
          entry.reject(new LiveRpcError({ code, message, data }));
        } else {
          entry.reject(new LiveRpcError({ code: -32603, message: 'JSON-RPC error' }));
        }
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Inbound server push notification
    const method = typeof msg.method === 'string' ? msg.method : '';
    const params = (
      msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
        ? msg.params
        : {}
    ) as Record<string, unknown>;

    if (
      method === 'connected' &&
      params.state &&
      typeof params.state === 'object' &&
      !Array.isArray(params.state)
    ) {
      this.lastState = params.state as LiveSessionState;
      return;
    }

    if (
      method === 'state_updated' &&
      params.state &&
      typeof params.state === 'object' &&
      !Array.isArray(params.state)
    ) {
      const change = typeof params.change === 'string' ? params.change : 'unknown';
      const origin = typeof params.origin === 'string' ? params.origin : '';
      const nextState = params.state as LiveSessionState;
      const prevState = this.lastState;
      this.lastState = nextState;
      if (change === 'resync') this.awaitedEchoes = 0;
      if (origin && origin === workspaceRouter.getSenderId()) {
        // Our own change coming back: it is already on screen, and applying it would undo a newer one.
        this.awaitedEchoes = Math.max(0, this.awaitedEchoes - 1);
      } else if (
        change === 'field' &&
        this.awaitedEchoes > 0 &&
        Date.now() - this.lastPushAt < OWN_CHANGE_WAIT_MS
      ) {
        // The server took this one before ours, so ours is the later change and stands.
      } else {
        this.applyingRemoteStateDepth += 1;
        try {
          // Neither channel may send on what the other one delivered, or two tabs feed each other for ever.
          workspaceRouter.runWithRemoteSyncSuppression(() =>
            this.applyStateToStudio(change, nextState, prevState, workspaceRouter.hasPeer(origin)),
          );
        } finally {
          this.applyingRemoteStateDepth -= 1;
        }
      }
      for (const listener of this.listeners) {
        try {
          listener(change, nextState);
        } catch {
          // isolate subscriber failures
        }
      }
    }
  }

  /** Back after a break: a server that restarted holds no file, or its own demo gas. */
  private async checkLocalFile(): Promise<void> {
    if (!store.get().nativeSnapshots.length) return;
    try {
      const res = await fetch(`${API_BASE}/api/telemetry`);
      if (!res.ok) return;
      const held = ((await res.json()) as { active_snapshot?: { name?: string } | null }).active_snapshot;
      if (!held || held.name?.startsWith('demo-cgm')) store.localFileLost();
    } catch {
      // Gone again: the next connection asks once more.
    }
  }

  /** `objectFromPeer`: a tab of this browser sent it, and its object already came over the tab channel. */
  private applyStateToStudio(
    change: string,
    state: LiveSessionState,
    prev: LiveSessionState | null,
    objectFromPeer: boolean,
  ): void {
    if (
      (change === 'projection_bounds' || change === 'resync') &&
      state.depth_bounds &&
      typeof state.depth_bounds === 'object'
    ) {
      const near = state.depth_bounds.start_dist;
      const far = state.depth_bounds.dist_max;
      postTo3DStage({
        type: 'cgs:set-depth-bounds',
        startFrac: near,
        endFrac: far,
        near,
        far,
      });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('cgs:set-depth-bounds', {
            detail: { startFrac: near, endFrac: far, near, far },
          }),
        );
        window.dispatchEvent(
          new CustomEvent('cgs:live-depth-bounds', {
            detail: { start_dist: near, dist_max: far, sequence: state.sequence },
          }),
        );
      }
    }

    if (
      (change === 'camera' || change === 'resync') &&
      state.camera &&
      typeof state.camera === 'object'
    ) {
      const cam = state.camera;
      const projMode = cam.projection === 'ortho' ? 'ortho' : 'persp';
      if (cam.preset) {
        postTo3DStage({ type: 'cgs:camera-preset', preset: cam.preset });
      }
      postTo3DStage({
        type: 'cgs:set-projection',
        mode: projMode,
        fov: cam.fov,
      });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('cgs:set-projection', {
            detail: { mode: projMode, fov: cam.fov },
          }),
        );
        if (Number.isFinite(cam.fov)) {
          window.dispatchEvent(
            new CustomEvent('cgs:set-fov', {
              detail: { fov: cam.fov },
            }),
          );
        }
        window.dispatchEvent(
          new CustomEvent('cgs:live-camera', {
            detail: { camera: cam, projection: state.projection, sequence: state.sequence },
          }),
        );
      }
    }

    if (change === 'field') {
      if (!objectFromPeer && typeof state.scale === 'string') {
        const upperScale = state.scale.toUpperCase() as ScaleId;
        if (VALID_SCALES.has(upperScale) && store.get().activeScale !== upperScale) {
          store.patch({ activeScale: upperScale });
        }
      }
      const targetObjectId = objectFromPeer ? '' :
        (typeof state.object_id === 'string' && state.object_id.trim()) ||
        (typeof state.halo === 'string' && state.halo.trim()) ||
        '';
      if (targetObjectId && store.get().activeObject.id !== targetObjectId) {
        const allObjects = [...store.get().nativeSnapshots, ...CATALOG_OBJECTS];
        const matched = allObjects.find((obj) => obj.id === targetObjectId);
        if (matched) {
          store.selectObject(matched);
        } else if (targetObjectId.startsWith('native-')) {
          store.localFileLost(targetObjectId);
        }
      }
      if (typeof state.field === 'string' && state.field && store.get().activeField !== state.field) {
        store.patch({ activeField: state.field as FieldId });
      }
      // Only a real change: setting the projection again cancels a camera move that is under way.
      if (
        (state.projection === 'ortho' || state.projection === 'perspective') &&
        state.projection !== prev?.projection
      ) {
        const projMode = state.projection === 'ortho' ? 'ortho' : 'persp';
        // No FOV here: the server only knows an FOV sent by set_camera.
        postTo3DStage({ type: 'cgs:set-projection', mode: projMode });
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('cgs:set-projection', {
              detail: { mode: projMode },
            }),
          );
        }
      }
      if (
        state.depth_bounds &&
        typeof state.depth_bounds === 'object' &&
        Number.isFinite(state.depth_bounds.start_dist) &&
        Number.isFinite(state.depth_bounds.dist_max) &&
        (state.depth_bounds.start_dist !== prev?.depth_bounds?.start_dist ||
          state.depth_bounds.dist_max !== prev?.depth_bounds?.dist_max)
      ) {
        const near = state.depth_bounds.start_dist;
        const far = state.depth_bounds.dist_max;
        postTo3DStage({
          type: 'cgs:set-depth-bounds',
          startFrac: near,
          endFrac: far,
          near,
          far,
        });
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('cgs:set-depth-bounds', {
              detail: { startFrac: near, endFrac: far, near, far },
            }),
          );
          window.dispatchEvent(
            new CustomEvent('cgs:live-depth-bounds', {
              detail: { start_dist: near, dist_max: far, sequence: state.sequence },
            }),
          );
        }
      }
    }
  }
}

export const liveRpcClient = new LiveRpcClient();

/**
 * Connect `/ws/live` and subscribe to Studio state changes for two-way live sync.
 * Returns a teardown callback.
 */
export function initLiveRpcSync(token?: string): () => void {
  if (isTauriRuntime() && (getDesktopBackendError() || !API_BASE)) {
    return () => {};
  }
  liveRpcClient.connect(token);
  const unsub = store.subscribe((state, changed) => {
    if (liveRpcClient.isApplyingRemoteState() || workspaceRouter.isApplyingRemoteSync()) return;
    if (store.isStandInShown()) return;
    if (changed.has('activeScale') || changed.has('activeObject') || changed.has('activeField')) {
      liveRpcClient.pushUiState({
        scale: state.activeScale,
        halo: state.activeObject.id,
        object_id: state.activeObject.id,
        field: state.activeField,
      });
    }
  });
  return () => {
    unsub();
    liveRpcClient.disconnect();
  };
}
