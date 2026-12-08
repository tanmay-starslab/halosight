import '../styles/workspace-card-pills-stars.css';
import '../styles/labs-hub-tactile-calm.css';
import '../styles/labs-hub-modal.css';
import '../styles/physical-intuition-strip.css';
import { getLabGlassIcon } from '../icons/labGlassIcons';
import {
  fetchBackendsStatus,
  getCachedBackendsStatus,
  isBackendsStatusReachable,
  resolveToolkitBackendProvenance,
  subscribeBackendsStatus,
} from '../lib/backendProvenance';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { renderShellGlassIcon, type ShellGlassIconName } from '../icons/shellGlassIcons';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import {
  SCIENCE_EXPLAINER_CARDS,
  getScienceExplainer,
  readExplainerCollapsed,
  readShowExplanationsOverride,
  shouldDisplayPhysicalIntuition,
  subscribeShowExplanations,
  toggleShowExplanationsPreference,
  writeExplainerCollapsed,
} from '../lib/scienceExplainer';
import { disconnectSwipePillIndicator, syncSwipePillIndicator } from '../lib/swipePill';
import { filterToolkitSpecs, getToolkitById, getToolkitRegistry } from '../lib/toolkitRegistry';
import {
  favoriteKeyForLab,
  favoriteKeyForToolkit,
  getLabFavorites,
  sortWithFavoritesFirst,
  subscribeLabFavorites,
  toggleLabFavorite,
} from '../state/labFavorites';
import { settingsStore } from '../state/settings';
import { store } from '../state/store';
import { workspaceRouter } from '../state/workspaceRouter';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { openFloatingToolkitWindow } from './FloatingWindowManager';
import { iconSvg } from './IconSprite';
import { getToolkitGlassIcon, hasToolkitGlassIcon } from '../icons/toolkitGlassIcons';


export {
  FIRST_60_SECONDS_MISSIONS,
  LABS_HUB_CATALOG,
  LABS_HUB_CATEGORIES,
  LABS_HUB_PANEL_ID,
  filterLabsHubEntries,
  labsHubTabId,
  resolveFocusTrapTarget,
  type LabHubActionKey,
  type LabHubEntry,
  type LabHubScienceCategory,
  type LabsHubActions,
  type LabsHubCategoryId,
  type LabsHubCategoryMeta,
  type LabsHubModalOptions,
  type LabsHubToolkitCallbacks,
  type StarterMission,
} from '../data/labsHubCatalog';
import {
  FIRST_60_SECONDS_MISSIONS,
  LABS_HUB_CATALOG,
  LABS_HUB_CATEGORIES,
  LABS_HUB_PANEL_ID,
  filterLabsHubEntries,
  labsHubTabId,
  type LabHubActionKey,
  type LabHubScienceCategory,
  type LabsHubActions,
  type LabsHubCategoryId,
  type LabsHubModalOptions,
} from '../data/labsHubCatalog';

export interface FocusRestoreCandidate {
  isConnected: boolean;
  hidden?: boolean;
  tagName?: string;
  closest?: (selector: string) => unknown;
  focus: () => void;
}

export function resolveLabsHubRestoreFocusTarget<T extends FocusRestoreCandidate>(
  previouslyFocused: T | null,
  fallbackTrigger: T | null,
  isInsideClosingModal?: (el: T) => boolean,
  isVisible?: (el: T) => boolean,
): T | null {
  const isUsable = (el: T | null): el is T => {
    if (!el || !el.isConnected) return false;
    const tag = (el.tagName ?? '').toUpperCase();
    if (tag === 'BODY' || tag === 'HTML') return false;
    if (el.hidden) return false;
    if (el.closest && el.closest('[hidden]')) return false;
    if (isInsideClosingModal && isInsideClosingModal(el)) return false;
    if (isVisible && !isVisible(el)) return false;
    return true;
  };
  if (isUsable(previouslyFocused)) return previouslyFocused;
  if (isUsable(fallbackTrigger)) return fallbackTrigger;
  return null;
}

const LABS_HUB_SHORT_CATEGORY_LABELS: Record<LabHubScienceCategory, string> = {
  'cgm-spectroscopy': 'CGM & Spec',
  'galaxy-ism': 'Galaxy & ISM',
  'high-energy': 'High-Energy',
  'cosmology-exoplanets': 'Cosmo & Exo',
  'data-compute': 'Data & HPC',
};

const FLOAT_WINDOW_ICON_SVG =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="2" stroke="currentColor" stroke-width="1.4"/><path d="M2.5 6.2h11" stroke="currentColor" stroke-width="1.25"/><rect x="8.2" y="8" width="4" height="3.2" rx="0.7" fill="currentColor"/></svg>';

export class LabsHubModal {
  private _unsubStore: (() => void) | null = null;
  private _unsubExplainer: (() => void) | null = null;
  private _unsubFavorites: (() => void) | null = null;
  private _unsubBackends: (() => void) | null = null;
  private _unsubSettings: (() => void) | null = null;
  private toolkitCategoryMap: Map<string, LabHubScienceCategory> | null = null;
  private openRafId: number | null = null;
  readonly el: HTMLElement;
  private searchInput!: HTMLInputElement;
  private tabsWrap!: HTMLElement;
  private bodyEl!: HTMLElement;
  private gridEl!: HTMLElement;
  private countEl!: HTMLElement;
  private emptyEl!: HTMLElement;
  private backendBannerEl!: HTMLElement;
  private missionsEl!: HTMLElement;
  private toolkitsEl!: HTMLElement;
  private toolkitsGridEl!: HTMLElement;
  private toolkitsFilterBtn!: HTMLButtonElement;
  private starredFilterBtn!: HTMLButtonElement;
  private starredCountEl!: HTMLElement;
  private intuitionStripEl!: HTMLElement;
  private intuitionBodyEl!: HTMLElement;
  private intuitionToggleBtn!: HTMLButtonElement;
  private intuitionObservableEl!: HTMLElement;
  private intuitionRegimeEl!: HTMLElement;
  private intuitionTextEl!: HTMLElement;
  private intuitionPillsEl!: HTMLElement;
  private showExplanationsBtn!: HTMLButtonElement;
  private activeCategory: LabsHubCategoryId = 'all';
  private toolkitsOnly = false;
  private starredOnly = false;
  private activeIntuitionId: string = SCIENCE_EXPLAINER_CARDS[0].id;
  private intuitionCollapsed = false;
  private searchQuery = '';
  private openState = false;
  private previouslyFocused: HTMLElement | null = null;
  private keydownHandler: (e: KeyboardEvent) => void;

