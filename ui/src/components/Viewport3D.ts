import { API_BASE } from '../api/client';
import { store } from '../state/store';
import type { CosmicObject, StudioState } from '../types';

function isLocalHdf5Object(obj: CosmicObject): boolean {
  return Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
}

const RAPID_SWITCH_DEBOUNCE_MS = 55;
const CAM_PRESET_STYLE_ID = 'cgs-viewport-cam-preset-styles';

export type CameraPreset = 'face-on' | 'edge-on' | 'iso' | 'reset';

export interface RayPickResult {
  nx: number;
  ny: number;
  rFrac: number;
  paDeg: number;
}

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

function ensureCameraPresetStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(CAM_PRESET_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = CAM_PRESET_STYLE_ID;
  style.textContent = `
/* Jakob's Law Left-Edge Vertical Camera Preset Rail — aligns cleanly at left: 12px with #v3d-left-rail (width: 44px) */
.viewport-root.local3d-viewport-root .cgs-cam-preset-pill {
  position: absolute !important;
  left: 12px !important;
  bottom: 14px !important;
  top: auto !important;
  right: auto !important;
  z-index: 15 !important;
  box-sizing: border-box !important;
  width: 44px !important;
  display: flex !important;
  flex-direction: column !important;
  align-items: center !important;
  gap: 3px !important;
  padding: 3px 2px !important;
  border-radius: 13px !important;
  background: rgba(14, 14, 17, 0.80) !important;
  backdrop-filter: blur(22px) saturate(165%) !important;
  -webkit-backdrop-filter: blur(22px) saturate(165%) !important;
  border: 1px solid rgba(255, 255, 255, 0.12) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.10), 0 12px 32px rgba(0, 0, 0, 0.50) !important;
  pointer-events: auto !important;
  opacity: 1 !important;
  transform: none !important;
  transition: opacity 160ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1) !important;
}
[data-theme="light"] .viewport-root.local3d-viewport-root .cgs-cam-preset-pill {
  background: rgba(250, 250, 248, 0.88) !important;
  border-color: rgba(24, 24, 27, 0.14) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.94), 0 12px 28px rgba(24, 24, 27, 0.16) !important;
}
.viewport-root.local3d-viewport-root .cgs-cam-preset-pill.drawer-narrow-hidden {
  opacity: 0 !important;
  pointer-events: none !important;
  transform: translateX(-6px) !important;
}
.viewport-root.local3d-viewport-root .cgs-cam-preset-btn {
  appearance: none !important;
  box-sizing: border-box !important;
  width: 38px !important;
  height: 28px !important;
  padding: 0 2px !important;
  border-radius: 8px !important;
  border: 1px solid transparent !important;
  background: transparent !important;
  color: #d4d4d8 !important;
  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif !important;
  font-size: 11.5px !important;
  font-weight: 600 !important;
  line-height: 1 !important;
  letter-spacing: -0.01em !important;
  white-space: nowrap !important;
  cursor: pointer !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  transition:
    background-color 140ms ease,
    color 140ms ease,
    border-color 140ms ease,
    transform 100ms ease !important;
}
[data-theme="light"] .viewport-root.local3d-viewport-root .cgs-cam-preset-btn {
  color: #3f3f46 !important;
}
.viewport-root.local3d-viewport-root .cgs-cam-preset-btn:hover {
  background: rgba(255, 255, 255, 0.10) !important;
  color: #f4f4f5 !important;
}
[data-theme="light"] .viewport-root.local3d-viewport-root .cgs-cam-preset-btn:hover {
  background: rgba(24, 24, 27, 0.07) !important;
  color: #18181b !important;
}
.viewport-root.local3d-viewport-root .cgs-cam-preset-btn:active {
  transform: scale(0.95) !important;
}
.viewport-root.local3d-viewport-root .cgs-cam-preset-btn.active {
  background: rgba(217, 164, 65, 0.18) !important;
  border-color: rgba(217, 164, 65, 0.46) !important;
  color: #e8c373 !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08) !important;
}
[data-theme="light"] .viewport-root.local3d-viewport-root .cgs-cam-preset-btn.active {
  background: rgba(184, 132, 32, 0.15) !important;
  border-color: rgba(184, 132, 32, 0.46) !important;
  color: #7a520c !important;
}
.viewport-root.local3d-viewport-root .cgs-cam-preset-btn:focus-visible {
  outline: 2px solid rgba(217, 164, 65, 0.82) !important;
  outline-offset: 2px !important;
}
[data-theme="light"] .viewport-root.local3d-viewport-root .cgs-cam-preset-btn:focus-visible {
  outline-color: rgba(154, 101, 8, 0.82) !important;
}
.viewport-root.local3d-viewport-root .cgs-cam-preset-sep {
  width: 22px !important;
  height: 1px !important;
  background: rgba(255, 255, 255, 0.14) !important;
  margin: 2px 0 !important;
  flex-shrink: 0 !important;
}
[data-theme="light"] .viewport-root.local3d-viewport-root .cgs-cam-preset-sep {
  background: rgba(24, 24, 27, 0.14) !important;
}
`;
  document.head.appendChild(style);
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
  private pendingCameraPreset: CameraPreset | null = null;
  private activeCameraPreset: CameraPreset | null = null;
  private drawerOpen = false;
  private presetPillEl: HTMLElement | null = null;
  private presetButtons = new Map<CameraPreset, HTMLButtonElement>();
  private resizeObserver: ResizeObserver | null = null;
  private rayPickListeners = new Set<(pick: RayPickResult) => void>();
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
    ensureCameraPresetStyles();
    this.el = document.createElement('div');
    this.el.className = 'viewport-root local3d-viewport-root';

    this.onMessageBound = (ev: MessageEvent) => this.handleMessage(ev);
    window.addEventListener('message', this.onMessageBound);

    this.onHighlightVelocityBound = (ev: Event) => this.handleVelocityHighlightEvent(ev);
    window.addEventListener('cgs:highlight-velocity', this.onHighlightVelocityBound);

    this.ensureMounted(store.get());
    this.mountCameraPresetPill();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.updatePresetPillVisibility());
      this.resizeObserver.observe(this.el);
    }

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

  private mountCameraPresetPill(): void {
    if (this.presetPillEl) return;
    const pill = document.createElement('div');
    pill.className = 'cgs-cam-preset-pill';
    pill.setAttribute('role', 'toolbar');
    pill.setAttribute('aria-orientation', 'vertical');
    pill.setAttribute('aria-label', '3D camera presets');
    pill.setAttribute('data-camera-preset-pill', '');
    pill.setAttribute('data-camera-presets', '');

    const specs: Array<{ preset: CameraPreset; label: string; title: string; sepBefore?: boolean }> = [
      { preset: 'face-on', label: 'Face', title: 'Face-on view (disk normal) (1)' },
      { preset: 'edge-on', label: 'Edge', title: 'Edge-on view (90° inclination) (2)' },
      { preset: 'iso', label: 'Iso', title: 'Isometric 35°/45° view (3)' },
      { preset: 'reset', label: 'Reset', title: 'Reset default home view (0 / R)', sepBefore: true },
    ];

    for (const spec of specs) {
      if (spec.sepBefore) {
        const sep = document.createElement('span');
        sep.className = 'cgs-cam-preset-sep';
        sep.setAttribute('aria-hidden', 'true');
        pill.appendChild(sep);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cgs-cam-preset-btn';
      btn.dataset.cameraPreset = spec.preset;
      btn.title = spec.title;
      btn.textContent = spec.label;
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.setCameraPreset(spec.preset);
      });
      this.presetButtons.set(spec.preset, btn);
      pill.appendChild(btn);
    }

    this.presetPillEl = pill;
    this.el.appendChild(pill);
    this.updatePresetPillVisibility();
  }

  private syncActivePresetUI(preset: CameraPreset | null): void {
    this.activeCameraPreset = preset;
    for (const [key, btn] of this.presetButtons) {
      const isActive = key === preset && preset !== 'reset';
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }
  }

  private updatePresetPillVisibility(): void {
    this.el.dataset.drawerOpen = String(this.drawerOpen);
    if (!this.presetPillEl) return;
    // Left camera preset rail (left: 12px, width: 44px) never collides with the left drawer (left: 62px);
    // only hide if the 3D viewport is extremely short (< 410px) so it never touches the top-left tool rail.
    const height = this.el.clientHeight || 0;
    const hideForShortStage = height > 0 && height < 410;
    this.presetPillEl.classList.toggle('drawer-narrow-hidden', hideForShortStage);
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

    // Drop transient hover highlight & drawer state when switching objects; pinned selections resync on ready
    if (this.pendingVelocityHighlight && !this.pendingVelocityHighlight.pinned) {
      this.pendingVelocityHighlight = null;
    }
    this.drawerOpen = false;
    this.syncActivePresetUI(null);
    this.updatePresetPillVisibility();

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
    if (this.pendingCameraPreset) {
      const preset = this.pendingCameraPreset;
      this.pendingCameraPreset = null;
      this.post({ type: 'cgs:camera-preset', preset, silent: true });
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
    } else if (msg.type === 'cgs:ray-pick' || msg.type === 'cgs:aim-ray-pick') {
      const nx = Number(msg.nx);
      const ny = Number(msg.ny);
      const rFrac = Number.isFinite(Number(msg.rFrac)) ? Number(msg.rFrac) : Math.hypot(nx, ny);
      const paDeg = Number.isFinite(Number(msg.paDeg))
        ? Number(msg.paDeg)
        : ((Math.atan2(ny, nx) * 180) / Math.PI + 360) % 360;
      if (Number.isFinite(nx) && Number.isFinite(ny)) {
        const pick: RayPickResult = { nx, ny, rFrac, paDeg };
        for (const cb of this.rayPickListeners) {
          try {
            cb(pick);
          } catch {
            // isolate ray-pick listeners
          }
        }
      }
    } else if (msg.type === 'cgs:camera-preset-applied') {
      const p = msg.preset;
      if (p === 'face-on' || p === 'edge-on' || p === 'iso' || p === 'reset') {
        this.syncActivePresetUI(p);
      } else {
        this.syncActivePresetUI(null);
      }
    } else if (msg.type === 'cgs-drawer-state') {
      this.drawerOpen = Boolean(msg.open);
      this.updatePresetPillVisibility();
    }
  }

  setCameraPreset(preset: CameraPreset): void {
    this.syncActivePresetUI(preset);
    if (!this.iframeReady) {
      this.pendingCameraPreset = preset;
      return;
    }
    this.pendingCameraPreset = null;
    this.post({ type: 'cgs:camera-preset', preset });
  }

  getActiveCameraPreset(): CameraPreset | null {
    return this.activeCameraPreset;
  }

  onRayPick(cb: (pick: RayPickResult) => void): () => void {
    this.rayPickListeners.add(cb);
    return () => {
      this.rayPickListeners.delete(cb);
    };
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
    this.setCameraPreset('reset');
  }

  toggleHandsFree(): void {
    this.post({ type: 'cgs-toggle-handsfree' });
  }

  exportSnapshotPng(): void {
    this.post({ type: 'cgs-export-png' });
  }

  resize(): void {
    // Iframe fills container via CSS 100% x 100%; viewer3d.js responds to window resize.
    this.updatePresetPillVisibility();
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
    this.pendingCameraPreset = null;
    this.activeCameraPreset = null;
    this.drawerOpen = false;
    for (const [, entry] of this.pendingCaptures) {
      window.clearTimeout(entry.timer);
      entry.resolve(null);
    }
    this.pendingCaptures.clear();
    this.telemetryListeners.clear();
    this.rayPickListeners.clear();
    this.telemetrySubscribed = false;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.presetButtons.clear();
    this.presetPillEl?.remove();
    this.presetPillEl = null;
    this.unsubscribe();
    this.iframe?.remove();
    this.iframe = null;
  }
}
