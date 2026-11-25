import { API_BASE } from '../api/client';
import { store } from '../state/store';
import type { CosmicObject, StudioState } from '../types';

function isLocalHdf5Object(obj: CosmicObject): boolean {
  return Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
}

const RAPID_SWITCH_DEBOUNCE_MS = 55;

export interface VelocityHighlightDetail {
  v_kms?: number | null;
  ion?: string | null;
  logN?: number | null;
  ew_mA?: number | null;
  active?: boolean;
  pinned?: boolean;
  clear?: boolean;
  band?: string | null;
  velWindow?: number | null;
  t?: number | null;
}

/**
 * Unified single-workspace 3D stage backed by `/portals/unified3d/index.html`
 * (`viewer3d.js` + `raymarch.js` + `tf.js` + `tfeditor.js` + `colormaps.js` +
 * `headctl.js` + `temet.js` + `cloudy_emissivity.js`).
 *
 * - Hosted 901 catalog objects stream real 5-level 256^3 HF cubes via `/api/hf-cache` SSD proxy.
 * - Local HDF5 snapshots stream live 5-level Rust cubes via `/api/local-viz/`.
 * - Uses monotonic `activeLoadId` + outgoing `cgs-cancel-load` disposal + 55 ms switch coalescing
 *   for zero race conditions or WebGL context leaks during rapid scale/object switching.
 * - Bridges `window` `cgs:highlight-velocity` events to `cgs-highlight-velocity` postMessages
 *   for linked 3D ray-parcel callout markers & sightline emphasis.
 */
export class Viewport3D {
  readonly el: HTMLElement;
  private iframe: HTMLIFrameElement | null = null;
  private mountedKey = '';
  private activeLoadId = 0;
  private iframeReady = false;
  private reloadTimer: number | null = null;
  private ignoreNextRaySync = false;
  private ignoreNextOrbitSync = false;
  private pendingVelocityHighlight: Record<string, unknown> | null = null;
  private telemetrySubscribed = false;
  private telemetryListeners = new Set<
    (data: { fps: number; frameMs: number; renderer: string }) => void
  >();
  private captureSeq = 0;
  private pendingCaptures = new Map<
    string,
    { resolve: (dataUrl: string | null) => void; timer: number }
  >();
  private onMessageBound: (ev: MessageEvent) => void;
  private onHighlightVelocityBound: (ev: Event) => void;
  private unsubscribe: () => void;

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'viewport-root local3d-viewport-root';

    this.onMessageBound = (ev: MessageEvent) => this.handleMessage(ev);
    window.addEventListener('message', this.onMessageBound);

    this.onHighlightVelocityBound = (ev: Event) => this.handleVelocityHighlightEvent(ev);
    window.addEventListener('cgs:highlight-velocity', this.onHighlightVelocityBound);

    this.ensureMounted(store.get());

