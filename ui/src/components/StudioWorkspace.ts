import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { getToolkitGlassIcon, hasToolkitGlassIcon } from '../icons/toolkitGlassIcons';
import {
  filterLabsHubEntries,
  LABS_HUB_CATALOG,
  LABS_HUB_CATEGORIES,
  type LabsHubActions,
  type LabsHubCategoryId,
} from './LabsHubModal';

export interface StudioWorkspaceOptions {
  actions: LabsHubActions;
}

let studioWorkspaceStylesInjected = false;
function ensureStudioWorkspaceStyles(): void {
  if (studioWorkspaceStylesInjected || typeof document === 'undefined') return;
  studioWorkspaceStylesInjected = true;
  if (document.getElementById('cgs-studio-workspace-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-studio-workspace-styles';
  style.textContent = `
    .cgs-studio-workspace {
      display: none;
      flex: 1 1 auto;
      min-width: 0;
      min-height: 0;
      flex-direction: column;
      background: var(--bg-canvas);
      overflow: hidden;
    }
    .cgs-studio-workspace.active {
      display: flex;
    }
    .cgs-studio-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 16px;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-hairline);
      flex-wrap: wrap;
    }
    .cgs-studio-title {
      font-size: 14px;
      font-weight: 600;
      color: var(--text-primary);
    }
    .cgs-studio-quick-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .cgs-studio-quick-btn {
      height: 28px;
      padding: 0 10px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .cgs-studio-quick-btn:hover {
      background: var(--bg-hover);
    }
    .cgs-studio-quick-btn.is-primary {
      background: #0f4c81;
      border-color: #0f4c81;
      color: #ffffff;
    }
    .cgs-studio-quick-btn.is-primary:hover {
      background: #135d9e;
    }
    .cgs-studio-controls {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 16px;
      border-bottom: 1px solid var(--border-hairline);
      flex-wrap: wrap;
    }
    .cgs-studio-cats {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
    }
    .cgs-studio-cat-btn {
      height: 26px;
      padding: 0 10px;
      border-radius: 5px;
      border: 1px solid var(--border-hairline);
      background: transparent;
      color: var(--text-secondary);
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .cgs-studio-cat-btn:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
    .cgs-studio-cat-btn[aria-pressed='true'] {
      background: var(--accent-soft, rgba(56, 189, 248, 0.16));
      border-color: var(--accent, #38bdf8);
      color: var(--text-primary);
      font-weight: 600;
    }
    [data-theme='light'] .cgs-studio-cat-btn[aria-pressed='true'] {
      background: #0f4c81;
      border-color: #0f4c81;
      color: #ffffff;
    }
    .cgs-studio-search {
      width: 240px;
      max-width: 100%;
      height: 28px;
      padding: 0 10px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 12px;
    }
    .cgs-studio-grid {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 14px 16px 20px;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
      gap: 10px;
      align-content: start;
    }
    .cgs-studio-card {
      appearance: none;
      text-align: left;
      display: flex;
      flex-direction: column;
      gap: 5px;
      padding: 11px 12px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      color: var(--text-primary);
      cursor: pointer;
      transition: border-color 120ms ease, background-color 120ms ease;
    }
    .cgs-studio-card:hover {
      border-color: var(--accent, #38bdf8);
      background: var(--bg-hover);
    }
    .cgs-studio-card:focus-visible,
    .cgs-studio-cat-btn:focus-visible,
    .cgs-studio-quick-btn:focus-visible,
    .cgs-studio-search:focus-visible {
      outline: 2px solid var(--accent, #38bdf8);
      outline-offset: 1px;
    }
    .cgs-studio-card-head {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12.5px;
      font-weight: 600;
      color: var(--text-primary);
    }
    .cgs-studio-card-glass-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      width: 26px;
      height: 26px;
      border-radius: 7px;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.16);
      transition: transform 140ms ease, filter 140ms ease;
    }
    [data-theme='light'] .cgs-studio-card-glass-icon {
      box-shadow: 0 2px 6px rgba(15, 23, 42, 0.18), 0 0 0 1px rgba(15, 23, 42, 0.08);
    }
    .cgs-studio-card:hover .cgs-studio-card-glass-icon {
      transform: translateY(-1px) scale(1.04);
      filter: brightness(1.06);
    }
    .cgs-studio-card-glass-icon .hs-tk-glass-svg {
      display: block;
      width: 26px;
      height: 26px;
    }
    .cgs-studio-card-desc {
      font-size: 11.5px;
      line-height: 1.38;
      color: var(--text-secondary);
    }
  
    @media (prefers-reduced-motion: reduce) {
      .cgs-studio-card {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export class StudioWorkspace {
  readonly el: HTMLElement;
  private readonly actions: LabsHubActions;
  private active = false;
  private category: LabsHubCategoryId = 'all';
  private query = '';
  private gridEl!: HTMLElement;
  private searchEl!: HTMLInputElement;

  constructor(opts: StudioWorkspaceOptions) {
    ensureStudioWorkspaceStyles();
    this.actions = opts.actions;
    this.el = document.createElement('section');
    this.el.id = 'cgs-ws-panel-studio';
    this.el.className = 'cgs-studio-workspace';
    this.el.setAttribute('role', 'tabpanel');
    this.el.setAttribute('aria-labelledby', 'cgs-ws-tab-studio');
    this.el.setAttribute('aria-label', 'Studio Labs and Agent Workspace');
    this.el.dataset.workspacePanel = 'studio';
    this.render();
    this.renderCards();
  }

  private render(): void {
    const catsHtml = LABS_HUB_CATEGORIES.map(
      (c) => `
        <button
          type="button"
          class="cgs-studio-cat-btn"
          data-cat="${c.id}"
          aria-pressed="${c.id === this.category ? 'true' : 'false'}"
        >${escapeHtml(c.label)}</button>
      `,
    ).join('');

    this.el.innerHTML = `
      <div class="cgs-studio-header">
        <span class="cgs-studio-title">Studio Workspace</span>
        <div class="cgs-studio-quick-actions">
          <button type="button" class="cgs-studio-quick-btn is-primary" data-studio-action="onOpenAgentDashboard">Agent Dashboard</button>
          <button type="button" class="cgs-studio-quick-btn" data-studio-action="onOpenWorkflowWorkbench">Workflows</button>
          <button type="button" class="cgs-studio-quick-btn" data-studio-action="onToggleNotebookConsole">Python Console</button>
          <button type="button" class="cgs-studio-quick-btn" data-studio-action="onOpenRemoteCompute">Remote HPC</button>
          <button type="button" class="cgs-studio-quick-btn" data-studio-action="onOpenUniversalImporter">Universal Importer</button>
        </div>
      </div>
      <div class="cgs-studio-controls">
        <div class="cgs-studio-cats" role="group" aria-label="Lab categories">
          ${catsHtml}
        </div>
        <input
          type="search"
          class="cgs-studio-search"
          data-slot="studio-search"
          placeholder="Filter labs..."
          aria-label="Filter labs"
        />
      </div>
      <div class="cgs-studio-grid" data-slot="studio-grid"></div>
    `;

    this.gridEl = this.el.querySelector('[data-slot="studio-grid"]')!;
    this.searchEl = this.el.querySelector('[data-slot="studio-search"]')!;

    this.el.querySelectorAll<HTMLButtonElement>('[data-studio-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.studioAction as keyof LabsHubActions | undefined;
        if (key && this.actions[key]) {
          uisfx.play('popover-open');
          this.actions[key]?.();
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextCat = btn.dataset.cat as LabsHubCategoryId;
        this.category = nextCat;
        this.el.querySelectorAll<HTMLButtonElement>('[data-cat]').forEach((b) => {
          b.setAttribute('aria-pressed', String(b.dataset.cat === nextCat));
        });
        uisfx.play('select');
        this.renderCards();
      });
    });

    this.searchEl.addEventListener('input', () => {
      this.query = this.searchEl.value;
      this.renderCards();
    });
  }

  private renderCards(): void {
    const entries = filterLabsHubEntries(LABS_HUB_CATALOG, this.category, this.query);
    if (entries.length === 0) {
      this.gridEl.innerHTML = `<div class="cgs-studio-card-desc">No matching labs found.</div>`;
      return;
    }

    this.gridEl.innerHTML = entries
      .map((entry) => {
        const iconMarkup = hasToolkitGlassIcon(entry.id)
          ? `<span class="cgs-studio-card-glass-icon" aria-hidden="true">${getToolkitGlassIcon(entry.id, 26)}</span>`
          : iconSvg(entry.icon, 14);
        return `
          <button type="button" class="cgs-studio-card" data-lab-action="${entry.actionKey}" data-lab-id="${escapeHtml(entry.id)}">
            <span class="cgs-studio-card-head">
              ${iconMarkup}
              <span>${escapeHtml(entry.title)}</span>
            </span>
            <span class="cgs-studio-card-desc">${escapeHtml(entry.description)}</span>
          </button>
        `;
      })
      .join('');

    this.gridEl.querySelectorAll<HTMLButtonElement>('[data-lab-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.labAction as keyof LabsHubActions | undefined;
        if (key && this.actions[key]) {
          uisfx.play('popover-open');
          this.actions[key]?.();
        }
      });
    });
  }

  setActive(next: boolean): void {
    if (this.active === next) return;
    this.active = next;
    this.el.classList.toggle('active', next);
  }

  isActive(): boolean {
    return this.active;
  }
}
