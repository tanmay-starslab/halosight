import { API_BASE } from '../api/client';
import { store } from '../state/store';
import type { CosmicObject, StudioState } from '../types';

function isLocalHdf5Object(obj: CosmicObject): boolean {
  return Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
}

/**
 * Unified single-workspace 3D stage backed by `/portals/unified3d/index.html`
 * (`viewer3d.js` + `raymarch.js` + `tf.js` + `tfeditor.js` + `colormaps.js` +
 * `hands.js` + `temet.js` + `cloudy_emissivity.js`).
 *
 * - Hosted 901 catalog objects stream real 5-level 256^3 HF cubes via `/api/hf-cache` SSD proxy.
 * - Local HDF5 snapshots stream live 5-level Rust cubes via `/api/local-viz/`.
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

    this.ensureMounted(store.get());

    this.unsubscribe = store.subscribe((state, changed) => {
      if (!this.iframe) return;

      if (changed.has('theme')) {
        this.post({ type: 'cgs-set-theme', theme: state.theme });
      }

      if (changed.has('layers')) {
        this.post({ type: 'cgs-toggle-layer', layer: 'stars', value: state.layers.stars });
        this.post({ type: 'cgs-toggle-layer', layer: 'dust', value: state.layers.dust });
        this.post({ type: 'cgs-toggle-layer', layer: 'virialShell', value: state.layers.virialShell });
        this.post({ type: 'cgs-toggle-layer', layer: 'sightline', value: state.layers.sightline });
      }

      if (changed.has('autoOrbit')) {
        this.post({ type: 'cgs-set-orbit', value: state.autoOrbit });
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
    return `${obj.id}|${obj.hdf5Path ?? ''}|${obj.vizBaseUrl ?? ''}|${obj.scale}|${obj.suite}|${obj.boxSize}`;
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

  private buildIframeUrl(state: StudioState): string {
    const params = new URLSearchParams();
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
    const iframe = document.createElement('iframe');
    iframe.className = 'local3d-iframe';
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    iframe.style.display = 'block';
    iframe.style.background = '#05070b';
    iframe.title = 'Cosmic Gas Studio Unified 3D Renderer';
    iframe.allow = 'camera; microphone; fullscreen; accelerometer; gyroscope';
    iframe.setAttribute('allowfullscreen', 'true');
    iframe.src = this.buildIframeUrl(state);
    this.iframe = iframe;
    this.el.appendChild(iframe);
  }

  private reloadManifest(state: StudioState): void {
    if (this.iframe) {
      const url = new URL(this.buildIframeUrl(state), window.location.origin);
      url.searchParams.set('_v', String(Date.now()));
      this.iframe.src = url.toString();
    }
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
    } else if (msg.type === 'cgs-unified3d-ready' || msg.type === 'cgs-local3d-ready') {
      store.updateTelemetry({ lastError: null });
    } else if (msg.type === 'cgs-handsfree-state') {
      store.patch({ handsFree: Boolean(msg.active) });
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
