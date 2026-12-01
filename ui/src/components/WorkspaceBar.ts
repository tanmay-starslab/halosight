import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { WORKSPACES, type WorkspaceId, workspaceRouter } from '../state/workspaceRouter';
import { uisfx } from '../utils/uisfx';

export interface WorkspaceBarActions {
  onSelectWorkspace: (ws: WorkspaceId) => void;
  onPopOutWorkspace: (ws: WorkspaceId) => void;
}

const POPOUT_ICON_SVG = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2.5h4v4"/><path d="M13.5 2.5L7.5 8.5"/><path d="M12.5 9.5v3a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3"/></svg>`;

let workspaceBarStylesInjected = false;
function ensureWorkspaceBarStyles(): void {
  if (workspaceBarStylesInjected || typeof document === 'undefined') return;
  workspaceBarStylesInjected = true;
  if (document.getElementById('cgs-workspace-bar-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-workspace-bar-styles';
  style.textContent = `
    .cgs-workspace-bar {
      height: 30px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 0 12px;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-hairline);
      z-index: 35;
      min-width: 0;
    }
    [data-ui-mode='explorer'] .cgs-workspace-bar {
      display: none !important;
    }
    .cgs-ws-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .cgs-ws-tabs {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: 6px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
    }
    .cgs-ws-tab {
      appearance: none;
      border: 0;
      background: transparent;
      color: var(--text-secondary);
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 500;
      line-height: 1;
      height: 20px;
      padding: 0 9px;
      border-radius: 4px;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 120ms ease, color 120ms ease;
    }
    .cgs-ws-tab:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
    .cgs-ws-tab[aria-selected='true'] {
      background: var(--accent-soft, rgba(56, 189, 248, 0.16));
      color: var(--text-primary);
      font-weight: 600;
    }
    [data-theme='light'] .cgs-ws-tab[aria-selected='true'] {
      background: #0f4c81;
      color: #ffffff;
    }
    .cgs-ws-tab:focus-visible,
    .cgs-ws-popout-btn:focus-visible {
      outline: 2px solid var(--accent, #38bdf8);
      outline-offset: 1px;
    }
    .cgs-ws-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .cgs-ws-sync-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      color: var(--text-secondary);
      padding: 0 7px;
      height: 20px;
      border-radius: 4px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      white-space: nowrap;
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
      gap: 5px;
      height: 22px;
      padding: 0 8px;
      border-radius: 5px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      color: var(--text-secondary);
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
    }
    .cgs-ws-popout-btn:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
      border-color: var(--border-strong, var(--border-hairline));
    }
    @media (max-width: 720px) {
      .cgs-ws-popout-label {
        display: none;
      }
      .cgs-ws-tab {
        padding: 0 7px;
        font-size: 11px;
      }
    }
  `;
  document.head.appendChild(style);
}

export class WorkspaceBar {
  readonly el: HTMLElement;
  private tablistEl!: HTMLElement;
  private tabEls = new Map<WorkspaceId, HTMLButtonElement>();
  private syncBadgeEl!: HTMLElement;
  private syncCountEl!: HTMLElement;
  private popoutBtn!: HTMLButtonElement;
  private readonly actions: WorkspaceBarActions;
  private unsubWs: (() => void) | null = null;
  private unsubPeers: (() => void) | null = null;
  private unbindRoving: (() => void) | null = null;

  constructor(actions: WorkspaceBarActions) {
    ensureWorkspaceBarStyles();
    this.actions = actions;
    this.el = document.createElement('div');
    this.el.className = 'cgs-workspace-bar';
    this.el.setAttribute('data-workspace-bar', 'true');
    this.render();
    this.syncActive(workspaceRouter.getActive());
    this.syncPeers(workspaceRouter.getPeerCount());

    this.unsubWs = workspaceRouter.subscribe((ws) => this.syncActive(ws));
    this.unsubPeers = workspaceRouter.onPeerCountChange((count) => this.syncPeers(count));
  }

  private render(): void {
    const tabsHtml = WORKSPACES.map(
      (ws) => `
        <button
          type="button"
          role="tab"
          class="cgs-ws-tab"
          data-workspace="${ws.id}"
          aria-selected="false"
          tabindex="-1"
          data-tip-title="${ws.label}"
          data-tip="${ws.description}"
          data-tip-shortcut="${ws.shortcutHint}"
        >${ws.label}</button>
      `,
    ).join('');

    this.el.innerHTML = `
      <div class="cgs-ws-left">
        <div class="cgs-ws-tabs" role="tablist" aria-label="Workspaces">
          ${tabsHtml}
        </div>
      </div>
      <div class="cgs-ws-right">
        <span class="cgs-ws-sync-badge" data-slot="sync-badge" hidden>
          <span class="cgs-ws-sync-dot" aria-hidden="true"></span>
          <span data-slot="sync-count">Synced</span>
        </span>
        <button
          type="button"
          class="cgs-ws-popout-btn"
          data-action="popout-workspace"
          data-tip-title="Open Workspace in New Window"
          data-tip="Pop out the active workspace into a synced browser window."
          aria-label="Open Workspace in New Window"
        >
          ${POPOUT_ICON_SVG}
          <span class="cgs-ws-popout-label">Pop Out</span>
        </button>
      </div>
    `;

    this.tablistEl = this.el.querySelector('.cgs-ws-tabs')!;
    this.syncBadgeEl = this.el.querySelector('[data-slot="sync-badge"]')!;
    this.syncCountEl = this.el.querySelector('[data-slot="sync-count"]')!;
    this.popoutBtn = this.el.querySelector('[data-action="popout-workspace"]')!;

    this.el.querySelectorAll<HTMLButtonElement>('[data-workspace]').forEach((btn) => {
      const id = btn.dataset.workspace as WorkspaceId;
      this.tabEls.set(id, btn);
      btn.addEventListener('click', () => {
        if (workspaceRouter.getActive() !== id) {
          uisfx.play('select');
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
    const activeBtn = this.tabEls.get(active) ?? null;
    syncRovingTablistState(Array.from(this.tabEls.values()), (tab) => tab === activeBtn);
  }

  private syncPeers(count: number): void {
    this.syncBadgeEl.hidden = count <= 0;
    if (count > 0) {
      this.syncCountEl.textContent = count === 1 ? 'Synced (1 window)' : `Synced (${count} windows)`;
    }
  }

  destroy(): void {
    this.unsubWs?.();
    this.unsubPeers?.();
    this.unbindRoving?.();
  }
}