    this.unsubscribe = store.subscribe((state, changed) => {
      if (!this.iframe) return;

      if (changed.has('theme')) {
        this.iframe.style.background = state.theme === 'light' ? '#ecece8' : '#05070b';
        this.post({ type: 'cgs-set-theme', theme: state.theme });
      }

      if (changed.has('layers')) {
        this.post({ type: 'cgs-toggle-layer', layer: 'gas', value: state.layers.gas });
        this.post({ type: 'cgs-toggle-layer', layer: 'stars', value: state.layers.stars });
        this.post({ type: 'cgs-toggle-layer', layer: 'dust', value: state.layers.dust });
        this.post({ type: 'cgs-toggle-layer', layer: 'dustLaw', value: state.layers.dustLaw });
        this.post({ type: 'cgs-toggle-layer', layer: 'virialShell', value: state.layers.virialShell });
        this.post({ type: 'cgs-toggle-layer', layer: 'sightline', value: state.layers.sightline });
      }

      if (changed.has('autoOrbit')) {
        if (this.ignoreNextOrbitSync) {
          this.ignoreNextOrbitSync = false;
        } else {
          this.post({ type: 'cgs-set-orbit', value: state.autoOrbit });
        }
      }

      if (changed.has('activeObject') || changed.has('nativeSnapshots')) {
        const nextKey = this.objectReloadKey(state.activeObject);
        if (nextKey !== this.mountedKey) {
          this.mountedKey = nextKey;
          this.scheduleReload();
        }
      }

      if (changed.has('ray')) {
        if (this.ignoreNextRaySync) {
          this.ignoreNextRaySync = false;
        } else {
          this.post({
            type: 'cgs-sync-ray',
            impactB: state.ray.impactB,
            azimuthDeg: state.ray.azimuthDeg,
            inclinationDeg: state.ray.inclinationDeg,
          });
        }
      }
    });
  }

  private objectReloadKey(obj: CosmicObject): string {
    return [
      obj.id,
      obj.hdf5Path ?? '',
      obj.vizBaseUrl ?? '',
      obj.vizManifestUrl ?? '',
      obj.scale,
      obj.suite,
      obj.boxSize,
      obj.cells,
    ].join('|');
  }

  private buildParams(state: StudioState): Record<string, string | number | null> {
    const obj = state.activeObject;
    const isLocal = isLocalHdf5Object(obj) || !obj.vizBaseUrl || !obj.vizManifestUrl;
    if (isLocal) {
      return {
        mode: 'local',
        viz_base: null,
        manifest_url: null,
        catalog_url: null,
        galaxy_name: obj.name,
        object_id: isLocalHdf5Object(obj) ? null : obj.id,
        scale: obj.scale,
        suite: obj.suite,
        box_size: obj.boxSize,
        r200c: obj.r200c ?? obj.boxSize * 0.5,
        redshift: obj.redshift,
      };
    }
    return {
      mode: 'hosted',
      viz_base: obj.vizBaseUrl!,
      manifest_url: obj.vizManifestUrl!,
      catalog_url: obj.baseUrl ? `${obj.baseUrl}catalog.json` : null,
      galaxy_name: obj.name,
      object_id: obj.id,
      scale: obj.scale,
      suite: obj.suite,
      box_size: obj.boxSize,
      r200c: obj.r200c ?? obj.boxSize * 0.5,
      redshift: obj.redshift,
    };
  }

  private buildIframeUrl(state: StudioState, loadId: number): string {
    const params = new URLSearchParams();
    params.set('load_id', String(loadId));
    params.set('theme', state.theme);
    params.set('impactB', String(state.ray.impactB));
    params.set('azimuthDeg', String(state.ray.azimuthDeg));
    params.set('inclinationDeg', String(state.ray.inclinationDeg));

    const p = this.buildParams(state);
    for (const [k, v] of Object.entries(p)) {
      if (v !== null && v !== undefined && String(v).length > 0) {
        params.set(k, String(v));
      }
    }

    return `${API_BASE}/portals/unified3d/index.html?${params.toString()}`;
  }

  private ensureMounted(state: StudioState): void {
    if (this.iframe) return;
    this.mountedKey = this.objectReloadKey(state.activeObject);
    this.activeLoadId += 1;
    this.iframeReady = false;
    const iframe = document.createElement('iframe');
    iframe.className = 'local3d-iframe';
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    iframe.style.display = 'block';
    iframe.style.background = state.theme === 'light' ? '#ecece8' : '#05070b';
    iframe.title = 'Cosmic Gas Studio Unified 3D Renderer';
    iframe.allow = 'camera; microphone; fullscreen; accelerometer; gyroscope';
    iframe.src = this.buildIframeUrl(state, this.activeLoadId);
    this.iframe = iframe;
    this.el.appendChild(iframe);
  }

  private scheduleReload(): void {
    // Advance load generation immediately so any stale postMessage from the outgoing iframe is dropped
    this.activeLoadId += 1;
    this.iframeReady = false;
    const targetLoadId = this.activeLoadId;

    if (this.reloadTimer !== null) {
      window.clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }

    // Drop transient hover highlight when switching objects; pinned selections resync on ready
    if (this.pendingVelocityHighlight && !this.pendingVelocityHighlight.pinned) {
      this.pendingVelocityHighlight = null;
    }

    // Tell the outgoing stage to immediately cancel fetches and free its WebGL2 context
    this.postRaw({ type: 'cgs-cancel-load', loadId: targetLoadId });

    // Coalesce rapid scale/object switches so only the final target mounts
    this.reloadTimer = window.setTimeout(() => {
      this.reloadTimer = null;
      if (targetLoadId !== this.activeLoadId || !this.iframe) return;
      const latest = store.get();
      this.mountedKey = this.objectReloadKey(latest.activeObject);
      const url = new URL(this.buildIframeUrl(latest, targetLoadId), window.location.origin);
      url.searchParams.set('_v', String(Date.now()));
      this.iframe.src = url.toString();
    }, RAPID_SWITCH_DEBOUNCE_MS);
  }

  private postRaw(payload: Record<string, unknown>): void {
    try {
      this.iframe?.contentWindow?.postMessage(payload, '*');
    } catch {
      // ignore cross-frame race during reload
    }
  }

  private post(payload: Record<string, unknown>): void {
    if (!this.iframeReady) return;
    this.postRaw(payload);
  }

  private syncLiveStateAfterReady(): void {
    const state = store.get();
    this.post({ type: 'cgs-set-theme', theme: state.theme });
    this.post({
      type: 'cgs-sync-ray',
      impactB: state.ray.impactB,
      azimuthDeg: state.ray.azimuthDeg,
      inclinationDeg: state.ray.inclinationDeg,
    });
    if (state.autoOrbit) {
      this.post({ type: 'cgs-set-orbit', value: true });
    }
    if (this.pendingVelocityHighlight) {
      this.post(this.pendingVelocityHighlight);
    }
    if (this.telemetrySubscribed) {
      this.post({ type: 'cgs:telemetry-subscribe', enabled: true });
    }
  }

  private handleVelocityHighlightEvent(ev: Event): void {
    const detail = (ev as CustomEvent<VelocityHighlightDetail | null>).detail ?? null;
    this.highlightVelocity(detail);
  }

  highlightVelocity(detail: VelocityHighlightDetail | null): void {
    const raw = detail as Record<string, unknown> | null;
    const rawIon =
      typeof raw?.ion === 'string'
        ? raw.ion.trim()
        : typeof raw?.label === 'string'
          ? raw.label.trim()
          : '';
    const vRaw = raw?.v_kms ?? raw?.vKms ?? raw?.velocity;
    const hasV = vRaw !== null && vRaw !== undefined && Number.isFinite(Number(vRaw));

    const isClear =
      !raw ||
      raw.clear === true ||
      raw.active === false ||
      (!hasV && rawIon.length === 0);

    if (isClear) {
      this.pendingVelocityHighlight = null;
      this.post({
        type: 'cgs-highlight-velocity',
        active: false,
        v_kms: null,
        ion: null,
        logN: null,
        ew_mA: null,
      });
      return;
    }

    const logNRaw = raw.logN ?? raw.logNTotal;
    const ewRaw = raw.ew_mA ?? raw.ewMilliA;
    const winRaw = raw.velWindow ?? raw.vMax;
    const tRaw = raw.t ?? raw.s;

    const payload: Record<string, unknown> = {
      type: 'cgs-highlight-velocity',
      active: true,
      v_kms: hasV ? Number(vRaw) : 0,
      ion: rawIon || null,
      logN: logNRaw !== null && logNRaw !== undefined && Number.isFinite(Number(logNRaw)) ? Number(logNRaw) : null,
      ew_mA: ewRaw !== null && ewRaw !== undefined && Number.isFinite(Number(ewRaw)) ? Number(ewRaw) : null,
      pinned: Boolean(raw.pinned),
      band: typeof raw.band === 'string' ? raw.band : null,
      velWindow:
        winRaw !== null && winRaw !== undefined && Number.isFinite(Number(winRaw)) && Number(winRaw) > 0
          ? Number(winRaw)
          : store.get().spectraControls.velWindow,
    };
    if (tRaw !== null && tRaw !== undefined && Number.isFinite(Number(tRaw))) {
      payload.t = Number(tRaw);
    }

    this.pendingVelocityHighlight = payload;
    this.post(payload);
  }

  private handleMessage(ev: MessageEvent): void {
    if (!this.iframe || ev.source !== this.iframe.contentWindow) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;

    // Drop any late message belonging to a superseded load generation
    if (typeof msg.loadId === 'number' && msg.loadId !== 0 && msg.loadId !== this.activeLoadId) {
      return;
    }

    if (msg.type === 'cgs-ray-selected') {
      const impactB = Number(msg.impactB);
      const azimuthDeg = Number(msg.azimuthDeg);
      const inclinationDeg = Number(msg.inclinationDeg);
      if (Number.isFinite(impactB) && Number.isFinite(azimuthDeg) && Number.isFinite(inclinationDeg)) {
        this.ignoreNextRaySync = true;
        store.updateRay({ impactB, azimuthDeg, inclinationDeg });
      }
    } else if (msg.type === 'cgs-unified3d-ready' || msg.type === 'cgs-local3d-ready') {
      this.iframeReady = true;
      store.updateTelemetry({ lastError: null });
      this.syncLiveStateAfterReady();
    } else if (msg.type === 'cgs-handsfree-state') {
      store.patch({ handsFree: Boolean(msg.active) });
    } else if (msg.type === 'cgs-orbit-state') {
      const active = Boolean(msg.active);
      if (store.get().autoOrbit !== active) {
        this.ignoreNextOrbitSync = true;
        store.patch({ autoOrbit: active });
      }
    } else if (msg.type === 'cgs:capture-frame-result') {
      const reqId = typeof msg.requestId === 'string' || typeof msg.requestId === 'number'
        ? String(msg.requestId)
        : '';
      const entry = reqId ? this.pendingCaptures.get(reqId) : undefined;
      if (entry) {
        window.clearTimeout(entry.timer);
        this.pendingCaptures.delete(reqId);
        const url = typeof msg.dataUrl === 'string' && msg.dataUrl.startsWith('data:image/')
          ? msg.dataUrl
          : null;
        entry.resolve(url);
      }
    } else if (msg.type === 'cgs:telemetry') {
      const fps = Number(msg.fps);
      const frameMs = Number(msg.frameMs);
      const renderer = typeof msg.renderer === 'string' ? msg.renderer : 'WebGL2';
      for (const cb of this.telemetryListeners) {
        try {
          cb({ fps, frameMs, renderer });
        } catch {
          // isolate telemetry listeners
        }
      }
    }
  }

  captureFrameDataUrl(timeoutMs = 2500): Promise<string | null> {
    if (!this.iframe || !this.iframe.contentWindow) {
      return Promise.resolve(null);
    }
    const requestId = `cgs-cap-${++this.captureSeq}-${Date.now()}`;
    return new Promise<string | null>((resolve) => {
      const timer = window.setTimeout(() => {
        const pending = this.pendingCaptures.get(requestId);
        if (pending) {
          this.pendingCaptures.delete(requestId);
          pending.resolve(null);
        }
      }, timeoutMs);
      this.pendingCaptures.set(requestId, { resolve, timer });
      this.postRaw({ type: 'cgs:capture-frame', requestId });
    });
  }

  setTelemetrySubscribed(enabled: boolean): void {
    const next = Boolean(enabled);
    this.telemetrySubscribed = next;
    this.postRaw({ type: 'cgs:telemetry-subscribe', enabled: next });
  }

  onTelemetry(
    cb: (data: { fps: number; frameMs: number; renderer: string }) => void,
  ): () => void {
    this.telemetryListeners.add(cb);
    return () => {
      this.telemetryListeners.delete(cb);
    };
  }

  recenterCamera(): void {
    this.post({ type: 'cgs-recenter' });
  }

  toggleHandsFree(): void {
    this.post({ type: 'cgs-toggle-handsfree' });
  }

  exportSnapshotPng(): void {
    this.post({ type: 'cgs-export-png' });
  }

  resize(): void {
    // Iframe fills container via CSS 100% x 100%; viewer3d.js responds to window resize.
  }

  dispose(): void {
    if (this.reloadTimer !== null) {
      window.clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }
    this.activeLoadId += 1;
    this.iframeReady = false;
    this.postRaw({ type: 'cgs-cancel-load', loadId: this.activeLoadId });
    window.removeEventListener('message', this.onMessageBound);
    window.removeEventListener('cgs:highlight-velocity', this.onHighlightVelocityBound);
    this.pendingVelocityHighlight = null;
    for (const [, entry] of this.pendingCaptures) {
      window.clearTimeout(entry.timer);
      entry.resolve(null);
    }
    this.pendingCaptures.clear();
    this.telemetryListeners.clear();
    this.telemetrySubscribed = false;
    this.unsubscribe();
    this.iframe?.remove();
    this.iframe = null;
  }
}
