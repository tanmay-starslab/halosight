import '../styles/workspace-card-pills-stars.css';
import '../styles/labs-hub-tactile-calm.css';
import '../styles/labs-hub-modal.css';
import '../styles/physical-intuition-strip.css';
import '../styles/labs-hub-list.css';
import { getLabGlassIcon } from '../icons/labGlassIcons';
import {
  fetchBackendsStatus,
  getCachedBackendsStatus,
  isBackendsStatusReachable,
  normalizeBackendToolkitKey,
  resolveToolkitBackendProvenance,
  subscribeBackendsStatus,
  type BackendProvenanceSummary,
} from '../lib/backendProvenance';
import {
  fetchLabsList,
  getCachedLabsList,
  subscribeLabsList,
  type LabEngineStatus,
  type LabListEntry,
  type LabsListPayload,
} from '../lib/labClient';
import {
  ModalFocusTrap,
  isElementFocusable,
  resolveModalOpenerElement,
} from '../lib/modalFocusTrap';
import { bindBackdropClickGuard, consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { renderShellGlassIcon, type ShellGlassIconName } from '../icons/shellGlassIcons';
import { bindRovingTablist, resolveRovingTabIndex, syncRovingTablistState } from '../lib/rovingTablist';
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
  hidden?: boolean | 'until-found';
  disabled?: boolean;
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
    if (el.hidden || el.disabled) return false;
    if (el.closest && el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    if (isInsideClosingModal && isInsideClosingModal(el)) return false;
    if (isVisible && !isVisible(el)) return false;
    return true;
  };
  if (isUsable(previouslyFocused)) return previouslyFocused;
  if (isUsable(fallbackTrigger)) return fallbackTrigger;
  return null;
}

export type LabsHubStatusLabel = 'Real upstream' | 'Installed' | 'Needs setup' | 'Preview' | 'Checking…';

export interface LabsHubStatusContext {
  labEngine?: LabEngineStatus | null;
  labsProbed?: boolean;
  hasUpstreamPackage?: boolean;
}

/**
 * One plain status per lab:
 * - Real upstream: the lab's Run uses the upstream package (not forced to preview)
 * - Installed: upstream package detected, but Run stays on the built-in model until asked or given a file
 * - Needs setup: upstream package or manifest known, not installed
 * - Checking…: probing local environment/manifests (never mislabel unprobed upstream labs as Preview)
 * - Preview: only genuine preview-only labs or explicit preview override in Settings
 */
export function labsHubStatusText(
  prov: BackendProvenanceSummary,
  ctx?: LabsHubStatusContext,
): LabsHubStatusLabel {
  if (prov?.mode === 'preview') return 'Preview';
  if (ctx?.labEngine?.available && ctx.labEngine.run_uses_upstream === false) return 'Installed';
  if (prov?.kind === 'native' || ctx?.labEngine?.available) return 'Real upstream';
  if (prov?.installed) return 'Installed';
  if (ctx?.labEngine && !ctx.labEngine.available) return 'Needs setup';
  const pkgCount = Array.isArray(prov?.packageIds) ? prov.packageIds.length : 0;
  if (prov?.probed && !prov.installed && (pkgCount > 0 || ctx?.hasUpstreamPackage)) {
    return 'Needs setup';
  }
  if (!prov?.probed && (ctx?.hasUpstreamPackage ?? true)) {
    return 'Checking…';
  }
  return 'Preview';
}

function labsHubStatusRank(label: LabsHubStatusLabel): number {
  switch (label) {
    case 'Real upstream':
      return 0;
    case 'Installed':
      return 1;
    case 'Needs setup':
      return 2;
    case 'Checking…':
      return 3;
    case 'Preview':
      return 4;
  }
}

function sortByRankPreservingOrder<T>(items: readonly T[], getRank: (item: T) => number): T[] {
  return items
    .map((item, idx) => ({ item, idx, rank: getRank(item) }))
    .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
    .map((x) => x.item);
}

/** How well a lab's name answers a search: the typed phrase, every typed word, or only its description. */
export function labNameRank(name: string, query: string): number {
  const n = name.toLowerCase();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (n.includes(words.join(' '))) return 0;
  return words.every((w) => n.includes(w)) ? 1 : 2;
}

function buildLabsByIdMap(payload: LabsListPayload | null): Map<string, LabListEntry> {
  const map = new Map<string, LabListEntry>();
  if (!Array.isArray(payload?.labs)) return map;
  for (const lab of payload.labs) {
    if (!lab || typeof lab.id !== 'string') continue;
    const key = normalizeBackendToolkitKey(lab.id);
    if (key) map.set(key, lab);
  }
  return map;
}

function buildStatusContext(
  spec: { id: string; upstreamPackage?: string },
  labsById: ReadonlyMap<string, LabListEntry>,
  labsProbed: boolean,
): LabsHubStatusContext {
  const labEntry = labsById.get(normalizeBackendToolkitKey(spec.id));
  return {
    labEngine: labEntry?.engine ?? null,
    labsProbed,
    hasUpstreamPackage: Boolean(spec.upstreamPackage && spec.upstreamPackage.trim().length > 0),
  };
}