  constructor(private readonly actions: LabsHubModalOptions) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop labs-hub-backdrop';
    this.el.dataset.labsHubModal = 'true';
    this.el.setAttribute('aria-hidden', 'true');
    this.keydownHandler = (e: KeyboardEvent) => this.handleKeydown(e);
    this.intuitionCollapsed = readExplainerCollapsed('labs-hub');
    this.renderShell();
    this._unsubStore = store.subscribe((state, changed) => {
      if (changed.has('uiMode') && this.openState) {
        this.syncPhysicalIntuition(state.uiMode);
      }
    });
    this._unsubExplainer = subscribeShowExplanations(() => {
      if (this.openState) {
        this.syncPhysicalIntuition(store.get().uiMode);
      }
    });
    this._unsubFavorites = subscribeLabFavorites(() => {
      this.syncStarredFilterBtn();
      if (this.openState) {
        this.renderGrid();
      }
    });
    this._unsubBackends = subscribeBackendsStatus(() => {
      if (this.backendBannerEl) {
        const reachable = isBackendsStatusReachable();
        if (reachable !== null) {
          this.backendBannerEl.hidden = reachable;
        }
      }
      if (this.openState) {
        this.renderGrid();
      }
    });
    this._unsubSettings = settingsStore.subscribe((_next, changed) => {
      if (changed.has('backendModeByToolkit') && this.openState) {
        this.renderGrid();
      }
    });
  }

  getActions(): LabsHubActions {
    return this.actions;
  }

  private openBackendSettings(toolkitId?: string): void {
    uisfx.play('popover-open');
    this.close({ silent: true, restoreFocus: false });
    this.actions.onOpenBackendSettings?.(toolkitId);
  }

  private renderShell(): void {
    const categoryCounts = new Map<LabsHubCategoryId, number>();
    categoryCounts.set('all', LABS_HUB_CATALOG.length);
    for (const entry of LABS_HUB_CATALOG) {
      categoryCounts.set(entry.category, (categoryCounts.get(entry.category) ?? 0) + 1);
    }

    const tabsHtml = LABS_HUB_CATEGORIES.map((cat) => {
      const count = categoryCounts.get(cat.id) ?? 0;
      const isSelected = cat.id === this.activeCategory;
      return `
        <button
          type="button"
          id="${labsHubTabId(cat.id)}"
          class="labs-hub-tab${isSelected ? ' active' : ''}"
          role="tab"
          aria-selected="${isSelected ? 'true' : 'false'}"
          aria-controls="${LABS_HUB_PANEL_ID}"
          tabindex="${isSelected ? '0' : '-1'}"
          data-category="${cat.id}"
        >
          <span>${escapeHtml(cat.label)}</span>
          <span class="labs-hub-tab-count">${count}</span>
        </button>
      `;
    }).join('');

    const missionGlassIconName = (icon: string): ShellGlassIconName => {
      switch (icon) {
        case 'explainer':
        case 'jwst-prism':
          return 'tab-spectra';
        case 'ifu-cube':
          return 'tab-3d';
        case 'scatter':
        case 'compare':
          return 'status-voigt';
        case 'folder':
        case 'folder-layers':
          return 'rail-layers';
        default:
          return 'rail-labs';
      }
    };

    const missionsHtml = FIRST_60_SECONDS_MISSIONS.map(
      (mission) => `
        <button
          type="button"
          class="labs-hub-mission-card"
          data-mission-id="${escapeHtml(mission.id)}"
          data-action-key="${escapeHtml(mission.actionKey)}"
          ${mission.fallbackActionKey ? `data-fallback-action-key="${escapeHtml(mission.fallbackActionKey)}"` : ''}
        >
          <span class="labs-hub-mission-top">
            <span class="labs-hub-mission-icon" aria-hidden="true">${renderShellGlassIcon(missionGlassIconName(mission.icon), 18)}</span>
            <span class="labs-hub-mission-badge">${escapeHtml(mission.badge)}</span>
          </span>
          <span class="labs-hub-mission-title">${escapeHtml(mission.title)}</span>
          <span class="labs-hub-mission-summary">${escapeHtml(mission.summary)}</span>
        </button>
      `,
    ).join('');

    const intuitionPillsHtml = SCIENCE_EXPLAINER_CARDS.map((card) => {
      const isSelected = card.id === this.activeIntuitionId;
      return `
        <button
          type="button"
          class="physical-intuition-pill${isSelected ? ' active' : ''}"
          data-intuition-id="${escapeHtml(card.id)}"
          aria-pressed="${isSelected ? 'true' : 'false'}"
        >${escapeHtml(card.observable)}</button>
      `;
    }).join('');

    this.el.innerHTML = `
      <div
        class="labs-hub-window"
        role="dialog"
        aria-modal="true"
        aria-labelledby="labs-hub-title"
        tabindex="-1"
      >
        <div class="labs-hub-header">
          <div class="labs-hub-title-group">
            <h2 id="labs-hub-title" class="labs-hub-title">Labs &amp; Tools</h2>
            <span class="labs-hub-count" data-slot="count" aria-live="polite" aria-atomic="true"></span>
          </div>
          <div class="labs-hub-controls">
            <div class="labs-hub-search-wrap">
              ${renderShellGlassIcon('search-palette', 15, 'labs-hub-search-icon')}
              <input
                type="search"
                class="labs-hub-search"
                data-slot="search"
                placeholder="Filter labs by name, physics, or instrument…"
                aria-label="Filter labs and tools"
                autocomplete="off"
                spellcheck="false"
              />
            </div>
            <button
              type="button"
              class="cgs-starred-filter-pill"
              data-action="toggle-starred-filter"
              aria-pressed="false"
              data-tooltip="Show only your starred labs and toolkits"
            >
              ${renderShellGlassIcon('star-filled', 14)}
              <span>Starred</span>
              <span class="cgs-starred-count" data-slot="starred-count">0</span>
            </button>
            <button
              type="button"
              class="labs-hub-explainer-toggle labs-hub-toolkits-toggle"
              data-action="toggle-toolkits-filter"
              aria-pressed="false"
              data-tooltip="Filter to Dual-Engine Pop-Out Astronomy Toolkits"
            >Toolkits (${getToolkitRegistry().length})</button>
            <button
              type="button"
              class="labs-hub-explainer-toggle"
              data-action="toggle-explanations"
              aria-pressed="false"
              data-tooltip="Toggle Physical Intuition explanations"
            >Show Explanations</button>
            <button
              type="button"
              class="labs-hub-close-btn"
              data-action="close"
              aria-label="Close Labs Hub"
              data-tooltip="Close Labs Hub (Esc)"
            >
              <span>Close</span>
              <kbd class="kbd">Esc</kbd>
            </button>
          </div>
        </div>

        <div class="labs-hub-tabs cgs-swipe-pills" role="tablist" aria-label="Lab categories" data-slot="tabs">
          ${tabsHtml}
        </div>

        <div
          id="${LABS_HUB_PANEL_ID}"
          class="labs-hub-body"
          role="tabpanel"
          aria-labelledby="${labsHubTabId(this.activeCategory)}"
          data-slot="body"
        >
          <section
            class="physical-intuition-strip"
            data-slot="physical-intuition-strip"
            aria-label="Physical Intuition"
            hidden
          >
            <button
              type="button"
              class="physical-intuition-head"
              data-action="toggle-intuition-collapse"
              aria-expanded="true"
              aria-controls="labs-hub-intuition-body"
            >
              <span class="physical-intuition-kicker">Physical Intuition</span>
              <span class="physical-intuition-observable" data-slot="intuition-observable">HI 1216</span>
              <span class="physical-intuition-regime" data-slot="intuition-regime">Cool neutral gas (10⁴ K)</span>
              <span class="physical-intuition-chevron" aria-hidden="true"></span>
            </button>
            <div id="labs-hub-intuition-body" class="physical-intuition-body" data-slot="intuition-body">
              <p class="physical-intuition-text physical-intuition-lead" data-slot="intuition-lead">Start with Spectrum Explainer or Voigt Line Lab to build intuition for how halo gas temperature, density, and velocity shape absorption lines.</p>
              <p class="physical-intuition-text" data-slot="intuition-text"></p>
              <div class="physical-intuition-pills" data-slot="intuition-pills" role="group" aria-label="Core observables">
                ${intuitionPillsHtml}
              </div>
            </div>
          </section>

          <section
            class="labs-hub-missions"
            data-slot="starter-missions"
            aria-label="First 60 Seconds starter missions"
          >
            <div class="labs-hub-missions-head">
              <h3 class="labs-hub-missions-title">First 60 Seconds</h3>
              <span class="labs-hub-missions-sub">Guided interactive starter missions</span>
            </div>
            <div class="labs-hub-missions-grid">
              ${missionsHtml}
            </div>
          </section>
          <section
            class="labs-hub-toolkits"
            data-slot="dual-engine-toolkits"
            aria-label="Dual-Engine Astronomy Toolkits"
          >
            <div class="labs-hub-missions-head labs-hub-toolkits-head">
              <div class="labs-hub-toolkits-head-copy">
                <h3 class="labs-hub-missions-title">Dual-Engine Toolkits</h3>
                <span class="labs-hub-missions-sub">Instant Rust engine paired with external code bridge</span>
              </div>
              <button
                type="button"
                class="labs-hub-backends-shortcut"
                data-action="open-backend-settings"
                aria-label="Open Settings Scientific Backends"
                data-tooltip="Configure Native Upstream Python packages and execution modes in Settings"
              >Scientific Backends</button>
            </div>
            <div
              class="labs-hub-backend-banner"
              data-slot="labs-backend-banner"
              role="status"
              aria-live="polite"
              hidden
            >
              <span class="labs-hub-backend-banner-msg">Local scientific backend offline. Built-in Rust/WASM previews remain available.</span>
              <div class="labs-hub-backend-banner-actions">
                <button type="button" class="labs-hub-backend-banner-btn" data-action="retry-backends">Retry</button>
                <button type="button" class="labs-hub-backend-banner-btn is-primary" data-action="open-backend-settings">Install Managed Env</button>
              </div>
            </div>
            <div class="labs-hub-toolkits-grid" data-slot="toolkits-grid"></div>
          </section>

          <div class="labs-hub-grid" data-slot="grid"></div>
          <div class="labs-hub-empty" data-slot="empty" hidden>
            <p class="labs-hub-empty-msg">No labs match your filter.</p>
            <button type="button" class="labs-hub-clear-btn" data-action="clear-filter">Show all labs</button>
          </div>
        </div>
      </div>
    `;

    this.searchInput = this.el.querySelector<HTMLInputElement>('[data-slot="search"]')!;
    this.tabsWrap = this.el.querySelector<HTMLElement>('[data-slot="tabs"]')!;
    this.bodyEl = this.el.querySelector<HTMLElement>('[data-slot="body"]')!;
    this.gridEl = this.el.querySelector<HTMLElement>('[data-slot="grid"]')!;
    this.countEl = this.el.querySelector<HTMLElement>('[data-slot="count"]')!;
    this.emptyEl = this.el.querySelector<HTMLElement>('[data-slot="empty"]')!;
    this.backendBannerEl = this.el.querySelector<HTMLElement>('[data-slot="labs-backend-banner"]')!;
    this.missionsEl = this.el.querySelector<HTMLElement>('[data-slot="starter-missions"]')!;
    this.toolkitsEl = this.el.querySelector<HTMLElement>('[data-slot="dual-engine-toolkits"]')!;
    this.toolkitsGridEl = this.el.querySelector<HTMLElement>('[data-slot="toolkits-grid"]')!;
    this.toolkitsFilterBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-toolkits-filter"]')!;
    this.starredFilterBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-starred-filter"]')!;
    this.starredCountEl = this.el.querySelector<HTMLElement>('[data-slot="starred-count"]')!;
    this.intuitionStripEl = this.el.querySelector<HTMLElement>('[data-slot="physical-intuition-strip"]')!;
    this.intuitionBodyEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-body"]')!;
    this.intuitionToggleBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-intuition-collapse"]')!;
    this.intuitionObservableEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-observable"]')!;
    this.intuitionRegimeEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-regime"]')!;
    this.intuitionTextEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-text"]')!;
    this.intuitionPillsEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-pills"]')!;
    this.showExplanationsBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-explanations"]')!;

    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.close();
    });

    this.el.querySelector('[data-action="clear-filter"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.activeCategory = 'all';
      this.toolkitsOnly = false;
      this.starredOnly = false;
      this.searchQuery = '';
      this.searchInput.value = '';
      this.syncStarredFilterBtn();
      this.syncToolkitsFilterBtn();
      this.syncTabs();
      this.renderGrid();
      this.searchInput.focus();
    });

    this.starredFilterBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.starredOnly = !this.starredOnly;
      if (this.starredOnly) {
        this.toolkitsOnly = false;
      }
      this.syncStarredFilterBtn();
      this.syncToolkitsFilterBtn();
      this.syncTabs();
      this.renderGrid();
    });

    this.toolkitsFilterBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.toolkitsOnly = !this.toolkitsOnly;
      if (this.toolkitsOnly) {
        this.starredOnly = false;
      }
      this.syncStarredFilterBtn();
      this.syncToolkitsFilterBtn();
      this.syncTabs();
      this.renderGrid();
    });

    this.toolkitsEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const retryBtn = target.closest<HTMLButtonElement>('[data-action="retry-backends"]');
      if (retryBtn) {
        e.stopPropagation();
        uisfx.play('select');
        void this.probeBackendsStatus(true);
        return;
      }
      const backendBtn = target.closest<HTMLButtonElement>('[data-action="open-backend-settings"]');
      if (backendBtn) {
        e.stopPropagation();
        this.openBackendSettings(backendBtn.dataset.toolkitId);
      }
    });

    this.toolkitsGridEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const backendBtn = target.closest<HTMLButtonElement>('[data-action="open-backend-settings"]');
      if (backendBtn) {
        e.stopPropagation();
        this.openBackendSettings(backendBtn.dataset.toolkitId);
        return;
      }
      const starBtn = target.closest<HTMLButtonElement>('[data-action="toggle-star"]');
      if (starBtn) {
        e.stopPropagation();
        const favId = starBtn.dataset.favoriteId;
        if (!favId) return;
        const wasFocused = document.activeElement === starBtn;
        toggleLabFavorite(favId);
        uisfx.play('select');
        if (wasFocused) {
          const nextBtn = Array.from(
            this.toolkitsGridEl.querySelectorAll<HTMLButtonElement>('[data-action="toggle-star"]'),
          ).find((b) => b.dataset.favoriteId === favId);
          (nextBtn ?? this.starredFilterBtn).focus();
        }
        return;
      }
      const floatBtn = target.closest<HTMLButtonElement>('[data-action="float-toolkit"]');
      if (floatBtn) {
        e.stopPropagation();
        const tkId = floatBtn.dataset.toolkitId;
        if (!tkId) return;
        uisfx.play('popover-open');
        this.close({ silent: true, restoreFocus: false });
        if (this.actions.onFloatToolkit) {
          this.actions.onFloatToolkit(tkId);
        } else {
          openFloatingToolkitWindow(tkId, undefined, {
            onOpenBackendSettings: this.actions.onOpenBackendSettings,
          });
        }
        return;
      }
      const popoutBtn = target.closest<HTMLButtonElement>('[data-action="popout-toolkit"]');
      if (popoutBtn) {
        e.stopPropagation();
        const tkId = popoutBtn.dataset.toolkitId;
        if (!tkId) return;
        uisfx.play('popover-open');
        if (this.actions.onPopOutToolkit) {
          this.actions.onPopOutToolkit(tkId);
        } else {
          workspaceRouter.popOutToolkit(tkId);
        }
        return;
      }
      const openBtn = target.closest<HTMLElement>('[data-action="open-toolkit"]');
      if (openBtn) {
        const tkId = openBtn.dataset.toolkitId;
        if (!tkId) return;
        uisfx.play('popover-open');
        this.close({ silent: true, restoreFocus: false });
        if (this.actions.onOpenToolkit) {
          this.actions.onOpenToolkit(tkId);
        } else {
          workspaceRouter.popOutToolkit(tkId);
        }
      }
    });

    this.searchInput.addEventListener('input', () => {
      this.searchQuery = this.searchInput.value;
      this.renderGrid();
    });

    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'ArrowDown') {
        const firstTarget =
          (!this.toolkitsEl.hidden
            ? this.toolkitsGridEl.querySelector<HTMLButtonElement>('[data-action="open-toolkit"]')
            : null) ??
          (!this.toolkitsOnly
            ? this.gridEl.querySelector<HTMLButtonElement>('.labs-hub-card')
            : null);
        if (firstTarget) {
          e.preventDefault();
          if (e.key === 'Enter') {
            firstTarget.click();
          } else {
            firstTarget.focus();
          }
        }
      }
    });

    const tabButtons = Array.from(this.tabsWrap.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    bindRovingTablist(this.tabsWrap, '[role="tab"]');

    for (const btn of tabButtons) {
      btn.addEventListener('click', () => {
        const cat = (btn.dataset.category ?? 'all') as LabsHubCategoryId;
        if (cat === this.activeCategory && !this.toolkitsOnly && !this.starredOnly) return;
        uisfx.play('select');
        this.activeCategory = cat;
        this.toolkitsOnly = false;
        this.starredOnly = false;
        this.syncStarredFilterBtn();
        this.syncToolkitsFilterBtn();
        this.syncTabs();
        this.renderGrid();
      });
    }

    this.gridEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const backendBtn = target.closest<HTMLButtonElement>('[data-action="open-backend-settings"]');
      if (backendBtn) {
        e.stopPropagation();
        this.openBackendSettings(backendBtn.dataset.toolkitId);
        return;
      }
      const floatBtn = target.closest<HTMLButtonElement>('[data-action="float-toolkit"]');
      if (floatBtn) {
        e.stopPropagation();
        const tkId = floatBtn.dataset.toolkitId;
        if (!tkId) return;
        uisfx.play('popover-open');
        this.close({ silent: true, restoreFocus: false });
        if (this.actions.onFloatToolkit) {
          this.actions.onFloatToolkit(tkId);
        } else {
          openFloatingToolkitWindow(tkId, undefined, {
            onOpenBackendSettings: this.actions.onOpenBackendSettings,
          });
        }
        return;
      }
      const starBtn = target.closest<HTMLButtonElement>('[data-action="toggle-star"]');
      if (starBtn) {
        e.stopPropagation();
        const favId = starBtn.dataset.favoriteId;
        if (!favId) return;
        const wasFocused = document.activeElement === starBtn;
        toggleLabFavorite(favId);
        uisfx.play('select');
        if (wasFocused) {
          const nextBtn = Array.from(
            this.gridEl.querySelectorAll<HTMLButtonElement>('[data-action="toggle-star"]'),
          ).find((b) => b.dataset.favoriteId === favId);
          (nextBtn ?? this.starredFilterBtn).focus();
        }
        return;
      }
      const card = target.closest<HTMLButtonElement>('.labs-hub-card');
      if (!card) return;
      const actionKey = card.dataset.actionKey as LabHubActionKey | undefined;
      if (!actionKey) return;
      const handler = this.actions[actionKey];
      uisfx.play('popover-open');
      this.close({ silent: true, restoreFocus: false });
      handler?.();
    });

    this.missionsEl.addEventListener('click', (e) => {
      const card = (e.target as HTMLElement).closest<HTMLButtonElement>('.labs-hub-mission-card');
      if (!card) return;
      const actionKey = card.dataset.actionKey as LabHubActionKey | undefined;
      const fallbackKey = card.dataset.fallbackActionKey as LabHubActionKey | undefined;
      const handler = (actionKey ? this.actions[actionKey] : undefined) ??
        (fallbackKey ? this.actions[fallbackKey] : undefined);
      uisfx.play('popover-open');
      this.close({ silent: true, restoreFocus: false });
      handler?.();
    });

    this.showExplanationsBtn.addEventListener('click', () => {
      uisfx.play('select');
      const uiMode = store.get().uiMode;
      toggleShowExplanationsPreference(uiMode, store.get().experienceMode);
      this.syncPhysicalIntuition(uiMode);
    });

    this.intuitionToggleBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.intuitionCollapsed = !this.intuitionCollapsed;
      writeExplainerCollapsed('labs-hub', this.intuitionCollapsed);
      this.syncPhysicalIntuition(store.get().uiMode);
    });

    this.intuitionPillsEl.addEventListener('click', (e) => {
      const pill = (e.target as HTMLElement).closest<HTMLButtonElement>('.physical-intuition-pill');
      if (!pill) return;
      const nextId = pill.dataset.intuitionId;
      if (!nextId || nextId === this.activeIntuitionId) return;
      uisfx.play('select');
      this.activeIntuitionId = nextId;
      this.syncPhysicalIntuition(store.get().uiMode);
    });

    this.renderGrid();
    this.syncPhysicalIntuition(store.get().uiMode);
  }

  private syncPhysicalIntuition(uiMode: 'explorer' | 'research'): void {
    const showOverride = readShowExplanationsOverride();
    const visible = shouldDisplayPhysicalIntuition(uiMode, showOverride, store.get().experienceMode);
    this.intuitionStripEl.hidden = !visible;
    this.intuitionStripEl.classList.toggle('collapsed', this.intuitionCollapsed);
    this.intuitionBodyEl.hidden = this.intuitionCollapsed;
    this.intuitionToggleBtn.setAttribute('aria-expanded', String(!this.intuitionCollapsed));

    this.showExplanationsBtn.setAttribute('aria-pressed', String(visible));
    this.showExplanationsBtn.classList.toggle('active', visible);
    this.showExplanationsBtn.textContent = visible ? 'Hide Explanations' : 'Show Explanations';

    const card = getScienceExplainer(this.activeIntuitionId) ?? SCIENCE_EXPLAINER_CARDS[0];
    this.intuitionObservableEl.textContent = card.observable;
    this.intuitionRegimeEl.textContent = card.regime;
    this.intuitionTextEl.textContent = card.intuition;

    const pills = this.intuitionPillsEl.querySelectorAll<HTMLButtonElement>('.physical-intuition-pill');
    for (const pill of pills) {
      const active = pill.dataset.intuitionId === card.id;
      pill.classList.toggle('active', active);
      pill.setAttribute('aria-pressed', String(active));
    }
  }

  private syncTabs(): void {
    if (this.destroyed) return;
    const tabButtons = Array.from(this.tabsWrap.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    syncRovingTablistState(
      tabButtons,
      (btn) => !this.starredOnly && !this.toolkitsOnly && btn.dataset.category === this.activeCategory,
    );
    const activeTab =
      !this.starredOnly && !this.toolkitsOnly
        ? tabButtons.find((btn) => btn.dataset.category === this.activeCategory) ?? null
        : null;
    syncSwipePillIndicator(this.tabsWrap, activeTab);
    if (this.toolkitsOnly || this.starredOnly) {
      this.bodyEl.removeAttribute('aria-labelledby');
    } else {
      this.bodyEl.setAttribute('aria-labelledby', labsHubTabId(this.activeCategory));
    }
  }

  private syncStarredFilterBtn(): void {
    const favorites = getLabFavorites();
    const starredKeys = new Set<string>();
    for (const e of LABS_HUB_CATALOG) {
      const k = favoriteKeyForLab(e.id);
      if (favorites.has(k)) starredKeys.add(k);
    }
    for (const t of getToolkitRegistry()) {
      const k = favoriteKeyForToolkit(t.id);
      if (favorites.has(k)) starredKeys.add(k);
    }
    this.starredCountEl.textContent = String(starredKeys.size);
    this.starredFilterBtn.setAttribute('aria-pressed', String(this.starredOnly));
  }

  private syncToolkitsFilterBtn(): void {
    const total = getToolkitRegistry().length;
    this.toolkitsFilterBtn.setAttribute('aria-pressed', String(this.toolkitsOnly));
    this.toolkitsFilterBtn.classList.toggle('active', this.toolkitsOnly);
    this.toolkitsFilterBtn.textContent = `Toolkits (${total})`;
  }

  private getToolkitCategoryMap(): Map<string, LabHubScienceCategory> {
    if (!this.toolkitCategoryMap) {
      const map = new Map<string, LabHubScienceCategory>();
      for (const entry of LABS_HUB_CATALOG) {
        const tk = getToolkitById(entry.id);
        if (tk && !map.has(tk.id)) {
          map.set(tk.id, entry.category);
        }
      }
      this.toolkitCategoryMap = map;
    }
    return this.toolkitCategoryMap;
  }

  private renderToolkitsSection(): { count: number; favoriteKeys: string[] } {
    const favorites = getLabFavorites();
    const allToolkits = getToolkitRegistry();
    const catMap = this.getToolkitCategoryMap();
    const searchMatched = filterToolkitSpecs(this.searchQuery, 'all', allToolkits);
    const categoryMatched =
      !this.toolkitsOnly && !this.starredOnly && this.activeCategory !== 'all'
        ? searchMatched.filter((spec) => catMap.get(spec.id) === this.activeCategory)
        : searchMatched;
    const visibleToolkits = this.starredOnly
      ? categoryMatched.filter((spec) => favorites.has(favoriteKeyForToolkit(spec.id)))
      : sortWithFavoritesFirst(categoryMatched, (spec) => favoriteKeyForToolkit(spec.id), favorites);
    const showSection = this.toolkitsOnly || visibleToolkits.length > 0;
    this.toolkitsEl.hidden = !showSection;
    if (!showSection) {
      this.toolkitsGridEl.innerHTML = '';
      return { count: 0, favoriteKeys: [] };
    }

    const backendsPayload = getCachedBackendsStatus();
    const localModes = settingsStore.get().backendModeByToolkit;

    this.toolkitsGridEl.innerHTML = visibleToolkits
      .map((spec) => {
        const favKey = favoriteKeyForToolkit(spec.id);
        const starred = favorites.has(favKey);
        const prov = resolveToolkitBackendProvenance(spec.id, backendsPayload, localModes);
        const provClass = prov.kind === 'native' ? 'is-native' : 'is-preview';
        return `
          <div class="labs-hub-toolkit-card${starred ? ' is-starred' : ''}" data-toolkit-id="${escapeHtml(spec.id)}">
            <div class="labs-hub-toolkit-top">
              <button
                type="button"
                class="labs-hub-toolkit-open"
                data-action="open-toolkit"
                data-toolkit-id="${escapeHtml(spec.id)}"
              >
                <span class="labs-hub-toolkit-icon" aria-hidden="true">${getToolkitGlassIcon(spec.id, 42)}</span>
                <span class="labs-hub-toolkit-heading">
                  <span class="labs-hub-toolkit-name">${escapeHtml(spec.name)}</span>
                  <span class="labs-hub-toolkit-domain">${escapeHtml(spec.domainLabel)}</span>
                </span>
              </button>
              <div class="labs-hub-toolkit-actions">
                <button
                  type="button"
                  class="cgs-star-btn"
                  data-action="toggle-star"
                  data-favorite-id="${escapeHtml(favKey)}"
                  aria-pressed="${starred ? 'true' : 'false'}"
                  aria-label="${starred ? `Unstar ${escapeHtml(spec.name)} toolkit` : `Star ${escapeHtml(spec.name)} toolkit`}"
                  data-tooltip="${starred ? 'Remove toolkit from Starred' : 'Pin toolkit to Starred'}"
                >${renderShellGlassIcon(starred ? 'star-filled' : 'star-pin', 14)}</button>
                <button
                  type="button"
                  class="labs-hub-toolkit-float"
                  data-action="float-toolkit"
                  data-toolkit-id="${escapeHtml(spec.id)}"
                  aria-label="Float ${escapeHtml(spec.name)} toolkit in floating workbench window"
                  data-tooltip="Float ${escapeHtml(spec.name)} in draggable, tileable window"
                >
                  ${FLOAT_WINDOW_ICON_SVG}
                  <span>Float Window</span>
                </button>
                ${
                  spec.supportsPopout
                    ? `<button
                        type="button"
                        class="labs-hub-toolkit-popout"
                        data-action="popout-toolkit"
                        data-toolkit-id="${escapeHtml(spec.id)}"
                        aria-label="Pop out ${escapeHtml(spec.name)} toolkit in new window"
                        data-tooltip="Open ${escapeHtml(spec.name)} in dedicated full-window companion tab"
                      >
                        ${renderShellGlassIcon('action-popout', 14)}
                        <span>Pop Out</span>
                      </button>`
                    : ''
                }
              </div>
            </div>
            <p class="labs-hub-toolkit-summary">${escapeHtml(spec.summary)}</p>
            <div class="labs-hub-toolkit-badges">
              <button
                type="button"
                class="labs-hub-provenance-pill ${provClass}"
                data-action="open-backend-settings"
                data-toolkit-id="${escapeHtml(spec.id)}"
                data-provenance="${prov.kind}"
                aria-label="${escapeHtml(spec.name)} backend provenance: ${escapeHtml(prov.label)}. Open Settings Scientific Backends"
                data-tooltip="${escapeHtml(prov.tooltip)}"
              ><span class="labs-hub-provenance-indicator" aria-hidden="true"></span><span>${escapeHtml(prov.label)}</span></button>
              <span class="labs-hub-toolkit-badge is-rust">${escapeHtml(spec.nativeEngineLabel)}</span>
              <span class="labs-hub-toolkit-badge is-bridge">${escapeHtml(spec.externalCodeName)}</span>
            </div>
          </div>
        `;
      })
      .join('');
    return {
      count: visibleToolkits.length,
      favoriteKeys: visibleToolkits.map((spec) => favoriteKeyForToolkit(spec.id)),
    };
  }

  private renderGrid(): void {
    const favorites = getLabFavorites();
    const { count: visibleToolkitCount, favoriteKeys: visibleToolkitKeys } = this.renderToolkitsSection();
    this.syncStarredFilterBtn();
    this.syncToolkitsFilterBtn();

    if (this.toolkitsOnly) {
      const totalToolkits = getToolkitRegistry().length;
      this.missionsEl.hidden = true;
      this.gridEl.hidden = true;
      this.gridEl.innerHTML = '';
      this.countEl.textContent =
        visibleToolkitCount === totalToolkits ? '' : `${visibleToolkitCount} of ${totalToolkits} toolkits`;
      if (visibleToolkitCount === 0) {
        const msgEl = this.emptyEl.querySelector<HTMLElement>('.labs-hub-empty-msg');
        if (msgEl) {
          msgEl.textContent = 'No toolkits match your filter.';
        }
        this.emptyEl.hidden = false;
      } else {
        this.emptyEl.hidden = true;
      }
      return;
    }

    this.gridEl.hidden = false;
    const baseVisible = filterLabsHubEntries(
      LABS_HUB_CATALOG,
      this.starredOnly ? 'all' : this.activeCategory,
      this.searchQuery,
    );
    const visible = this.starredOnly
      ? baseVisible.filter((entry) => favorites.has(favoriteKeyForLab(entry.id)))
      : sortWithFavoritesFirst(baseVisible, (entry) => favoriteKeyForLab(entry.id), favorites);
    const hasSearch = this.searchQuery.trim().length > 0;
    this.missionsEl.hidden = this.starredOnly || this.activeCategory !== 'all' || hasSearch;
    if (this.starredOnly) {
      const visibleKeys = new Set<string>(visible.map((entry) => favoriteKeyForLab(entry.id)));
      for (const key of visibleToolkitKeys) {
        visibleKeys.add(key);
      }
      this.countEl.textContent = `${visibleKeys.size} starred`;
    } else if (visible.length === 0 && visibleToolkitCount > 0) {
      this.countEl.textContent = `${visibleToolkitCount} ${visibleToolkitCount === 1 ? 'toolkit' : 'toolkits'}`;
    } else if (hasSearch && visibleToolkitCount > 0) {
      this.countEl.textContent = `${visible.length} of ${LABS_HUB_CATALOG.length} tools, ${visibleToolkitCount} ${visibleToolkitCount === 1 ? 'toolkit' : 'toolkits'}`;
    } else {
      this.countEl.textContent =
        visible.length === LABS_HUB_CATALOG.length ? '' : `${visible.length} of ${LABS_HUB_CATALOG.length} tools`;
    }

    if (visible.length === 0 && visibleToolkitCount === 0) {
      this.gridEl.innerHTML = '';
      const msgEl = this.emptyEl.querySelector<HTMLElement>('.labs-hub-empty-msg');
      if (msgEl) {
        msgEl.textContent =
          this.starredOnly && !hasSearch
            ? 'No starred labs or toolkits yet. Click the star on any card to pin it here.'
            : 'No labs match your filter.';
      }
      this.emptyEl.hidden = false;
      return;
    }

    this.emptyEl.hidden = true;
    const backendsPayload = getCachedBackendsStatus();
    const localModes = settingsStore.get().backendModeByToolkit;
    this.gridEl.innerHTML = visible
      .map((entry) => {
        const isGlassToolkit = hasToolkitGlassIcon(entry.id);
        const labGlassIcon = isGlassToolkit ? null : getLabGlassIcon(entry.id, 40, 'hub');
        const iconMarkup = isGlassToolkit
          ? getToolkitGlassIcon(entry.id, 40)
          : (labGlassIcon ?? iconSvg(entry.icon, 20));
        const iconClass = isGlassToolkit
          ? 'labs-hub-card-icon is-glass-toolkit'
          : `labs-hub-card-icon${labGlassIcon ? ' is-glass' : ''}`;
        const favKey = favoriteKeyForLab(entry.id);
        const starred = favorites.has(favKey);
        const catLabel = LABS_HUB_SHORT_CATEGORY_LABELS[entry.category] ?? entry.category;
        const linkedToolkit = getToolkitById(entry.id);
        const toolkitBarHtml = linkedToolkit
          ? (() => {
              const prov = resolveToolkitBackendProvenance(
                linkedToolkit.id,
                backendsPayload,
                localModes,
              );
              const provClass = prov.kind === 'native' ? 'is-native' : 'is-preview';
              return `
                <div class="labs-hub-card-toolkit-bar">
                  <button
                    type="button"
                    class="labs-hub-provenance-pill ${provClass}"
                    data-action="open-backend-settings"
                    data-toolkit-id="${escapeHtml(linkedToolkit.id)}"
                    data-provenance="${prov.kind}"
                    aria-label="${escapeHtml(linkedToolkit.name)} backend provenance: ${escapeHtml(prov.label)}. Open Settings Scientific Backends"
                    data-tooltip="${escapeHtml(prov.tooltip)}"
                  ><span class="labs-hub-provenance-indicator" aria-hidden="true"></span><span>${escapeHtml(prov.label)}</span></button>
                  <button
                    type="button"
                    class="labs-hub-toolkit-float is-compact"
                    data-action="float-toolkit"
                    data-toolkit-id="${escapeHtml(linkedToolkit.id)}"
                    aria-label="Float ${escapeHtml(linkedToolkit.name)} in floating workbench window"
                    data-tooltip="Float ${escapeHtml(linkedToolkit.name)} in draggable, tileable window"
                  >${FLOAT_WINDOW_ICON_SVG}<span>Float</span></button>
                </div>
              `;
            })()
          : '';
        return `
          <div class="labs-hub-card-shell${starred ? ' is-starred' : ''}${linkedToolkit ? ' has-toolkit-bar' : ''}" data-lab-id="${escapeHtml(entry.id)}">
            <button
              type="button"
              class="labs-hub-card"
              data-lab-id="${escapeHtml(entry.id)}"
              data-action-key="${escapeHtml(entry.actionKey)}"
            >
              <span class="${iconClass}" aria-hidden="true">${iconMarkup}</span>
              <span class="labs-hub-card-text">
                <span class="labs-hub-card-title">${escapeHtml(entry.title)}</span>
                <span class="labs-hub-card-desc">${escapeHtml(entry.description)}</span>
                <span class="labs-hub-card-meta-row">
                  <span class="cgs-cat-pill" data-cat-tone="${escapeHtml(entry.category)}">${escapeHtml(catLabel)}</span>
                </span>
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
            ${toolkitBarHtml}
          </div>
        `;
      })
      .join('');
  }

  private handleKeydown(e: KeyboardEvent): void {
    if (!this.openState) return;
    if (e.key === 'Escape' && !e.defaultPrevented) {
      consumeEscapeEvent(e);
      this.close();
    }
  }

  private focusTrap: ModalFocusTrap | null = null;
  private destroyed = false;

  private async probeBackendsStatus(force: boolean): Promise<void> {
    const payload = await fetchBackendsStatus({ force });
    if (this.destroyed || !this.backendBannerEl) return;
    const reachable = isBackendsStatusReachable();
    this.backendBannerEl.hidden = reachable !== false;
    if (payload && this.openState) {
      this.renderGrid();
    }
  }

  open(): void {
    if (this.destroyed) return;
    if (this.openState) {
      this.searchInput.focus();
      return;
    }
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.activeCategory = 'all';
    this.toolkitsOnly = false;
    this.starredOnly = false;
    this.searchQuery = '';
    this.searchInput.value = '';
    this.syncStarredFilterBtn();
    this.syncTabs();
    this.renderGrid();
    this.syncPhysicalIntuition(store.get().uiMode);
    void this.probeBackendsStatus(false);

    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate({ focusFirst: false });
    document.addEventListener('keydown', this.keydownHandler, true);
    uisfx.play('popover-open');
    if (this.openRafId !== null) {
      cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    this.openRafId = requestAnimationFrame(() => {
      this.openRafId = null;
      if (this.destroyed || !this.openState) return;
      this.syncTabs();
      this.searchInput.focus();
    });
  }

  close(opts?: { silent?: boolean; restoreFocus?: boolean }): void {
    if (this.openRafId !== null) {
      cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    disconnectSwipePillIndicator(this.tabsWrap);
    if (!this.openState) return;
    const shouldRestoreFocus = opts?.restoreFocus !== false && !opts?.silent;
    const fallback = shouldRestoreFocus
      ? document.querySelector<HTMLElement>('.menu-trigger[data-cmd="open-labs-hub"]')
      : null;
    const target = shouldRestoreFocus
      ? resolveLabsHubRestoreFocusTarget(
          this.previouslyFocused,
          fallback,
          (el) => this.el.contains(el),
          (el) => {
            const style = window.getComputedStyle(el);
            return style.display !== 'none' && style.visibility !== 'hidden';
          },
        )
      : null;
    this.focusTrap?.deactivate({ restoreFocus: shouldRestoreFocus && !target });
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', this.keydownHandler, true);
    if (!opts?.silent) {
      uisfx.play('popover-close');
    }
    target?.focus();
    this.previouslyFocused = null;
  }

  isOpen(): boolean {
    return this.openState;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.openRafId !== null) {
      cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    this.focusTrap?.destroy();
    this.close({ silent: true, restoreFocus: false });
    disconnectSwipePillIndicator(this.tabsWrap);
    this._unsubStore?.();
    this._unsubStore = null;
    this._unsubExplainer?.();
    this._unsubExplainer = null;
    this._unsubFavorites?.();
    this._unsubFavorites = null;
    this._unsubBackends?.();
    this._unsubBackends = null;
    this._unsubSettings?.();
    this._unsubSettings = null;
    this.el.remove();
  }
}
