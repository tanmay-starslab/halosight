import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { getBrandLogoOption, getBrandLogoSrcSet, settingsStore } from '../state/settings';
import { store } from '../state/store';
import { WORKSPACES, type WorkspaceId, workspaceRouter } from '../state/workspaceRouter';
import type { StudioState } from '../types';
import { uisfx } from '../utils/uisfx';
import { tactileSound } from '../utils/tactileSound';
import { renderShellGlassIcon, type ShellGlassIconName } from '../icons/shellGlassIcons';

export interface WorkspaceBarActions {
  onSelectWorkspace: (ws: WorkspaceId) => void;
  onPopOutWorkspace: (ws: WorkspaceId) => void;
}

export interface PopoutToolbarActions {
  onReturnToMain: () => void;
}

const WORKSPACE_TAB_ICON: Readonly<Record<WorkspaceId, ShellGlassIconName>> = {
  cgm: 'tab-3d',
  fits: 'tab-2d',
  spectra: 'tab-spectra',
  studio: 'tab-studio',
};

const POPOUT_ICON_SVG = renderShellGlassIcon('action-popout', 16);
const RETURN_MAIN_ICON_SVG = renderShellGlassIcon('action-return', 16);
const THEME_SUN_SVG = renderShellGlassIcon('theme-light', 20);
const THEME_MOON_SVG = renderShellGlassIcon('theme-dark', 20);
const SYNC_ICON_SVG = renderShellGlassIcon('status-sync', 18);