function renderEngineLabel(
  spec: { id: string; name: string; nativeEngineLabel: string; externalCodeName: string; upstreamPackage?: string },
  prov: BackendProvenanceSummary,
  ctx?: LabsHubStatusContext,
): string {
  const label = labsHubStatusText(prov, ctx);
  const dataStatus =
    label === 'Real upstream'
      ? 'real'
      : label === 'Installed'
        ? 'installed'
        : label === 'Needs setup'
          ? 'setup'
          : label === 'Checking…'
            ? 'checking'
            : 'preview';
  const detail =
    label === 'Real upstream'
      ? ctx?.labEngine?.available
        ? `Real upstream ${spec.externalCodeName}${ctx.labEngine.version ? ` (v${ctx.labEngine.version})` : ''} runs this lab.`
        : prov.tooltip
      : label === 'Installed' && ctx?.labEngine?.run_uses_upstream === false
        ? `${spec.externalCodeName} is installed and runs on your data. The plain Run uses the built-in model.`
      : label === 'Needs setup'
        ? ctx?.labEngine && !ctx.labEngine.available
          ? `Real upstream lab (${spec.externalCodeName}) needs setup${ctx.labEngine.env ? ` in ${ctx.labEngine.env}` : ''}. Click to configure in Settings > Scientific Backends.`
          : `${spec.externalCodeName} needs setup (upstream package not installed). Click to install or configure in Settings > Scientific Backends.`
        : label === 'Checking…'
          ? `Checking local Python environment and lab manifests for ${spec.externalCodeName}. Click to configure in Settings > Scientific Backends.`
          : prov.tooltip;
  const tip = `${detail} Engines: ${spec.externalCodeName} (upstream), ${spec.nativeEngineLabel} (preview).`;
  return `<button
    type="button"
    class="labs-hub-status"
    data-action="open-backend-settings"
    data-toolkit-id="${escapeHtml(spec.id)}"
    data-provenance="${escapeHtml(prov?.kind ?? 'preview')}"
    data-status="${dataStatus}"
    aria-label="${escapeHtml(spec.name)} engine: ${escapeHtml(label)}. Open Settings Scientific Backends"
    data-tooltip="${escapeHtml(tip)}"
  >${escapeHtml(label)}</button>`;
}

const FLOAT_WINDOW_ICON_SVG =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="2" stroke="currentColor" stroke-width="1.4"/><path d="M2.5 6.2h11" stroke="currentColor" stroke-width="1.25"/><rect x="8.2" y="8" width="4" height="3.2" rx="0.7" fill="currentColor"/></svg>';

export class LabsHubModal {
  private _unsubStore: (() => void) | null = null;
  private _unsubExplainer: (() => void) | null = null;
  private _unsubFavorites: (() => void) | null = null;
  private _unsubBackends: (() => void) | null = null;
  private _unsubLabsList: (() => void) | null = null;
  private _unsubSettings: (() => void) | null = null;
  private _unsubTablist: (() => void) | null = null;
  private _unsubBackdropGuard: (() => void) | null = null;
  private _boundWindow: (Window & typeof globalThis) | null = null;
  private _boundDocument: Document | null = null;
  private toolkitCategoryMap: Map<string, LabHubScienceCategory> | null = null;
  private openRafId: number | null = null;
  readonly el: HTMLElement;
  private searchInput!: HTMLInputElement;
  private tabsWrap!: HTMLElement;
  private bodyEl!: HTMLElement;
  private gridEl!: HTMLElement;
  /** HTML last written to each grid, without icon numbers. Only `writeGrid` may change their rows. */
  private readonly gridHtml = new Map<HTMLElement, string>();
  private countEl!: HTMLElement;
  private emptyEl!: HTMLElement;
  private backendBannerEl!: HTMLElement;
  private missionsEl!: HTMLElement;
  private toolkitsEl!: HTMLElement;
  private toolkitsGridEl!: HTMLElement;
  private toolkitsFilterBtn!: HTMLButtonElement;
  private starredFilterBtn!: HTMLButtonElement;
  private intuitionStripEl!: HTMLElement;
  private intuitionBodyEl!: HTMLElement;
  private intuitionToggleBtn!: HTMLButtonElement;
  private intuitionObservableEl!: HTMLElement;
  private intuitionRegimeEl!: HTMLElement;
  private intuitionTextEl!: HTMLElement;
  private intuitionPillsEl!: HTMLElement;
  private showExplanationsBtn!: HTMLButtonElement;
  private windowMenuEl!: HTMLElement;
  private activeWindowMenuTrigger: HTMLButtonElement | null = null;
  private activeCategory: LabsHubCategoryId = 'all';
  private toolkitsOnly = false;
  private starredOnly = false;
  private activeIntuitionId: string = SCIENCE_EXPLAINER_CARDS[0]?.id ?? '';
  private intuitionCollapsed = false;
  private searchQuery = '';
  private openState = false;
  private previouslyFocused: HTMLElement | null = null;
  private _backendsProbeSeq = 0;
  private _labsProbeSeq = 0;
  private keydownHandler: (e: KeyboardEvent) => void;
  private resizeHandler: () => void;

