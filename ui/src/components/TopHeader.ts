import { APP_VERSION } from '../data/catalog';
import { store } from '../state/store';
import type { LayoutMode, StudioState, WorkspaceTabId } from '../types';

export const COSMIC_LOGO_SVG = `
<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
  <ellipse cx="12" cy="12" rx="9.5" ry="5.6" transform="rotate(-24 12 12)" stroke="currentColor" stroke-width="1.35" opacity="0.88"/>
  <ellipse cx="12" cy="12" rx="5.2" ry="3.0" transform="rotate(-24 12 12)" stroke="var(--gold)" stroke-width="1.15" opacity="0.85"/>
  <line x1="2.5" y1="18.2" x2="21.5" y2="5.8" stroke="var(--gold)" stroke-width="1.35" stroke-linecap="round"/>
  <line x1="7.2" y1="13.8" x2="8.5" y2="15.8" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
  <line x1="11.4" y1="11.0" x2="12.7" y2="13.0" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
  <line x1="15.6" y1="8.3" x2="16.9" y2="10.3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
  <circle cx="12" cy="12" r="1.7" fill="currentColor"/>
</svg>
`;

export interface TopHeaderActions {
  onRecenter: () => void;
  onExportCsv: () => void;
  onSavePng: () => void;
  onToggleHandsFree: () => void;
}

type MenuName = 'file' | 'view' | 'window' | 'help' | null;

export class TopHeader {
  readonly el: HTMLElement;
  private layoutBtns = new Map<LayoutMode, HTMLButtonElement>();
  private workspaceBtns = new Map<WorkspaceTabId, HTMLButtonElement>();
  private localOnlyEls: HTMLElement[] = [];
  private openMenu: MenuName = null;
  private actions: TopHeaderActions;