let workspaceBarStylesInjected = false;
function ensureWorkspaceBarStyles(): void {
  if (workspaceBarStylesInjected || typeof document === 'undefined') return;
  workspaceBarStylesInjected = true;
  if (document.getElementById('cgs-workspace-bar-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-workspace-bar-styles';
  style.textContent = `
    /* Unified inline workspace switcher inside TopHeader */
    .cgs-ws-nav {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex-shrink: 0;
    }
    [data-ui-mode='explorer'] .cgs-ws-nav {
      display: none !important;
    }
    .cgs-ws-tabs {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: var(--radius-control, 8px);
      background: transparent;
      border: 1px solid transparent;
      box-shadow: none;
    }
    .cgs-ws-tab-indicator {
      position: absolute;
      top: 2px;
      bottom: 2px;
      left: 0;
      border-radius: 7px;
      background: var(--bg-surface-2);
      box-shadow: none;
      pointer-events: none;
      z-index: 0;
      opacity: 0;
      transition:
        transform 200ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)),
        width 200ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)),
        opacity 140ms ease;
    }
    [data-theme='light'] .cgs-ws-tab-indicator {
      background: var(--bg-active);
      box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.42);
    }
    .cgs-ws-tab {
      position: relative;
      z-index: 1;
      appearance: none;
      border: 0;
      background: transparent;
      color: var(--text-secondary);
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      line-height: 1;
      height: 24px;
      min-width: 24px;
      padding: 0 10px;
      border-radius: 7px;
      cursor: pointer;
      white-space: nowrap;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: background-color 160ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), color 160ms ease, box-shadow 160ms ease;
    }
    .cgs-ws-tab:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
    .cgs-ws-tab[aria-selected='true'] {
      background: var(--bg-surface-2);
      color: var(--text-primary);
      font-weight: 600;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.24), var(--glass-specular);
    }
    .cgs-ws-tabs.has-indicator .cgs-ws-tab[aria-selected='true'] {
      background: transparent;
      box-shadow: none;
    }
    [data-theme='light'] .cgs-ws-tab[aria-selected='true'] {
      background: var(--bg-active);
      color: var(--text-primary);
      box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.42);
    }
    [data-theme='light'] .cgs-ws-tabs.has-indicator .cgs-ws-tab[aria-selected='true'] {
      background: transparent;
      box-shadow: none;
    }
    .cgs-ws-tab:focus-visible,
    .cgs-ws-popout-btn:focus-visible,
    .cgs-popout-return-btn:focus-visible,
    .cgs-popout-icon-btn:focus-visible {
      outline: 2px solid var(--accent, #38bdf8);
      outline-offset: 1px;
    }
    .cgs-ws-sync-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      font-weight: 500;
      color: var(--text-secondary);
      padding: 0 7px;
      height: 24px;
      border-radius: 5px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .cgs-ws-sync-badge[hidden] {
      display: none;
    }
    .cgs-ws-sync-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #22c55e;
      flex-shrink: 0;
    }
    .cgs-ws-popout-btn {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      height: 26px;
      min-width: 26px;
      padding: 0 7px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
      transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
    }
    .cgs-ws-popout-btn:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
      border-color: var(--border-hairline);
    }
    @media (max-width: 1439px) {
      .cgs-ws-popout-label {
        display: none;
      }
      .cgs-ws-popout-btn {
        padding: 0;
        width: 26px;
      }
    }
    @media (max-width: 1080px) {
      .cgs-ws-tab {
        padding: 0 7px;
        font-size: 11.5px;
      }
      .cgs-ws-sync-badge {
        display: none;
      }
    }
    @media (max-width: 720px) {
      .cgs-ws-tab {
        padding: 0 6px;
        font-size: 11px;
      }
      /* Icon-only view tabs on phones; the label stays in the accessible name. */
      .cgs-ws-tab > span {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
      }
      .cgs-ws-popout-btn {
        display: none;
      }
    }

    /* Native-app-like compact toolbar for popped-out companion windows */
    .cgs-popout-bar {
      display: none;
      height: 36px;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 0 12px;
      background: var(--bg-chrome);
      border-bottom: 1px solid var(--border-hairline);
      z-index: 45;
      min-width: 0;
    }
    [data-popout='true'] .cgs-popout-bar {
      display: flex;
    }
    .cgs-popout-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      overflow: hidden;
    }
    .cgs-popout-brand {
      display: inline-flex;
      align-items: center;
      flex-shrink: 0;
    }
    .cgs-popout-logo-img {
      width: 18px;
      height: 18px;
      border-radius: 4px;
      display: block;
      object-fit: cover;
    }
    .cgs-popout-ws-badge {
      display: inline-flex;
      align-items: center;
      height: 22px;
      padding: 0 8px;
      border-radius: 5px;
      font-size: 12px;
      font-weight: 600;
      color: var(--text-primary);
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      white-space: nowrap;
      flex-shrink: 0;
    }
    [data-theme='light'] .cgs-popout-ws-badge {
      background: #0f4c81;
      color: #ffffff;
      border-color: #0f4c81;
    }
    .cgs-popout-sep {
      display: inline-block;
      width: 1px;
      height: 13px;
      background: var(--border-strong);
      opacity: 0.7;
      flex-shrink: 0;
    }
    .cgs-popout-object {
      font-size: 12.5px;
      font-weight: 500;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }
    .cgs-popout-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .cgs-popout-sync {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 24px;
      padding: 0 8px;
      border-radius: 5px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      font-size: 11.5px;
      font-weight: 500;
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .cgs-popout-sync-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--text-muted);
      flex-shrink: 0;
    }
    .cgs-popout-sync.is-synced {
      color: var(--text-primary);
      border-color: rgba(34, 197, 94, 0.35);
    }
    .cgs-popout-sync.is-synced .cgs-popout-sync-dot {
      background: #22c55e;
      box-shadow: 0 0 0 2px rgba(34, 197, 94, 0.22);
    }
    [data-theme='light'] .cgs-popout-sync.is-synced {
      border-color: rgba(21, 128, 61, 0.35);
    }
    [data-theme='light'] .cgs-popout-sync.is-synced .cgs-popout-sync-dot {
      background: #15803d;
      box-shadow: 0 0 0 2px rgba(21, 128, 61, 0.18);
    }
    .cgs-popout-icon-btn {
      appearance: none;
      width: 26px;
      height: 26px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      display: inline-grid;
      place-items: center;
      cursor: pointer;
      flex-shrink: 0;
      transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
    }
    .cgs-popout-icon-btn:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
      border-color: var(--border-hairline);
    }
    .cgs-popout-return-btn {
      appearance: none;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 26px;
      padding: 0 10px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }
    .cgs-popout-return-btn:hover {
      background: var(--bg-active);
      border-color: var(--accent, var(--border-strong));
    }
    [data-theme='light'] .cgs-popout-return-btn {
      background: #ffffff;
      color: #0f172a;
      border-color: rgba(15, 23, 42, 0.22);
    }
    [data-theme='light'] .cgs-popout-return-btn:hover {
      background: #f1f5f9;
      border-color: #0f4c81;
    }
    @media (max-width: 640px) {
      .cgs-popout-object,
      .cgs-popout-sep {
        display: none;
      }
      .cgs-popout-return-label {
        display: none;
      }
    }
  
    @media (prefers-reduced-motion: reduce) {
      .cgs-ws-tab,
      .cgs-ws-tab-indicator,
      .cgs-ws-popout-btn,
      .cgs-popout-icon-btn,
      .cgs-popout-return-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export function resolveEffectiveWorkspaceTab(
  active: WorkspaceId,
  _layoutMode?: StudioState['layoutMode'],
): WorkspaceId {
  return active;
}

export class WorkspaceBar {
  readonly el: HTMLElement;
  private tablistEl!: HTMLElement;
  private indicatorEl!: HTMLElement;
  private tabEls = new Map<WorkspaceId, HTMLButtonElement>();
  private syncBadgeEl!: HTMLElement;
  private syncCountEl!: HTMLElement;
  private popoutBtn!: HTMLButtonElement;
  private readonly actions: WorkspaceBarActions;
  private unsubWs: (() => void) | null = null;
  private unsubPeers: (() => void) | null = null;
  private unbindRoving: (() => void) | null = null;
  private ro: ResizeObserver | null = null;
  private readonly repositionActiveIndicator = (): void => {
    const effective = resolveEffectiveWorkspaceTab(workspaceRouter.getActive());
    this.positionIndicator(this.tabEls.get(effective) ?? null);
  };

  constructor(actions: WorkspaceBarActions) {
    ensureWorkspaceBarStyles();
    this.actions = actions;
    this.el = document.createElement('div');
    this.el.className = 'cgs-ws-nav';
    this.el.setAttribute('data-workspace-bar', 'true');
    this.render();
    this.syncActive(workspaceRouter.getActive());
    this.syncPeers(workspaceRouter.getPeerCount());

    this.unsubWs = workspaceRouter.subscribe((ws) => this.syncActive(ws));
    this.unsubPeers = workspaceRouter.onPeerCountChange((count) => this.syncPeers(count));
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this.repositionActiveIndicator());
      this.ro.observe(this.tablistEl);
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', this.repositionActiveIndicator);
    }
  }

  private render(): void {
    const tabsHtml = WORKSPACES.map(
      (ws) => `
        <button
          type="button"
          id="cgs-ws-tab-${ws.id}"
          role="tab"
          class="cgs-ws-tab"
          data-workspace="${ws.id}"
          aria-controls="cgs-ws-panel-${ws.id}"
          aria-selected="false"
          tabindex="-1"
          data-tip-title="${ws.label}"
          data-tip="${ws.description}"
          data-tip-shortcut="${ws.shortcutHint}"
        >${renderShellGlassIcon(WORKSPACE_TAB_ICON[ws.id], 20, 'cgs-ws-tab-icon')}<span>${ws.label}</span></button>
      `,
    ).join('');

    this.el.innerHTML = `
      <div class="cgs-ws-tabs" role="tablist" aria-label="Workspaces">
        <span class="cgs-ws-tab-indicator" data-slot="tab-indicator" aria-hidden="true"></span>
        ${tabsHtml}
      </div>
      <span class="cgs-ws-sync-badge" data-slot="sync-badge" hidden>
        ${SYNC_ICON_SVG}
        <span class="cgs-ws-sync-dot" aria-hidden="true"></span>
        <span data-slot="sync-count">Synced</span>
      </span>
      <button
        type="button"
        class="cgs-ws-popout-btn"
        data-action="popout-workspace"
        data-tip-title="Pop Out Workspace"
        data-tip="Open the active workspace in a synced companion window."
        aria-label="Pop Out Workspace"
      >
        ${POPOUT_ICON_SVG}
        <span class="cgs-ws-popout-label">Pop Out</span>
      </button>
    `;

    this.tablistEl = this.el.querySelector('.cgs-ws-tabs')!;
    this.indicatorEl = this.el.querySelector('[data-slot="tab-indicator"]')!;
    this.syncBadgeEl = this.el.querySelector('[data-slot="sync-badge"]')!;
    this.syncCountEl = this.el.querySelector('[data-slot="sync-count"]')!;
    this.popoutBtn = this.el.querySelector('[data-action="popout-workspace"]')!;

    this.el.querySelectorAll<HTMLButtonElement>('[data-workspace]').forEach((btn) => {
      const id = btn.dataset.workspace as WorkspaceId;
      this.tabEls.set(id, btn);
      btn.addEventListener('click', () => {
        if (workspaceRouter.getActive() !== id) {
          tactileSound.playTab();
        }
        this.actions.onSelectWorkspace(id);
      });
    });

    this.unbindRoving = bindRovingTablist(this.tablistEl, '[role="tab"]');

    this.popoutBtn.addEventListener('click', () => {
      uisfx.play('popover-open');
      this.actions.onPopOutWorkspace(workspaceRouter.getActive());
    });
  }

  private syncActive(active: WorkspaceId): void {
    const effective = resolveEffectiveWorkspaceTab(active);
    const activeBtn = this.tabEls.get(effective) ?? null;
    syncRovingTablistState(Array.from(this.tabEls.values()), (tab) => tab === activeBtn);
    this.positionIndicator(activeBtn);
  }

  private positionIndicator(activeBtn: HTMLButtonElement | null): void {
    if (!this.indicatorEl || !activeBtn) return;
    const apply = () => {
      const width = activeBtn.offsetWidth;
      if (width <= 0) {
        this.tablistEl.classList.remove('has-indicator');
        this.indicatorEl.style.opacity = '0';
        return;
      }
      this.tablistEl.classList.add('has-indicator');
      this.indicatorEl.style.width = `${width}px`;
      this.indicatorEl.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
      this.indicatorEl.style.opacity = '1';
    };
    apply();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(apply);
    }
  }

  private syncPeers(count: number): void {
    this.syncBadgeEl.hidden = count <= 0;
    if (count > 0) {
      this.syncCountEl.textContent = count === 1 ? '1 synced' : `${count} synced`;
    }
  }

  destroy(): void {
    this.unsubWs?.();
    this.unsubPeers?.();
    this.unbindRoving?.();
    this.ro?.disconnect();
    this.ro = null;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', this.repositionActiveIndicator);
    }
  }
}

export class PopoutToolbar {
  readonly el: HTMLElement;
  private wsLabelEl!: HTMLElement;
  private objectEl!: HTMLElement;
  private syncEl!: HTMLElement;
  private syncLabelEl!: HTMLElement;
  private themeBtn!: HTMLButtonElement;
  private returnBtn!: HTMLButtonElement;
  private readonly actions: PopoutToolbarActions;
  private unsubWs: (() => void) | null = null;
  private unsubPeers: (() => void) | null = null;
  private unsubStore: (() => void) | null = null;
  private unsubSettings: (() => void) | null = null;

  constructor(actions: PopoutToolbarActions) {
    ensureWorkspaceBarStyles();
    this.actions = actions;
    this.el = document.createElement('header');
    this.el.className = 'cgs-popout-bar';
    this.el.setAttribute('data-popout-toolbar', 'true');
    this.render();
    this.syncWorkspace(workspaceRouter.getActive());
    this.syncPeers(workspaceRouter.getPeerCount());
    this.syncStore(store.get());
    this.syncSettings();

    this.unsubWs = workspaceRouter.subscribe((ws) => this.syncWorkspace(ws));
    this.unsubPeers = workspaceRouter.onPeerCountChange((count) => this.syncPeers(count));
    this.unsubStore = store.subscribe((st) => this.syncStore(st));
    this.unsubSettings = settingsStore.subscribe(() => this.syncSettings());
  }

  private render(): void {
    const initialLogo = getBrandLogoOption(settingsStore.get().brandLogo);
    this.el.innerHTML = `
      <div class="cgs-popout-left">
        <span class="cgs-popout-brand">
          <img
            class="cgs-popout-logo-img"
            src="${initialLogo.faviconSrc}"
            srcset="${getBrandLogoSrcSet(initialLogo)}"
            alt="HaloSight"
            width="18"
            height="18"
            decoding="async"
          />
        </span>
        <span class="cgs-popout-ws-badge" data-slot="popout-ws-label">3D View</span>
        <span class="cgs-popout-sep" aria-hidden="true"></span>
        <span class="cgs-popout-object" data-slot="popout-object-name"></span>
      </div>
      <div class="cgs-popout-right">
        <span class="cgs-popout-sync" data-slot="popout-sync" role="status" aria-live="polite">
          <span class="cgs-popout-sync-dot" aria-hidden="true"></span>
          <span data-slot="popout-sync-label">Standalone</span>
        </span>
        <button
          type="button"
          class="cgs-popout-icon-btn"
          data-action="popout-toggle-theme"
          data-tip-title="Switch to light theme"
          data-tip-shortcut="T"
          aria-label="Switch to light theme"
        >
          ${THEME_SUN_SVG}
        </button>
        <button
          type="button"
          class="cgs-popout-return-btn"
          data-action="return-main-window"
          data-tip-title="Return to Main Window"
          aria-label="Return to Main Window"
        >
          ${RETURN_MAIN_ICON_SVG}
          <span class="cgs-popout-return-label">Return to Main Window</span>
        </button>
      </div>
    `;

    this.wsLabelEl = this.el.querySelector('[data-slot="popout-ws-label"]')!;
    this.objectEl = this.el.querySelector('[data-slot="popout-object-name"]')!;
    this.syncEl = this.el.querySelector('[data-slot="popout-sync"]')!;
    this.syncLabelEl = this.el.querySelector('[data-slot="popout-sync-label"]')!;
    this.themeBtn = this.el.querySelector('[data-action="popout-toggle-theme"]')!;
    this.returnBtn = this.el.querySelector('[data-action="return-main-window"]')!;

    this.themeBtn.addEventListener('click', () => {
      uisfx.play('click');
      const cur = store.get().theme;
      store.patch({ theme: cur === 'dark' ? 'light' : 'dark' });
    });

    this.returnBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.actions.onReturnToMain();
    });
  }

  private syncWorkspace(ws: WorkspaceId): void {
    const meta = WORKSPACES.find((w) => w.id === ws);
    this.wsLabelEl.textContent = meta?.label ?? ws;
  }

  private syncPeers(count: number): void {
    const synced = count > 0;
    this.syncEl.classList.toggle('is-synced', synced);
    this.syncLabelEl.textContent =
      count <= 0 ? 'Standalone' : count === 1 ? 'Live sync' : `Live sync (${count})`;
  }

  private syncStore(state: StudioState): void {
    this.objectEl.textContent = state.activeObject.name;
    const nextThemeLabel = state.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
    this.themeBtn.innerHTML = state.theme === 'dark' ? THEME_SUN_SVG : THEME_MOON_SVG;
    this.themeBtn.dataset.tipTitle = nextThemeLabel;
    this.themeBtn.setAttribute('aria-label', nextThemeLabel);
  }

  private syncSettings(): void {
    const logoOpt = getBrandLogoOption(settingsStore.get().brandLogo);
    const desiredSrcSet = getBrandLogoSrcSet(logoOpt);
    const logoImg = this.el.querySelector<HTMLImageElement>('.cgs-popout-logo-img');
    if (logoImg) {
      if (logoImg.getAttribute('src') !== logoOpt.faviconSrc) {
        logoImg.src = logoOpt.faviconSrc;
      }
      if (logoImg.srcset !== desiredSrcSet) {
        logoImg.srcset = desiredSrcSet;
      }
    }
  }

  destroy(): void {
    this.unsubWs?.();
    this.unsubPeers?.();
    this.unsubStore?.();
    this.unsubSettings?.();
  }
}
