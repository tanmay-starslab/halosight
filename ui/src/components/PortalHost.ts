import { API_BASE } from '../api/client';
import { store } from '../state/store';
import type { WorkspaceTabId } from '../types';

type PortalTabId = Exclude<WorkspaceTabId, 'local-hdf5'>;

const PORTAL_META: Record<PortalTabId, { title: string; path: string }> = {
  ism: {
    title: 'Multiphase ISM Atlas (6 regimes)',
    path: '/portals/ism/index.html',
  },
  cgm: {
    title: 'CGM-ATLAS (507 galaxies)',
    path: '/portals/cgm/index.html',
  },
  icm: {
    title: 'ICM-ATLAS (382 clusters)',
    path: '/portals/icm/index.html',
  },
  igm: {
    title: 'IGM-ATLAS (6 whole-box volumes)',
    path: '/portals/igm/index.html',
  },
};

/**
 * Persistent lazy-mounted iframe host for the 4 bundled production web portals
 * (`ISM`, `CGM`, `ICM`, `IGM`). Keeps each portal alive once visited so tab switching
 * is instantaneous, with camera/microphone/fullscreen permissions enabled for
 * `hands.js` / `headctl.js` head & hand tracking.
 */
export class PortalHost {
  readonly el: HTMLElement;
  private frames = new Map<PortalTabId, HTMLIFrameElement>();

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'portal-host';
    this.sync(store.get().activeWorkspace);
    store.subscribe((state, changed) => {
      if (changed.has('activeWorkspace')) {
        this.sync(state.activeWorkspace);
      }
    });
  }

  private ensureFrame(tab: PortalTabId): HTMLIFrameElement {
    const existing = this.frames.get(tab);
    if (existing) return existing;

    const meta = PORTAL_META[tab];
    const iframe = document.createElement('iframe');
    iframe.className = 'portal-iframe';
    iframe.dataset.portal = tab;
    iframe.title = meta.title;
    iframe.allow = 'camera; microphone; fullscreen; accelerometer; gyroscope';
    iframe.setAttribute('allowfullscreen', 'true');
    iframe.src = `${API_BASE}${meta.path}`;
    this.frames.set(tab, iframe);
    this.el.appendChild(iframe);
    return iframe;
  }

  private sync(active: WorkspaceTabId): void {
    const isPortal = active !== 'local-hdf5';
    this.el.classList.toggle('hidden', !isPortal);
    if (!isPortal) return;

    this.ensureFrame(active);
    for (const [tab, frame] of this.frames) {
      frame.classList.toggle('active', tab === active);
    }
  }
}
