import { API_BASE } from '../api/client';
import { store } from '../state/store';
import type { CosmicObject, StudioState } from '../types';

/**
 * Exact `viewer3d.js` + `raymarch.js` + `tf.js` + `tfeditor.js` + `colormaps.js` +
 * `hands.js` + `temet.js` + `cloudy_emissivity.js` 3D engine embedded inside the
 * `Local HDF5 (Rust)` tab via `/portals/local3d/index.html` backed by `/api/local-viz/`.
 */
export class Viewport3D {
  readonly el: HTMLElement;
  private iframe: HTMLIFrameElement | null = null;
  private mountedKey = '';
  private ignoreNextRaySync = false;
  private onMessageBound: (ev: MessageEvent) => void;
  private unsubscribe: () => void;

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'viewport-root local3d-viewport-root';

    this.onMessageBound = (ev: MessageEvent) => this.handleMessage(ev);
    window.addEventListener('message', this.onMessageBound);

    if (store.get().activeWorkspace === 'local-hdf5') {
      this.ensureMounted(store.get());
    }

    this.unsubscribe = store.subscribe((state, changed) => {
      if (changed.has('activeWorkspace') && state.activeWorkspace === 'local-hdf5') {
        this.ensureMounted(state);
      }

      if (!this.iframe) return;

      if (changed.has('theme')) {
        this.post({ type: 'cgs-set-theme', theme: state.theme });
      }

      if (changed.has('activeObject') || changed.has('nativeSnapshots')) {
        const nextKey = this.objectReloadKey(state.activeObject);
        if (nextKey !== this.mountedKey) {
          this.mountedKey = nextKey;
          this.reloadManifest(state);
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
    return `${obj.id}|${obj.hdf5Path ?? ''}|${obj.scale}|${obj.suite}|${obj.boxSize}`;
  }

  private buildIframeUrl(state: StudioState): string {
    const obj = state.activeObject;
    const params = new URLSearchParams();
    params.set('theme', state.theme);
    params.set('impactB', String(state.ray.impactB));
    params.set('azimuthDeg', String(state.ray.azimuthDeg));
    params.set('inclinationDeg', String(state.ray.inclinationDeg));

    // Native HDF5 snapshots opened via POST /api/snapshot/open live in server state.loaded;
    // catalog objects pass object_id so /api/local-viz/ synthesizes & caches them on-demand.
    if (!obj.hdf5Path && !obj.id.startsWith('native-')) {
      params.set('object_id', obj.id);
      params.set('scale', obj.scale);
      params.set('suite', obj.suite);
      params.set('box_size', String(obj.boxSize));
    }

    return `${API_BASE}/portals/local3d/index.html?${params.toString()}`;
  }

  private ensureMounted(state: StudioState): void {
    if (this.iframe) return;
    this.mountedKey = this.objectReloadKey(state.activeObject);
    const iframe = document.createElement('iframe');
    iframe.className = 'local3d-iframe';
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    iframe.style.display = 'block';
    iframe.style.background = '#05070b';
    iframe.title = 'Local HDF5 (Rust) 3D Renderer';
    iframe.allow = 'camera; microphone; fullscreen; accelerometer; gyroscope';
    iframe.setAttribute('allowfullscreen', 'true');
    iframe.src = this.buildIframeUrl(state);
    this.iframe = iframe;
    this.el.appendChild(iframe);
  }

  private reloadManifest(state: StudioState): void {
    const obj = state.activeObject;
    const isNative = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
    const params: Record<string, string | number | null> = isNative
      ? { object_id: null, scale: null, suite: null, box_size: null }
      : {
          object_id: obj.id,
          scale: obj.scale,
          suite: obj.suite,
          box_size: obj.boxSize,
        };
    this.post({ type: 'cgs-reload-manifest', params });
  }

  private post(payload: Record<string, unknown>): void {
    try {
      this.iframe?.contentWindow?.postMessage(payload, '*');
    } catch {
      // ignore cross-frame race during reload
    }
  }

  private handleMessage(ev: MessageEvent): void {
    if (!this.iframe || ev.source !== this.iframe.contentWindow) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'cgs-ray-selected') {
      const impactB = Number(msg.impactB);
      const azimuthDeg = Number(msg.azimuthDeg);
      const inclinationDeg = Number(msg.inclinationDeg);
      if (Number.isFinite(impactB) && Number.isFinite(azimuthDeg) && Number.isFinite(inclinationDeg)) {
        this.ignoreNextRaySync = true;
        store.updateRay({ impactB, azimuthDeg, inclinationDeg });
      }
    } else if (msg.type === 'cgs-local3d-ready') {
      store.updateTelemetry({ lastError: null });
    }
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
    window.removeEventListener('message', this.onMessageBound);
    this.unsubscribe();
    this.iframe?.remove();
    this.iframe = null;
  }
}
