import '../styles/home-calm-graphite.css';
import '../styles/workspace-card-pills-stars.css';
import '../styles/studio-workspace.css';
import { getLabGlassIcon } from '../icons/labGlassIcons';
import { renderControlGlassIcon } from '../icons/renderGlassIcons';
import { renderShellGlassIcon } from '../icons/shellGlassIcons';
import { disconnectSwipePillIndicator, syncSwipePillIndicator } from '../lib/swipePill';
import {
  favoriteKeyForLab,
  getLabFavorites,
  sortWithFavoritesFirst,
  subscribeLabFavorites,
  toggleLabFavorite,
} from '../state/labFavorites';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { getToolkitGlassIcon, hasToolkitGlassIcon } from '../icons/toolkitGlassIcons';
import {
  filterLabsHubEntries,
  LABS_HUB_CATALOG,
  LABS_HUB_CATEGORIES,
  type LabHubScienceCategory,
  type LabsHubActions,
  type LabsHubCategoryId,
} from '../data/labsHubCatalog';

const CATEGORY_SHORT_LABELS: Record<LabHubScienceCategory, string> = {
  'cgm-spectroscopy': 'CGM & Spec',
  'galaxy-ism': 'Galaxy & ISM',
  'high-energy': 'High-Energy',
  'cosmology-exoplanets': 'Cosmo & Exo',
  'data-compute': 'Data & HPC',
};

export interface StudioWorkspaceOptions {
  actions: LabsHubActions;
  onOpenLabsHub?: () => void;
}

const STUDIO_RECENT_LABS_KEY = 'halosight.recentStudioLabs.v1';
const STUDIO_QUICK_LAUNCH_LIMIT = 8;
const STUDIO_RECENT_LIMIT = 6;
const DEFAULT_STUDIO_QUICK_LAUNCH_IDS: readonly string[] = [
  'voigt-lab',
  'ion-zoom',
  'blind-finder',
  'multisim-compare',
  'ifu-viewer',
  'sed-fitter',
];

function readRecentStudioLabIds(): string[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(STUDIO_RECENT_LABS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const clean = item.trim();
      if (!clean || clean.length > 128 || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
      if (out.length >= STUDIO_RECENT_LIMIT) break;
    }
    return out;
  } catch {
    return [];
  }
}

