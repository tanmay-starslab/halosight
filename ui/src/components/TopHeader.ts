import { APP_VERSION } from '../data/catalog';
import { consumeEscapeEvent, hasOpenModalOverlay } from '../lib/modalOverlayGuard';
import { macroStore, type MacroStoreState } from '../state/macroStore';
import { getBrandLogoOption, getBrandLogoSrcSet, settingsStore } from '../state/settings';
import { store } from '../state/store';
import {
  isSplitViewActive,
  resolveEffectiveSplitLayout,
  workspaceRouter,
  type WorkspaceId,
} from '../state/workspaceRouter';
import type { LayoutMode, StudioState, UiMode } from '../types';
import { uisfx } from '../utils/uisfx';
import { tactileSound } from '../utils/tactileSound';
import { escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { renderShellGlassIcon } from '../icons/shellGlassIcons';
import { headerViewTooltips, noHostHaloReason, scaleHasHostHalo } from '../lib/controlRules';
import { latestView3dRules, starToggleReasons, VIEW3D_RULES_EVENT } from '../lib/controlGate';
import { runFeedbackCommand, type FeedbackCommand } from '../lib/feedbackReport';
import { WorkspaceBar } from './WorkspaceBar';
import { formatShortcutLabel } from '../lib/shortcutKeys';
import { requestUpdateCheck } from '../lib/updateBus';
import { pinDropdown, scrollSidewaysOnWheel, unpinDropdown } from '../lib/headerMenuPlacement';

let menuDropdownCssReady = false;
let menuDropdownCssPromise: Promise<boolean> | null = null;
let menuDropdownCssLoader: (() => Promise<boolean>) | null = null;

export function setMenuDropdownCssLoaderForTest(loader: (() => Promise<boolean>) | null): void {
  menuDropdownCssLoader = loader;
  menuDropdownCssReady = false;
  menuDropdownCssPromise = null;
}

function ensureMenuDropdownStyles(): Promise<boolean> {
  if (menuDropdownCssReady) return Promise.resolve(true);
  if (!menuDropdownCssPromise) {
    const load = menuDropdownCssLoader
      ? menuDropdownCssLoader()
      : Promise.all([
          import('../styles/top-header-menu-dropdown.css'),
          import('../styles/ion-zoom-export-glass.css'),
        ]).then(() => true);
    menuDropdownCssPromise = load
      .then((ok) => {
        if (ok) {
          menuDropdownCssReady = true;
          return true;
        }
        menuDropdownCssPromise = null;
        return false;
      })
      .catch(() => {
        menuDropdownCssPromise = null;
        return false;
      });
  }
  return menuDropdownCssPromise;
}

export const GITHUB_REPO_URL = 'https://github.com/tanmay-starslab/halosight';

const ASK_ICON_SVG = renderShellGlassIcon('ask-ai', 18);
const SIDEBAR_ICON_SVG = renderShellGlassIcon('sidebar-toggle', 20);
const SETTINGS_ICON_SVG = renderShellGlassIcon('settings-gear', 16);
const OBJECT_GALAXY_ICON_SVG = renderShellGlassIcon('object-galaxy', 18, 'crumb-icon');
const SEARCH_PALETTE_ICON_SVG = renderShellGlassIcon('search-palette', 18, 'crumb-search-icon');
const SPLIT_VIEW_ICON_SVG =
  '<svg class="header-split-icon" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1.75" y="2.25" width="12.5" height="11.5" rx="2"/><line x1="8" y1="2.5" x2="8" y2="13.5"/></svg>';

export interface TopHeaderActions {
  onRecenter: () => void;
  onExportCsv: () => void;
  onSavePng: () => void;
  onToggleHandsFree: () => void;
  onToggleAsk?: () => void;
  onOpenSettings?: () => void;
  onOpenDocs?: () => void;
  onOpenDreams?: () => void;
  onOpenExplainer?: () => void;
  onOpenFigureComposer?: () => void;
  onOpenVoInterop?: (tab?: 'votable' | 'samp' | 'session' | 'bibtex') => void;
  onOpenRemoteCompute?: () => void;
  onOpenUniversalImporter?: () => void;
  onToggleNotebookConsole?: () => void;
  onOpenMacroRecorder?: (tab?: 'ipynb' | 'python' | 'batch' | 'json') => void;
  onOpenProjectBundler?: () => void;
  onOpenLabsHub?: () => void;
  onSetUiMode?: (mode: UiMode) => void;
  onResetSplitRatio?: () => void;
  onToggleSplitView?: () => void;
  onSelectWorkspace?: (ws: WorkspaceId) => void;
  onPopOutWorkspace?: (ws?: WorkspaceId) => void;
  onExportFigure?: () => void;
  onExportSession?: () => void;
  onCopyLink?: () => void;
  onOpenShortcuts?: () => void;
  onFeedback?: (cmd: FeedbackCommand) => void;
}

type MenuName = 'file' | 'view' | 'help' | null;
type OpenMenuName = Exclude<MenuName, null>;
type MenubarItemKey = OpenMenuName | 'labs';

const MENUBAR_ORDER: readonly MenubarItemKey[] = ['file', 'view', 'labs', 'help'];

let topHeaderStylesInjected = false;
function ensureTopHeaderStyles(): void {
  if (topHeaderStylesInjected || typeof document === 'undefined') return;
  topHeaderStylesInjected = true;
  if (document.getElementById('cgs-topheader-ux-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-topheader-ux-styles';
  style.textContent = `
    .header-breadcrumb .crumb-sep:empty {
      display: inline-block;
      width: 1px;
      height: 12px;
      background: var(--border-strong);
      opacity: 0.7;
      flex-shrink: 0;
    }
    .top-header.menu-open,
    .top-header.has-open-menu {
      z-index: var(--z-floating-dock, 180);
    }
    .menu-option:focus-visible {
      background: var(--bg-active);
      outline: 2px solid var(--accent-border, var(--gold));
      outline-offset: -2px;
    }
    .header-macro-pill {
      gap: 5px;
      padding: 0 8px;
    }
    .header-explorer-settings {
      display: none;
      gap: 5px;
    }
    .header-split-toggle {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 26px;
      padding: 0 8px;
      border-radius: 7px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
    }
    .header-split-toggle:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
      border-color: var(--border-hairline);
    }
    .header-split-toggle.active,
    .header-split-toggle[aria-pressed='true'] {
      background: var(--bg-surface-2);
      color: var(--text-primary);
      border-color: var(--border-strong);
      font-weight: 600;
    }
    [data-theme='light'] .header-split-toggle.active,
    [data-theme='light'] .header-split-toggle[aria-pressed='true'] {
      background: var(--bg-active);
      border-color: rgba(0, 0, 0, 0.42);
    }
    .header-split-toggle:focus-visible {
      outline: 2px solid var(--accent-border, var(--gold));
      outline-offset: 1px;
    }
    .header-split-icon {
      flex-shrink: 0;
    }
    .header-macro-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--text-muted);
      flex-shrink: 0;
      transition: background-color 180ms ease, box-shadow 180ms ease;
    }
    .header-macro-pill.has-steps:not(.is-recording) .header-macro-dot {
      background: var(--gold);
    }
    .header-macro-pill.is-recording {
      border-color: rgba(239, 68, 68, 0.72);
      background: rgba(220, 38, 38, 0.16);
      color: var(--text-primary);
    }
    .header-macro-pill.is-recording .header-macro-dot {
      background: #ef4444;
      box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.28);
      animation: cgsMacroHeaderPulse 1.3s ease-in-out infinite;
    }
    .header-macro-count {
      font-family: var(--font-mono);
      font-size: 10.5px;
      padding: 0 4px;
      border-radius: 4px;
      background: var(--bg-surface-2);
      color: var(--text-primary);
    }
    @keyframes cgsMacroHeaderPulse {
      0%, 100% { box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.34); }
      50% { box-shadow: 0 0 0 5px rgba(239, 68, 68, 0.08); }
    }
    @media (prefers-reduced-motion: reduce) {
      .header-split-toggle,
      .header-macro-dot,
      .header-macro-pill.is-recording .header-macro-dot {
        animation: none !important;
        animation-duration: 0.01ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.01ms !important;
      }
    }
    @media (max-width: 1180px) {
      .header-macro-pill {
        padding: 0 6.5px;
      }
    }
    @media (max-width: 1100px) {
      .header-macro-label,
      .header-split-label,
      .header-settings-label {
        display: none;
      }
      .header-split-toggle {
        padding: 0 6px;
      }
    }
    /* Phones and narrow tablets: two header rows instead of a hidden sideways scroller.
       Row 1: rail toggle, brand, menus, then the action buttons. Row 2: view tabs, object chip, Explorer/Research. */
    @media (max-width: 900px) {
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell {
        grid-template-rows: auto minmax(0, 1fr) auto !important;
      }
      :root[data-perf-footer='false']:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell {
        grid-template-rows: auto minmax(0, 1fr) !important;
      }
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        height: auto;
        min-height: 40px;
        row-gap: 2px;
        padding: 3px 6px;
        overflow: visible;
      }
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header::after {
        content: '';
        order: 2;
        flex-basis: 100%;
        height: 0;
      }
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .header-center,
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .header-right {
        display: contents;
      }
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .header-left {
        order: 0;
      }
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .header-right > * {
        order: 1;
      }
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .header-split-toggle {
        margin-left: auto;
      }
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .header-center > *,
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .header-right > .ui-mode-segmented {
        order: 3;
      }
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .header-right > .ui-mode-segmented {
        margin-left: auto;
      }
      /* Fixed drawers and toasts sit 8px below the measured header height (default 69px -> 77px). */
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) #ask-chat-drawer,
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .nb-drawer.nb-dock-side,
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .cgs-toast {
        top: var(--cgs-drawer-top, 77px);
      }
    }
    @media (max-width: 480px) {
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header {
        gap: 3px;
        padding: 3px 4px;
      }
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .header-left {
        min-width: 0;
        gap: 3px;
      }
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .brand-mark {
        padding-right: 0;
      }
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .header-ask-label,
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .compute-pill-label {
        display: none;
      }
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .header-compute-pill,
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .header-macro-pill,
      :root:not([data-popout='true']):not([data-ui-mode='explorer']) .studio-shell .top-header .header-ask-btn {
        padding: 0 5px;
        min-width: 26px;
      }
    }
  `;
  document.head.appendChild(style);
}

export class TopHeader {
  readonly el: HTMLElement;
  private splitToggleBtn!: HTMLButtonElement;
  private uiModeBtns = new Map<UiMode, HTMLButtonElement>();
  private railToggleBtn!: HTMLButtonElement;
  private breadcrumbEl!: HTMLButtonElement;
  private askBtn!: HTMLButtonElement;
  private computePillBtn!: HTMLButtonElement;
  private computePillLabelEl!: HTMLElement;
  private macroPillBtn!: HTMLButtonElement;
  private macroPillLabelEl!: HTMLElement;
  private macroPillCountEl!: HTMLElement;
  private workspaceBar!: WorkspaceBar;
  private openMenu: MenuName = null;
  private pendingMenu: MenuName = null;
  private menuOpenSeq = 0;
  private actions: TopHeaderActions;
  private unsubStore: (() => void) | null = null;
  private unsubWorkspace: (() => void) | null = null;
  private unsubSound: (() => void) | null = null;
  private unsubMacro: (() => void) | null = null;
  private unsubSettings: (() => void) | null = null;
  private headerResizeObserver: ResizeObserver | null = null;
  private readonly onWindowClick = (): void => {
    if (this.openMenu || this.pendingMenu) this.setMenu(null);
  };
  private readonly onWindowBlur = (): void => {
    if (this.openMenu || this.pendingMenu) this.setMenu(null, false);
  };
  private readonly onWindowPointerDownCapture = (e: Event): void => {
    if (!this.openMenu && !this.pendingMenu) return;
    const rawTarget = e.target as Node | null;
    const el =
      rawTarget && 'nodeType' in rawTarget && rawTarget.nodeType === 3
        ? rawTarget.parentElement
        : (rawTarget as Element | null);
    if (el && typeof el.closest === 'function' && this.el.contains(el) && el.closest('[data-menu], [data-dropdown]')) {
      return;
    }
    this.setMenu(null, false);
  };
  private readonly onOverlayActivated = (): void => {
    if (this.openMenu || this.pendingMenu) this.setMenu(null, false);
  };
  private readonly onDocumentFocusIn = (e: FocusEvent): void => {
    if (!this.openMenu && !this.pendingMenu) return;
    const rawTarget = e.target as Node | null;
    const el =
      rawTarget && 'nodeType' in rawTarget && rawTarget.nodeType === 3
        ? rawTarget.parentElement
        : (rawTarget as Element | null);
    if (el && typeof el.closest === 'function' && this.el.contains(el) && el.closest('[data-menu], [data-dropdown]')) {
      return;
    }
    this.setMenu(null, false);
  };
  private readonly repinOpenMenu = (): void => {
    if (this.openMenu) this.applyMenuDom(this.openMenu);
    this.syncHeaderDrawerOffset();
  };
  private readonly onWindowKeyDown = (e: KeyboardEvent): void => {
    if (
      e.key === 'Escape' &&
      !e.defaultPrevented &&
      (this.openMenu || this.pendingMenu) &&
      !hasOpenModalOverlay()
    ) {
      consumeEscapeEvent(e);
      this.closeMenuAndRestoreFocus();
    }
  };

  private readonly onView3dRules = (): void => this.sync(store.get());

  constructor(actions: TopHeaderActions) {
    ensureTopHeaderStyles();
    this.actions = actions;
    this.el = document.createElement('header');
    this.el.className = 'top-header';
    this.render();
    this.sync(store.get());
    this.syncSound(uisfx.isEnabled());
    this.syncMacro(macroStore.get());
    this.syncSettings();
    this.unsubStore = store.subscribe((state) => this.sync(state));
    this.unsubWorkspace = workspaceRouter.subscribe(() => this.sync(store.get()));
    this.unsubSound = uisfx.subscribe((enabled) => this.syncSound(enabled));
    this.unsubMacro = macroStore.subscribe((mState) => this.syncMacro(mState));
    this.unsubSettings = settingsStore.subscribe(() => this.syncSettings());
    if (typeof ResizeObserver !== 'undefined') {
      this.headerResizeObserver = new ResizeObserver(() => this.syncHeaderDrawerOffset());
      this.headerResizeObserver.observe(this.el);
    }
    this.syncHeaderDrawerOffset();
  }

  private render(): void {
    const initialLogo = getBrandLogoOption(settingsStore.get().brandLogo);
    this.el.innerHTML = `
      <div class="header-left">
        <button
          type="button"
          class="icon-btn-flat header-sidebar-toggle"
          data-action="toggle-rail"
          data-tip-title="Toggle Sidebar"
          data-tip="Show or hide the workbench catalog drawer."
          data-tip-shortcut="⌘B"
          aria-label="Toggle Sidebar"
          aria-controls="cgs-scale-rail"
          aria-expanded="${String(!store.get().railCollapsed)}"
        >
          ${SIDEBAR_ICON_SVG}
        </button>

        <div class="brand-mark">
          <span class="brand-logo">
            <img
              class="brand-logo-img"
              src="${initialLogo.faviconSrc}"
              srcset="${getBrandLogoSrcSet(initialLogo)}"
              alt="HaloSight (${initialLogo.label})"
              width="22"
              height="22"
              decoding="async"
            />
          </span>
          <span class="brand-title">HaloSight</span>
        </div>

        <nav class="menu-bar" aria-label="Application menu">
          <div class="menu-item-wrap">
            <button
              id="cgs-menu-trigger-file"
              class="menu-trigger"
              data-menu="file"
              data-tip-title="File Menu"
              data-tip="Open local simulations, export spectra/figures, save sessions, or open Settings."
              aria-haspopup="menu"
              aria-controls="cgs-menu-file"
              aria-expanded="false"
            >File</button>
            <div id="cgs-menu-file" class="menu-dropdown" data-dropdown="file" role="menu" aria-labelledby="cgs-menu-trigger-file">
              <button class="menu-option" role="menuitem" data-cmd="open-hdf5">
                <span>Open Snapshot…</span>
                <span class="menu-kbd">${formatShortcutLabel('Mod+O')}</span>
              </button>
              <button
                class="menu-option"
                role="menuitem"
                data-cmd="open-dreams"
                data-tooltip="Browse DREAMS suites (Globus access per user) or open local DREAMS snapshots"
              >
                <span>DREAMS Project</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-universal-importer">
                <span>Import Simulation…</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-remote-compute">
                <span>Remote Cluster…</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="export-csv">
                <span>Export Spectrum (CSV)</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="save-png">
                <span>Save 3D Snapshot (PNG)</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-figure-composer">
                <span>Figure Composer…</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-vo-interop">
                <span>Send to Astronomy Tools…</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-macro-recorder">
                <span>Python &amp; Jupyter Macro…</span>
              </button>
              <button class="menu-option" role="menuitemcheckbox" aria-checked="false" data-cmd="toggle-notebook-console">
                <span>Python Console</span>
                <span class="menu-meta">
                  <span class="menu-check" data-check="notebook" aria-hidden="true"></span>
                  <span class="menu-kbd">${formatShortcutLabel('Mod+Shift+J')}</span>
                </span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-project-bundler">
                <span>Save Project Bundle…</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="export-figure">
                <span>Export Figure…</span>
                <span class="menu-kbd">${formatShortcutLabel('Mod+Shift+E')}</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="export-session">
                <span>Save / Load Session…</span>
                <span class="menu-kbd">${formatShortcutLabel('Mod+S')}</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="copy-link">
                <span>Copy Link</span>
                <span class="menu-kbd">L</span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" role="menuitem" data-cmd="open-settings">
                <span>Settings…</span>
                <span class="menu-kbd">${formatShortcutLabel('Mod+,')}</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="check-updates">
                <span>Check for Updates…</span>
              </button>
            </div>
          </div>

          <div class="menu-item-wrap">
            <button
              id="cgs-menu-trigger-view"
              class="menu-trigger"
              data-menu="view"
              data-tip-title="View Menu"
              data-tip="3D layers, camera, palette, theme and sound."
              aria-haspopup="menu"
              aria-controls="cgs-menu-view"
              aria-expanded="false"
            >View</button>
            <div id="cgs-menu-view" class="menu-dropdown" data-dropdown="view" role="menu" aria-labelledby="cgs-menu-trigger-view">
              <button class="menu-option" role="menuitemcheckbox" aria-checked="true" data-cmd="toggle-rail">
                <span>Atlas Sidebar</span>
                <span class="menu-meta">
                  <span class="menu-check" data-check="railVisible" aria-hidden="true"></span>
                  <span class="menu-kbd">${formatShortcutLabel('\\ / Mod+B')}</span>
                </span>
              </button>
              <button class="menu-option" role="menuitemcheckbox" aria-checked="true" data-cmd="toggle-3d-pane">
                <span>3D Viewport</span>
                <span class="menu-check" data-check="pane3d" aria-hidden="true"></span>
              </button>
              <button class="menu-option" role="menuitemcheckbox" aria-checked="true" data-cmd="toggle-spectra-pane">
                <span>Spectra Pane</span>
                <span class="menu-check" data-check="paneSpectra" aria-hidden="true"></span>
              </button>
              <button class="menu-option" role="menuitemcheckbox" aria-checked="true" data-cmd="toggle-status-bar">
                <span>Status Bar</span>
                <span class="menu-meta">
                  <span class="menu-check" data-check="statusBar" aria-hidden="true"></span>
                  <span class="menu-kbd">Alt+B</span>
                </span>
              </button>
              <button class="menu-option" role="menuitemcheckbox" aria-checked="false" data-cmd="swap-panes">
                <span>Swap 3D / Spectra Sides</span>
                <span class="menu-meta">
                  <span class="menu-check" data-check="swapPanes" aria-hidden="true"></span>
                  <span class="menu-kbd">Alt+S</span>
                </span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="reset-split-ratio">
                <span>Reset Split Ratio (42 / 58)</span>
                <span class="menu-kbd">Alt+0</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="popout-workspace">
                <span>Open Workspace in New Window</span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" role="menuitem" data-cmd="recenter" data-tip-title="Re-center 3D Camera" data-tip="Restore home camera framing (1 Face-on, 2 Edge-on, 3 Iso, 0 Reset)." data-tip-shortcut="R">
                <span>Re-center 3D Camera</span>
                <span class="menu-kbd">0 / R</span>
              </button>
              <button class="menu-option" role="menuitemcheckbox" aria-checked="false" data-cmd="toggle-handsfree" data-tooltip="Toggle hands-free head and hand 3D camera control (H)">
                <span>Hands-Free (Head &amp; Hand)</span>
                <span class="menu-meta">
                  <span class="menu-check" data-check="handsFree" aria-hidden="true"></span>
                  <span class="menu-kbd">H</span>
                </span>
              </button>
              <button class="menu-option" role="menuitemcheckbox" aria-checked="false" data-cmd="toggle-orbit">
                <span data-label="orbit-check">Auto-Orbit</span>
                <span class="menu-meta">
                  <span class="menu-check" data-check="autoOrbit" aria-hidden="true"></span>
                  <span class="menu-kbd">O</span>
                </span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" role="menuitemcheckbox" aria-checked="false" data-cmd="toggle-stars">
                <span data-label="stars-check">Stars / Stellar Light</span>
                <span class="menu-check" data-check="stars" aria-hidden="true"></span>
              </button>
              <button class="menu-option" role="menuitemcheckbox" aria-checked="false" data-cmd="toggle-dust">
                <span data-label="dust-check">Dust Lanes / Extinction</span>
                <span class="menu-check" data-check="dust" aria-hidden="true"></span>
              </button>
              <button class="menu-option" role="menuitemcheckbox" aria-checked="false" data-cmd="toggle-virial">
                <span>${formatMathHtml('Virial R_200c Shell')}</span>
                <span class="menu-check" data-check="virialShell" aria-hidden="true"></span>
              </button>
              <button class="menu-option" role="menuitemcheckbox" aria-checked="false" data-cmd="toggle-sightline">
                <span>3D Sightline Ray</span>
                <span class="menu-check" data-check="sightline" aria-hidden="true"></span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" role="menuitemcheckbox" aria-checked="false" data-cmd="toggle-cvd">
                <span>Colorblind-Safe Palette (Cividis / Okabe-Ito)</span>
                <span class="menu-check" data-check="colorblindSafe" aria-hidden="true"></span>
              </button>
              <button class="menu-option" role="menuitemcheckbox" aria-checked="false" data-cmd="toggle-sound">
                <span>UI Sounds</span>
                <span class="menu-check" data-check="sound" aria-hidden="true"></span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="toggle-theme">
                <span data-label="theme-mode">Switch to light theme</span>
                <span class="menu-kbd">T</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="toggle-ui-mode">
                <span data-label="ui-mode-toggle">Switch to Explorer Mode</span>
                <span class="menu-kbd">⇧E</span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" role="menuitem" data-cmd="open-settings">
                <span>Settings…</span>
                <span class="menu-kbd">${formatShortcutLabel('Mod+,')}</span>
              </button>
            </div>
          </div>

          <button
            type="button"
            class="menu-trigger"
            data-cmd="open-labs-hub"
            data-tip-title="Labs Hub"
            data-tip="Browse built-in labs and standalone astrophysics toolkits."
            data-tip-shortcut="⌘⇧L"
            aria-label="Open Labs Hub"
          >Labs</button>

          <div class="menu-item-wrap">
            <button
              id="cgs-menu-trigger-help"
              class="menu-trigger"
              data-menu="help"
              data-tip-title="Help Menu"
              data-tip="Documentation, keyboard shortcuts, radiative-transfer explainer, and BibTeX citations."
              aria-haspopup="menu"
              aria-controls="cgs-menu-help"
              aria-expanded="false"
            >Help</button>
            <div id="cgs-menu-help" class="menu-dropdown" data-dropdown="help" role="menu" aria-labelledby="cgs-menu-trigger-help">
              <button class="menu-option" role="menuitem" data-cmd="toggle-ask">
                <span>Ask HaloSight</span>
                <span class="menu-kbd">A</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-explainer">
                <span>How Was This Spectrum Made?</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-docs-portal">
                <span>Documentation</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-shortcuts">
                <span>Keyboard Shortcuts</span>
                <span class="menu-kbd">?</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="help-credits">
                <span>Data Credits &amp; Citations</span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" role="menuitem" data-cmd="report-problem">
                <span>Report a Problem</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="send-feedback">
                <span>Send Feedback</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="copy-diagnostics">
                <span>Copy Diagnostics</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-github">
                <span>GitHub Repository &amp; Issues ↗</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="check-updates">
                <span>Check for Updates…</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="release-notes">
                <span>Release Notes ↗</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="help-about">
                <span>About HaloSight v${APP_VERSION}</span>
              </button>
            </div>
          </div>
        </nav>
      </div>

      <div class="header-center">
        <div class="header-ws-slot" data-slot="workspace-nav"></div>
        <button
          type="button"
          class="header-breadcrumb"
          data-slot="breadcrumb"
          data-action="open-palette"
          data-tip-title="Search objects and commands"
          data-tip-shortcut="⌘K"
          aria-label="Open Command Palette"
        ></button>
      </div>

      <div class="header-right">
        <div
          class="segmented ui-mode-segmented"
          role="group"
          aria-label="Workspace mode"
          data-ui-mode-toggle
        >
          <button
            type="button"
            class="segmented-btn ui-mode-btn"
            data-ui-mode-btn="explorer"
            aria-pressed="false"
            data-tip-title="Explorer"
            data-tip="Full-screen 3D view with short guided stories."
            data-tip-shortcut="Shift+E"
          >Explorer</button>
          <button
            type="button"
            class="segmented-btn ui-mode-btn"
            data-ui-mode-btn="research"
            aria-pressed="true"
            data-tip-title="Research"
            data-tip="Spectra, fitting and analysis tools."
            data-tip-shortcut="Shift+E"
          >Research</button>
        </div>

        <button
          type="button"
          class="header-pill-btn header-explorer-settings"
          data-cmd="open-settings"
          data-slot="explorer-settings"
          aria-label="Settings"
          data-tip-title="Settings"
          data-tip="Configure appearance, accents, audio, and compute preferences."
          data-tip-shortcut="⌘,"
        >
          ${SETTINGS_ICON_SVG}
          <span class="header-settings-label">Settings</span>
        </button>

        <button
          type="button"
          class="header-pill-btn header-split-toggle"
          data-action="toggle-split-view"
          data-layout="split"
          data-tooltip="Toggle Split View (3D + Spectra)"
          data-tip-shortcut="Alt+1"
          aria-label="Toggle Split View (3D + Spectra)"
          aria-pressed="false"
        >
          ${SPLIT_VIEW_ICON_SVG}
          <span class="header-split-label">Split View</span>
        </button>

        <button
          type="button"
          class="header-pill-btn header-compute-pill"
          data-cmd="open-remote-compute"
          data-slot="compute-pill"
          aria-label="Remote compute"
          hidden
        >
          <span class="compute-status-dot" aria-hidden="true"></span>
          <span class="compute-pill-label" data-slot="compute-pill-label">Local</span>
        </button>

        <button
          type="button"
          class="header-pill-btn header-macro-pill"
          data-cmd="open-macro-recorder"
          data-slot="macro-pill"
          data-tip-title="Macro recording"
          aria-label="Macro recorder"
          hidden
        >
          <span class="header-macro-dot" aria-hidden="true"></span>
          <span class="header-macro-label" data-slot="macro-pill-label">Rec</span>
          <span class="header-macro-count" data-slot="macro-pill-count" hidden>0</span>
        </button>

        <button
          type="button"
          class="header-pill-btn header-ask-btn"
          data-action="toggle-ask"
          data-tip-title="Ask about the current sightline"
          data-tip-shortcut="A"
          aria-label="Ask HaloSight"
          aria-expanded="false"
        >
          ${ASK_ICON_SVG}
          <span class="header-ask-label">Ask</span>
        </button>

        <button
          type="button"
          class="cgs-update-pill"
          data-slot="update-pill"
          aria-haspopup="dialog"
          aria-expanded="false"
          hidden
        >
          <svg class="cgs-update-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.25"/><path d="M8 11.25V4.9M5.3 7.4 8 4.7l2.7 2.7"/></svg>
          <span class="cgs-update-text" data-slot="update-label" aria-live="polite"></span>
        </button>
      </div>
    `;

    const wsSlot = this.el.querySelector<HTMLElement>('[data-slot="workspace-nav"]');
    if (wsSlot) {
      this.workspaceBar = new WorkspaceBar({
        onSelectWorkspace: (ws) => this.actions.onSelectWorkspace?.(ws),
        onPopOutWorkspace: (ws) => this.actions.onPopOutWorkspace?.(ws),
      });
      wsSlot.appendChild(this.workspaceBar.el);
    }

    this.railToggleBtn = this.el.querySelector('[data-action="toggle-rail"]')!;
    this.breadcrumbEl = this.el.querySelector('[data-slot="breadcrumb"]')!;
    this.askBtn = this.el.querySelector('[data-action="toggle-ask"]')!;
    this.computePillBtn = this.el.querySelector('[data-slot="compute-pill"]')!;
    this.computePillLabelEl = this.el.querySelector('[data-slot="compute-pill-label"]')!;
    this.macroPillBtn = this.el.querySelector('[data-slot="macro-pill"]')!;
    this.macroPillLabelEl = this.el.querySelector('[data-slot="macro-pill-label"]')!;
    this.macroPillCountEl = this.el.querySelector('[data-slot="macro-pill-count"]')!;

    this.breadcrumbEl.addEventListener('click', () => {
      uisfx.play('popover-open');
      store.closeAllModals();
      store.patch({ paletteOpen: true });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ui-mode-btn]').forEach((btn) => {
      const mode = btn.dataset.uiModeBtn as UiMode;
      this.uiModeBtns.set(mode, btn);
      btn.addEventListener('click', () => {
        if (store.get().uiMode !== mode) {
          tactileSound.playTab();
          if (this.actions.onSetUiMode) {
            this.actions.onSetUiMode(mode);
          } else {
            store.setUiMode(mode);
          }
        }
      });
    });

    this.splitToggleBtn = this.el.querySelector('[data-action="toggle-split-view"]')!;
    this.splitToggleBtn.addEventListener('click', () => {
      if (this.actions.onToggleSplitView) {
        this.actions.onToggleSplitView();
        return;
      }
      const activeWs = workspaceRouter.getActive();
      const splitActive = isSplitViewActive(activeWs, store.get().layoutMode);
      tactileSound.playToggle(!splitActive);
      const nextMode: LayoutMode = splitActive ? '3d' : 'split';
      if (!splitActive && activeWs !== 'cgm') {
        this.actions.onSelectWorkspace?.('cgm');
      }
      store.patch({ layoutMode: nextMode });
    });

    this.railToggleBtn.addEventListener('click', () => {
      const nextCollapsed = !store.get().railCollapsed;
      tactileSound.playToggle(!nextCollapsed);
      store.patch({ railCollapsed: nextCollapsed });
    });

    this.askBtn?.addEventListener('click', () => {
      this.actions.onToggleAsk?.();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-menu]').forEach((btn) => {
      const menu = btn.dataset.menu as OpenMenuName;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const activeMenu = this.openMenu ?? this.pendingMenu;
        const nextMenu = activeMenu === menu ? null : menu;
        this.setMenu(nextMenu, true, nextMenu && e.detail === 0 ? 0 : undefined);
      });
      btn.addEventListener('mouseenter', () => {
        const activeMenu = this.openMenu ?? this.pendingMenu;
        if (activeMenu && activeMenu !== menu) {
          const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
          const activeInOtherDropdown =
            activeEl instanceof Element &&
            this.el.contains(activeEl) &&
            Boolean(activeEl.closest('[data-dropdown]'));
          this.setMenu(menu);
          if (activeInOtherDropdown) {
            this.focusMenuTrigger(menu);
          }
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('.menu-bar .menu-trigger').forEach((btn) => {
      const menuAttr = btn.dataset.menu as OpenMenuName | undefined;
      const itemKey: MenubarItemKey | null = menuAttr
        ? menuAttr
        : btn.dataset.cmd === 'open-labs-hub'
          ? 'labs'
          : null;
      if (!itemKey) return;
      btn.addEventListener('keydown', (e) => {
        if (itemKey !== 'labs' && e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          this.setMenu(itemKey, true, 0);
        } else if (itemKey !== 'labs' && e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          this.setMenu(itemKey, true, -1);
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          e.stopPropagation();
          const delta = e.key === 'ArrowRight' ? 1 : -1;
          const targetItem = this.adjacentMenubarItem(itemKey, delta);
          this.navigateMenubarTrigger(targetItem);
        } else if (e.key === 'Home' || e.key === 'End') {
          e.preventDefault();
          e.stopPropagation();
          const targetItem = e.key === 'Home' ? MENUBAR_ORDER[0] : MENUBAR_ORDER[MENUBAR_ORDER.length - 1];
          this.navigateMenubarTrigger(targetItem);
        } else if (e.key === 'Escape' && (this.openMenu || this.pendingMenu)) {
          consumeEscapeEvent(e);
          this.closeMenuAndRestoreFocus();
        } else if (
          (this.openMenu || this.pendingMenu) &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          e.key !== 'Tab' &&
          e.key !== 'Enter' &&
          e.key !== ' '
        ) {
          e.stopPropagation();
        }
      });
    });

    this.el.querySelectorAll<HTMLElement>('[data-dropdown]').forEach((dd) => {
      const menu = dd.dataset.dropdown as OpenMenuName;
      dd.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          if (this.openMenu !== menu && this.pendingMenu !== menu) return;
          consumeEscapeEvent(e);
          this.closeMenuAndRestoreFocus(menu);
          return;
        }
        if (this.openMenu !== menu) return;
        const items = this.getMenuItems(menu);
        if (e.key === 'Tab') {
          this.focusMenuTrigger(menu);
          this.setMenu(null);
          return;
        }
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          e.stopPropagation();
          const nextItem = this.adjacentMenubarItem(menu, e.key === 'ArrowRight' ? 1 : -1);
          if (nextItem === 'labs') {
            this.setMenu(null, false);
            this.focusMenuTrigger('labs');
          } else {
            this.setMenu(nextItem, true, 0);
          }
          return;
        }
        if (e.key === 'ArrowDown' && items.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          const activeIdx = items.findIndex((item) => item === document.activeElement);
          const nextIdx = activeIdx < 0 ? 0 : (activeIdx + 1) % items.length;
          items[nextIdx]?.focus();
        } else if (e.key === 'ArrowUp' && items.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          const activeIdx = items.findIndex((item) => item === document.activeElement);
          const prevIdx = activeIdx <= 0 ? items.length - 1 : activeIdx - 1;
          items[prevIdx]?.focus();
        } else if (e.key === 'Home' && items.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          items[0]?.focus();
        } else if (e.key === 'End' && items.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          items[items.length - 1]?.focus();
        } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
          e.stopPropagation();
        }
      });
    });

    const boundMenuBtns = new WeakSet<HTMLElement>();
    const activateMenuCommandBtn = (btn: HTMLButtonElement, cmd: string): void => {
      const menuWrap = typeof btn.closest === 'function' ? btn.closest<HTMLElement>('.menu-item-wrap') : null;
      const trigger = menuWrap?.querySelector<HTMLButtonElement>('.menu-trigger') ?? null;
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      const activeInDropdown =
        activeEl !== null &&
        (activeEl === btn ||
          (typeof (activeEl as HTMLElement).closest === 'function' &&
            Boolean((activeEl as HTMLElement).closest('.menu-dropdown'))));
      const hadOpenMenu = this.openMenu !== null || this.pendingMenu !== null;
      this.setMenu(null, false);
      if (
        (activeInDropdown || hadOpenMenu) &&
        trigger &&
        trigger.isConnected &&
        typeof trigger.focus === 'function'
      ) {
        try {
          trigger.focus({ preventScroll: true });
        } catch {
          // Ignore in headless/mock DOM
        }
      }
      this.runCommand(cmd);
    };

    this.el.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((btn) => {
      boundMenuBtns.add(btn);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (btn.getAttribute('aria-disabled') === 'true') return;
        const cmd = btn.dataset.cmd!;
        activateMenuCommandBtn(btn, cmd);
      });
    });

    this.el.querySelectorAll<HTMLElement>('.menu-dropdown').forEach((dd) => {
      dd.addEventListener('click', (e) => {
        const target = e.target as HTMLElement | null;
        const btn =
          target && typeof target.closest === 'function'
            ? target.closest<HTMLButtonElement>('.menu-option, [data-cmd]')
            : null;
        if (!btn || boundMenuBtns.has(btn)) return;
        e.stopPropagation();
        if (btn.getAttribute('aria-disabled') === 'true') return;
        const cmd = btn.dataset.cmd;
        if (cmd) {
          activateMenuCommandBtn(btn, cmd);
        } else {
          this.setMenu(null, false);
        }
      });
    });

    window.addEventListener('click', this.onWindowClick);
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('pointerdown', this.onWindowPointerDownCapture, true);
    window.addEventListener('cgs:modal-opened', this.onOverlayActivated);
    window.addEventListener('cgs:floating-window-activated', this.onOverlayActivated);
    document.addEventListener('focusin', this.onDocumentFocusIn);
    window.addEventListener('keydown', this.onWindowKeyDown);
    // An open dropdown is pinned in viewport coordinates, so follow the header when it moves.
    window.addEventListener('resize', this.repinOpenMenu);
    this.el.addEventListener('scroll', this.repinOpenMenu, { passive: true });
    this.el.addEventListener(
      'wheel',
      (e) => {
        if ((e.target as Element | null)?.closest?.('[role="menu"], [role="listbox"], [role="dialog"]')) return;
        scrollSidewaysOnWheel(this.el, e);
      },
      { passive: false },
    );
    window.addEventListener(VIEW3D_RULES_EVENT, this.onView3dRules);
  }

  hasOpenMenu(): boolean {
    return this.openMenu !== null || this.pendingMenu !== null;
  }

  closeMenu(playCloseSound = false): void {
    if (this.openMenu || this.pendingMenu) {
      this.setMenu(null, playCloseSound);
    }
  }

  private syncHeaderDrawerOffset(): void {
    if (typeof document === 'undefined' || !this.el.isConnected) return;
    const rectHeight =
      typeof this.el.getBoundingClientRect === 'function' ? this.el.getBoundingClientRect().height : 0;
    const height = Math.max(rectHeight, this.el.offsetHeight || 0);
    if (Number.isFinite(height) && height > 0) {
      document.documentElement.style.setProperty('--cgs-drawer-top', `${Math.round(height) + 8}px`);
    }
  }

  private adjacentMenubarItem(current: MenubarItemKey, delta: -1 | 1): MenubarItemKey {
    const idx = MENUBAR_ORDER.indexOf(current);
    const nextIdx = (idx + delta + MENUBAR_ORDER.length) % MENUBAR_ORDER.length;
    return MENUBAR_ORDER[nextIdx];
  }

  private navigateMenubarTrigger(targetItem: MenubarItemKey): void {
    const isMenuActive = Boolean(this.openMenu ?? this.pendingMenu);
    if (isMenuActive) {
      if (targetItem === 'labs') {
        this.setMenu(null, false);
        this.focusMenuTrigger('labs');
      } else {
        this.setMenu(targetItem, true, 0);
      }
      return;
    }
    this.focusMenuTrigger(targetItem);
  }

  private getMenuItems(menu: OpenMenuName): HTMLButtonElement[] {
    const dd = this.el.querySelector<HTMLElement>(`[data-dropdown="${menu}"]`);
    if (!dd) return [];
    return Array.from(
      dd.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not([disabled]), [role="menuitemcheckbox"]:not([disabled])',
      ),
    ).filter(
      (item) =>
        !item.hidden &&
        !item.hasAttribute('hidden') &&
        item.getAttribute('aria-hidden') !== 'true' &&
        item.style?.display !== 'none' &&
        item.style?.visibility !== 'hidden',
    );
  }

  private focusMenuTrigger(menu: MenubarItemKey): void {
    const trigger =
      menu === 'labs'
        ? this.el.querySelector<HTMLButtonElement>('.menu-trigger[data-cmd="open-labs-hub"]')
        : this.el.querySelector<HTMLButtonElement>(`[data-menu="${menu}"]`);
    trigger?.focus({ preventScroll: true });
  }

  private focusMenuItem(menu: OpenMenuName, index: number): void {
    const items = this.getMenuItems(menu);
    if (items.length === 0) return;
    const resolved = index < 0 ? items.length - 1 : Math.min(index, items.length - 1);
    items[resolved]?.focus({ preventScroll: true });
  }

  closeMenuAndRestoreFocus(fallbackMenu?: OpenMenuName): void {
    const targetMenu = this.openMenu ?? this.pendingMenu ?? fallbackMenu ?? null;
    this.setMenu(null);
    if (targetMenu) {
      this.focusMenuTrigger(targetMenu);
    }
  }

  private applyMenuDom(name: MenuName): void {
    this.el.classList.toggle('menu-open', name !== null);
    this.el.classList.toggle('has-open-menu', name !== null);
    this.el.querySelectorAll<HTMLButtonElement>('[data-menu]').forEach((btn) => {
      const isOpen = btn.dataset.menu === name;
      btn.classList.toggle('open', isOpen);
      btn.setAttribute('aria-expanded', String(isOpen));
    });
    this.el.querySelectorAll<HTMLElement>('[data-dropdown]').forEach((dd) => {
      const isOpen = dd.dataset.dropdown === name;
      dd.classList.toggle('open', isOpen);
      const trigger = this.el.querySelector<HTMLElement>(`[data-menu="${dd.dataset.dropdown}"]`);
      if (isOpen && trigger) pinDropdown(dd, trigger, window.innerWidth, window.innerHeight);
      else unpinDropdown(dd);
    });
  }

  private setMenu(name: MenuName, playCloseSound = true, focusIndex?: number): void {
    const seq = ++this.menuOpenSeq;
    const wasOpen = this.openMenu !== null;
    if (name !== null && !menuDropdownCssReady) {
      // Keep dropdown hidden until lazy stylesheet resolves so it never flashes unpositioned/unstyled.
      this.openMenu = null;
      this.pendingMenu = name;
      this.applyMenuDom(null);
      void ensureMenuDropdownStyles().then((ok) => {
        if (seq !== this.menuOpenSeq) return;
        this.pendingMenu = null;
        if (!ok) return;
        this.openMenu = name;
        if (!wasOpen) {
          uisfx.play('popover-open');
        }
        this.applyMenuDom(name);
        if (focusIndex !== undefined) {
          this.focusMenuItem(name, focusIndex);
        }
      });
      return;
    }

    this.pendingMenu = null;
    this.openMenu = name;
    if (!wasOpen && name !== null) {
      uisfx.play('popover-open');
    } else if (wasOpen && name === null && playCloseSound) {
      uisfx.play('popover-close');
    }
    this.applyMenuDom(name);
    if (name !== null && focusIndex !== undefined) {
      this.focusMenuItem(name, focusIndex);
    }
  }

  private syncSound(enabled: boolean): void {
    const check = this.el.querySelector('[data-check="sound"]');
    if (check) check.textContent = enabled ? '✓' : '';
    this.el
      .querySelector('[data-cmd="toggle-sound"]')
      ?.setAttribute('aria-checked', String(enabled));
  }

  private syncSettings(): void {
    const s = settingsStore.get();
    const showStatus = s.showPerfFooter;
    const sb = this.el.querySelector('[data-check="statusBar"]');
    if (sb) sb.textContent = showStatus ? '✓' : '';
    this.el
      .querySelector('[data-cmd="toggle-status-bar"]')
      ?.setAttribute('aria-checked', String(showStatus));

    const logoOpt = getBrandLogoOption(s.brandLogo);
    const desiredSrcSet = getBrandLogoSrcSet(logoOpt);
    const logoImg = this.el.querySelector<HTMLImageElement>('.brand-logo-img');
    if (logoImg) {
      if (logoImg.getAttribute('src') !== logoOpt.faviconSrc) {
        logoImg.src = logoOpt.faviconSrc;
      }
      if (logoImg.srcset !== desiredSrcSet) {
        logoImg.srcset = desiredSrcSet;
      }
      logoImg.alt = `HaloSight (${logoOpt.label})`;
    }
  }

  private runCommand(cmd: string): void {
    const st = store.get();
    switch (cmd) {
      case 'open-hdf5':
        uisfx.play('popover-open');
        store.patch({ hdf5ModalOpen: true });
        break;
      case 'open-dreams':
        uisfx.play('popover-open');
        if (this.actions.onOpenDreams) {
          this.actions.onOpenDreams();
        } else {
          store.patch({ hdf5ModalOpen: true, hdf5ModalTab: 'dreams' });
        }
        break;
      case 'export-csv':
        uisfx.play('click');
        this.actions.onExportCsv();
        break;
      case 'save-png':
        uisfx.play('click');
        this.actions.onSavePng();
        break;
      case 'check-updates':
        uisfx.play('popover-open');
        requestUpdateCheck();
        break;
      case 'open-settings':
        this.actions.onOpenSettings?.();
        break;
      case 'toggle-rail':
        uisfx.play('click');
        store.toggleRail();
        break;
      case 'toggle-3d-pane': {
        uisfx.play('select');
        const activeWs = workspaceRouter.getActive();
        const effectiveLayout = resolveEffectiveSplitLayout(activeWs, store.get().layoutMode);
        const selectWs = (ws: WorkspaceId) => {
          if (this.actions.onSelectWorkspace) {
            this.actions.onSelectWorkspace(ws);
          } else {
            workspaceRouter.setActive(ws);
          }
        };
        if (activeWs !== 'cgm' && activeWs !== 'spectra') {
          selectWs('cgm');
        } else if (effectiveLayout === 'spectra') {
          if (activeWs !== 'cgm') selectWs('cgm');
          store.patch({ layoutMode: 'split' });
        } else {
          selectWs('spectra');
        }
        break;
      }
      case 'toggle-spectra-pane': {
        uisfx.play('select');
        const activeWs = workspaceRouter.getActive();
        const effectiveLayout = resolveEffectiveSplitLayout(activeWs, store.get().layoutMode);
        const selectWs = (ws: WorkspaceId) => {
          if (this.actions.onSelectWorkspace) {
            this.actions.onSelectWorkspace(ws);
          } else {
            workspaceRouter.setActive(ws);
          }
        };
        if (activeWs !== 'cgm' && activeWs !== 'spectra') {
          selectWs('spectra');
        } else if (effectiveLayout === '3d') {
          store.patch({ layoutMode: 'split' });
        } else {
          if (activeWs !== 'cgm') selectWs('cgm');
          store.patch({ layoutMode: '3d' });
        }
        break;
      }
      case 'toggle-status-bar': {
        const next = !settingsStore.get().showPerfFooter;
        uisfx.play(next ? 'toggle-on' : 'toggle-off');
        settingsStore.update({ showPerfFooter: next });
        break;
      }
      case 'swap-panes': {
        const next = store.toggleSwapPanes();
        uisfx.play(next ? 'toggle-on' : 'toggle-off');
        break;
      }
      case 'reset-split-ratio':
        uisfx.play('click');
        this.actions.onResetSplitRatio?.();
        break;
      case 'recenter':
        uisfx.play('click');
        this.actions.onRecenter();
        break;
      case 'toggle-handsfree':
        uisfx.play(st.handsFree ? 'toggle-off' : 'toggle-on');
        this.actions.onToggleHandsFree();
        break;
      case 'toggle-orbit':
        uisfx.play(st.autoOrbit ? 'toggle-off' : 'toggle-on');
        store.patch({ autoOrbit: !st.autoOrbit });
        break;
      case 'toggle-stars':
        uisfx.play(st.layers.stars ? 'toggle-off' : 'toggle-on');
        store.updateLayers({ stars: !st.layers.stars });
        break;
      case 'toggle-dust':
        uisfx.play(st.layers.dust ? 'toggle-off' : 'toggle-on');
        store.updateLayers({ dust: !st.layers.dust });
        break;
      case 'toggle-virial':
        uisfx.play(st.layers.virialShell ? 'toggle-off' : 'toggle-on');
        store.updateLayers({ virialShell: !st.layers.virialShell });
        break;
      case 'toggle-sightline':
        uisfx.play(st.layers.sightline ? 'toggle-off' : 'toggle-on');
        store.updateLayers({ sightline: !st.layers.sightline });
        break;
      case 'toggle-cvd':
        uisfx.play(st.colorblindSafe ? 'toggle-off' : 'toggle-on');
        store.patch({ colorblindSafe: !st.colorblindSafe });
        break;
      case 'toggle-sound':
        uisfx.toggle();
        break;
      case 'toggle-theme':
        uisfx.play('click');
        store.patch({ theme: st.theme === 'dark' ? 'light' : 'dark' });
        break;
      case 'toggle-ui-mode': {
        uisfx.play('select');
        const nextMode: UiMode = st.uiMode === 'explorer' ? 'research' : 'explorer';
        if (this.actions.onSetUiMode) {
          this.actions.onSetUiMode(nextMode);
        } else {
          store.setUiMode(nextMode);
        }
        break;
      }
      case 'release-notes':
        uisfx.play('click');
        window.open(`${GITHUB_REPO_URL}/releases/tag/v${APP_VERSION}`, '_blank', 'noopener,noreferrer');
        break;
      case 'open-github':
        uisfx.play('click');
        window.open(GITHUB_REPO_URL, '_blank', 'noopener,noreferrer');
        break;
      case 'report-problem':
      case 'send-feedback':
      case 'copy-diagnostics':
        uisfx.play('click');
        if (this.actions.onFeedback) this.actions.onFeedback(cmd);
        else void runFeedbackCommand(cmd);
        break;
      case 'open-labs-hub':
        this.actions.onOpenLabsHub?.();
        break;
      case 'popout-workspace':
        uisfx.play('popover-open');
        this.actions.onPopOutWorkspace?.();
        break;
      case 'toggle-ask':
        this.actions.onToggleAsk?.();
        break;
      case 'open-explainer':
        this.actions.onOpenExplainer?.();
        break;
      case 'open-figure-composer':
        this.actions.onOpenFigureComposer?.();
        break;
      case 'open-vo-interop':
        this.actions.onOpenVoInterop?.('votable');
        break;
      case 'open-remote-compute':
        this.actions.onOpenRemoteCompute?.();
        break;
      case 'open-universal-importer':
        this.actions.onOpenUniversalImporter?.();
        break;
      case 'toggle-notebook-console':
        this.actions.onToggleNotebookConsole?.();
        break;
      case 'open-macro-recorder':
        this.actions.onOpenMacroRecorder?.('ipynb');
        break;
      case 'open-project-bundler':
        this.actions.onOpenProjectBundler?.();
        break;
      case 'export-figure':
        if (this.actions.onExportFigure) {
          this.actions.onExportFigure();
        } else {
          this.actions.onOpenFigureComposer?.();
        }
        break;
      case 'export-session':
        this.actions.onExportSession?.();
        break;
      case 'copy-link':
        this.actions.onCopyLink?.();
        break;
      case 'open-shortcuts':
        if (this.actions.onOpenShortcuts) {
          this.actions.onOpenShortcuts();
        } else {
          uisfx.play('popover-open');
          store.openHelp('shortcuts');
        }
        break;
      case 'open-docs-portal':
        uisfx.play('popover-open');
        this.actions.onOpenDocs?.();
        break;
      case 'help-about':
        uisfx.play('popover-open');
        store.openHelp('quickstart');
        break;
      case 'help-credits':
        uisfx.play('popover-open');
        store.openHelp('credits');
        break;
    }
  }

  private sync(state: StudioState): void {
    if (
      (this.openMenu || this.pendingMenu) &&
      (state.uiMode === 'explorer' ||
        state.paletteOpen ||
        state.hdf5ModalOpen ||
        state.helpModalOpen)
    ) {
      this.setMenu(null, false);
    }

    const activeWs = workspaceRouter.getActive();
    const splitActive = isSplitViewActive(activeWs, state.layoutMode);
    if (this.splitToggleBtn) {
      this.splitToggleBtn.classList.toggle('active', splitActive);
      this.splitToggleBtn.setAttribute('aria-pressed', String(splitActive));
    }

    for (const [mode, btn] of this.uiModeBtns) {
      const active = state.uiMode === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    const viewTips = headerViewTooltips(activeWs);
    if (this.splitToggleBtn) this.splitToggleBtn.dataset.tooltip = viewTips.split;
    const explorerBtn = this.uiModeBtns.get('explorer');
    if (explorerBtn) explorerBtn.dataset.tip = viewTips.explorer;

    // Virial R200c needs a host halo (CGM / ICM only).
    const virialItem = this.el.querySelector<HTMLElement>('[data-cmd="toggle-virial"]');
    if (virialItem) {
      const hasHalo = scaleHasHostHalo(state.activeObject.scale);
      virialItem.setAttribute('aria-disabled', String(!hasHalo));
      if (hasHalo) delete virialItem.dataset.tooltip;
      else virialItem.dataset.tooltip = noHostHaloReason(state.activeObject.scale);
    }
    // Stars and dust follow the shared 3D rules (no star particles; dust needs stars), like the drawer.
    const starReasons = starToggleReasons(latestView3dRules()?.rules);
    for (const [cmd, reason] of [['toggle-stars', starReasons.stars], ['toggle-dust', starReasons.dust]] as const) {
      const item = this.el.querySelector<HTMLElement>(`[data-cmd="${cmd}"]`);
      if (!item) continue;
      item.setAttribute('aria-disabled', String(Boolean(reason)));
      if (reason) item.dataset.tooltip = reason;
      else delete item.dataset.tooltip;
    }

    const uiModeMenuLabel = this.el.querySelector('[data-label="ui-mode-toggle"]');
    if (uiModeMenuLabel) {
      uiModeMenuLabel.textContent =
        state.uiMode === 'explorer' ? 'Switch to Research Mode' : 'Switch to Explorer Mode';
    }

    const obj = state.activeObject;
    const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
    const localPathLower = (obj.hdf5Path ?? '').toLowerCase();
    const localBadge = /\.(fits|fit|fts)$/.test(localPathLower)
      ? 'Local FITS'
      : /\.(npz|npy)$/.test(localPathLower)
        ? 'Local NPZ'
        : 'Local HDF5';
    this.breadcrumbEl.dataset.source = isLocal ? 'rust-local' : 'catalog';
    const fullObjectLabel = isLocal
      ? `${obj.scale}: ${obj.name} (${localBadge})`
      : `${obj.scale}: ${obj.name}`;
    this.breadcrumbEl.dataset.tipTitle = fullObjectLabel;
    this.breadcrumbEl.dataset.tip = 'Search objects and commands';
    this.breadcrumbEl.setAttribute('aria-label', `${fullObjectLabel} — Search objects and commands`);
    this.breadcrumbEl.innerHTML = `
      <span class="crumb-track">
        ${OBJECT_GALAXY_ICON_SVG}
        <span class="crumb-scale">${escapeHtml(obj.scale)}</span>
        <span class="crumb-sep" aria-hidden="true"></span>
        <span class="crumb-name">${escapeHtml(obj.name)}</span>${
          isLocal
            ? `<span class="crumb-sep" aria-hidden="true"></span><span class="crumb-src">${escapeHtml(localBadge)}</span>`
            : ''
        }
      </span>
      ${SEARCH_PALETTE_ICON_SVG}
      <kbd class="kbd crumb-kbd">${formatShortcutLabel('Mod+K')}</kbd>
    `;

    const nextThemeLabel = state.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
    if (this.railToggleBtn) {
      const expanded = !state.railCollapsed;
      this.railToggleBtn.setAttribute('aria-expanded', String(expanded));
      const label = expanded ? 'Collapse Sidebar' : 'Expand Sidebar';
      this.railToggleBtn.setAttribute('aria-label', label);
      this.railToggleBtn.dataset.tipTitle = label;
    }

    const themeMenuLabel = this.el.querySelector('[data-label="theme-mode"]');
    if (themeMenuLabel) themeMenuLabel.textContent = nextThemeLabel;

    // A gated stars/dust item is not drawn, so no check; the stored choice is kept for the next object.
    const gatedOff: Partial<Record<string, string | null>> = { stars: starReasons.stars, dust: starReasons.dust };
    const layerCmdMap: Record<'stars' | 'dust' | 'virialShell' | 'sightline', string> = {
      stars: 'toggle-stars',
      dust: 'toggle-dust',
      virialShell: 'toggle-virial',
      sightline: 'toggle-sightline',
    };
    const setCheck = (key: 'stars' | 'dust' | 'virialShell' | 'sightline') => {
      const node = this.el.querySelector(`[data-check="${key}"]`);
      if (node) node.textContent = state.layers[key] && !gatedOff[key] ? '✓' : '';
      const isChecked = Boolean(state.layers[key] && !gatedOff[key]);
      this.el
        .querySelector(`[data-cmd="${layerCmdMap[key]}"]`)
        ?.setAttribute('aria-checked', String(isChecked));
    };
    setCheck('stars');
    setCheck('dust');
    setCheck('virialShell');
    setCheck('sightline');

    const orbitNode = this.el.querySelector('[data-check="autoOrbit"]');
    if (orbitNode) orbitNode.textContent = state.autoOrbit ? '✓' : '';
    this.el
      .querySelector('[data-cmd="toggle-orbit"]')
      ?.setAttribute('aria-checked', String(state.autoOrbit));

    const hfNode = this.el.querySelector('[data-check="handsFree"]');
    if (hfNode) hfNode.textContent = state.handsFree ? '✓' : '';
    this.el
      .querySelector('[data-cmd="toggle-handsfree"]')
      ?.setAttribute('aria-checked', String(state.handsFree));

    const cvdNode = this.el.querySelector('[data-check="colorblindSafe"]');
    if (cvdNode) cvdNode.textContent = state.colorblindSafe ? '✓' : '';
    this.el
      .querySelector('[data-cmd="toggle-cvd"]')
      ?.setAttribute('aria-checked', String(state.colorblindSafe));

    const syncViewToggle = (checkKey: string, cmd: string, checked: boolean) => {
      const node = this.el.querySelector(`[data-check="${checkKey}"]`);
      if (node) node.textContent = checked ? '✓' : '';
      this.el.querySelector(`[data-cmd="${cmd}"]`)?.setAttribute('aria-checked', String(checked));
    };
    const isSplitHostActive = activeWs === 'cgm' || activeWs === 'spectra';
    const effectiveLayout = resolveEffectiveSplitLayout(activeWs, state.layoutMode);
    syncViewToggle('railVisible', 'toggle-rail', !state.railCollapsed);
    syncViewToggle('pane3d', 'toggle-3d-pane', isSplitHostActive && effectiveLayout !== 'spectra');
    syncViewToggle('paneSpectra', 'toggle-spectra-pane', isSplitHostActive && effectiveLayout !== '3d');
    syncViewToggle('swapPanes', 'swap-panes', state.swapPanes);
    this.syncHeaderDrawerOffset();
  }

  setAskOpen(open: boolean): void {
    if (open) this.closeMenu(false);
    if (!this.askBtn) return;
    this.askBtn.classList.toggle('active', open);
    this.askBtn.setAttribute('aria-expanded', String(open));
  }

  setNotebookConsoleOpen(open: boolean): void {
    if (open) this.closeMenu(false);
    const check = this.el.querySelector('[data-check="notebook"]');
    if (check) check.textContent = open ? '✓' : '';
    this.el
      .querySelector('[data-cmd="toggle-notebook-console"]')
      ?.setAttribute('aria-checked', String(open));
  }

  setComputeTarget(opts: {
    mode: 'local' | 'remote';
    host?: string | null;
    cpus?: number | null;
    ramGb?: number | null;
    jobId?: string | null;
  }): void {
    if (!this.computePillBtn || !this.computePillLabelEl) return;
    const isRemote = opts.mode === 'remote' && Boolean(opts.host);
    this.computePillBtn.hidden = !isRemote;
    this.computePillBtn.classList.toggle('is-remote', isRemote);
    if (isRemote && opts.host) {
      this.computePillLabelEl.textContent = `Remote: ${opts.host}`;
      const details: string[] = [];
      if (opts.cpus) details.push(`${opts.cpus} CPUs`);
      if (opts.ramGb) details.push(`${opts.ramGb} GB RAM`);
      if (opts.jobId) details.push(`Job ${opts.jobId}`);
      this.computePillBtn.dataset.tipTitle = `Remote SSH Cluster: ${opts.host}`;
      this.computePillBtn.dataset.tip =
        details.length > 0 ? details.join('\n') : 'Connected remote compute target.';
    } else {
      this.computePillLabelEl.textContent = 'Local';
      this.computePillBtn.dataset.tipTitle = 'Compute Target: Local Workstation';
      this.computePillBtn.dataset.tip =
        'Connect to Remote SSH or HPC Cluster (Slurm / PBS / LSF).';
    }
    this.syncHeaderDrawerOffset();
  }

  private syncMacro(mState: MacroStoreState): void {
    if (!this.macroPillBtn || !this.macroPillLabelEl || !this.macroPillCountEl) return;
    const enabledCount = mState.steps.filter((s) => s.enabled).length;
    this.macroPillBtn.hidden = !mState.isRecording;
    this.macroPillBtn.classList.toggle('is-recording', mState.isRecording);
    this.macroPillBtn.classList.toggle('has-steps', enabledCount > 0);
    this.macroPillLabelEl.textContent = mState.isRecording ? 'Rec' : 'Macro';
    if (enabledCount > 0) {
      this.macroPillCountEl.hidden = false;
      this.macroPillCountEl.textContent = String(enabledCount);
    } else {
      this.macroPillCountEl.hidden = true;
    }
    this.syncHeaderDrawerOffset();
  }

  destroy(): void {
    this.unsubStore?.();
    this.unsubStore = null;
    this.unsubWorkspace?.();
    this.unsubWorkspace = null;
    this.unsubSound?.();
    this.unsubSound = null;
    this.unsubMacro?.();
    this.unsubMacro = null;
    this.unsubSettings?.();
    this.unsubSettings = null;
    this.headerResizeObserver?.disconnect();
    this.headerResizeObserver = null;
    if (typeof document !== 'undefined') {
      document.documentElement.style.removeProperty('--cgs-drawer-top');
    }
    window.removeEventListener('click', this.onWindowClick);
    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('pointerdown', this.onWindowPointerDownCapture, true);
    window.removeEventListener('cgs:modal-opened', this.onOverlayActivated);
    window.removeEventListener('cgs:floating-window-activated', this.onOverlayActivated);
    document.removeEventListener('focusin', this.onDocumentFocusIn);
    window.removeEventListener('keydown', this.onWindowKeyDown);
    window.removeEventListener('resize', this.repinOpenMenu);
    this.el.removeEventListener('scroll', this.repinOpenMenu);
    window.removeEventListener(VIEW3D_RULES_EVENT, this.onView3dRules);
    this.workspaceBar?.destroy();
    this.el.remove();
  }
}