  constructor(actions: TopHeaderActions) {
    this.actions = actions;
    this.el = document.createElement('header');
    this.el.className = 'top-header';
    this.render();
    this.sync(store.get());
    store.subscribe((state) => this.sync(state));
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="header-left">
        <button class="icon-btn-flat" data-local-only data-action="toggle-rail" title="Toggle Object Sidebar ([)" aria-label="Toggle Object Sidebar">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <rect x="3" y="4" width="18" height="16" rx="2"/>
            <path d="M9 4v16"/>
          </svg>
        </button>

        <div class="brand-mark">
          <span class="brand-logo">${COSMIC_LOGO_SVG}</span>
          <span class="brand-title">Cosmic Gas Studio</span>
        </div>

        <nav class="menu-bar" aria-label="Application menu">
          <div class="menu-item-wrap">
            <button class="menu-trigger" data-menu="file">File</button>
            <div class="menu-dropdown" data-dropdown="file">
              <button class="menu-option" data-cmd="open-hdf5">
                <span>Open Local HDF5 Snapshot…</span>
              </button>
              <button class="menu-option" data-cmd="export-csv">
                <span>Export Spectrum (CSV)</span>
              </button>
              <button class="menu-option" data-cmd="save-png">
                <span>Save 3D Snapshot (PNG)</span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" data-cmd="check-updates">
                <span>Check for Updates…</span>
              </button>
            </div>
          </div>

          <div class="menu-item-wrap">
            <button class="menu-trigger" data-menu="view">View</button>
            <div class="menu-dropdown" data-dropdown="view">
              <button class="menu-option" data-cmd="toggle-rail">
                <span>Toggle Object Sidebar</span>
                <span class="menu-kbd">[</span>
              </button>
              <button class="menu-option" data-cmd="recenter">
                <span>Re-center 3D Camera</span>
                <span class="menu-kbd">R</span>
              </button>
              <button class="menu-option" data-cmd="toggle-handsfree">
                <span>Hands-Free (Head &amp; Hand)</span>
                <span class="menu-check" data-check="handsFree"></span>
              </button>
              <button class="menu-option" data-cmd="toggle-orbit">
                <span data-label="orbit-check">Auto-Orbit</span>
                <span class="menu-kbd">O</span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" data-cmd="toggle-stars">
                <span data-label="stars-check">Stars / Stellar Light</span>
                <span class="menu-check" data-check="stars"></span>
              </button>
              <button class="menu-option" data-cmd="toggle-dust">
                <span data-label="dust-check">Dust Lanes / Extinction</span>
                <span class="menu-check" data-check="dust"></span>
              </button>
              <button class="menu-option" data-cmd="toggle-virial">
                <span>Virial R₂₀₀c Shell</span>
                <span class="menu-check" data-check="virialShell"></span>
              </button>
              <button class="menu-option" data-cmd="toggle-sightline">
                <span>3D Sightline Ray</span>
                <span class="menu-check" data-check="sightline"></span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" data-cmd="toggle-theme">
                <span>Toggle Dark / Light Theme</span>
                <span class="menu-kbd">T</span>
              </button>
            </div>
          </div>

          <div class="menu-item-wrap">
            <button class="menu-trigger" data-menu="window">Window</button>
            <div class="menu-dropdown" data-dropdown="window">
              <button class="menu-option" data-cmd="ws-ism"><span>ISM (6) Portal</span></button>
              <button class="menu-option" data-cmd="ws-cgm"><span>CGM (507) Portal</span></button>
              <button class="menu-option" data-cmd="ws-icm"><span>ICM (382) Portal</span></button>
              <button class="menu-option" data-cmd="ws-igm"><span>IGM (6) Portal</span></button>
              <button class="menu-option" data-cmd="ws-local-hdf5"><span>Local HDF5 (Rust)</span></button>
              <div class="menu-divider"></div>
              <button class="menu-option" data-cmd="layout-split">
                <span>Split 3D + Spectra</span>
                <span class="menu-kbd">1</span>
              </button>
              <button class="menu-option" data-cmd="layout-3d">
                <span>3D Focus</span>
                <span class="menu-kbd">2</span>
              </button>
              <button class="menu-option" data-cmd="layout-spectra">
                <span>Spectra Focus</span>
                <span class="menu-kbd">3</span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" data-cmd="open-palette">
                <span>Command Palette</span>
                <span class="menu-kbd">⌘K</span>
              </button>
            </div>
          </div>

          <div class="menu-item-wrap">
            <button class="menu-trigger" data-menu="help">Help</button>
            <div class="menu-dropdown" data-dropdown="help">
              <button class="menu-option" data-cmd="help-docs">
                <span>Documentation &amp; User Guide</span>
              </button>
              <button class="menu-option" data-cmd="help-shortcuts">
                <span>Keyboard Shortcuts</span>
              </button>
              <button class="menu-option" data-cmd="help-credits">
                <span>Data Credits &amp; Citations</span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" data-cmd="check-updates">
                <span>Check for Updates…</span>
              </button>
              <button class="menu-option" data-cmd="help-about">
                <span>About Cosmic Gas Studio v${APP_VERSION}</span>
              </button>
            </div>
          </div>
        </nav>
      </div>

      <nav class="workspace-tabs" role="tablist" aria-label="Cosmic Scale Workspaces">
        <button class="workspace-tab" role="tab" data-workspace="ism" title="Multiphase ISM Atlas (6 regimes · 31 AU – 1 kpc)">
          <span>ISM</span><span class="workspace-count">6</span>
        </button>
        <button class="workspace-tab" role="tab" data-workspace="cgm" title="CGM-ATLAS (507 galaxies · 9 suites · 12 pc – 400 kpc)">
          <span>CGM</span><span class="workspace-count">507</span>
        </button>
        <button class="workspace-tab" role="tab" data-workspace="icm" title="ICM-ATLAS (382 clusters · ±4 Mpc)">
          <span>ICM</span><span class="workspace-count">382</span>
        </button>
        <button class="workspace-tab" role="tab" data-workspace="igm" title="IGM-ATLAS (6 whole-box volumes · 313 cosmic-web halos)">
          <span>IGM</span><span class="workspace-count">6</span>
        </button>
        <button class="workspace-tab workspace-tab-rust" role="tab" data-workspace="local-hdf5" title="Native Rust SALSA Voronoi Ray-Tracer &amp; CLOUDY c17.03 Local HDF5 Workbench">
          <span>Local HDF5</span><span class="workspace-count">Rust</span>
        </button>
      </nav>

      <div class="header-right">
        <div class="segmented" data-local-only role="group" aria-label="Workspace layout">
          <button class="segmented-btn" data-layout="split" title="Split 3D + Spectra (1)">Split</button>
          <button class="segmented-btn" data-layout="3d" title="3D Focus (2)">3D</button>
          <button class="segmented-btn" data-layout="spectra" title="Spectra Focus (3)">Spectra</button>
        </div>

        <button class="header-pill-btn" data-action="open-hdf5" title="Open Local HDF5 Snapshot (AREPO / GIZMO / Gadget-4 / Athena++)">
          <span>HDF5</span>
        </button>

        <button class="header-pill-btn" data-action="open-update" title="Check for Cosmic Gas Studio Updates">
          <span>Update</span>
        </button>

        <button class="icon-btn" data-action="open-help" title="Documentation &amp; Help" aria-label="Documentation &amp; Help">
          <span style="font-weight:600;font-size:12px;">?</span>
        </button>
      </div>
    `;

    this.localOnlyEls = Array.from(this.el.querySelectorAll<HTMLElement>('[data-local-only]'));

    this.el.querySelectorAll<HTMLButtonElement>('[data-workspace]').forEach((btn) => {
      const ws = btn.dataset.workspace as WorkspaceTabId;
      this.workspaceBtns.set(ws, btn);
      btn.addEventListener('click', () => store.patch({ activeWorkspace: ws }));
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-layout]').forEach((btn) => {
      const mode = btn.dataset.layout as LayoutMode;
      this.layoutBtns.set(mode, btn);
      btn.addEventListener('click', () => store.patch({ layoutMode: mode }));
    });

    this.el.querySelector('[data-action="toggle-rail"]')?.addEventListener('click', () => {
      store.patch({ railCollapsed: !store.get().railCollapsed });
    });

    this.el.querySelector('[data-action="open-hdf5"]')?.addEventListener('click', () => {
      store.patch({ hdf5ModalOpen: true });
    });

    this.el.querySelector('[data-action="open-update"]')?.addEventListener('click', () => {
      store.openUpdateModal();
    });

    this.el.querySelector('[data-action="open-help"]')?.addEventListener('click', () => {
      store.openHelp('quickstart');
    });

    // Menu bar triggers
    this.el.querySelectorAll<HTMLButtonElement>('[data-menu]').forEach((btn) => {
      const menu = btn.dataset.menu as Exclude<MenuName, null>;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setMenu(this.openMenu === menu ? null : menu);
      });
      btn.addEventListener('mouseenter', () => {
        if (this.openMenu && this.openMenu !== menu) {
          this.setMenu(menu);
        }
      });
    });

    // Menu commands
    this.el.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const cmd = btn.dataset.cmd!;
        this.setMenu(null);
        this.runCommand(cmd);
      });
    });

    window.addEventListener('click', () => {
      if (this.openMenu) this.setMenu(null);
    });
  }

  private setMenu(name: MenuName): void {
    this.openMenu = name;
    this.el.querySelectorAll<HTMLButtonElement>('[data-menu]').forEach((btn) => {
      btn.classList.toggle('open', btn.dataset.menu === name);
    });
    this.el.querySelectorAll<HTMLElement>('[data-dropdown]').forEach((dd) => {
      dd.classList.toggle('open', dd.dataset.dropdown === name);
    });
  }

  private runCommand(cmd: string): void {
    const st = store.get();
    switch (cmd) {
      case 'open-hdf5':
        store.patch({ hdf5ModalOpen: true });
        break;
      case 'export-csv':
        this.actions.onExportCsv();
        break;
      case 'save-png':
        this.actions.onSavePng();
        break;
      case 'check-updates':
        store.openUpdateModal();
        break;
      case 'toggle-rail':
        store.patch({ railCollapsed: !st.railCollapsed });
        break;
      case 'recenter':
        this.actions.onRecenter();
        break;
      case 'toggle-handsfree':
        if (st.activeWorkspace !== 'local-hdf5') {
          store.patch({ activeWorkspace: 'local-hdf5' });
        }
        this.actions.onToggleHandsFree();
        break;
      case 'toggle-orbit':
        store.patch({ autoOrbit: !st.autoOrbit });
        break;
      case 'toggle-stars':
        store.updateLayers({ stars: !st.layers.stars });
        break;
      case 'toggle-dust':
        store.updateLayers({ dust: !st.layers.dust });
        break;
      case 'toggle-virial':
        store.updateLayers({ virialShell: !st.layers.virialShell });
        break;
      case 'toggle-sightline':
        store.updateLayers({ sightline: !st.layers.sightline });
        break;
      case 'toggle-theme':
        store.patch({ theme: st.theme === 'dark' ? 'light' : 'dark' });
        break;
      case 'ws-ism':
        store.patch({ activeWorkspace: 'ism' });
        break;
      case 'ws-cgm':
        store.patch({ activeWorkspace: 'cgm' });
        break;
      case 'ws-icm':
        store.patch({ activeWorkspace: 'icm' });
        break;
      case 'ws-igm':
        store.patch({ activeWorkspace: 'igm' });
        break;
      case 'ws-local-hdf5':
        store.patch({ activeWorkspace: 'local-hdf5' });
        break;
      case 'layout-split':
        store.patch({ activeWorkspace: 'local-hdf5', layoutMode: 'split' });
        break;
      case 'layout-3d':
        store.patch({ activeWorkspace: 'local-hdf5', layoutMode: '3d' });
        break;
      case 'layout-spectra':
        store.patch({ activeWorkspace: 'local-hdf5', layoutMode: 'spectra' });
        break;
      case 'open-palette':
        store.patch({ activeWorkspace: 'local-hdf5', paletteOpen: true });
        break;
      case 'help-docs':
      case 'help-about':
        store.openHelp('quickstart');
        break;
      case 'help-shortcuts':
        store.openHelp('shortcuts');
        break;
      case 'help-credits':
        store.openHelp('credits');
        break;
    }
  }

  private sync(state: StudioState): void {
    const isLocal = state.activeWorkspace === 'local-hdf5';
    for (const el of this.localOnlyEls) {
      el.style.display = isLocal ? '' : 'none';
    }
    for (const [ws, btn] of this.workspaceBtns) {
      const active = state.activeWorkspace === ws;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    }
    for (const [mode, btn] of this.layoutBtns) {
      btn.classList.toggle('active', state.layoutMode === mode);
    }

    const setCheck = (key: 'stars' | 'dust' | 'virialShell' | 'sightline') => {
      const node = this.el.querySelector(`[data-check="${key}"]`);
      if (node) node.textContent = state.layers[key] ? '✓' : '';
    };
    setCheck('stars');
    setCheck('dust');
    setCheck('virialShell');
    setCheck('sightline');
    const hfNode = this.el.querySelector('[data-check="handsFree"]');
    if (hfNode) hfNode.textContent = state.handsFree ? '✓' : 'H';
  }
}
