import { APP_VERSION, CATALOG_OBJECTS } from '../data/catalog';
import { store } from '../state/store';
import type { LayoutMode, ScaleId, StudioState } from '../types';
import { uisfx } from '../utils/uisfx';

export const GITHUB_REPO_URL = 'https://github.com/tanmay-starslab/cosmic-gas-studio';

const GITHUB_ICON_SVG = `
<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
  <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38l-.01-1.49c-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48l-.01 2.2c0 .21.15.46.55.38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8z"/>
</svg>
`;

const SOUND_ON_SVG = `
<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M2.5 6h2.6l3.4-2.8v9.6L5.1 10H2.5z"/>
  <path d="M11 5.5a3.5 3.5 0 0 1 0 5"/>
  <path d="M12.9 3.6a6 6 0 0 1 0 8.8"/>
</svg>
`;

const SOUND_OFF_SVG = `
<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M2.5 6h2.6l3.4-2.8v9.6L5.1 10H2.5z"/>
  <path d="M11 6l3.5 4M14.5 6L11 10"/>
</svg>
`;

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
  private breadcrumbEl!: HTMLElement;
  private soundBtn!: HTMLButtonElement;
  private openMenu: MenuName = null;
  private actions: TopHeaderActions;

  constructor(actions: TopHeaderActions) {
    this.actions = actions;
    this.el = document.createElement('header');
    this.el.className = 'top-header';
    this.render();
    this.sync(store.get());
    this.syncSound(uisfx.isEnabled());
    store.subscribe((state) => this.sync(state));
    uisfx.subscribe((enabled) => this.syncSound(enabled));
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="header-left">
        <button class="icon-btn-flat" data-action="toggle-rail" title="Toggle Object Sidebar ([)" aria-label="Toggle Object Sidebar">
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
              <button class="menu-option" data-cmd="toggle-sound">
                <span>UI Sound Effects (uisfx)</span>
                <span class="menu-check" data-check="sound"></span>
              </button>
              <button class="menu-option" data-cmd="toggle-theme">
                <span>Toggle Dark / Light Theme</span>
                <span class="menu-kbd">T</span>
              </button>
            </div>
          </div>

          <div class="menu-item-wrap">
            <button class="menu-trigger" data-menu="window">Window</button>
            <div class="menu-dropdown" data-dropdown="window">
              <button class="menu-option" data-cmd="scale-ism"><span>Jump to ISM (6)</span></button>
              <button class="menu-option" data-cmd="scale-cgm"><span>Jump to CGM (507)</span></button>
              <button class="menu-option" data-cmd="scale-icm"><span>Jump to ICM (382)</span></button>
              <button class="menu-option" data-cmd="scale-igm"><span>Jump to IGM (6)</span></button>
              <button class="menu-option" data-cmd="open-hdf5"><span>Open Local HDF5…</span></button>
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
              <button class="menu-option" data-cmd="open-github">
                <span>GitHub Repository &amp; Issues ↗</span>
              </button>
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

      <div class="header-breadcrumb mono" data-slot="breadcrumb" title="Active Object &amp; Data Source"></div>

      <div class="header-right">
        <div class="segmented" role="group" aria-label="Workspace layout">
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

        <button class="icon-btn" data-action="toggle-sound" title="Toggle Subtle UI Sounds" aria-label="Toggle Subtle UI Sounds" aria-pressed="true">
          ${SOUND_ON_SVG}
        </button>

        <a
          class="icon-btn"
          href="${GITHUB_REPO_URL}"
          target="_blank"
          rel="noopener noreferrer"
          title="GitHub Repository, Issues &amp; Releases"
          aria-label="GitHub Repository"
        >
          ${GITHUB_ICON_SVG}
        </a>

        <button class="icon-btn" data-action="open-help" title="Documentation &amp; Help" aria-label="Documentation &amp; Help">
          <span style="font-weight:600;font-size:12px;">?</span>
        </button>
      </div>
    `;

    this.breadcrumbEl = this.el.querySelector('[data-slot="breadcrumb"]')!;
    this.soundBtn = this.el.querySelector('[data-action="toggle-sound"]')!;

    this.el.querySelectorAll<HTMLButtonElement>('[data-layout]').forEach((btn) => {
      const mode = btn.dataset.layout as LayoutMode;
      this.layoutBtns.set(mode, btn);
      btn.addEventListener('click', () => {
        if (store.get().layoutMode !== mode) uisfx.play('select');
        store.patch({ layoutMode: mode });
      });
    });

    this.soundBtn.addEventListener('click', () => {
      uisfx.toggle();
    });

    this.el.querySelector('[data-action="toggle-rail"]')?.addEventListener('click', () => {
      uisfx.play('click');
      store.patch({ railCollapsed: !store.get().railCollapsed });
    });

    this.el.querySelector('[data-action="open-hdf5"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      store.patch({ hdf5ModalOpen: true });
    });

    this.el.querySelector('[data-action="open-update"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      store.openUpdateModal();
    });

    this.el.querySelector('[data-action="open-help"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      store.openHelp('quickstart');
    });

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
    const wasOpen = this.openMenu !== null;
    this.openMenu = name;
    if (!wasOpen && name !== null) {
      uisfx.play('popover-open');
    }
    this.el.querySelectorAll<HTMLButtonElement>('[data-menu]').forEach((btn) => {
      btn.classList.toggle('open', btn.dataset.menu === name);
    });
    this.el.querySelectorAll<HTMLElement>('[data-dropdown]').forEach((dd) => {
      dd.classList.toggle('open', dd.dataset.dropdown === name);
    });
  }

  private syncSound(enabled: boolean): void {
    if (this.soundBtn) {
      this.soundBtn.innerHTML = enabled ? SOUND_ON_SVG : SOUND_OFF_SVG;
      this.soundBtn.setAttribute('aria-pressed', String(enabled));
      this.soundBtn.classList.toggle('active', enabled);
      this.soundBtn.title = enabled ? 'UI Sounds: On (click to mute)' : 'UI Sounds: Muted (click to enable)';
    }
    const check = this.el.querySelector('[data-check="sound"]');
    if (check) check.textContent = enabled ? '✓' : '';
  }

  private jumpScale(scale: ScaleId): void {
    uisfx.play('scale');
    const st = store.get();
    const first = [...st.nativeSnapshots, ...CATALOG_OBJECTS].find((o) => o.scale === scale);
    if (first) {
      store.selectObject(first);
    } else {
      store.patch({ activeScale: scale, suiteFilter: 'ALL' });
    }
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
      case 'toggle-sound':
        uisfx.toggle();
        break;
      case 'toggle-theme':
        uisfx.play('click');
        store.patch({ theme: st.theme === 'dark' ? 'light' : 'dark' });
        break;
      case 'open-github':
        uisfx.play('click');
        window.open(GITHUB_REPO_URL, '_blank', 'noopener,noreferrer');
        break;
      case 'scale-ism':
        this.jumpScale('ISM');
        break;
      case 'scale-cgm':
        this.jumpScale('CGM');
        break;
      case 'scale-icm':
        this.jumpScale('ICM');
        break;
      case 'scale-igm':
        this.jumpScale('IGM');
        break;
      case 'layout-split':
        store.patch({ layoutMode: 'split' });
        break;
      case 'layout-3d':
        store.patch({ layoutMode: '3d' });
        break;
      case 'layout-spectra':
        store.patch({ layoutMode: 'spectra' });
        break;
      case 'open-palette':
        store.patch({ paletteOpen: true });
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
    for (const [mode, btn] of this.layoutBtns) {
      btn.classList.toggle('active', state.layoutMode === mode);
    }

    const obj = state.activeObject;
    const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
    const sourceBadge = isLocal ? 'Rust Local HDF5' : '256³ HF SSD';
    this.breadcrumbEl.textContent = `${obj.scale} · ${obj.name} · ${sourceBadge}`;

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