  constructor(private readonly actions: LabsHubModalOptions) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop labs-hub-backdrop';
    this.el.dataset.labsHubModal = 'true';
    this.el.setAttribute('aria-hidden', 'true');
    this.keydownHandler = (e: KeyboardEvent) => this.handleKeydown(e);
    this.resizeHandler = () => {
      if (this.destroyed || !this.openState || !this.windowMenuEl || this.windowMenuEl.hidden) return;
      if (this.activeWindowMenuTrigger?.isConnected) {
        this.positionWindowMenu(this.activeWindowMenuTrigger);
      }
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this._boundWindow = window;
      window.addEventListener('resize', this.resizeHandler);
    }
    this.intuitionCollapsed = readExplainerCollapsed('labs-hub');
    this.renderShell();
    this._unsubStore = store.subscribe((state, changed) => {
      if (this.destroyed) return;
      if (changed.has('uiMode') && this.openState) {
        this.syncPhysicalIntuition(state.uiMode);
      }
    });
    this._unsubExplainer = subscribeShowExplanations(() => {
      if (this.destroyed) return;
      if (this.openState) {
        this.syncPhysicalIntuition(store.get().uiMode);
      }
    });
    this._unsubFavorites = subscribeLabFavorites(() => {
      if (this.destroyed) return;
      this.syncStarredFilterBtn();
      if (this.openState) {
        this.renderGrid();
      }
    });
    this._unsubBackends = subscribeBackendsStatus(() => {
      if (this.destroyed) return;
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
    this._unsubLabsList = subscribeLabsList(() => {
      if (this.destroyed) return;
      if (this.openState) {
        this.renderGrid();
      }
    });
    this._unsubSettings = settingsStore.subscribe((_next, changed) => {
      if (this.destroyed) return;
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
    const tabsHtml = LABS_HUB_CATEGORIES.map((cat) => {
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
          data-tooltip="${escapeHtml(mission.summary)}"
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
            <h2 id="labs-hub-title" class="labs-hub-title">Labs Hub</h2>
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
            </button>
            <button
              type="button"
              class="labs-hub-explainer-toggle labs-hub-toolkits-toggle"
              data-action="toggle-toolkits-filter"
              aria-pressed="false"
              data-tooltip="Show only toolkits"
            >Toolkits</button>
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
            aria-label="Get started"
          >
            <div class="labs-hub-missions-head">
              <h3 class="labs-hub-missions-title">Get started</h3>
            </div>
            <div class="labs-hub-missions-grid">
              ${missionsHtml}
            </div>
          </section>
          <section
            class="labs-hub-toolkits"
            data-slot="dual-engine-toolkits"
            aria-label="Toolkits"
          >
            <div class="labs-hub-missions-head labs-hub-toolkits-head">
              <div class="labs-hub-toolkits-head-copy">
                <h3 class="labs-hub-missions-title">Toolkits</h3>
              </div>
              <button
                type="button"
                class="labs-hub-backends-shortcut"
                data-action="open-backend-settings"
                aria-label="Open Settings Scientific Backends"
                data-tooltip="Configure upstream Python packages and execution modes in Settings"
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
        <div
          id="labs-hub-window-menu"
          class="labs-hub-window-menu"
          data-slot="window-menu"
          role="menu"
          aria-label="Window mode options"
          hidden
        ></div>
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
    this.intuitionStripEl = this.el.querySelector<HTMLElement>('[data-slot="physical-intuition-strip"]')!;
    this.intuitionBodyEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-body"]')!;
    this.intuitionToggleBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-intuition-collapse"]')!;
    this.intuitionObservableEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-observable"]')!;
    this.intuitionRegimeEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-regime"]')!;
    this.intuitionTextEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-text"]')!;
    this.intuitionPillsEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-pills"]')!;
    this.showExplanationsBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-explanations"]')!;
    this.windowMenuEl = this.el.querySelector<HTMLElement>('[data-slot="window-menu"]')!;

    this.el.addEventListener('click', (e) => {
      if (this.destroyed) return;
      const target = e.target as HTMLElement | null;
      if (
        !this.windowMenuEl.hidden &&
        (!target ||
          typeof target.closest !== 'function' ||
          (!target.closest('[data-slot="window-menu"]') &&
            !target.closest('[data-action="open-window-mode-menu"]')))
      ) {
        this.closeWindowMenu({ restoreFocus: false });
      }
    });
    this._unsubBackdropGuard = bindBackdropClickGuard(this.el, () => {
      if (!this.destroyed) {
        this.close();
      }
    });

    this.bodyEl.addEventListener('scroll', () => {
      if (this.destroyed) return;
      if (!this.windowMenuEl.hidden) {
        this.closeWindowMenu({ restoreFocus: false });
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      this.close();
    });

    this.el.querySelector('[data-action="clear-filter"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('click');
      this.resetFilters({ focusSearch: true });
    });

    this.starredFilterBtn.addEventListener('click', () => {
      if (this.destroyed) return;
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
      if (this.destroyed) return;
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
      if (this.destroyed) return;
      const target = e.target as HTMLElement | null;
      if (!target || typeof target.closest !== 'function') return;
      const retryBtn = target.closest<HTMLButtonElement>('[data-action="retry-backends"]');
      if (retryBtn) {
        e.stopPropagation();
        uisfx.play('select');
        void this.probeBackendsStatus(true);
        void this.probeLabsList(true);
        return;
      }
      const backendBtn = target.closest<HTMLButtonElement>('[data-action="open-backend-settings"]');
      if (backendBtn) {
        e.stopPropagation();
        this.openBackendSettings(backendBtn.dataset.toolkitId);
      }
    });

    this.toolkitsGridEl.addEventListener('click', (e) => {
      if (this.destroyed) return;
      const target = e.target as HTMLElement | null;
      if (!target || typeof target.closest !== 'function') return;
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
        if (wasFocused && !this.destroyed) {
          const nextBtn = Array.from(
            this.toolkitsGridEl.querySelectorAll<HTMLButtonElement>('[data-action="toggle-star"]'),
          ).find((b) => b.dataset.favoriteId === favId);
          if (nextBtn) {
            nextBtn.focus();
          } else if (this.starredFilterBtn?.isConnected) {
            this.starredFilterBtn.focus();
          }
        }
        return;
      }
      const menuTrigger = target.closest<HTMLButtonElement>('[data-action="open-window-mode-menu"]');
      if (menuTrigger) {
        e.stopPropagation();
        uisfx.play('click');
        this.openWindowMenu(menuTrigger);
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

    const syncSearchFromInput = () => {
      if (this.destroyed) return;
      if (this.searchInput.value === this.searchQuery) return;
      this.searchQuery = this.searchInput.value;
      this.renderGrid();
    };
    this.searchInput.addEventListener('input', syncSearchFromInput);
    this.searchInput.addEventListener('search', syncSearchFromInput);

    this.searchInput.addEventListener('keydown', (e) => {
      if (
        this.destroyed ||
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey
      ) {
        return;
      }
      if (e.key === 'Enter' || e.key === 'ArrowDown') {
        const firstTarget = Array.from(
          this.bodyEl.querySelectorAll<HTMLButtonElement>('.labs-hub-toolkit-open, .labs-hub-card'),
        ).find((el) => !el.closest('[hidden]'));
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

    // Arrow keys walk the rows (toolkits first, then tools); ArrowUp from the first row returns to search.
    // ArrowDown / ArrowUp on a window-mode menu trigger opens its menu directly.
    this.bodyEl.addEventListener('keydown', (e) => {
      if (
        this.destroyed ||
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey
      ) {
        return;
      }
      const targetEl = e.target as HTMLElement | null;
      if (!targetEl || typeof targetEl.closest !== 'function') return;
      const menuTrigger = targetEl.closest<HTMLButtonElement>('[data-action="open-window-mode-menu"]');
      if (menuTrigger && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        e.stopPropagation();
        this.openWindowMenu(menuTrigger, e.key === 'ArrowUp' ? 'last' : 'first');
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const cur = targetEl.closest<HTMLElement>('.labs-hub-toolkit-open, .labs-hub-card');
      if (!cur) return;
      const rows = Array.from(this.bodyEl.querySelectorAll<HTMLElement>('.labs-hub-toolkit-open, .labs-hub-card')).filter(
        (el) => !el.closest('[hidden]'),
      );
      const curIdx = rows.indexOf(cur);
      if (curIdx < 0) return;
      const next = rows[curIdx + (e.key === 'ArrowDown' ? 1 : -1)];
      e.preventDefault();
      (next ?? (e.key === 'ArrowUp' ? this.searchInput : cur)).focus();
      next?.scrollIntoView?.({ block: 'nearest' });
    });

    this.windowMenuEl.addEventListener('click', (e) => {
      if (this.destroyed) return;
      const target = e.target as HTMLElement | null;
      if (!target || typeof target.closest !== 'function') return;
      const floatBtn = target.closest<HTMLButtonElement>('[data-action="float-toolkit"]');
      if (floatBtn) {
        e.stopPropagation();
        const tkId = floatBtn.dataset.toolkitId;
        if (!tkId) return;
        this.closeWindowMenu({ restoreFocus: false });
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
        this.closeWindowMenu({ restoreFocus: false });
        uisfx.play('popover-open');
        if (this.actions.onPopOutToolkit) {
          this.actions.onPopOutToolkit(tkId);
        } else {
          workspaceRouter.popOutToolkit(tkId);
        }
      }
    });

    this.windowMenuEl.addEventListener('keydown', (e) => {
      if (this.destroyed || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      switch (e.key) {
        case 'Escape':
          consumeEscapeEvent(e);
          this.closeWindowMenu({ restoreFocus: true });
          return;
        case 'Tab':
          if (e.altKey || e.ctrlKey || e.metaKey) return;
          e.preventDefault();
          e.stopPropagation();
          this.closeWindowMenu({ restoreFocus: true });
          return;
        default:
          break;
      }
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const items = Array.from(
        this.windowMenuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      );
      if (items.length === 0) return;
      const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement);
      const nextIdx = resolveRovingTabIndex(activeIdx >= 0 ? activeIdx : 0, items.length, e.key, 'vertical');
      if (nextIdx !== null) {
        e.preventDefault();
        e.stopPropagation();
        items[nextIdx].focus();
      }
    });

    const tabButtons = Array.from(this.tabsWrap.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    this._unsubTablist = bindRovingTablist(this.tabsWrap, '[role="tab"]');

    for (const btn of tabButtons) {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const rawCat = btn.dataset.category ?? 'all';
        const cat: LabsHubCategoryId = LABS_HUB_CATEGORIES.some((c) => c.id === rawCat)
          ? (rawCat as LabsHubCategoryId)
          : 'all';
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
      if (this.destroyed) return;
      const target = e.target as HTMLElement | null;
      if (!target || typeof target.closest !== 'function') return;
      const backendBtn = target.closest<HTMLButtonElement>('[data-action="open-backend-settings"]');
      if (backendBtn) {
        e.stopPropagation();
        this.openBackendSettings(backendBtn.dataset.toolkitId);
        return;
      }
      const menuTrigger = target.closest<HTMLButtonElement>('[data-action="open-window-mode-menu"]');
      if (menuTrigger) {
        e.stopPropagation();
        uisfx.play('click');
        this.openWindowMenu(menuTrigger);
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
        if (wasFocused && !this.destroyed) {
          const nextBtn = Array.from(
            this.gridEl.querySelectorAll<HTMLButtonElement>('[data-action="toggle-star"]'),
          ).find((b) => b.dataset.favoriteId === favId);
          if (nextBtn) {
            nextBtn.focus();
          } else if (this.starredFilterBtn?.isConnected) {
            this.starredFilterBtn.focus();
          }
        }
        return;
      }
      const card = target.closest<HTMLButtonElement>('.labs-hub-card');
      if (!card) return;
      const actionKey = card.dataset.actionKey as LabHubActionKey | undefined;
      if (!actionKey || !Object.prototype.hasOwnProperty.call(this.actions, actionKey)) return;
      const handler = this.actions[actionKey];
      uisfx.play('popover-open');
      this.close({ silent: true, restoreFocus: false });
      if (typeof handler === 'function') handler();
    });

    this.missionsEl.addEventListener('click', (e) => {
      if (this.destroyed) return;
      const target = e.target as HTMLElement | null;
      if (!target || typeof target.closest !== 'function') return;
      const card = target.closest<HTMLButtonElement>('.labs-hub-mission-card');
      if (!card) return;
      const actionKey = card.dataset.actionKey as LabHubActionKey | undefined;
      const fallbackKey = card.dataset.fallbackActionKey as LabHubActionKey | undefined;
      const primary =
        actionKey && Object.prototype.hasOwnProperty.call(this.actions, actionKey)
          ? this.actions[actionKey]
          : undefined;
      const fallback =
        fallbackKey && Object.prototype.hasOwnProperty.call(this.actions, fallbackKey)
          ? this.actions[fallbackKey]
          : undefined;
      const handler = typeof primary === 'function' ? primary : typeof fallback === 'function' ? fallback : undefined;
      uisfx.play('popover-open');
      this.close({ silent: true, restoreFocus: false });
      handler?.();
    });

    this.showExplanationsBtn.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('select');
      const uiMode = store.get().uiMode;
      toggleShowExplanationsPreference(uiMode, store.get().experienceMode);
      this.syncPhysicalIntuition(uiMode);
    });

    this.intuitionToggleBtn.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('click');
      this.intuitionCollapsed = !this.intuitionCollapsed;
      writeExplainerCollapsed('labs-hub', this.intuitionCollapsed);
      this.syncPhysicalIntuition(store.get().uiMode);
    });

    this.intuitionPillsEl.addEventListener('click', (e) => {
      if (this.destroyed) return;
      const target = e.target as HTMLElement | null;
      if (!target || typeof target.closest !== 'function') return;
      const pill = target.closest<HTMLButtonElement>('.physical-intuition-pill');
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

  private resetFilters(opts?: { focusSearch?: boolean }): void {
    this.activeCategory = 'all';
    this.toolkitsOnly = false;
    this.starredOnly = false;
    this.searchQuery = '';
    this.searchInput.value = '';
    this.bodyEl.scrollTop = 0;
    this.syncStarredFilterBtn();
    this.syncToolkitsFilterBtn();
    this.syncTabs();
    this.renderGrid();
    if (opts?.focusSearch && !this.destroyed) {
      this.searchInput.focus();
    }
  }

  private syncPhysicalIntuition(uiMode: 'explorer' | 'research'): void {
    if (this.destroyed) return;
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
    if (!card) return;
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
    this.starredFilterBtn.dataset.tooltip = `Show only your starred labs and toolkits (${starredKeys.size} starred)`;
    this.starredFilterBtn.setAttribute('aria-pressed', String(this.starredOnly));
  }

  private syncToolkitsFilterBtn(): void {
    const total = getToolkitRegistry().length;
    this.toolkitsFilterBtn.setAttribute('aria-pressed', String(this.toolkitsOnly));
    this.toolkitsFilterBtn.classList.toggle('active', this.toolkitsOnly);
    this.toolkitsFilterBtn.dataset.tooltip = `Show only toolkits (${total})`;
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

  private renderToolkitsSection(
    labsById: ReadonlyMap<string, LabListEntry>,
    labsProbed: boolean,
  ): { count: number; favoriteKeys: string[]; bestRank: number } {
    const favorites = getLabFavorites();
    const allToolkits = getToolkitRegistry();
    const catMap = this.getToolkitCategoryMap();
    const searchMatched = filterToolkitSpecs(this.searchQuery, 'all', allToolkits);
    const categoryMatched =
      !this.toolkitsOnly && !this.starredOnly && this.activeCategory !== 'all'
        ? searchMatched.filter((spec) => catMap.get(spec.id) === this.activeCategory)
        : searchMatched;

    const backendsPayload = getCachedBackendsStatus();
    const localModes = settingsStore.get().backendModeByToolkit;

    const realFirst = sortByRankPreservingOrder(categoryMatched, (spec) => {
      const prov = resolveToolkitBackendProvenance(spec.id, backendsPayload, localModes);
      const ctx = buildStatusContext(spec, labsById, labsProbed);
      return labsHubStatusRank(labsHubStatusText(prov, ctx));
    });
    const visibleToolkits = sortByRankPreservingOrder(
      this.starredOnly
        ? realFirst.filter((spec) => favorites.has(favoriteKeyForToolkit(spec.id)))
        : sortWithFavoritesFirst(realFirst, (spec) => favoriteKeyForToolkit(spec.id), favorites),
      (spec) => labNameRank(spec.name, this.searchQuery),
    );
    const showSection = this.toolkitsOnly || visibleToolkits.length > 0;
    this.toolkitsEl.hidden = !showSection;
    if (!showSection) {
      this.writeGrid(this.toolkitsGridEl, '');
      return { count: 0, favoriteKeys: [], bestRank: Infinity };
    }

    const html = visibleToolkits
      .map((spec) => {
        const favKey = favoriteKeyForToolkit(spec.id);
        const starred = favorites.has(favKey);
        const prov = resolveToolkitBackendProvenance(spec.id, backendsPayload, localModes);
        const ctx = buildStatusContext(spec, labsById, labsProbed);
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
                ${this.renderWindowModeTrigger(spec)}
              </div>
            </div>
            <p class="labs-hub-toolkit-summary" data-tooltip="${escapeHtml(spec.summary)}">${escapeHtml(spec.summary)}</p>
            <div class="labs-hub-toolkit-status">
              ${renderEngineLabel(spec, prov, ctx)}
            </div>
          </div>
        `;
      })
      .join('');
    this.writeGrid(this.toolkitsGridEl, html);
    return {
      count: visibleToolkits.length,
      favoriteKeys: visibleToolkits.map((spec) => favoriteKeyForToolkit(spec.id)),
      bestRank: visibleToolkits.length > 0 ? labNameRank(visibleToolkits[0].name, this.searchQuery) : Infinity,
    };
  }

  private renderWindowModeTrigger(spec: {
    id: string;
    name: string;
    supportsPopout: boolean;
  }): string {
    return `
      <button
        type="button"
        class="labs-hub-window-menu-trigger"
        data-action="open-window-mode-menu"
        data-toolkit-id="${escapeHtml(spec.id)}"
        data-toolkit-name="${escapeHtml(spec.name)}"
        data-supports-popout="${spec.supportsPopout ? 'true' : 'false'}"
        aria-label="Window options for ${escapeHtml(spec.name)}"
        aria-haspopup="menu"
        aria-expanded="false"
        data-tooltip="Float window or pop out ${escapeHtml(spec.name)}"
      >${FLOAT_WINDOW_ICON_SVG}</button>
    `;
  }

  private positionWindowMenu(trigger: HTMLButtonElement): void {
    if (this.destroyed || !this.windowMenuEl) return;
    const rect = trigger.getBoundingClientRect();
    if (!Number.isFinite(rect.right) || !Number.isFinite(rect.bottom) || !Number.isFinite(rect.top)) {
      return;
    }
    const winEl = this.el.querySelector<HTMLElement>('.labs-hub-window');
    const winRect = winEl?.getBoundingClientRect();
    const hasWinRect = Boolean(
      winRect &&
        Number.isFinite(winRect.left) &&
        Number.isFinite(winRect.top) &&
        Number.isFinite(winRect.right) &&
        Number.isFinite(winRect.bottom) &&
        winRect.width > 0 &&
        winRect.height > 0,
    );
    const rawMenuW = this.windowMenuEl.offsetWidth;
    const rawMenuH = this.windowMenuEl.offsetHeight;
    const menuW = Math.max(Number.isFinite(rawMenuW) && rawMenuW > 0 ? rawMenuW : 0, 156);
    const menuH = Math.max(Number.isFinite(rawMenuH) && rawMenuH > 0 ? rawMenuH : 0, 72);
    const rawVw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const rawVh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const vw = Number.isFinite(rawVw) && rawVw > 0 ? rawVw : 1280;
    const vh = Number.isFinite(rawVh) && rawVh > 0 ? rawVh : 800;

    // Clamp inside both the viewport and .labs-hub-window (which sets overflow: hidden).
    const boundsLeft = hasWinRect ? Math.max(8, winRect!.left + 8) : 8;
    const boundsRight = hasWinRect ? Math.min(vw - 8, winRect!.right - 8) : vw - 8;
    const boundsTop = hasWinRect ? Math.max(8, winRect!.top + 8) : 8;
    const boundsBottom = hasWinRect ? Math.min(vh - 8, winRect!.bottom - 8) : vh - 8;

    const viewportLeft = Math.max(boundsLeft, Math.min(rect.right - menuW, boundsRight - menuW));
    const viewportTop =
      rect.bottom + 4 + menuH <= boundsBottom
        ? rect.bottom + 4
        : Math.max(boundsTop, rect.top - menuH - 4);

    // .labs-hub-window establishes the position:fixed containing block (contain: layout / transform).
    // CSS fixed-position offsets inside a containing block are measured from its padding box.
    const originLeft = hasWinRect ? winRect!.left + (winEl?.clientLeft ?? 0) : 0;
    const originTop = hasWinRect ? winRect!.top + (winEl?.clientTop ?? 0) : 0;
    const finalLeft = Math.round(viewportLeft - originLeft);
    const finalTop = Math.round(viewportTop - originTop);
    if (Number.isFinite(finalLeft)) {
      this.windowMenuEl.style.left = `${finalLeft}px`;
    }
    if (Number.isFinite(finalTop)) {
      this.windowMenuEl.style.top = `${finalTop}px`;
    }
  }

  private openWindowMenu(trigger: HTMLButtonElement, focusTarget: 'first' | 'last' = 'first'): void {
    if (this.destroyed) return;
    if (this.activeWindowMenuTrigger === trigger && !this.windowMenuEl.hidden) {
      this.closeWindowMenu({ restoreFocus: true });
      return;
    }
    this.closeWindowMenu({ restoreFocus: false });

    const tkId = (trigger.dataset.toolkitId ?? '').trim();
    if (!tkId) return;
    const tkName = trigger.dataset.toolkitName ?? tkId;
    const supportsPopout = trigger.dataset.supportsPopout !== 'false';

    this.windowMenuEl.innerHTML = `
      <button
        type="button"
        role="menuitem"
        class="labs-hub-window-menu-item"
        data-action="float-toolkit"
        data-toolkit-id="${escapeHtml(tkId)}"
        aria-label="Float ${escapeHtml(tkName)} toolkit in floating workbench window"
      >
        ${FLOAT_WINDOW_ICON_SVG}
        <span>Float Window</span>
      </button>
      ${
        supportsPopout
          ? `<button
              type="button"
              role="menuitem"
              class="labs-hub-window-menu-item"
              data-action="popout-toolkit"
              data-toolkit-id="${escapeHtml(tkId)}"
              aria-label="Pop out ${escapeHtml(tkName)} toolkit in new window"
            >
              ${renderShellGlassIcon('action-popout', 14)}
              <span>Pop Out</span>
            </button>`
          : ''
      }
    `;

    this.windowMenuEl.hidden = false;
    this.positionWindowMenu(trigger);

    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', 'labs-hub-window-menu');
    this.activeWindowMenuTrigger = trigger;

    const items = this.windowMenuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    const targetItem = focusTarget === 'last' ? items[items.length - 1] : items[0];
    targetItem?.focus();
  }

  private closeWindowMenu(opts?: { restoreFocus?: boolean }): void {
    const prevTrigger = this.activeWindowMenuTrigger;
    if (prevTrigger) {
      prevTrigger.setAttribute('aria-expanded', 'false');
      prevTrigger.removeAttribute('aria-controls');
    }
    this.activeWindowMenuTrigger = null;
    if (this.windowMenuEl) {
      this.windowMenuEl.hidden = true;
      this.windowMenuEl.innerHTML = '';
    }
    if (opts?.restoreFocus) {
      if (prevTrigger && prevTrigger.isConnected && isElementFocusable(prevTrigger)) {
        prevTrigger.focus();
      } else if (this.openState && !this.destroyed && this.searchInput?.isConnected) {
        this.searchInput.focus();
      }
    }
  }

  private restoreFocusAfterGridRefresh(toolkitId: string | undefined, fromToolkitsSection: boolean): void {
    if (toolkitId) {
      const scope = fromToolkitsSection ? this.toolkitsGridEl : this.gridEl;
      const findInScope = (root: HTMLElement) =>
        Array.from(root.querySelectorAll<HTMLButtonElement>('[data-action="open-window-mode-menu"]')).find(
          (btn) => btn.dataset.toolkitId === toolkitId,
        );
      const nextTrigger = findInScope(scope) ?? findInScope(this.el);
      if (nextTrigger) {
        nextTrigger.focus();
        return;
      }
    }
    this.searchInput.focus();
  }

  private renderLabRowHtml(
    entry: (typeof LABS_HUB_CATALOG)[number],
    favorites: ReadonlySet<string>,
    backendsPayload: ReturnType<typeof getCachedBackendsStatus>,
    localModes: ReturnType<typeof settingsStore.get>['backendModeByToolkit'],
    labsById: ReadonlyMap<string, LabListEntry>,
    labsProbed: boolean,
  ): string {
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
    const linkedToolkit = getToolkitById(entry.id);
    const toolkitBarHtml = linkedToolkit
      ? (() => {
          const prov = resolveToolkitBackendProvenance(
            linkedToolkit.id,
            backendsPayload,
            localModes,
          );
          const ctx = buildStatusContext(linkedToolkit, labsById, labsProbed);
          return `
            <div class="labs-hub-card-toolkit-bar">
              ${renderEngineLabel(linkedToolkit, prov, ctx)}
              ${this.renderWindowModeTrigger(linkedToolkit)}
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
            <span class="labs-hub-card-title" data-tooltip="${escapeHtml(entry.title)}">${escapeHtml(entry.title)}</span>
            <span class="labs-hub-card-desc" data-tooltip="${escapeHtml(entry.description)}">${escapeHtml(entry.description)}</span>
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
  }

  /** One opening renders up to three times; an unchanged list keeps its rows and the focus in them. */
  private writeGrid(el: HTMLElement, html: string): void {
    // every render numbers the gradient ids of its icons anew (`-i12`): that alone is no change
    const key = html.replace(/((?:id="|url\(#)[\w-]+-i)\d+/g, '$1');
    if (this.gridHtml.get(el) === key) return;
    this.gridHtml.set(el, key);
    el.innerHTML = html;
  }

  private renderGrid(): void {
    if (this.destroyed) return;
    const hadMenuFocus =
      !this.windowMenuEl.hidden &&
      typeof document !== 'undefined' &&
      this.windowMenuEl.contains(document.activeElement);
    const activeMenuToolkitId = hadMenuFocus ? this.activeWindowMenuTrigger?.dataset.toolkitId : undefined;
    const fromToolkitsSection = Boolean(
      hadMenuFocus && this.activeWindowMenuTrigger?.closest('[data-slot="toolkits-grid"]'),
    );
    this.closeWindowMenu({ restoreFocus: false });
    const favorites = getLabFavorites();
    const labsPayload = getCachedLabsList();
    const labsProbed = labsPayload !== null;
    const labsById = buildLabsByIdMap(labsPayload);
    const { count: visibleToolkitCount, favoriteKeys: visibleToolkitKeys, bestRank: bestToolkitRank } =
      this.renderToolkitsSection(labsById, labsProbed);
    this.syncStarredFilterBtn();
    this.syncToolkitsFilterBtn();

    if (this.toolkitsOnly) {
      const totalToolkits = getToolkitRegistry().length;
      this.missionsEl.hidden = true;
      this.gridEl.hidden = true;
      this.writeGrid(this.gridEl, '');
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
      if (hadMenuFocus) {
        this.restoreFocusAfterGridRefresh(activeMenuToolkitId, true);
      }
      return;
    }

    this.gridEl.hidden = false;
    const backendsPayload = getCachedBackendsStatus();
    const localModes = settingsStore.get().backendModeByToolkit;
    const baseVisible = filterLabsHubEntries(
      LABS_HUB_CATALOG,
      this.starredOnly ? 'all' : this.activeCategory,
      this.searchQuery,
    );
    const realFirst = sortByRankPreservingOrder(baseVisible, (entry) => {
      const linked = getToolkitById(entry.id);
      if (linked) {
        const prov = resolveToolkitBackendProvenance(linked.id, backendsPayload, localModes);
        const ctx = buildStatusContext(linked, labsById, labsProbed);
        return labsHubStatusRank(labsHubStatusText(prov, ctx));
      }
      const labEntry = labsById.get(normalizeBackendToolkitKey(entry.id));
      if (labEntry) return labEntry.engine.available ? 0 : 2;
      if (entry.id.startsWith('upstream-')) return 2;
      return 5;
    });
    const visible = sortByRankPreservingOrder(
      this.starredOnly
        ? realFirst.filter((entry) => favorites.has(favoriteKeyForLab(entry.id)))
        : sortWithFavoritesFirst(realFirst, (entry) => favoriteKeyForLab(entry.id), favorites),
      (entry) => labNameRank(entry.title, this.searchQuery),
    );
    // Enter opens the first row, so the section holding the best name match goes on top.
    if (visible.length > 0 && labNameRank(visible[0].title, this.searchQuery) < bestToolkitRank) {
      if (this.toolkitsEl.previousElementSibling !== this.gridEl) this.toolkitsEl.before(this.gridEl);
    } else if (this.toolkitsEl.nextElementSibling !== this.gridEl) {
      this.toolkitsEl.after(this.gridEl);
    }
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
      this.writeGrid(this.gridEl, '');
      const msgEl = this.emptyEl.querySelector<HTMLElement>('.labs-hub-empty-msg');
      if (msgEl) {
        msgEl.textContent =
          this.starredOnly && !hasSearch
            ? 'No starred labs or toolkits yet. Click the star on any card to pin it here.'
            : 'No labs match your filter.';
      }
      this.emptyEl.hidden = false;
      if (hadMenuFocus) {
        this.restoreFocusAfterGridRefresh(activeMenuToolkitId, fromToolkitsSection);
      }
      return;
    }

    this.emptyEl.hidden = true;
    const renderRow = (entry: (typeof LABS_HUB_CATALOG)[number]) =>
      this.renderLabRowHtml(entry, favorites, backendsPayload, localModes, labsById, labsProbed);

    if (this.activeCategory === 'all' && !this.starredOnly) {
      const starredEntries = visible.filter((entry) => favorites.has(favoriteKeyForLab(entry.id)));
      const unstarredEntries = visible.filter((entry) => !favorites.has(favoriteKeyForLab(entry.id)));
      const groups: string[] = [];
      if (starredEntries.length > 0) {
        groups.push(
          `<div class="labs-hub-group" data-group-category="starred">
            <h3 class="labs-hub-group-title">Starred</h3>
            ${starredEntries.map(renderRow).join('')}
          </div>`,
        );
      }
      const cats = LABS_HUB_CATEGORIES.filter((cat) => unstarredEntries.some((entry) => entry.category === cat.id));
      if (hasSearch) {
        const firstHit = (id: string) => unstarredEntries.findIndex((entry) => entry.category === id);
        cats.sort((a, b) => firstHit(a.id) - firstHit(b.id));
      }
      for (const cat of cats) {
        const catEntries = unstarredEntries.filter((entry) => entry.category === cat.id);
        groups.push(
          `<div class="labs-hub-group" data-group-category="${escapeHtml(cat.id)}">
            <h3 class="labs-hub-group-title">${escapeHtml(cat.label)}</h3>
            ${catEntries.map(renderRow).join('')}
          </div>`,
        );
      }
      this.writeGrid(this.gridEl, groups.join(''));
    } else {
      this.writeGrid(this.gridEl, visible.map(renderRow).join(''));
    }
    if (hadMenuFocus) {
      this.restoreFocusAfterGridRefresh(activeMenuToolkitId, fromToolkitsSection);
    }
  }

  private handleKeydown(e: KeyboardEvent): void {
    if (!this.openState || this.destroyed) return;
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && !e.defaultPrevented) {
      consumeEscapeEvent(e);
      if (!this.windowMenuEl.hidden) {
        this.closeWindowMenu({ restoreFocus: true });
        return;
      }
      this.close();
      return;
    }
    if (e.key === 'Tab' && !this.windowMenuEl.hidden && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      this.closeWindowMenu({ restoreFocus: true });
    }
  }

  private focusTrap: ModalFocusTrap | null = null;
  private destroyed = false;

  private async probeBackendsStatus(force: boolean): Promise<void> {
    if (this.destroyed) return;
    const seq = ++this._backendsProbeSeq;
    try {
      const payload = await fetchBackendsStatus({ force });
      if (this.destroyed || seq !== this._backendsProbeSeq || !this.backendBannerEl) return;
      const reachable = isBackendsStatusReachable();
      this.backendBannerEl.hidden = reachable !== false;
      if (payload && this.openState) {
        this.renderGrid();
      }
    } catch {
      if (this.destroyed || seq !== this._backendsProbeSeq || !this.backendBannerEl) return;
      this.backendBannerEl.hidden = false;
    }
  }

  private async probeLabsList(force: boolean): Promise<void> {
    if (this.destroyed) return;
    const seq = ++this._labsProbeSeq;
    try {
      const payload = await fetchLabsList({ force });
      if (this.destroyed || seq !== this._labsProbeSeq) return;
      if (payload && this.openState) {
        this.renderGrid();
      }
    } catch {
      // Ignore transient offline/probe errors so unhandled rejections never leak.
    }
  }

  open(): void {
    if (this.destroyed) return;
    if (this.openState) {
      if (this.searchInput?.isConnected) {
        this.searchInput.focus();
      }
      return;
    }
    const activeEl =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    this.previouslyFocused =
      activeEl && !this.el.contains(activeEl) ? resolveModalOpenerElement(activeEl) : null;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.resetFilters();
    this.syncPhysicalIntuition(store.get().uiMode);
    void this.probeBackendsStatus(false);
    void this.probeLabsList(false);

    this.openState = true;
    // Register before ModalFocusTrap so Escape/Tab on an open window menu run before focus-trap wrapping.
    if (this._boundDocument) {
      this._boundDocument.removeEventListener?.('keydown', this.keydownHandler, true);
      this._boundDocument = null;
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      this._boundDocument = document;
      document.addEventListener('keydown', this.keydownHandler, true);
    }
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate({ focusFirst: false });
    uisfx.play('popover-open');
    if (this.openRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.openRafId);
      }
      this.openRafId = null;
    }
    if (typeof requestAnimationFrame === 'function') {
      this.openRafId = requestAnimationFrame(() => {
        this.openRafId = null;
        if (this.destroyed || !this.openState) return;
        this.syncTabs();
        this.searchInput.focus();
      });
    } else {
      this.syncTabs();
      this.searchInput.focus();
    }
  }

  close(opts?: { silent?: boolean; restoreFocus?: boolean }): void {
    this.closeWindowMenu({ restoreFocus: false });
    if (this.openRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.openRafId);
      }
      this.openRafId = null;
    }
    disconnectSwipePillIndicator(this.tabsWrap);
    if (!this.openState) return;
    const shouldRestoreFocus = opts?.restoreFocus !== false && !opts?.silent;
    const fallback =
      shouldRestoreFocus && typeof document !== 'undefined'
        ? document.querySelector<HTMLElement>('.menu-trigger[data-cmd="open-labs-hub"]')
        : null;
    const target = shouldRestoreFocus
      ? resolveLabsHubRestoreFocusTarget(
          this.previouslyFocused,
          fallback,
          (el) => this.el.contains(el),
          (el) => isElementFocusable(el),
        )
      : null;
    this.focusTrap?.deactivate({ restoreFocus: shouldRestoreFocus && !target });
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    const doc = this._boundDocument ?? (typeof document !== 'undefined' ? document : null);
    doc?.removeEventListener?.('keydown', this.keydownHandler, true);
    this._boundDocument = null;
    if (!opts?.silent) {
      uisfx.play('popover-close');
    }
    if (target && typeof target.focus === 'function') {
      target.focus();
    }
    this.previouslyFocused = null;
  }

  isOpen(): boolean {
    return this.openState;
  }

  destroy(): void {
    this.destroyed = true;
    this._backendsProbeSeq += 1;
    this._labsProbeSeq += 1;
    const win = this._boundWindow ?? (typeof window !== 'undefined' ? window : null);
    win?.removeEventListener?.('resize', this.resizeHandler);
    this._boundWindow = null;
    if (this.openRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.openRafId);
      }
      this.openRafId = null;
    }
    this.focusTrap?.destroy();
    this.focusTrap = null;
    this.close({ silent: true, restoreFocus: false });
    const doc = this._boundDocument ?? (typeof document !== 'undefined' ? document : null);
    doc?.removeEventListener?.('keydown', this.keydownHandler, true);
    this._boundDocument = null;
    this._unsubTablist?.();
    this._unsubTablist = null;
    this._unsubBackdropGuard?.();
    this._unsubBackdropGuard = null;
    this.activeWindowMenuTrigger = null;
    this.previouslyFocused = null;
    disconnectSwipePillIndicator(this.tabsWrap);
    this._unsubStore?.();
    this._unsubStore = null;
    this._unsubExplainer?.();
    this._unsubExplainer = null;
    this._unsubFavorites?.();
    this._unsubFavorites = null;
    this._unsubBackends?.();
    this._unsubBackends = null;
    this._unsubLabsList?.();
    this._unsubLabsList = null;
    this._unsubSettings?.();
    this._unsubSettings = null;
    this.el.remove();
  }
}
