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
import { filterToolkitSpecs, getToolkitRegistry } from '../lib/toolkitRegistry';
import { store } from '../state/store';
import { workspaceRouter } from '../state/workspaceRouter';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';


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
  resolveFocusTrapTarget,
  type LabHubActionKey,
  type LabsHubActions,
  type LabsHubCategoryId,
  type LabsHubModalOptions,
} from '../data/labsHubCatalog';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');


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

export class LabsHubModal {
  private _unsubStore: (() => void) | null = null;
  readonly el: HTMLElement;
  private windowEl!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private tabsWrap!: HTMLElement;
  private bodyEl!: HTMLElement;
  private gridEl!: HTMLElement;
  private countBadgeEl!: HTMLElement;
  private emptyEl!: HTMLElement;
  private missionsEl!: HTMLElement;
  private toolkitsEl!: HTMLElement;
  private toolkitsGridEl!: HTMLElement;
  private toolkitsFilterBtn!: HTMLButtonElement;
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
    this.keydownHandler = (e: KeyboardEvent) => this.handleKeydown(e);
    this.intuitionCollapsed = readExplainerCollapsed('labs-hub');
    this.renderShell();
    this._unsubStore = store.subscribe((state, changed) => {
      if (changed.has('uiMode')) {
        this.syncPhysicalIntuition(state.uiMode);
      }
    });
    subscribeShowExplanations(() => {
      this.syncPhysicalIntuition(store.get().uiMode);
    });
  }

  getActions(): LabsHubActions {
    return this.actions;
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
            <span class="labs-hub-mission-icon" aria-hidden="true">${iconSvg(mission.icon, 15)}</span>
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
            <span class="labs-hub-count" data-slot="count" aria-live="polite" aria-atomic="true">${LABS_HUB_CATALOG.length} tools</span>
          </div>
          <div class="labs-hub-controls">
            <div class="labs-hub-search-wrap">
              ${iconSvg('search', 14, 'labs-hub-search-icon')}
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
              class="labs-hub-explainer-toggle labs-hub-toolkits-toggle"
              data-action="toggle-toolkits-filter"
              aria-pressed="false"
              title="Filter to Dual-Engine Pop-Out Astronomy Toolkits"
            >Toolkits (${getToolkitRegistry().length})</button>
            <button
              type="button"
              class="labs-hub-explainer-toggle"
              data-action="toggle-explanations"
              aria-pressed="false"
              title="Toggle Physical Intuition explanations"
            >Show Explanations</button>
            <button
              type="button"
              class="labs-hub-close-btn"
              data-action="close"
              aria-label="Close Labs Hub"
            >
              <span>Close</span>
              <kbd class="kbd">Esc</kbd>
            </button>
          </div>
        </div>

        <div class="labs-hub-tabs" role="tablist" aria-label="Lab categories" data-slot="tabs">
          ${tabsHtml}
        </div>

        <div
          id="${LABS_HUB_PANEL_ID}"
          class="labs-hub-body"
          role="tabpanel"
          aria-labelledby="${labsHubTabId(this.activeCategory)}"
          data-slot="body"
        >
          <div class="beginner-callout labs-beginner-callout" data-beginner-callout="labs-intuition" role="note" aria-label="Beginner scientific intuition">
            <span class="beginner-callout-badge">Guide</span>
            <span class="beginner-callout-text">Start with Spectrum Explainer or Voigt Line Lab to build intuition for how halo gas temperature, density, and velocity shape absorption lines.</span>
          </div>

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
            <div class="labs-hub-missions-head">
              <h3 class="labs-hub-missions-title">Dual-Engine Toolkits</h3>
              <span class="labs-hub-missions-sub">Instant Rust engine paired with external code bridge</span>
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

    this.windowEl = this.el.querySelector<HTMLElement>('.labs-hub-window')!;
    this.searchInput = this.el.querySelector<HTMLInputElement>('[data-slot="search"]')!;
    this.tabsWrap = this.el.querySelector<HTMLElement>('[data-slot="tabs"]')!;
    this.bodyEl = this.el.querySelector<HTMLElement>('[data-slot="body"]')!;
    this.gridEl = this.el.querySelector<HTMLElement>('[data-slot="grid"]')!;
    this.countBadgeEl = this.el.querySelector<HTMLElement>('[data-slot="count"]')!;
    this.emptyEl = this.el.querySelector<HTMLElement>('[data-slot="empty"]')!;
    this.missionsEl = this.el.querySelector<HTMLElement>('[data-slot="starter-missions"]')!;
    this.toolkitsEl = this.el.querySelector<HTMLElement>('[data-slot="dual-engine-toolkits"]')!;
    this.toolkitsGridEl = this.el.querySelector<HTMLElement>('[data-slot="toolkits-grid"]')!;
    this.toolkitsFilterBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-toolkits-filter"]')!;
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
      this.searchQuery = '';
      this.searchInput.value = '';
      this.syncTabs();
      this.renderGrid();
      this.searchInput.focus();
    });

    this.toolkitsFilterBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.toolkitsOnly = !this.toolkitsOnly;
      this.syncToolkitsFilterBtn();
      this.syncTabs();
      this.renderGrid();
    });

    this.toolkitsGridEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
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
        this.close({ silent: true, restoreFocus: true });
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
          (!this.toolkitsOnly
            ? this.gridEl.querySelector<HTMLButtonElement>('.labs-hub-card')
            : null) ??
          this.toolkitsGridEl.querySelector<HTMLButtonElement>('[data-action="open-toolkit"]');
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
        if (cat === this.activeCategory && !this.toolkitsOnly) return;
        uisfx.play('select');
        this.activeCategory = cat;
        this.toolkitsOnly = false;
        this.syncToolkitsFilterBtn();
        this.syncTabs();
        this.renderGrid();
      });
    }

    this.gridEl.addEventListener('click', (e) => {
      const card = (e.target as HTMLElement).closest<HTMLButtonElement>('.labs-hub-card');
      if (!card) return;
      const actionKey = card.dataset.actionKey as LabHubActionKey | undefined;
      if (!actionKey) return;
      const handler = this.actions[actionKey];
      uisfx.play('popover-open');
      this.close({ silent: true, restoreFocus: true });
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
      this.close({ silent: true, restoreFocus: true });
      handler?.();
    });

    this.showExplanationsBtn.addEventListener('click', () => {
      uisfx.play('select');
      const uiMode = store.get().uiMode;
      toggleShowExplanationsPreference(uiMode);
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
    const visible = shouldDisplayPhysicalIntuition(uiMode, showOverride);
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
    const tabButtons = Array.from(this.tabsWrap.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    syncRovingTablistState(
      tabButtons,
      (btn) => !this.toolkitsOnly && btn.dataset.category === this.activeCategory,
    );
    if (this.toolkitsOnly) {
      this.bodyEl.removeAttribute('aria-labelledby');
    } else {
      this.bodyEl.setAttribute('aria-labelledby', labsHubTabId(this.activeCategory));
    }
  }

  private syncToolkitsFilterBtn(): void {
    const total = getToolkitRegistry().length;
    this.toolkitsFilterBtn.setAttribute('aria-pressed', String(this.toolkitsOnly));
    this.toolkitsFilterBtn.classList.toggle('active', this.toolkitsOnly);
    this.toolkitsFilterBtn.textContent = `Toolkits (${total})`;
  }

  private renderToolkitsSection(): number {
    const allToolkits = getToolkitRegistry();
    const visibleToolkits = filterToolkitSpecs(this.searchQuery, 'all', allToolkits);
    const showSection =
      this.toolkitsOnly ||
      (this.activeCategory === 'all' && visibleToolkits.length > 0);
    this.toolkitsEl.hidden = !showSection;
    if (!showSection) {
      this.toolkitsGridEl.innerHTML = '';
      return 0;
    }

    this.toolkitsGridEl.innerHTML = visibleToolkits
      .map(
        (spec) => `
          <div class="labs-hub-toolkit-card" data-toolkit-id="${escapeHtml(spec.id)}">
            <div class="labs-hub-toolkit-top">
              <button
                type="button"
                class="labs-hub-toolkit-open"
                data-action="open-toolkit"
                data-toolkit-id="${escapeHtml(spec.id)}"
              >
                <span class="labs-hub-toolkit-name">${escapeHtml(spec.name)}</span>
                <span class="labs-hub-toolkit-domain">${escapeHtml(spec.domainLabel)}</span>
              </button>
              ${
                spec.supportsPopout
                  ? `<button
                      type="button"
                      class="labs-hub-toolkit-popout"
                      data-action="popout-toolkit"
                      data-toolkit-id="${escapeHtml(spec.id)}"
                      aria-label="Pop out ${escapeHtml(spec.name)} toolkit in new window"
                      title="Open ${escapeHtml(spec.name)} in dedicated full-window companion tab"
                    >
                      ${iconSvg('fullscreen', 13)}
                      <span>Pop Out</span>
                    </button>`
                  : ''
              }
            </div>
            <p class="labs-hub-toolkit-summary">${escapeHtml(spec.summary)}</p>
            <div class="labs-hub-toolkit-badges">
              <span class="labs-hub-toolkit-badge is-rust">${escapeHtml(spec.nativeEngineLabel)}</span>
              <span class="labs-hub-toolkit-badge is-bridge">${escapeHtml(spec.externalCodeName)}</span>
            </div>
          </div>
        `,
      )
      .join('');
    return visibleToolkits.length;
  }

  private renderGrid(): void {
    const visibleToolkitCount = this.renderToolkitsSection();
    this.syncToolkitsFilterBtn();

    if (this.toolkitsOnly) {
      const totalToolkits = getToolkitRegistry().length;
      this.missionsEl.hidden = true;
      this.gridEl.hidden = true;
      this.gridEl.innerHTML = '';
      this.countBadgeEl.textContent =
        visibleToolkitCount === totalToolkits
          ? `${totalToolkits} toolkits`
          : `${visibleToolkitCount} of ${totalToolkits} toolkits`;
      this.emptyEl.hidden = visibleToolkitCount > 0;
      return;
    }

    this.gridEl.hidden = false;
    const visible = filterLabsHubEntries(LABS_HUB_CATALOG, this.activeCategory, this.searchQuery);
    const hasSearch = this.searchQuery.trim().length > 0;
    this.missionsEl.hidden = this.activeCategory !== 'all' || hasSearch;
    if (visible.length === 0 && visibleToolkitCount > 0) {
      this.countBadgeEl.textContent = `${visibleToolkitCount} ${visibleToolkitCount === 1 ? 'toolkit' : 'toolkits'}`;
    } else if (hasSearch && visibleToolkitCount > 0) {
      this.countBadgeEl.textContent = `${visible.length} of ${LABS_HUB_CATALOG.length} tools, ${visibleToolkitCount} ${visibleToolkitCount === 1 ? 'toolkit' : 'toolkits'}`;
    } else {
      this.countBadgeEl.textContent =
        visible.length === LABS_HUB_CATALOG.length
          ? `${LABS_HUB_CATALOG.length} tools`
          : `${visible.length} of ${LABS_HUB_CATALOG.length} tools`;
    }

    if (visible.length === 0 && visibleToolkitCount === 0) {
      this.gridEl.innerHTML = '';
      this.emptyEl.hidden = false;
      return;
    }

    this.emptyEl.hidden = true;
    this.gridEl.innerHTML = visible
      .map(
        (entry) => `
          <button
            type="button"
            class="labs-hub-card"
            data-lab-id="${escapeHtml(entry.id)}"
            data-action-key="${escapeHtml(entry.actionKey)}"
          >
            <span class="labs-hub-card-icon" aria-hidden="true">${iconSvg(entry.icon, 16)}</span>
            <span class="labs-hub-card-text">
              <span class="labs-hub-card-title">${escapeHtml(entry.title)}</span>
              <span class="labs-hub-card-desc">${escapeHtml(entry.description)}</span>
            </span>
          </button>
        `,
      )
      .join('');
  }

  private handleKeydown(e: KeyboardEvent): void {
    if (!this.openState) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return;
    }

    if (e.key === 'Tab') {
      const focusables = this.getFocusableElements();
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const target = resolveFocusTrapTarget(
        focusables,
        active,
        active !== null && this.windowEl.contains(active),
        e.shiftKey,
      );
      if (target === 'container') {
        e.preventDefault();
        this.windowEl.focus({ preventScroll: true });
      } else if (target !== null) {
        e.preventDefault();
        target.focus();
      }
    }
  }

  private getFocusableElements(): HTMLElement[] {
    return Array.from(this.windowEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (el) => {
        if (!el.isConnected || el.hidden || el.closest('[hidden]')) return false;
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && el.tabIndex >= 0;
      },
    );
  }

  open(): void {
    if (this.openState) {
      this.searchInput.focus();
      return;
    }
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.activeCategory = 'all';
    this.toolkitsOnly = false;
    this.searchQuery = '';
    this.searchInput.value = '';
    this.syncTabs();
    this.renderGrid();
    this.syncPhysicalIntuition(store.get().uiMode);

    this.openState = true;
    this.el.classList.add('open');
    document.addEventListener('keydown', this.keydownHandler, true);
    uisfx.play('popover-open');
    requestAnimationFrame(() => {
      this.searchInput.focus();
    });
  }

  close(opts?: { silent?: boolean; restoreFocus?: boolean }): void {
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    document.removeEventListener('keydown', this.keydownHandler, true);
    if (!opts?.silent) {
      uisfx.play('popover-close');
    }
    if (opts?.restoreFocus !== false) {
      const fallback = document.querySelector<HTMLElement>('[data-shortcut="labs-hub"]');
      const target = resolveLabsHubRestoreFocusTarget(
        this.previouslyFocused,
        fallback,
        (el) => this.el.contains(el),
        (el) => {
          const style = window.getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden';
        },
      );
      target?.focus();
    }
    this.previouslyFocused = null;
  }

  isOpen(): boolean {
    return this.openState;
  }

  destroy(): void {
    this.close({ silent: true });
    this._unsubStore?.();
    this._unsubStore = null;
    this.el.remove();
  }
}