function recordRecentStudioLabId(id: string): void {
  const clean = typeof id === 'string' ? id.trim() : '';
  if (!clean || clean.length > 128) return;
  const next = [clean, ...readRecentStudioLabIds().filter((x) => x !== clean)].slice(
    0,
    STUDIO_RECENT_LIMIT,
  );
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STUDIO_RECENT_LABS_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage quota/privacy failures
  }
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
      gap: 16px;
      padding: 20px 28px 18px;
      background: var(--bg-canvas);
      border-bottom: 1px solid var(--calm-hairline, rgba(255, 255, 255, 0.08));
      flex-wrap: wrap;
    }
    .cgs-studio-title {
      margin: 0;
      font-size: 18px;
      font-weight: 600;
      letter-spacing: -0.02em;
      color: var(--text-primary);
    }
    .cgs-studio-subtitle {
      margin: 0;
      font-size: 12.5px;
      color: var(--text-secondary);
    }
    .cgs-studio-quick-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .cgs-studio-quick-btn {
      height: 32px;
      padding: 0 11px;
      border-radius: 7px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-family: inherit;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
    }
    .cgs-studio-quick-btn:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .cgs-studio-quick-btn.is-primary {
      background: var(--calm-primary-bg, #1d5fa3);
      border-color: transparent;
      color: #ffffff;
      font-weight: 600;
      padding: 0 14px;
    }
    .cgs-studio-quick-btn.is-primary:hover {
      background: var(--calm-primary-hover, #256eb8);
    }
    .cgs-studio-controls {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 12px 28px;
      border-bottom: 1px solid var(--calm-hairline, rgba(255, 255, 255, 0.08));
      flex-wrap: wrap;
    }
    .cgs-studio-cats {
      display: flex;
      align-items: center;
      gap: 2px;
      flex-wrap: wrap;
    }
    .cgs-studio-cat-btn {
      height: 30px;
      padding: 0 10px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-family: inherit;
      font-size: 12.5px;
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
    .cgs-studio-controls-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .cgs-studio-browse-btn {
      height: 30px;
      min-width: 24px;
      min-height: 30px;
      padding: 0 12px;
      border-radius: 7px;
      border: 1px solid var(--calm-hairline-hover, rgba(255, 255, 255, 0.16));
      background: transparent;
      color: var(--calm-text-primary, var(--text-primary));
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
    }
    .cgs-studio-browse-btn:hover {
      background: var(--bg-hover);
    }
    .cgs-studio-browse-btn:focus-visible {
      outline: 2px solid var(--accent, #38bdf8);
      outline-offset: 1px;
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
      width: 44px;
      height: 44px;
      border-radius: 12px;
      background: linear-gradient(155deg, rgba(255, 255, 255, 0.08), rgba(255, 255, 255, 0.02));
      border: 1px solid rgba(148, 163, 184, 0.22);
      box-shadow: 0 3px 10px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.18);
      transition: transform 140ms ease, filter 140ms ease;
    }
    [data-theme='light'] .cgs-studio-card-glass-icon {
      background: linear-gradient(155deg, #f8fafc, #e2e8f0);
      border-color: rgba(15, 23, 42, 0.12);
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.85);
    }
    .cgs-studio-card:hover .cgs-studio-card-glass-icon {
      transform: translateY(-1px) scale(1.04);
      filter: brightness(1.06);
    }
    @media (prefers-reduced-motion: reduce) {
      .cgs-studio-card-glass-icon {
        transition: none;
      }
      .cgs-studio-card:hover .cgs-studio-card-glass-icon {
        transform: none;
      }
    }
    .cgs-studio-card-glass-icon .hs-tk-glass-svg {
      display: block;
      width: 40px;
      height: 40px;
    }
    .cgs-studio-card-head .hs-lab-glass-icon {
      flex-shrink: 0;
      display: block;
    }
    .cgs-studio-card-desc {
      font-size: 11.5px;
      line-height: 1.38;
      color: var(--text-secondary);
    }
    .cgs-studio-empty {
      grid-column: 1 / -1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      padding: 36px 20px;
      text-align: center;
      color: var(--text-secondary);
    }
    .cgs-studio-empty-msg {
      margin: 0;
      font-size: 13px;
      color: var(--text-secondary);
    }
    .cgs-studio-empty-btn {
      min-height: 28px;
      padding: 0 12px;
      border-radius: 6px;
      border: 1px solid #1d5fa3;
      background: #1d5fa3;
      color: #ffffff;
      font-family: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .cgs-studio-empty-btn:hover {
      background: #174d85;
    }
    .cgs-studio-empty-btn:focus-visible {
      outline: 2px solid var(--accent, #38bdf8);
      outline-offset: 2px;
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
  private readonly onOpenLabsHub?: () => void;
  private active = false;
  private destroyed = false;
  private category: LabsHubCategoryId = 'all';
  private starredOnly = false;
  private query = '';
  private gridEl!: HTMLElement;
  private catsEl!: HTMLElement;
  private starredBtnEl!: HTMLButtonElement;
  private searchEl!: HTMLInputElement;
  private unsubFavorites: (() => void) | null = null;
  private syncPillsRafId: number | null = null;

  constructor(opts: StudioWorkspaceOptions) {
    ensureStudioWorkspaceStyles();
    this.actions = opts.actions;
    this.onOpenLabsHub = opts.onOpenLabsHub;
    this.el = document.createElement('section');
    this.el.id = 'cgs-ws-panel-studio';
    this.el.className = 'cgs-studio-workspace';
    this.el.setAttribute('role', 'tabpanel');
    this.el.setAttribute('aria-labelledby', 'cgs-ws-tab-studio');
    this.el.setAttribute('aria-label', 'Studio Labs and Agent Workspace');
    this.el.dataset.workspacePanel = 'studio';
    this.render();
    this.renderCards();
    this.unsubFavorites = subscribeLabFavorites(() => {
      if (this.destroyed) return;
      this.syncStarredPill();
      this.renderCards();
    });
  }

  private invokeAction(key: string | undefined): void {
    if (this.destroyed || !key || !this.actions) return;
    if (!Object.prototype.hasOwnProperty.call(this.actions, key)) return;
    const fn = this.actions[key as keyof LabsHubActions];
    if (typeof fn !== 'function') return;
    uisfx.play('popover-open');
    fn();
  }

  private render(): void {
    const catsHtml = LABS_HUB_CATEGORIES.map(
      (c) => `
        <button
          type="button"
          class="cgs-studio-cat-btn"
          data-cat="${escapeHtml(c.id)}"
          aria-pressed="${c.id === this.category && !this.starredOnly ? 'true' : 'false'}"
          data-tooltip="Show ${escapeHtml(c.label)} labs"
        >${escapeHtml(c.label)}</button>
      `,
    ).join('');

    this.el.innerHTML = `
      <div class="cgs-studio-header">
        <div class="cgs-studio-heading">
          <h1 class="cgs-studio-title">Studio Workspace</h1>
          <p class="cgs-studio-subtitle">Workflows, agent runs, Python, HPC, and quick-launch labs. Open Labs in the top bar for standalone toolkits.</p>
        </div>
        <div class="cgs-studio-quick-actions" role="group" aria-label="Workspace quick actions">
          <button
            type="button"
            class="cgs-studio-quick-btn is-primary"
            data-studio-action="onOpenAgentDashboard"
            data-tooltip="Open Agent Dashboard to monitor autonomous analysis runs"
          >${renderShellGlassIcon('ask-ai', 15)}<span>Agent</span></button>
          <button
            type="button"
            class="cgs-studio-quick-btn"
            data-studio-action="onOpenWorkflowWorkbench"
            data-tooltip="Open multi-step Scientific Workflow Workbench"
          >${renderShellGlassIcon('rail-labs', 15)}<span>Workflows</span></button>
          <button
            type="button"
            class="cgs-studio-quick-btn"
            data-studio-action="onToggleNotebookConsole"
            data-tooltip="Toggle interactive Python Notebook Console"
          >${renderShellGlassIcon('status-macro', 15)}<span>Python</span></button>
          <button
            type="button"
            class="cgs-studio-quick-btn"
            data-studio-action="onOpenRemoteCompute"
            data-tooltip="Configure Remote HPC cluster jobs and compute queues"
          >${renderShellGlassIcon('status-gpu', 15)}<span>HPC</span></button>
          <button
            type="button"
            class="cgs-studio-quick-btn"
            data-studio-action="onOpenUniversalImporter"
            data-tooltip="Import FITS, HDF5, spectra tables, or archive datasets"
          >${renderControlGlassIcon('map-open-fits', 15)}<span>Import</span></button>
        </div>
      </div>
      <div class="cgs-studio-controls">
        <div class="cgs-studio-cats-bar">
          <button
            type="button"
            class="cgs-starred-filter-pill"
            data-action="toggle-starred-filter"
            aria-pressed="false"
            data-tooltip="Show only your starred labs (standalone toolkits are starred in Labs Hub)"
          >
            ${renderShellGlassIcon('star-filled', 14)}
            <span>Starred Labs</span>
          </button>
          <div class="cgs-studio-cats cgs-swipe-pills" role="group" aria-label="Lab categories" data-slot="studio-cats">
            ${catsHtml}
          </div>
        </div>
        <div class="cgs-studio-controls-right">
          <input
            type="search"
            class="cgs-studio-search"
            data-slot="studio-search"
            placeholder="Search all labs..."
            aria-label="Filter labs"
          />
          <button
            type="button"
            class="cgs-studio-browse-btn"
            data-action="browse-all-labs"
            data-tooltip="Open Labs Hub to browse all labs and toolkits"
          >Browse all labs</button>
        </div>
      </div>
      <div class="cgs-studio-grid" data-slot="studio-grid"></div>
    `;

    this.gridEl = this.el.querySelector('[data-slot="studio-grid"]')!;
    this.catsEl = this.el.querySelector('[data-slot="studio-cats"]')!;
    this.starredBtnEl = this.el.querySelector('[data-action="toggle-starred-filter"]')!;
    this.searchEl = this.el.querySelector('[data-slot="studio-search"]')!;

    this.el.querySelectorAll<HTMLButtonElement>('[data-studio-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.invokeAction(btn.dataset.studioAction);
      });
    });

    this.el.querySelector('[data-action="browse-all-labs"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('popover-open');
      this.onOpenLabsHub?.();
    });

    this.starredBtnEl.addEventListener('click', () => {
      if (this.destroyed) return;
      this.starredOnly = !this.starredOnly;
      uisfx.play('select');
      this.syncCategoryPills();
      this.syncStarredPill();
      this.renderCards();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const nextCat = btn.dataset.cat as LabsHubCategoryId | undefined;
        if (!nextCat || !LABS_HUB_CATEGORIES.some((c) => c.id === nextCat)) return;
        this.category = nextCat;
        this.starredOnly = false;
        this.syncCategoryPills();
        this.syncStarredPill();
        uisfx.play('select');
        this.renderCards();
      });
    });

    this.gridEl.addEventListener('click', (e) => {
      if (this.destroyed) return;
      const target = e.target as HTMLElement | null;
      if (!target || typeof target.closest !== 'function') return;
      const clearBtn = target.closest<HTMLButtonElement>('[data-action="clear-studio-filter"]');
      if (clearBtn) {
        this.starredOnly = false;
        this.category = 'all';
        this.query = '';
        this.searchEl.value = '';
        this.syncCategoryPills();
        this.syncStarredPill();
        uisfx.play('select');
        this.renderCards();
        this.searchEl.focus();
        return;
      }
      const starBtn = target.closest<HTMLButtonElement>('[data-action="toggle-star"]');
      if (starBtn) {
        e.stopPropagation();
        const favId = starBtn.dataset.favoriteId;
        if (!favId) return;
        const wasFocused = typeof document !== 'undefined' && document.activeElement === starBtn;
        toggleLabFavorite(favId);
        uisfx.play('select');
        if (wasFocused && !this.destroyed) {
          const nextBtn = Array.from(
            this.gridEl.querySelectorAll<HTMLButtonElement>('[data-action="toggle-star"]'),
          ).find((b) => b.dataset.favoriteId === favId);
          (nextBtn ?? this.starredBtnEl)?.focus?.();
        }
        return;
      }
      const cardBtn = target.closest<HTMLButtonElement>('[data-lab-action]');
      if (cardBtn) {
        const labId = cardBtn.dataset.labId;
        if (labId) {
          recordRecentStudioLabId(labId);
          this.renderCards();
        }
        this.invokeAction(cardBtn.dataset.labAction);
      }
    });

    this.searchEl.addEventListener('input', () => {
      if (this.destroyed) return;
      this.query = this.searchEl.value;
      this.renderCards();
    });
    this.searchEl.addEventListener('keydown', (e) => {
      if (this.destroyed || e.key !== 'Escape') return;
      if (!this.searchEl.value && !this.query) return;
      e.stopPropagation();
      this.query = '';
      this.searchEl.value = '';
      this.renderCards();
    });

    this.syncStarredPill();
    this.syncCategoryPills();
  }

  private syncStarredPill(): void {
    if (this.destroyed || !this.starredBtnEl) return;
    const favorites = getLabFavorites();
    const starredCount = LABS_HUB_CATALOG.filter((e) => favorites.has(favoriteKeyForLab(e.id))).length;
    this.starredBtnEl.dataset.tooltip = `Show only your starred labs (${starredCount} starred; standalone toolkits are starred in Labs Hub)`;
    this.starredBtnEl.setAttribute('aria-pressed', String(this.starredOnly));
  }

  private syncCategoryPills(): void {
    if (this.destroyed || !this.catsEl) return;
    let activeBtn: HTMLButtonElement | null = null;
    this.catsEl.querySelectorAll<HTMLButtonElement>('[data-cat]').forEach((b) => {
      const isSelected = !this.starredOnly && b.dataset.cat === this.category;
      b.setAttribute('aria-pressed', String(isSelected));
      if (isSelected) activeBtn = b;
    });
    syncSwipePillIndicator(this.catsEl, activeBtn);
  }

  private getVisibleEntries() {
    const favorites = getLabFavorites();
    const hasSearch = this.query.trim().length > 0;
    if (hasSearch) {
      const searched = filterLabsHubEntries(
        LABS_HUB_CATALOG,
        this.starredOnly ? 'all' : this.category,
        this.query,
      );
      return this.starredOnly
        ? searched.filter((entry) => favorites.has(favoriteKeyForLab(entry.id)))
        : sortWithFavoritesFirst(searched, (entry) => favoriteKeyForLab(entry.id), favorites);
    }

    if (this.starredOnly) {
      return LABS_HUB_CATALOG.filter((entry) => favorites.has(favoriteKeyForLab(entry.id)));
    }

    // Deduplicate against LabsHubModal: at rest show only pinned (starred) + recent + compact quick-launch subset.
    const pool = filterLabsHubEntries(LABS_HUB_CATALOG, this.category, '');
    const byId = new Map(pool.map((entry) => [entry.id, entry]));
    const selected: typeof pool = [];
    const seen = new Set<string>();
    const addEntry = (entry: (typeof pool)[number] | undefined) => {
      if (!entry || seen.has(entry.id)) return;
      seen.add(entry.id);
      selected.push(entry);
    };

    for (const entry of pool) {
      if (favorites.has(favoriteKeyForLab(entry.id))) {
        addEntry(entry);
      }
    }
    for (const recentId of readRecentStudioLabIds()) {
      if (selected.length >= STUDIO_QUICK_LAUNCH_LIMIT) break;
      addEntry(byId.get(recentId));
    }
    if (this.category === 'all') {
      for (const defaultId of DEFAULT_STUDIO_QUICK_LAUNCH_IDS) {
        if (selected.length >= STUDIO_QUICK_LAUNCH_LIMIT) break;
        addEntry(byId.get(defaultId));
      }
    }
    for (const entry of pool) {
      if (selected.length >= Math.min(STUDIO_QUICK_LAUNCH_LIMIT, 6)) break;
      addEntry(entry);
    }
    return selected;
  }

  private renderCards(): void {
    if (this.destroyed || !this.gridEl) return;
    const favorites = getLabFavorites();
    const filtered = this.getVisibleEntries();

    if (filtered.length === 0) {
      const msg = this.starredOnly
        ? 'No starred labs yet. Click the star on any lab card to pin it here.'
        : 'No matching labs found.';
      this.gridEl.innerHTML = `
        <div class="cgs-studio-empty" data-slot="studio-empty" role="status" aria-live="polite">
          <p class="cgs-studio-empty-msg">${msg}</p>
          <button type="button" class="cgs-studio-empty-btn" data-action="clear-studio-filter">Reset filter</button>
        </div>
      `;
      return;
    }

    this.gridEl.innerHTML = filtered
      .map((entry) => {
        const favKey = favoriteKeyForLab(entry.id);
        const starred = favorites.has(favKey);
        const catLabel = CATEGORY_SHORT_LABELS[entry.category] ?? entry.category;
        const isGlassToolkit = hasToolkitGlassIcon(entry.id);
        const labGlassIcon = isGlassToolkit ? null : getLabGlassIcon(entry.id, 40, 'studio');
        const iconMarkup = isGlassToolkit
          ? `<span class="cgs-studio-card-glass-icon" aria-hidden="true">${getToolkitGlassIcon(entry.id, 40)}</span>`
          : `<span class="cgs-studio-card-icon${labGlassIcon ? ' is-glass' : ''}" aria-hidden="true">${labGlassIcon ?? iconSvg(entry.icon, 20)}</span>`;
        return `
          <div class="cgs-studio-card-shell${starred ? ' is-starred' : ''}" data-lab-id="${escapeHtml(entry.id)}">
            <button type="button" class="cgs-studio-card" data-lab-action="${escapeHtml(entry.actionKey)}" data-lab-id="${escapeHtml(entry.id)}">
              <span class="cgs-studio-card-head">
                ${iconMarkup}
                <span>${escapeHtml(entry.title)}</span>
              </span>
              <span class="cgs-studio-card-desc">${escapeHtml(entry.description)}</span>
              <span class="cgs-studio-card-footer">
                <span class="cgs-cat-pill" data-cat-tone="${escapeHtml(entry.category)}">${escapeHtml(catLabel)}</span>
              </span>
            </button>
            <button
              type="button"
              class="cgs-star-btn"
              data-action="toggle-star"
              data-favorite-id="${escapeHtml(favKey)}"
              aria-pressed="${starred ? 'true' : 'false'}"
              aria-label="${starred ? `Unstar ${escapeHtml(entry.title)}` : `Star ${escapeHtml(entry.title)}`}"
              data-tooltip="${starred ? 'Remove from Starred labs' : 'Pin to Starred labs'}"
            >${renderShellGlassIcon(starred ? 'star-filled' : 'star-pin', 14)}</button>
          </div>
        `;
      })
      .join('');
  }

  private cancelSyncPillsRaf(): void {
    if (this.syncPillsRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.syncPillsRafId);
    }
    this.syncPillsRafId = null;
  }

  setActive(next: boolean): void {
    if (this.destroyed || this.active === next) return;
    this.active = next;
    this.el.classList.toggle('active', next);
    if (next) {
      this.renderCards();
      this.cancelSyncPillsRaf();
      if (typeof requestAnimationFrame === 'function') {
        this.syncPillsRafId = requestAnimationFrame(() => {
          this.syncPillsRafId = null;
          if (!this.destroyed && this.active) {
            this.syncCategoryPills();
          }
        });
      } else {
        this.syncCategoryPills();
      }
    } else {
      this.cancelSyncPillsRaf();
    }
  }

  isActive(): boolean {
    return this.active;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.active = false;
    this.cancelSyncPillsRaf();
    this.unsubFavorites?.();
    this.unsubFavorites = null;
    if (this.catsEl) {
      disconnectSwipePillIndicator(this.catsEl);
    }
    this.el?.remove();
  }
}
