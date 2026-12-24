import '../styles/home-calm-graphite.css';
import { isTauriRuntime, toServerAssetUrl } from '../api/coreClient';
import {
  CATALOG_OBJECTS,
  SCALE_ORDER,
  SCALES,
  ensureFullCatalogLoaded,
  isFullCatalogLoaded,
  scaleObjectLabel,
  subscribeCatalogLoaded,
} from '../data/catalog';
import {
  FAVORITES_DATA_SUITE,
  SAVED_SUITE_FILTER,
  collectSuiteKeys,
  formatObjectOptionLabel,
  getMassBandOptions,
  isFavoritesFilter,
  objectLogMass,
  pickerControlRules,
  resolvePickerView,
  scaleHasMass,
  shortSuiteLabel,
  type ControlRule,
  type MassBandId,
} from '../lib/objectFilter';
import {
  LABS_HUB_CATEGORIES_LITE,
  LABS_HUB_COUNT,
} from '../data/defaultShortcuts';
import type {
  LabHubActionKey,
  LabHubEntry,
  LabsHubActions,
} from '../data/labsHubCatalog';
import {
  SHORTCUTS_STORAGE_KEY,
  hasUnresolvedShortcutIds,
  shortcutsStore,
} from '../state/shortcutsStore';
import { settingsStore } from '../state/settings';
import { isNarrowViewport, store } from '../state/store';
import { RailSections } from './RailSections';
import { workspaceRouter, type WorkspaceId } from '../state/workspaceRouter';
import type { CatalogSortId, CosmicObject, ScaleId, StudioState } from '../types';
import { formatCatalogMassHtml, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { tactileSound } from '../utils/tactileSound';
import { renderShellGlassIcon, type ShellGlassIconName } from '../icons/shellGlassIcons';
import { replaceChildrenKeepingFocus } from '../lib/replaceChildrenKeepingFocus';

const FAVORITES_STORAGE_KEY = 'cgs_favorites_v1';
const FOLDED_BY_WIDTH_KEY = 'cgs_rail_folded_by_width';
/** Browse list windowing: rows are 2 px apart, rows kept beyond the view on each side, sizes used when layout is unavailable. */
const BROWSE_ROW_GAP = 2;
const BROWSE_BUFFER = 6;
const BROWSE_FALLBACK_VIEW = 204;
const BROWSE_FALLBACK_ROW = 56;

const renderStarOutlineSvg = () => renderShellGlassIcon('star-pin', 16);
const renderStarFilledSvg = () => renderShellGlassIcon('star-filled', 16);
const renderRailFavoritesSvg = () => renderShellGlassIcon('rail-favorites', 16);
const CHECK_MARK_SVG =
  '<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6.2 5 8.7 9.5 3.5"/></svg>';
const renderHexLocalSvg = () => renderShellGlassIcon('object-local-hdf5', 16, 'obj-local-icon');

function mapLabShortcutGlassIcon(icon: string): ShellGlassIconName {
  switch (icon) {
    case 'ifu-cube':
    case 'compare':
      return 'rail-render3d';
    case 'folder-layers':
    case 'sliders':
      return 'rail-layers';
    case 'scatter':
    case 'jwst-prism':
      return 'status-voigt';
    case 'server-cluster':
      return 'status-gpu';
    case 'morph-web':
    case 'history-tree':
      return 'rail-explore';
    case 'timeseries':
    case 'shockwave':
      return 'rail-activity';
    default:
      return 'rail-labs';
  }
}

const ACTIVITY_EXPLORE_SVG = renderShellGlassIcon('rail-explore', 24);
const ACTIVITY_RENDER3D_SVG = renderShellGlassIcon('rail-render3d', 24);
const ACTIVITY_LAYERS_SVG = renderShellGlassIcon('rail-layers', 24);
const ACTIVITY_FAVORITES_SVG = renderShellGlassIcon('rail-favorites', 24);
const ACTIVITY_SHORTCUTS_SVG = renderShellGlassIcon('rail-shortcuts', 24);
const ACTIVITY_SEARCH_SVG = renderShellGlassIcon('search-palette', 22);
const ACTIVITY_KEYBOARD_SVG = renderShellGlassIcon('shortcuts-keys', 22);
const ACTIVITY_HELP_SVG = renderShellGlassIcon('help-compass', 22);
const ACTIVITY_DOCS_SVG =
  '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/><path d="M8 7h8"/><path d="M8 11h6"/></svg>';
const ACTIVITY_SETTINGS_SVG = renderShellGlassIcon('settings-gear', 22);

export type ActivityRailSection =
  | 'explore'
  | 'render3d'
  | 'layers'
  | 'favorites'
  | 'shortcuts';

const CATEGORY_SHORT_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  LABS_HUB_CATEGORIES_LITE.map((c) => [c.id, c.label]),
);

export interface ScaleRailActions {
  onOpenLabsHub?: () => void;
  labActions?: LabsHubActions;
  onOpenVoigtLab?: () => void;
  onOpenIonZoom?: () => void;
  onOpenBlindFinder?: () => void;
  onOpenMultiSimCompare?: () => void;
  onOpenRemoteCompute?: () => void;
  onOpenSettings?: () => void;
  onOpenDocs?: () => void;
  onOpenDreams?: () => void;
  onSelectWorkspace?: (ws: WorkspaceId) => void;
  onFocusLayers?: () => void;
}

export type ScaleRailOptions = ScaleRailActions;

const SCALE_TOOLTIPS: Record<
  ScaleId,
  { title: string; body: string; physics: string; shortcut: string }
> = {
  ISM: {
    title: 'ISM — Interstellar Medium',
    body: 'Parsec-scale turbulent molecular clouds, supernovae, and multiphase disk slabs.',
    physics: 'L ~ 2 pc to 40 kpc, real simulation boxes (The Well, GIZMO, GADGET-4, AREPO)',
    shortcut: 'Shift+1',
  },
  CGM: {
    title: 'CGM — Circumgalactic Medium',
    body: 'Galactic halos spanning disk-halo interfaces, inflows, and biconical outflows.',
    physics: 'L ~ 10–300 kpc, T ~ 10⁴–10⁶.⁵ K, TNG50 / FIRE-2 / SIMBA / EAGLE',
    shortcut: 'Shift+2',
  },
  ICM: {
    title: 'ICM — Intracluster Medium',
    body: 'Massive virialized galaxy clusters, cool cores, AGN cavities, and accretion shocks.',
    physics: 'L ~ 0.1–5 Mpc, T ~ 10⁷–10⁸ K, TNG-Cluster / X-ray & SZ',
    shortcut: 'Shift+3',
  },
  IGM: {
    title: 'IGM — Intergalactic Medium',
    body: 'Large-scale cosmic web filaments, WHIM bridges, and cosmological voids.',
    physics: 'L ~ 5–100 Mpc, nₕ ~ 10⁻⁶–10⁻⁴ cm⁻³, CAMELS / Cosmic Web',
    shortcut: 'Shift+4',
  },
};

function readFoldedByWidth(): boolean {
  try {
    return localStorage.getItem(FOLDED_BY_WIDTH_KEY) === '1';
  } catch {
    return false;
  }
}

function saveFoldedByWidth(folded: boolean): void {
  try {
    if (folded) localStorage.setItem(FOLDED_BY_WIDTH_KEY, '1');
    else localStorage.removeItem(FOLDED_BY_WIDTH_KEY);
  } catch {
    // no storage: the drawer still folds and returns while this window is open
  }
}

function readSavedFavorites(): Set<string> {
  try {
    const raw = localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return new Set<string>();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set<string>();
    return new Set(parsed.filter((v): v is string => typeof v === 'string' && v.length > 0));
  } catch {
    return new Set<string>();
  }
}

function writeSavedFavorites(favs: Set<string>): void {
  try {
    localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(Array.from(favs)));
  } catch {
    // ignore storage quota/privacy errors
  }
}

/**
 * Reflect a picker rule on a control: grey it out with the reason as the tooltip title
 * (the body is hidden unless tooltip details are on), or restore its normal title and tip.
 */
function applyControlRule(el: HTMLElement, rule: ControlRule, title: string, tip: string): void {
  el.classList.toggle('is-disabled', !rule.enabled);
  if (rule.enabled) el.removeAttribute('aria-disabled');
  else el.setAttribute('aria-disabled', 'true');
  el.dataset.tipTitle = rule.enabled ? title : rule.reason;
  el.dataset.tip = rule.enabled ? tip : '';
}

export class ScaleRail {
  readonly el: HTMLElement;
  private readonly opts: ScaleRailOptions;
  private scalesWrap!: HTMLElement;
  private suiteSelect!: HTMLSelectElement;
  private massSelect!: HTMLSelectElement;
  private savedToggleBtn!: HTMLButtonElement;
  private objectSelect!: HTMLSelectElement;
  private objectListEl!: HTMLElement;
  private objectCountEl!: HTMLElement;
  private resetFiltersBtn!: HTMLButtonElement;
  private browseToggleBtn!: HTMLButtonElement;
  private activeCardEl!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private sortSelect!: HTMLSelectElement;
  private shortcutsGridEl!: HTMLElement;
  private customizeBtn!: HTMLButtonElement;
  private customizerEl!: HTMLElement;
  private shortcutsSearchInput!: HTMLInputElement;
  private shortcutsCountEl!: HTMLElement;
  private resetShortcutsBtn!: HTMLButtonElement;
  private shortcutsPickerListEl!: HTMLElement;
  private shortcutsSectionEl!: HTMLElement;
  private activityBtns = new Map<ActivityRailSection, HTMLButtonElement>();
  private themeToggleBtn!: HTMLButtonElement;
  private soundToggleBtn!: HTMLButtonElement;

  private activeActivity: ActivityRailSection | null = 'explore';
  private favorites: Set<string>;
  private favoritesVersion = 0;
  private massBand: MassBandId = 'ALL';
  private browseExpanded = false;
  private customizeOpen = false;
  private customizerCssLoaded = false;
  private shortcutFilterQuery = '';
  private filteredObjects: CosmicObject[] = [];
  private lastListKey = '';
  private lastViewKey = '';
  private lastScalesKey = '';
  private lastSuitesKey = '';
  private lastMassScale: ScaleId | null = null;
  private lastScale: ScaleId | null = null;
  private lastExpandedScale: ScaleId | null = null;
  private lastSavedMode: boolean | null = null;
  private lastSavedCount: number | null = null;
  private lastActiveCardKey = '';
  private lastObjectSelectKey = '';
  private lastBrowseListKey = '';
  private pendingFocusObjectId: string | null = null;
  /** Windowed Browse list state; null while the list is empty or closed. */
  private vl: {
    items: CosmicObject[];
    rows: Map<number, HTMLElement>;
    sizer: HTMLElement;
    rowH: number;
    roving: number;
    activeId: string;
    isSavedMode: boolean;
    probe: HTMLElement;
    ro: ResizeObserver | null;
  } | null = null;
  private vlRaf = 0;
  private searchDebounceTimer: number | null = null;
  private unsubStore: (() => void) | null = null;
  private unsubShortcuts: (() => void) | null = null;
  private unsubSound: (() => void) | null = null;
  private unsubWorkspace: (() => void) | null = null;
  private unsubCatalog: (() => void) | null = null;
  private lazyLabsCatalogMod: typeof import('../data/labsHubCatalog') | null = null;
  private lazyLabsCatalogLoading = false;
  private lazyLabIconsMod: typeof import('../icons/labGlassIcons') | null = null;
  private lazyToolkitIconsMod: typeof import('../icons/toolkitGlassIcons') | null = null;
  private lazyIconsLoading = false;
  private iconHydrateTimer: number | null = null;
  private destroyed = false;
  private sections: RailSections | null = null;
  /**
   * The drawer was folded by a narrow window (or browser zoom), not by the user.
   * Kept in storage because the fold itself is saved: the next wide window must not start without its drawer.
   */
  private foldedByWidth = readFoldedByWidth();
  private wasNarrow: boolean | null = null;
  /** Below 820 px the open drawer lies on top of the page, so it folds there and comes back with the space. */
  private readonly foldForWidth = (): void => {
    const narrow = isNarrowViewport();
    if (narrow === this.wasNarrow) return;
    this.wasNarrow = narrow;
    if (narrow ? !store.get().railCollapsed : this.foldedByWidth) {
      this.foldedByWidth = narrow;
      saveFoldedByWidth(narrow);
      store.patch({ railCollapsed: narrow });
    }
  };

  private readonly onWindowStorage = (ev: StorageEvent): void => {
    if (ev.key === FAVORITES_STORAGE_KEY || ev.key === null) {
      this.favorites = readSavedFavorites();
      this.favoritesVersion += 1;
      this.sync(store.get());
    }
    if (ev.key === SHORTCUTS_STORAGE_KEY || ev.key === null) {
      shortcutsStore.reloadFromStorage();
    }
  };

  constructor(opts: ScaleRailActions = {}) {
    this.opts = opts;
    this.favorites = readSavedFavorites();
    this.el = document.createElement('aside');
    this.el.id = 'cgs-scale-rail';
    this.el.className = 'scale-rail';
    this.el.setAttribute('aria-label', 'Workbench Activity Rail and Catalog');
    this.render();
    this.renderShortcuts();
    if (hasUnresolvedShortcutIds(shortcutsStore.getIds())) {
      this.ensureLabsCatalogLoaded();
    }
    this.scheduleShortcutGlassIconsHydration();
    this.sync(store.get());
    this.syncSoundButton(tactileSound.isEnabled());
    this.syncActivityHighlight(workspaceRouter.getActive(), store.get());
    this.unsubStore = store.subscribe((state) => this.sync(state));
    this.unsubShortcuts = shortcutsStore.subscribe(() => {
      if (hasUnresolvedShortcutIds(shortcutsStore.getIds())) {
        this.ensureLabsCatalogLoaded();
      }
      this.renderShortcuts();
      if (this.customizeOpen) this.renderShortcutPicker();
    });
    this.unsubSound = tactileSound.subscribe((enabled) => this.syncSoundButton(enabled));
    this.unsubWorkspace = workspaceRouter.subscribe((ws) =>
      this.syncActivityHighlight(ws, store.get()),
    );
    const idle = window.requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, 300));
    idle(() => {
      if (!this.destroyed) void ensureFullCatalogLoaded().catch(() => undefined);
    });
    this.unsubCatalog = subscribeCatalogLoaded(() => {
      this.lastListKey = '';
      this.lastSuitesKey = '';
      this.sync(store.get());
    });
    window.addEventListener('storage', this.onWindowStorage);
    window.addEventListener('resize', this.foldForWidth);
    this.foldForWidth();
  }

  private toggleFavorite(objectId: string): boolean {
    const nextFav = !this.favorites.has(objectId);
    if (nextFav) {
      this.favorites.add(objectId);
    } else {
      this.favorites.delete(objectId);
    }
    writeSavedFavorites(this.favorites);
    this.favoritesVersion += 1;
    uisfx.play(nextFav ? 'toggle-on' : 'toggle-off');
    this.sync(store.get());
    return nextFav;
  }

  private render(): void {
    this.el.innerHTML = `
      <nav class="rail-activity-strip" aria-label="Activity Bar">
        <div class="rail-activity-top" role="group" aria-label="Primary activities">
          <button
            type="button"
            class="rail-activity-btn active"
            data-activity="explore"
            aria-label="Explore Catalog"
            aria-pressed="true"
            data-tip-title="Explore Catalog"
            data-tip="Browse multi-scale cosmic halos, clusters, and local snapshots."
            data-tip-placement="right"
          >
            ${ACTIVITY_EXPLORE_SVG}
          </button>
          <button
            type="button"
            class="rail-activity-btn"
            data-activity="render3d"
            aria-label="3D Render Studio"
            aria-pressed="false"
            data-tip-title="3D Render Studio"
            data-tip="Focus interactive 3D volume ray-marching and camera presets."
            data-tip-placement="right"
          >
            ${ACTIVITY_RENDER3D_SVG}
          </button>
          <button
            type="button"
            class="rail-activity-btn"
            data-activity="layers"
            aria-label="Layers and Sightlines"
            aria-pressed="false"
            data-tip-title="Layers and Sightlines"
            data-tip="Toggle 3D sightline ray and inspect active physical layers."
            data-tip-placement="right"
          >
            ${ACTIVITY_LAYERS_SVG}
          </button>
          <button
            type="button"
            class="rail-activity-btn"
            data-activity="favorites"
            aria-label="Starred Favorites"
            aria-pressed="false"
            data-tip-title="Starred Favorites"
            data-tip="Filter the catalog to your bookmarked objects."
            data-tip-placement="right"
          >
            ${ACTIVITY_FAVORITES_SVG}
          </button>
          <button
            type="button"
            class="rail-activity-btn"
            data-activity="shortcuts"
            aria-label="Quick Shortcuts"
            aria-pressed="false"
            data-tip-title="Quick Shortcuts"
            data-tip="Jump to your pinned labs and customize sidebar shortcuts."
            data-tip-placement="right"
          >
            ${ACTIVITY_SHORTCUTS_SVG}
          </button>
        </div>

        <div class="rail-activity-bottom" role="group" aria-label="Workbench utilities">
          <button
            type="button"
            class="rail-activity-btn rail-utility-btn"
            data-rail-util="command-palette"
            aria-label="Command Palette"
            data-tip-title="Command Palette"
            data-tip="Search objects, labs, and workbench commands."
            data-tip-shortcut="⌘K"
            data-tip-placement="right"
          >
            ${ACTIVITY_SEARCH_SVG}
          </button>
          <button
            type="button"
            class="rail-activity-btn rail-utility-btn"
            data-rail-util="keyboard-shortcuts"
            aria-label="Keyboard Shortcuts"
            data-tip-title="Keyboard Shortcuts"
            data-tip="View all keyboard shortcuts."
            data-tip-shortcut="?"
            data-tip-placement="right"
          >
            ${ACTIVITY_KEYBOARD_SVG}
          </button>
          <button
            type="button"
            class="rail-activity-btn rail-utility-btn"
            data-rail-util="toggle-sound"
            aria-label="Enable Tactile Sound"
            aria-pressed="false"
            data-tip-title="Tactile Sound: Off"
            data-tip="Toggle subtle WebAudio micro-click feedback."
            data-tip-placement="right"
          >
            ${renderShellGlassIcon('sound-off', 22)}
          </button>
          <button
            type="button"
            class="rail-activity-btn rail-utility-btn"
            data-rail-util="toggle-theme"
            aria-label="Switch to light theme"
            data-tip-title="Switch to light theme"
            data-tip-shortcut="T"
            data-tip-placement="right"
          >
            ${renderShellGlassIcon('theme-light', 22)}
          </button>
          <button
            type="button"
            class="rail-activity-btn rail-utility-btn"
            data-rail-util="open-docs"
            aria-label="Documentation Portal"
            data-tooltip="Open Documentation"
            data-tip-placement="right"
          >
            ${ACTIVITY_DOCS_SVG}
          </button>
          <button
            type="button"
            class="rail-activity-btn rail-utility-btn"
            data-rail-util="open-help"
            aria-label="Help and Guide"
            data-tip-title="Help and Guide"
            data-tip="Open Quickstart documentation and data credits."
            data-tip-placement="right"
          >
            ${ACTIVITY_HELP_SVG}
          </button>
          <button
            type="button"
            class="rail-activity-btn rail-utility-btn"
            data-rail-util="open-settings"
            aria-label="Settings"
            data-tip-title="Settings"
            data-tip="Configure appearance, accents, audio, and compute preferences."
            data-tip-shortcut="⌘,"
            data-tip-placement="right"
          >
            ${ACTIVITY_SETTINGS_SVG}
          </button>
        </div>
      </nav>

      <div class="rail-drawer rail-hide-collapsed">
        <div class="rail-scale-header">
          <div class="rail-scale-pills" data-slot="scales" role="group" aria-label="Cosmic scales"></div>
        </div>

        <div class="rail-body">
          <section class="rail-selector-panel" aria-label="Object selector">
            <input
              type="search"
              class="studio-input"
              data-slot="object-search"
              placeholder="Search halo, suite, cluster…"
              data-tip-title="Filter Atlas Objects"
              data-tip="Filter objects by subhalo ID, simulation suite, name, or mass. Press Esc to clear."
              data-tip-placement="right"
              aria-label="Filter objects"
            />

            <div class="rail-filter-bar" data-slot="filter-bar">
              <select
                class="rail-select"
                data-suite-filter
                data-slot="suite-select"
                data-tip-title="Filter by Simulation Suite"
                data-tip="Restrict objects to a specific hydrodynamic suite."
                data-tip-placement="right"
                aria-label="Filter by simulation suite"
              >
                <option value="ALL">All Suites</option>
              </select>
              <button
                type="button"
                class="rail-saved-btn suite-pill-saved"
                data-favorites-toggle
                data-suite="${FAVORITES_DATA_SUITE}"
                data-slot="favorites-toggle"
                aria-pressed="false"
                data-tip-title="Bookmarked Saved Objects"
                data-tip="Toggle cross-scale view of your starred favorite halos, clusters, and local snapshots."
                data-tip-placement="right"
              >${renderRailFavoritesSvg()}<span>Saved (0)</span></button>
            </div>

            <div class="rail-param-bar" data-slot="param-bar">
              <select
                class="rail-select"
                data-slot="mass-select"
                data-tip-title="Filter by Mass Regime"
                data-tip="Filter objects by stellar or virial halo mass band."
                data-tip-placement="right"
                aria-label="Filter by mass"
              >
                <option value="ALL">All Masses</option>
              </select>
              <select
                class="rail-sort-select"
                data-slot="sort-select"
                data-tip-title="Sort Atlas Objects"
                data-tip="Order catalog objects by default curated sequence, mass, redshift, or name."
                aria-label="Sort objects"
              >
                <option value="default">Default</option>
                <option value="mass-desc">Mass ↓</option>
                <option value="mass-asc">Mass ↑</option>
                <option value="redshift-desc">Redshift ↓</option>
                <option value="name-asc">Name</option>
              </select>
            </div>

            <div class="rail-object-picker-row">
              <select
                class="rail-object-select"
                data-slot="object-select"
                aria-label="Select catalog object"
              ></select>
            </div>

            <div class="rail-objects-header">
              <span class="rail-object-count" data-slot="object-count" aria-live="polite" aria-atomic="true"></span>
              <div class="rail-header-actions">
                <button
                  type="button"
                  class="rail-text-btn"
                  data-action="reset-filters"
                  hidden
                  aria-label="Reset object filters"
                >Reset</button>
                <button
                  type="button"
                  class="rail-text-btn"
                  data-action="toggle-browse"
                  aria-expanded="false"
                  aria-controls="rail-browse-listbox"
                >Browse</button>
              </div>
            </div>

            <div
              id="rail-browse-listbox"
              class="rail-object-list"
              data-slot="object-list"
              role="listbox"
              aria-label="Catalog objects"
              hidden
            ></div>

            <div class="rail-active-card" data-slot="active-card" aria-label="Active object summary"></div>

            <div class="rail-data-sources" data-slot="data-sources">
              <button
                type="button"
                class="rail-dreams-btn"
                data-action="open-dreams"
                data-tooltip="Browse DREAMS suites (Globus access per user) or open local DREAMS snapshots"
                data-tip-placement="right"
              >${renderShellGlassIcon('status-orbit', 15)}<span>DREAMS Project</span></button>
            </div>
          </section>

          <section class="rail-quick-shortcuts" data-slot="shortcuts-section" aria-label="Quick Shortcuts">
            <div class="rail-shortcuts-head-row">
              <span class="rail-shortcuts-head">Quick Shortcuts</span>
              <button
                type="button"
                class="rail-text-btn rail-customize-btn"
                data-action="customize-shortcuts"
                aria-expanded="false"
                aria-controls="rail-shortcuts-customizer"
                data-tip-title="Customize Quick Shortcuts"
                data-tip="Pin or unpin any of the ${LABS_HUB_COUNT} registered labs to your sidebar."
                data-tip-placement="right"
              >Customize</button>
            </div>
            <div class="rail-shortcuts-grid" data-slot="shortcuts-grid"></div>
            <div
              id="rail-shortcuts-customizer"
              class="rail-shortcuts-customizer"
              data-slot="shortcuts-customizer"
              hidden
            >
              <input
                type="search"
                class="studio-input rail-shortcuts-search"
                data-slot="shortcuts-search"
                placeholder="Filter ${LABS_HUB_COUNT} labs…"
                aria-label="Filter labs to pin"
              />
              <div class="rail-customizer-meta">
                <span class="rail-customizer-count" data-slot="shortcuts-pinned-count"></span>
                <div class="rail-customizer-actions">
                  <button
                    type="button"
                    class="rail-text-btn"
                    data-action="reset-shortcuts"
                    aria-label="Reset quick shortcuts to defaults"
                  >Reset</button>
                  <button
                    type="button"
                    class="rail-text-btn"
                    data-action="close-customizer"
                    aria-label="Close shortcut customizer"
                  >Done</button>
                </div>
              </div>
              <div
                class="rail-shortcuts-picker-list"
                data-slot="shortcuts-picker-list"
                role="group"
                aria-label="Available labs"
              ></div>
            </div>
          </section>
        </div>
        <div data-slot="rail-sections"></div>
      </div>
    `;

    this.sections = new RailSections(this.el.querySelector('[data-slot="rail-sections"]')!);
    this.scalesWrap = this.el.querySelector('[data-slot="scales"]')!;
    this.suiteSelect = this.el.querySelector('[data-suite-filter]')!;
    this.massSelect = this.el.querySelector('[data-slot="mass-select"]')!;
    this.savedToggleBtn = this.el.querySelector('[data-favorites-toggle]')!;
    this.objectSelect = this.el.querySelector('[data-slot="object-select"]')!;
    this.objectListEl = this.el.querySelector('[data-slot="object-list"]')!;
    this.objectCountEl = this.el.querySelector('[data-slot="object-count"]')!;
    this.resetFiltersBtn = this.el.querySelector('[data-action="reset-filters"]')!;
    this.browseToggleBtn = this.el.querySelector('[data-action="toggle-browse"]')!;
    this.activeCardEl = this.el.querySelector('[data-slot="active-card"]')!;
    this.searchInput = this.el.querySelector('[data-slot="object-search"]')!;
    this.sortSelect = this.el.querySelector('[data-slot="sort-select"]')!;
    this.shortcutsSectionEl = this.el.querySelector('[data-slot="shortcuts-section"]')!;
    this.shortcutsGridEl = this.el.querySelector('[data-slot="shortcuts-grid"]')!;
    this.customizeBtn = this.el.querySelector('[data-action="customize-shortcuts"]')!;
    this.customizerEl = this.el.querySelector('[data-slot="shortcuts-customizer"]')!;
    this.shortcutsSearchInput = this.el.querySelector('[data-slot="shortcuts-search"]')!;
    this.shortcutsCountEl = this.el.querySelector('[data-slot="shortcuts-pinned-count"]')!;
    this.resetShortcutsBtn = this.el.querySelector('[data-action="reset-shortcuts"]')!;
    this.shortcutsPickerListEl = this.el.querySelector('[data-slot="shortcuts-picker-list"]')!;
    this.themeToggleBtn = this.el.querySelector('[data-rail-util="toggle-theme"]')!;
    this.soundToggleBtn = this.el.querySelector('[data-rail-util="toggle-sound"]')!;

    this.el.querySelectorAll<HTMLButtonElement>('[data-activity]').forEach((btn) => {
      const section = btn.dataset.activity as ActivityRailSection;
      this.activityBtns.set(section, btn);
      btn.addEventListener('click', () => this.handleActivityClick(section));
    });

    this.el.querySelector('[data-rail-util="command-palette"]')?.addEventListener('click', () => {
      tactileSound.playClick();
      store.closeAllModals();
      store.patch({ paletteOpen: true });
    });

    this.el.querySelector('[data-rail-util="keyboard-shortcuts"]')?.addEventListener('click', () => {
      tactileSound.playClick();
      store.openHelp('shortcuts');
    });

    this.soundToggleBtn.addEventListener('click', () => {
      const next = tactileSound.toggle();
      this.syncSoundButton(next);
    });

    this.themeToggleBtn.addEventListener('click', () => {
      tactileSound.playClick();
      const cur = store.get().theme;
      store.patch({ theme: cur === 'dark' ? 'light' : 'dark' });
    });

    this.el.querySelector('[data-rail-util="open-docs"]')?.addEventListener('click', () => {
      tactileSound.playClick();
      if (this.opts.onOpenDocs) {
        this.opts.onOpenDocs();
      } else {
        window.open(
          toServerAssetUrl(isTauriRuntime() ? '/docs/?desktop=1' : '/docs/'),
          '_blank',
          'noopener,noreferrer',
        );
      }
    });

    this.el.querySelector('[data-rail-util="open-help"]')?.addEventListener('click', () => {
      tactileSound.playClick();
      store.openHelp('quickstart');
    });

    this.el.querySelector('[data-rail-util="open-settings"]')?.addEventListener('click', () => {
      tactileSound.playClick();
      this.opts.onOpenSettings?.();
    });

    this.el.querySelector('[data-action="open-dreams"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      if (this.opts.onOpenDreams) {
        this.opts.onOpenDreams();
      } else {
        store.patch({ hdf5ModalOpen: true, hdf5ModalTab: 'dreams' });
      }
    });

    const hydrateCatalog = () => {
      void ensureFullCatalogLoaded();
    };
    this.searchInput.addEventListener('focus', hydrateCatalog, { once: true });
    this.suiteSelect.addEventListener('pointerdown', hydrateCatalog, { once: true });
    this.suiteSelect.addEventListener('focus', hydrateCatalog, { once: true });
    this.massSelect.addEventListener('pointerdown', hydrateCatalog, { once: true });
    this.massSelect.addEventListener('focus', hydrateCatalog, { once: true });
    this.sortSelect.addEventListener('pointerdown', hydrateCatalog, { once: true });
    this.sortSelect.addEventListener('focus', hydrateCatalog, { once: true });
    this.objectSelect.addEventListener('pointerdown', hydrateCatalog, { once: true });
    this.objectSelect.addEventListener('focus', hydrateCatalog, { once: true });

    this.searchInput.addEventListener('input', () => {
      hydrateCatalog();
      this.clearSearchDebounce();
      const nextQuery = this.searchInput.value;
      this.searchDebounceTimer = window.setTimeout(() => {
        this.searchDebounceTimer = null;
        store.patch({ searchQuery: nextQuery });
      }, 80);
    });

    // Two-stage Esc: 1st Esc clears active search text (keeping focus); 2nd Esc blurs input
    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        void this.openFirstMatch();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (this.searchInput.value.length > 0) {
          this.clearSearchDebounce();
          this.searchInput.value = '';
          store.patch({ searchQuery: '' });
          uisfx.play('click');
        } else {
          this.searchInput.blur();
        }
      }
    });

    this.sortSelect.addEventListener('change', () => {
      uisfx.play('select');
      store.patch({ sortBy: this.sortSelect.value as CatalogSortId });
    });

    this.suiteSelect.addEventListener('change', () => {
      if (this.suiteSelect.getAttribute('aria-disabled') === 'true') {
        this.suiteSelect.value = 'ALL';
        return;
      }
      uisfx.play('select');
      store.patch({ suiteFilter: this.suiteSelect.value });
    });

    this.massSelect.addEventListener('change', () => {
      if (this.massSelect.getAttribute('aria-disabled') === 'true') {
        this.massSelect.value = 'ALL';
        return;
      }
      uisfx.play('select');
      this.massBand = this.massSelect.value as MassBandId;
      this.sync(store.get());
    });

    this.savedToggleBtn.addEventListener('click', () => {
      if (this.savedToggleBtn.getAttribute('aria-disabled') === 'true') return;
      const current = store.get();
      const nextFilter = isFavoritesFilter(current.suiteFilter) ? 'ALL' : SAVED_SUITE_FILTER;
      this.massBand = 'ALL';
      uisfx.play('select');
      store.patch({ suiteFilter: nextFilter });
    });

    this.objectSelect.addEventListener('change', () => {
      const selectedId = this.objectSelect.value;
      const target = this.filteredObjects.find((o) => o.id === selectedId);
      if (!target) return;
      uisfx.play('select');
      store.selectObject(target);
    });

    this.resetFiltersBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.clearSearchDebounce();
      this.massBand = 'ALL';
      // Reset clears filters inside the current view; Saved stays on.
      const keepSaved = isFavoritesFilter(store.get().suiteFilter);
      store.patch({ searchQuery: '', suiteFilter: keepSaved ? store.get().suiteFilter : 'ALL', sortBy: 'default' });
      this.sync(store.get());
    });

    this.objectListEl.addEventListener(
      'scroll',
      () => {
        if (!this.vl || this.vlRaf) return;
        this.vlRaf = requestAnimationFrame(() => {
          this.vlRaf = 0;
          this.renderWindow();
        });
      },
      { passive: true },
    );

    this.browseToggleBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.browseExpanded = !this.browseExpanded;
      if (this.browseExpanded) {
        void ensureFullCatalogLoaded();
      }
      this.sync(store.get());
    });

    this.customizeBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.setCustomizeOpen(!this.customizeOpen);
    });

    this.el.querySelector('[data-action="close-customizer"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.setCustomizeOpen(false);
    });

    this.resetShortcutsBtn.addEventListener('click', () => {
      const hadFocus =
        typeof document !== 'undefined' && document.activeElement === this.resetShortcutsBtn;
      uisfx.play('click');
      shortcutsStore.resetDefaults();
      if (hadFocus && this.resetShortcutsBtn.disabled) {
        this.shortcutsSearchInput.focus({ preventScroll: true });
      }
    });

    this.shortcutsSearchInput.addEventListener('input', () => {
      this.shortcutFilterQuery = this.shortcutsSearchInput.value;
      this.renderShortcutPicker();
    });

    this.shortcutsSearchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (this.shortcutsSearchInput.value.length > 0) {
          this.shortcutsSearchInput.value = '';
          this.shortcutFilterQuery = '';
          this.renderShortcutPicker();
        } else {
          this.setCustomizeOpen(false);
          this.customizeBtn.focus();
        }
      }
    });
  }

  private clearSearchDebounce(): void {
    if (this.searchDebounceTimer !== null) {
      window.clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
  }

  private handleActivityClick(section: ActivityRailSection): void {
    const st = store.get();
    if (section === 'favorites' && !this.savedToggleRule(st).enabled) {
      return;
    }
    tactileSound.playTab();
    this.activeActivity = section;
    this.updateActivityButtons();

    switch (section) {
      case 'explore':
        if (workspaceRouter.getActive() !== 'cgm') {
          this.opts.onSelectWorkspace?.('cgm');
        }
        if (st.railCollapsed) {
          store.patch({ railCollapsed: false });
        }
        if (isFavoritesFilter(st.suiteFilter)) {
          store.patch({ suiteFilter: 'ALL' });
        }
        this.searchInput.focus();
        break;
      case 'render3d':
        if (workspaceRouter.getActive() !== 'cgm') {
          this.opts.onSelectWorkspace?.('cgm');
        }
        if (!st.railCollapsed) {
          store.patch({ railCollapsed: true });
        }
        break;
      case 'layers':
        if (workspaceRouter.getActive() !== 'cgm') {
          this.opts.onSelectWorkspace?.('cgm');
        }
        if (this.opts.onFocusLayers) {
          this.opts.onFocusLayers();
        } else {
          store.updateLayers({ sightline: !st.layers.sightline });
        }
        break;
      case 'favorites': {
        if (!this.savedToggleRule(st).enabled) break;
        if (st.railCollapsed) {
          store.patch({ railCollapsed: false });
        }
        const nextFilter = isFavoritesFilter(st.suiteFilter) ? 'ALL' : SAVED_SUITE_FILTER;
        store.patch({ suiteFilter: nextFilter });
        break;
      }
      case 'shortcuts':
        if (workspaceRouter.getActive() !== 'cgm') {
          this.opts.onSelectWorkspace?.('cgm');
        }
        if (st.railCollapsed) {
          store.patch({ railCollapsed: false });
        }
        if (typeof this.shortcutsSectionEl?.scrollIntoView === 'function') {
          const reduceMotion =
            (typeof window !== 'undefined' &&
              typeof window.matchMedia === 'function' &&
              window.matchMedia('(prefers-reduced-motion: reduce)').matches) ||
            Boolean(settingsStore.get().reducedMotion);
          this.shortcutsSectionEl.scrollIntoView({
            behavior: reduceMotion ? 'auto' : 'smooth',
            block: 'nearest',
          });
        }
        break;
    }
  }

  private updateActivityButtons(): void {
    for (const [key, btn] of this.activityBtns) {
      const isActive = key === this.activeActivity;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }
  }

  private syncActivityHighlight(ws: WorkspaceId, state: StudioState): void {
    if (isFavoritesFilter(state.suiteFilter)) {
      this.activeActivity = 'favorites';
    } else if (ws === 'cgm' && state.railCollapsed) {
      this.activeActivity = 'render3d';
    } else if (ws !== 'cgm') {
      this.activeActivity = state.railCollapsed ? null : 'explore';
    } else if (
      this.activeActivity === null ||
      this.activeActivity === 'favorites' ||
      this.activeActivity === 'render3d'
    ) {
      this.activeActivity = 'explore';
    }
    this.updateActivityButtons();
  }

  private syncSoundButton(enabled: boolean): void {
    if (!this.soundToggleBtn) return;
    this.soundToggleBtn.innerHTML = renderShellGlassIcon(enabled ? 'sound-on' : 'sound-off', 22);
    this.soundToggleBtn.classList.toggle('is-on', enabled);
    this.soundToggleBtn.setAttribute('aria-pressed', String(enabled));
    const label = enabled ? 'Disable Tactile Sound' : 'Enable Tactile Sound';
    this.soundToggleBtn.setAttribute('aria-label', label);
    this.soundToggleBtn.dataset.tipTitle = enabled ? 'Tactile Sound: On' : 'Tactile Sound: Off';
  }

  private syncThemeButton(theme: StudioState['theme']): void {
    if (!this.themeToggleBtn) return;
    const isDark = theme === 'dark';
    const label = isDark ? 'Switch to light theme' : 'Switch to dark theme';
    this.themeToggleBtn.innerHTML = renderShellGlassIcon(isDark ? 'theme-light' : 'theme-dark', 22);
    this.themeToggleBtn.setAttribute('aria-label', label);
    this.themeToggleBtn.dataset.tipTitle = label;
  }

  private setCustomizeOpen(open: boolean): void {
    const focusInside = !open && this.customizerEl.contains(document.activeElement);
    this.customizeOpen = open;
    if (open && !this.customizerCssLoaded) {
      this.customizerCssLoaded = true;
      void import('../styles/rail-shortcuts-customizer.css').catch(() => {
        this.customizerCssLoaded = false;
      });
    }
    this.customizerEl.hidden = !open;
    this.customizeBtn.setAttribute('aria-expanded', String(open));
    this.customizeBtn.textContent = open ? 'Close' : 'Customize';
    if (open) {
      this.renderShortcutPicker();
      this.shortcutsSearchInput.focus();
    } else if (focusInside) {
      this.customizeBtn.focus();
    }
  }

  private launchLabEntry(entry: LabHubEntry): void {
    uisfx.play('popover-open');
    const actionKey: LabHubActionKey = entry.actionKey;
    const handler = this.opts.labActions?.[actionKey];
    if (handler) {
      handler();
      return;
    }
    // Backwards-compatible fallbacks if instantiated with individual callbacks
    switch (actionKey) {
      case 'onOpenVoigtLab':
        this.opts.onOpenVoigtLab?.();
        break;
      case 'onOpenIonZoom':
        this.opts.onOpenIonZoom?.();
        break;
      case 'onOpenBlindFinder':
        this.opts.onOpenBlindFinder?.();
        break;
      case 'onOpenMultiSimCompare':
        this.opts.onOpenMultiSimCompare?.();
        break;
      case 'onOpenRemoteCompute':
        this.opts.onOpenRemoteCompute?.();
        break;
      default:
        this.opts.onOpenLabsHub?.();
        break;
    }
  }

  private renderShortcuts(): void {
    const pinnedEntries = shortcutsStore.getEntries();
    const frag = document.createDocumentFragment();

    const getToolkitGlassIcon = this.lazyToolkitIconsMod?.getToolkitGlassIcon;
    const hasToolkitGlassIcon = this.lazyToolkitIconsMod?.hasToolkitGlassIcon;
    const getLabGlassIcon = this.lazyLabIconsMod?.getLabGlassIcon;

    for (const entry of pinnedEntries) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rail-shortcut-btn';
      btn.dataset.shortcut = entry.id;
      btn.dataset.tipTitle = entry.title;
      btn.dataset.tip = entry.description;
      btn.dataset.tipPlacement = 'right';
      const shortcutIcon =
        hasToolkitGlassIcon && getToolkitGlassIcon && hasToolkitGlassIcon(entry.id)
          ? getToolkitGlassIcon(entry.id, 16)
          : ((getLabGlassIcon ? getLabGlassIcon(entry.id, 16, 'rail') : null) ??
              renderShellGlassIcon(mapLabShortcutGlassIcon(entry.icon), 16, 'rail-shortcut-icon'));
      btn.innerHTML = `${shortcutIcon}<span>${escapeHtml(entry.title)}</span>`;
      btn.addEventListener('click', () => this.launchLabEntry(entry));
      frag.appendChild(btn);
    }

    replaceChildrenKeepingFocus(this.shortcutsGridEl, frag, 'data-shortcut');
  }

  private ensureLabsCatalogLoaded(): void {
    if (this.lazyLabsCatalogMod || this.lazyLabsCatalogLoading) return;
    this.lazyLabsCatalogLoading = true;
    void import('../data/labsHubCatalog')
      .then((mod) => {
        this.lazyLabsCatalogMod = mod;
        this.lazyLabsCatalogLoading = false;
        if (this.destroyed) return;
        this.renderShortcuts();
        if (this.customizeOpen) this.renderShortcutPicker();
      })
      .catch(() => {
        this.lazyLabsCatalogLoading = false;
      });
  }

  private scheduleShortcutGlassIconsHydration(): void {
    if (this.lazyIconsLoading || (this.lazyLabIconsMod && this.lazyToolkitIconsMod)) return;
    if (typeof window === 'undefined') return;
    this.iconHydrateTimer = window.setTimeout(() => {
      this.iconHydrateTimer = null;
      if (this.destroyed || this.lazyIconsLoading) return;
      this.lazyIconsLoading = true;
      void Promise.all([
        import('../icons/labGlassIcons'),
        import('../icons/toolkitGlassIcons'),
      ])
        .then(([labIcons, toolkitIcons]) => {
          this.lazyLabIconsMod = labIcons;
          this.lazyToolkitIconsMod = toolkitIcons;
          this.lazyIconsLoading = false;
          if (this.destroyed) return;
          this.renderShortcuts();
        })
        .catch(() => {
          this.lazyIconsLoading = false;
        });
    }, 200);
  }

  private renderShortcutPicker(): void {
    const pinnedCount = shortcutsStore.getIds().length;
    this.shortcutsCountEl.textContent = `${pinnedCount} pinned`;
    this.resetShortcutsBtn.disabled = shortcutsStore.isDefault();

    if (!this.lazyLabsCatalogMod) {
      this.ensureLabsCatalogLoaded();
      this.shortcutsPickerListEl.innerHTML =
        '<div class="rail-empty-state">Loading labs catalog…</div>';
      return;
    }

    const matches = this.lazyLabsCatalogMod.filterLabsHubEntries(
      this.lazyLabsCatalogMod.LABS_HUB_CATALOG,
      'all',
      this.shortcutFilterQuery,
    );
    const frag = document.createDocumentFragment();

    if (matches.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'rail-empty-state';
      empty.textContent = 'No labs match this filter.';
      frag.appendChild(empty);
    } else {
      for (const entry of matches) {
        const pinned = shortcutsStore.isPinned(entry.id);
        const row = document.createElement('button');
        row.type = 'button';
        row.className = `rail-shortcut-pick${pinned ? ' is-pinned' : ''}`;
        row.setAttribute('role', 'checkbox');
        row.setAttribute('aria-checked', String(pinned));
        row.dataset.pinLab = entry.id;
        const catLabel = CATEGORY_SHORT_LABELS[entry.category] ?? entry.category;
        row.innerHTML = `
          <span class="rail-pick-check" aria-hidden="true">${pinned ? CHECK_MARK_SVG : ''}</span>
          <span class="rail-pick-text">
            <span class="rail-pick-title">${escapeHtml(entry.title)}</span>
            <span class="rail-pick-cat">${escapeHtml(catLabel)}</span>
          </span>
        `;
        row.addEventListener('click', () => {
          const nextPinned = shortcutsStore.toggle(entry.id);
          uisfx.play(nextPinned ? 'toggle-on' : 'toggle-off');
        });
        frag.appendChild(row);
      }
    }

    replaceChildrenKeepingFocus(this.shortcutsPickerListEl, frag, 'data-pin-lab');
  }

  private renderActiveObjectCard(obj: CosmicObject): void {
    const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
    const isFav = this.favorites.has(obj.id);
    const cardKey = `${obj.id}|${isFav}|${isLocal}|${obj.name}|${obj.suite}|${obj.reader ?? ''}|${obj.redshift}|${obj.massLabel}|${obj.provenance?.time ?? ''}`;
    if (cardKey === this.lastActiveCardKey) return;
    this.lastActiveCardKey = cardKey;

    const safeName = escapeHtml(obj.name);
    const safeSuite = escapeHtml(shortSuiteLabel(obj.reader ?? obj.suite));
    const fullSuite = escapeHtml(
      obj.reader && obj.reader !== obj.suite ? `${obj.suite} (${obj.reader})` : (obj.reader ?? obj.suite),
    );
    const suiteMetricLabel = obj.reader ? 'Reader' : 'Suite';
    const formattedMass = formatCatalogMassHtml(obj.massLabel);
    // Real simulation objects say what they are: family, code, physics, time, cells, paper, licence.
    const prov = obj.provenance;
    const suiteVal = safeSuite;
    const suiteTip = prov ? escapeHtml(`${prov.family} (${obj.suite}): ${prov.physics}`) : fullSuite;
    const timeMetric = prov
      ? `<span class="rail-metric-label">Time</span>
          <span class="rail-metric-val" data-tooltip="${escapeHtml(prov.time)}">${escapeHtml(prov.time)}</span>`
      : `<span class="rail-metric-label">Redshift</span>
          <span class="rail-metric-val cgs-math"><var class="cgs-var">z</var> = ${obj.redshift.toFixed(1)}</span>`;
    // Seven digits do not fit the column (2,097,152 wrapped): millions are shown as 2.10 M, the exact count is in the tooltip.
    const cellsExact = obj.cells.toLocaleString('en-US');
    const cellsVal = obj.cells >= 1e6 ? `${(obj.cells / 1e6).toFixed(2)} M` : cellsExact;
    // A 'LicenseRef-...' value marks a publisher that states no licence: say so in words, the terms are in USEOFDATA.md.
    const noLicence = !!prov && prov.licence.startsWith('LicenseRef-');
    const licenceVal = prov ? (noLicence ? 'None stated' : prov.licence) : '';
    const licenceTip = prov
      ? noLicence
        ? `${prov.paper}. The publisher states no licence; its data terms are quoted in USEOFDATA.md.`
        : prov.paper
      : '';
    const provMetrics = prov
      ? `
        <div class="rail-metric">
          <span class="rail-metric-label">Cells</span>
          <span class="rail-metric-val" data-tooltip="${cellsExact} cells">${cellsVal}</span>
        </div>
        <div class="rail-metric">
          <span class="rail-metric-label">Licence</span>
          <span class="rail-metric-val" data-tooltip="${escapeHtml(licenceTip)}">${escapeHtml(licenceVal)}</span>
        </div>
        <div class="rail-metric rail-metric-wide">
          <span class="rail-metric-label">Code</span>
          <span class="rail-metric-val" data-tooltip="${escapeHtml(prov.physics)}">${escapeHtml(prov.code)}</span>
        </div>`
      : '';

    const frag = document.createDocumentFragment();
    const head = document.createElement('div');
    head.className = 'rail-active-head';
    head.innerHTML = `
        <span class="rail-active-name" data-tooltip="${safeName}">${isLocal ? `${renderHexLocalSvg()} ` : ''}${safeName}</span>
        <button
          type="button"
          class="rail-fav-btn rail-active-fav${isFav ? ' is-fav' : ''}"
          data-action="toggle-active-fav"
          aria-pressed="${isFav}"
          aria-label="${isFav ? `Remove ${safeName} from saved objects` : `Save ${safeName} to favorites`}"
          data-tooltip="${isFav ? 'Remove from Saved' : 'Bookmark to Saved'}"
          data-tip-shortcut="F"
        >${isFav ? renderStarFilledSvg() : renderStarOutlineSvg()}</button>
    `;

    const metrics = document.createElement('div');
    metrics.className = prov ? 'rail-active-metrics is-sim' : 'rail-active-metrics';
    metrics.innerHTML = `
        <div class="rail-metric">
          <span class="rail-metric-label">${suiteMetricLabel}</span>
          <span class="rail-metric-val" data-tooltip="${suiteTip}">${suiteVal}</span>
        </div>
        <div class="rail-metric">
          ${timeMetric}
        </div>
        <div class="rail-metric">
          <span class="rail-metric-label">${obj.massLabel.startsWith('L =') ? 'Box' : Number.isFinite(objectLogMass(obj)) ? 'Mass' : 'Type'}</span>
          <span class="rail-metric-val">${formattedMass}</span>
        </div>${provMetrics}
    `;

    head
      .querySelector<HTMLButtonElement>('[data-action="toggle-active-fav"]')
      ?.addEventListener('click', () => {
        this.toggleFavorite(obj.id);
      });

    frag.appendChild(head);
    frag.appendChild(metrics);
    replaceChildrenKeepingFocus(this.activeCardEl, frag, 'data-action');
  }

  /** Deduplicated union of local HDF5 snapshots and loaded catalog objects (local wins on ID match). */
  private collectRailObjects(state: StudioState): CosmicObject[] {
    if (state.nativeSnapshots.length === 0) return CATALOG_OBJECTS;
    const seen = new Set<string>();
    const out: CosmicObject[] = [];
    for (const obj of state.nativeSnapshots) {
      if (seen.has(obj.id)) continue;
      seen.add(obj.id);
      out.push(obj);
    }
    for (const obj of CATALOG_OBJECTS) {
      if (seen.has(obj.id)) continue;
      seen.add(obj.id);
      out.push(obj);
    }
    return out;
  }

  /** Enter in the search box: the object with exactly that number or name, else the first match in the list. */
  private async openFirstMatch(): Promise<void> {
    const typed = this.searchInput.value;
    const q = typed.trim().toLowerCase();
    if (!q) return;
    await ensureFullCatalogLoaded().catch(() => undefined);
    if (this.searchInput.value !== typed) return;
    this.clearSearchDebounce();
    store.patch({ searchQuery: typed });
    const hit =
      this.filteredObjects.find((o) => [o.id, o.rawId, o.name].some((v) => v?.toLowerCase() === q)) ??
      this.filteredObjects[0];
    if (!hit) return;
    uisfx.play('select');
    store.selectObject(hit);
  }

  /** Saved-toggle rule for controls synced outside the list view (the activity rail shows when collapsed). */
  private savedToggleRule(state: StudioState): ControlRule {
    const savedCount = this.collectRailObjects(state).filter((o) => this.favorites.has(o.id)).length;
    return pickerControlRules({
      scale: state.activeScale,
      isSavedMode: isFavoritesFilter(state.suiteFilter),
      savedCount,
      distinctRedshifts: 0,
    }).savedToggle;
  }

  private sync(state: StudioState): void {
    this.el.classList.toggle('collapsed', state.railCollapsed);
    this.syncThemeButton(state.theme);
    this.syncActivityHighlight(workspaceRouter.getActive(), state);

    const isSavedMode = isFavoritesFilter(state.suiteFilter);
    const scaleChanged = this.lastScale !== null && this.lastScale !== state.activeScale;
    if (scaleChanged && !isSavedMode && this.searchDebounceTimer !== null) {
      this.clearSearchDebounce();
    }
    if (this.searchDebounceTimer === null && this.searchInput.value !== state.searchQuery) {
      this.searchInput.value = state.searchQuery;
    }

    // Reset mass band when switching scale or toggling Saved mode
    if (
      scaleChanged ||
      (this.lastSavedMode !== null && this.lastSavedMode !== isSavedMode)
    ) {
      this.massBand = 'ALL';
    }
    this.lastScale = state.activeScale;
    this.lastSavedMode = isSavedMode;

    const allObjects = this.collectRailObjects(state);
    const nativeSig = JSON.stringify(
      state.nativeSnapshots.map((s) => [
        s.id,
        s.scale,
        s.suite,
        s.name,
        s.redshift,
        s.massLabel,
        s.mstar ?? null,
        s.m200c ?? null,
        s.reader ?? null,
        s.hdf5Path ?? null,
      ]),
    );

    // 4-column scale switcher: counts come from the loaded catalog plus Local HDF5 snapshots
    const scalesKey = `${state.activeScale}|${state.railCollapsed}|${isFullCatalogLoaded()}|${CATALOG_OBJECTS.length}|${nativeSig}`;
    if (scalesKey !== this.lastScalesKey) {
      this.lastScalesKey = scalesKey;
      const scalesFrag = document.createDocumentFragment();
      for (const scaleId of SCALE_ORDER) {
        const meta = SCALES[scaleId];
        const scaleCount = allObjects.filter((o) => o.scale === scaleId).length;
        const isActive = state.activeScale === scaleId;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `rail-scale-pill${isActive ? ' active' : ''}`;
        btn.dataset.scale = scaleId;
        btn.setAttribute('aria-pressed', String(isActive));
        const tipInfo = SCALE_TOOLTIPS[scaleId];
        btn.dataset.tipTitle = tipInfo.title;
        btn.dataset.tip = isFullCatalogLoaded()
          ? `${tipInfo.body} (${scaleObjectLabel(scaleId, scaleCount)})`
          : tipInfo.body;
        btn.dataset.tipPhysics = tipInfo.physics;
        btn.dataset.tipShortcut = tipInfo.shortcut;
        btn.dataset.tipPlacement = 'right';

        btn.innerHTML = `<span class="scale-badge">${meta.id}</span>`;

        btn.addEventListener('click', () => this.selectScale(scaleId));
        scalesFrag.appendChild(btn);
      }
      replaceChildrenKeepingFocus(this.scalesWrap, scalesFrag, 'data-scale');
    }

    const favActivityBtn = this.activityBtns.get('favorites');
    if (favActivityBtn) {
      applyControlRule(
        favActivityBtn,
        this.savedToggleRule(state),
        'Starred Favorites',
        'Filter the catalog to your bookmarked objects.',
      );
    }

    if (state.railCollapsed) return;

    const allForScale = allObjects.filter((obj) => obj.scale === state.activeScale);

    const suiteKeys = collectSuiteKeys(allForScale);

    const viewKey = `${state.activeScale}|${state.suiteFilter}|${this.massBand}|${state.searchQuery}|${state.sortBy}`;
    const listKey = `${viewKey}|${isFullCatalogLoaded()}|${CATALOG_OBJECTS.length}|${nativeSig}|${state.activeObject.id}|fav:${this.favoritesVersion}|browse:${this.browseExpanded}`;
    if (listKey === this.lastListKey) return;
    const preserveScroll = viewKey === this.lastViewKey;
    const prevScrollTop = preserveScroll ? this.objectListEl.scrollTop : 0;
    this.lastListKey = listKey;
    this.lastViewKey = viewKey;

    const view = resolvePickerView(allObjects, {
      scale: state.activeScale,
      suiteFilter: state.suiteFilter,
      searchQuery: state.searchQuery,
      massBand: this.massBand,
      sortBy: state.sortBy,
      favoritesOnly: isSavedMode,
      favorites: this.favorites,
    });
    const { rules, savedCount } = view;
    const filtered = view.objects;
    this.filteredObjects = filtered;

    const hasMass = scaleHasMass(state.activeScale);
    this.searchInput.placeholder = hasMass ? 'Search halo, suite, cluster…' : 'Search box, suite…';
    this.searchInput.dataset.tip = hasMass
      ? 'Filter objects by subhalo ID, simulation suite, name, or mass. Press Esc to clear.'
      : 'Filter simulation boxes by name, suite, or ID. Press Esc to clear.';

    // Sync scale-aware Mass <select> options
    if (this.lastMassScale !== state.activeScale) {
      this.lastMassScale = state.activeScale;
      const massFrag = document.createDocumentFragment();
      for (const optDef of getMassBandOptions(state.activeScale)) {
        const opt = document.createElement('option');
        opt.value = optDef.id;
        opt.textContent = optDef.label;
        massFrag.appendChild(opt);
      }
      this.massSelect.innerHTML = '';
      this.massSelect.appendChild(massFrag);
    }
    if (this.massSelect.value !== view.massBand) {
      this.massSelect.value = view.massBand;
    }
    applyControlRule(
      this.massSelect,
      rules.massFilter,
      state.activeScale === 'ICM' ? 'Filter by Halo Mass $M_{200c}$' : 'Filter by Stellar Mass $M_\\star$',
      state.activeScale === 'ICM'
        ? 'Bands in $\\log M_{200c}/M_\\odot$.'
        : 'Bands in $\\log M_\\star/M_\\odot$.',
    );
    for (const opt of Array.from(this.massSelect.options)) {
      opt.disabled = !rules.massFilter.enabled && opt.value !== 'ALL';
    }

    const sortDisabled: string[] = [];
    for (const opt of Array.from(this.sortSelect.options)) {
      const rule: ControlRule | null =
        opt.value === 'mass-desc' || opt.value === 'mass-asc'
          ? rules.massSort
          : opt.value === 'redshift-desc'
            ? rules.redshiftSort
            : null;
      opt.disabled = rule ? !rule.enabled : false;
      if (rule && !rule.enabled && !sortDisabled.includes(rule.reason)) sortDisabled.push(rule.reason);
    }
    if (this.sortSelect.value !== view.sortBy) {
      this.sortSelect.value = view.sortBy;
    }
    // A native <option> cannot carry a tooltip, so the select explains disabled sorts.
    this.sortSelect.dataset.tip = sortDisabled.length
      ? `Order catalog objects. ${sortDisabled.join('. ')}.`
      : 'Order catalog objects by default curated sequence, mass, redshift, or name.';

    // Sync native Suite <select> without clobbering options unnecessarily.
    // Surface non-canonical or stale active suiteFilter explicitly so the select never lies "All Suites".
    const extraSuite =
      !isSavedMode && state.suiteFilter !== 'ALL' && !suiteKeys.includes(state.suiteFilter)
        ? state.suiteFilter
        : null;
    const suitesKey = `${state.activeScale}|${suiteKeys.join(',')}|${extraSuite ?? ''}`;
    if (suitesKey !== this.lastSuitesKey) {
      this.lastSuitesKey = suitesKey;
      const optionsFrag = document.createDocumentFragment();
      const allOpt = document.createElement('option');
      allOpt.value = 'ALL';
      allOpt.textContent = 'All Suites';
      optionsFrag.appendChild(allOpt);
      const usedLabels = new Set<string>();
      for (const s of suiteKeys) {
        const label = shortSuiteLabel(s);
        usedLabels.add(label);
        const opt = document.createElement('option');
        opt.value = s;
        opt.textContent = label;
        optionsFrag.appendChild(opt);
      }
      if (extraSuite !== null) {
        const candidate = shortSuiteLabel(extraSuite);
        const opt = document.createElement('option');
        opt.value = extraSuite;
        opt.textContent = usedLabels.has(candidate)
          ? extraSuite.length > 18
            ? `${extraSuite.slice(0, 17)}…`
            : extraSuite
          : candidate;
        optionsFrag.appendChild(opt);
      }
      this.suiteSelect.innerHTML = '';
      this.suiteSelect.appendChild(optionsFrag);
    }

    const selectTargetValue = isSavedMode ? 'ALL' : state.suiteFilter;
    if (this.suiteSelect.value !== selectTargetValue) {
      this.suiteSelect.value = selectTargetValue;
    }
    this.suiteSelect.classList.toggle('is-saved-mode', isSavedMode);
    applyControlRule(
      this.suiteSelect,
      rules.suiteFilter,
      'Filter by Simulation Suite',
      'Restrict objects to a specific hydrodynamic suite.',
    );
    for (const opt of Array.from(this.suiteSelect.options)) {
      opt.disabled = !rules.suiteFilter.enabled && opt.value !== 'ALL';
    }

    // Sync Saved toggle button
    if (this.lastSavedCount !== savedCount) {
      this.lastSavedCount = savedCount;
      this.savedToggleBtn.innerHTML = `${renderRailFavoritesSvg()}<span>Saved (${savedCount})</span>`;
    }
    this.savedToggleBtn.classList.toggle('active', isSavedMode);
    this.savedToggleBtn.classList.toggle('has-saved', savedCount > 0);
    this.savedToggleBtn.setAttribute('aria-pressed', String(isSavedMode));
    applyControlRule(
      this.savedToggleBtn,
      rules.savedToggle,
      isSavedMode ? 'Viewing Saved Bookmarks' : `Bookmarked Saved Objects (${savedCount})`,
      isSavedMode
        ? 'Click to return to all objects in the active cosmic scale.'
        : `Show ${savedCount} bookmarked ${savedCount === 1 ? 'object' : 'objects'} across all scales.`,
    );

    const q = state.searchQuery.trim();
    // Saved is a view, not a filter: Reset clears filters inside it and keeps Saved on.
    const hasActiveFilter =
      q.length > 0 ||
      (!isSavedMode && state.suiteFilter !== 'ALL') ||
      view.massBand !== 'ALL' ||
      view.sortBy !== 'default';
    const resetWasFocused =
      !hasActiveFilter && typeof document !== 'undefined' && document.activeElement === this.resetFiltersBtn;
    this.resetFiltersBtn.hidden = !hasActiveFilter;
    if (resetWasFocused) {
      this.searchInput.focus({ preventScroll: true });
    }

    if (isSavedMode) {
      this.objectCountEl.textContent =
        savedCount === 0
          ? '0 saved'
          : q
            ? `${filtered.length} of ${savedCount} saved`
            : `${savedCount} saved`;
    } else if (!isFullCatalogLoaded()) {
      this.objectCountEl.textContent = 'Loading catalog';
    } else if (filtered.length === allForScale.length) {
      this.objectCountEl.textContent = scaleObjectLabel(state.activeScale, allForScale.length);
    } else {
      this.objectCountEl.textContent = `${filtered.length} / ${allForScale.length}`;
    }

    // Populate compact <select> object picker with ALL matching objects
    const activeInFiltered = filtered.some((o) => o.id === state.activeObject.id);
    const objectSelectKey = `${isSavedMode}|${nativeSig}|${activeInFiltered}|${filtered.length === 0 ? savedCount : filtered.map((o) => o.id).join(',')}`;
    if (objectSelectKey !== this.lastObjectSelectKey) {
      this.lastObjectSelectKey = objectSelectKey;
      const pickerFrag = document.createDocumentFragment();
      if (filtered.length === 0) {
        const emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = isSavedMode && savedCount === 0 ? 'No saved objects' : 'No matching objects';
        emptyOpt.disabled = true;
        emptyOpt.selected = true;
        pickerFrag.appendChild(emptyOpt);
      } else {
        if (!activeInFiltered) {
          const placeholder = document.createElement('option');
          placeholder.value = '';
          placeholder.textContent = `Choose from ${filtered.length} ${filtered.length === 1 ? 'match' : 'matches'}…`;
          placeholder.disabled = true;
          placeholder.selected = true;
          pickerFrag.appendChild(placeholder);
        }
        for (const obj of filtered) {
          const opt = document.createElement('option');
          opt.value = obj.id;
          opt.textContent = formatObjectOptionLabel(obj, isSavedMode);
          if (obj.id === state.activeObject.id) opt.selected = true;
          pickerFrag.appendChild(opt);
        }
      }
      this.objectSelect.innerHTML = '';
      this.objectSelect.appendChild(pickerFrag);
    } else if (filtered.length > 0) {
      const targetVal = activeInFiltered ? state.activeObject.id : '';
      if (this.objectSelect.value !== targetVal) {
        this.objectSelect.value = targetVal;
      }
    }
    const objectSelectWasFocused =
      filtered.length === 0 &&
      typeof document !== 'undefined' &&
      document.activeElement === this.objectSelect;
    this.objectSelect.disabled = filtered.length === 0;
    if (objectSelectWasFocused) {
      this.searchInput.focus({ preventScroll: true });
    }

    // Render crisp Active Object summary card
    this.renderActiveObjectCard(state.activeObject);

    // Sync collapsible Browse listbox
    this.browseToggleBtn.textContent = this.browseExpanded ? 'Hide list' : 'Browse';
    this.browseToggleBtn.setAttribute('aria-expanded', String(this.browseExpanded));
    this.objectListEl.hidden = !this.browseExpanded;

    if (this.browseExpanded) {
      const hadFocusInList = this.objectListEl.contains(document.activeElement);
      const activeFilteredIdx = filtered.findIndex((o) => o.id === state.activeObject.id);
      const rovingIdx = activeFilteredIdx >= 0 ? activeFilteredIdx : 0;
      const emptyStateKey =
        filtered.length === 0
          ? isSavedMode && savedCount === 0
            ? 'nosaved'
            : q.length > 0
              ? 'nomatch'
              : 'empty'
          : '';
      const browseListKey = `${isSavedMode}|${nativeSig}|fav:${this.favoritesVersion}|${emptyStateKey ? `empty:${emptyStateKey}` : `ids:${filtered.map((o) => o.id).join(',')}`}`;

      if (browseListKey === this.lastBrowseListKey && filtered.length > 0 && this.vl) {
        const vl = this.vl;
        vl.activeId = state.activeObject.id;
        vl.roving = rovingIdx;
        for (const [i, opt] of vl.rows) {
          const isActive = vl.items[i]?.id === vl.activeId;
          opt.classList.toggle('active', isActive);
          opt.setAttribute('aria-selected', String(isActive));
          opt.tabIndex = i === rovingIdx ? 0 : -1;
        }
        this.renderWindow();
      } else {
        this.lastBrowseListKey = browseListKey;
        this.vl?.ro?.disconnect();
        this.vl = null;
        const frag = document.createDocumentFragment();
        if (filtered.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'rail-empty-state';
          empty.setAttribute('role', 'presentation');
          empty.textContent = isSavedMode
            ? savedCount === 0
              ? 'No saved objects yet. Click the star icon to pin favorite halos, clusters, or volumes.'
              : q
                ? 'No saved objects match this search.'
                : 'No matching objects.'
            : 'No matching objects.';
          frag.appendChild(empty);
        } else {
          this.vl = {
            items: filtered,
            rows: new Map(),
            sizer: document.createElement('div'),
            rowH: BROWSE_FALLBACK_ROW,
            roving: rovingIdx,
            activeId: state.activeObject.id,
            isSavedMode,
            probe: document.createElement('div'),
            ro: null,
          };
          const vl = this.vl;
          vl.sizer.className = 'rail-vlist-sizer';
          vl.sizer.setAttribute('role', 'presentation');
          frag.appendChild(vl.sizer);
        }
        this.objectListEl.innerHTML = '';
        this.objectListEl.appendChild(frag);
        const vl = this.vl;
        if (vl) {
          // A hidden row of natural height is the ruler: it re-measures on density, font scale, zoom and width changes.
          const probe = this.buildObjectRow(rovingIdx);
          probe.removeAttribute('role');
          probe.removeAttribute('aria-posinset');
          probe.removeAttribute('aria-setsize');
          probe.tabIndex = -1;
          probe.setAttribute('aria-hidden', 'true');
          probe.style.cssText = 'top:0;visibility:hidden;pointer-events:none';
          vl.probe.remove();
          vl.probe = probe;
          vl.sizer.appendChild(probe);
          this.remeasureRows(false);
          if (typeof ResizeObserver !== 'undefined') {
            vl.ro = new ResizeObserver(() => this.remeasureRows(true));
            vl.ro.observe(probe);
          }
          this.objectListEl.scrollTop = prevScrollTop;
          this.renderWindow();
        } else {
          this.objectListEl.scrollTop = prevScrollTop;
        }
      }

      const focusTargetId = this.pendingFocusObjectId ?? (hadFocusInList ? state.activeObject.id : null);
      this.pendingFocusObjectId = null;
      if (focusTargetId) {
        const targetIdx = filtered.findIndex((o) => o.id === focusTargetId);
        if (targetIdx >= 0) this.focusRow(targetIdx);
        else if (filtered.length > 0) this.focusRow(rovingIdx);
        else if (hadFocusInList) this.browseToggleBtn.focus({ preventScroll: true });
      }
      if (this.lastExpandedScale !== null && this.lastExpandedScale !== state.activeScale) {
        this.objectListEl.classList.remove('scale-enter');
        void this.objectListEl.offsetWidth;
        this.objectListEl.classList.add('scale-enter');
      }
      this.lastExpandedScale = state.activeScale;
    }
  }

  /** One Browse row. Rows are built on demand by renderWindow, so a keyboard move may target a row that does not exist yet. */
  private buildObjectRow(idx: number): HTMLElement {
    const vl = this.vl!;
    const obj = vl.items[idx];
    const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
    const isFav = this.favorites.has(obj.id);
    const isActive = vl.activeId === obj.id;
    const isRovingTarget = idx === vl.roving;
    const item = document.createElement('div');
    item.className = `object-item${isActive ? ' active' : ''}${isFav ? ' is-fav' : ''}`;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', String(isActive));
    item.tabIndex = isRovingTarget ? 0 : -1;
    item.dataset.objectId = obj.id;
    item.setAttribute('aria-setsize', String(vl.items.length));
    item.setAttribute('aria-posinset', String(idx + 1));
    const optionLabelParts = [
      vl.isSavedMode ? obj.scale : '',
      obj.name,
      shortSuiteLabel(obj.suite),
      obj.provenance ? obj.provenance.time : `z=${obj.redshift.toFixed(1)}`,
      obj.massLabel,
      isFav ? 'bookmarked' : '',
    ].filter(Boolean);
    item.setAttribute('aria-label', optionLabelParts.join(', '));
    item.setAttribute('aria-keyshortcuts', 'f');

    const safeName = escapeHtml(obj.name);
    const safeSuite = escapeHtml(obj.suite);
    const formattedMass = formatCatalogMassHtml(obj.massLabel);
    const prov = obj.provenance;
    const suiteTip = prov
      ? escapeHtml(`${prov.family}: ${prov.code}, ${prov.physics}. ${prov.paper}. ${prov.licence}`)
      : safeSuite;
    const rowSuite = prov ? escapeHtml(shortSuiteLabel(obj.suite)) : safeSuite;
    const timeHtml = prov
      ? `<span class="obj-z">${escapeHtml(prov.time)}</span>`
      : `<span class="obj-z cgs-math"><var class="cgs-var">z</var> = ${obj.redshift.toFixed(1)}</span>`;
    const scaleTag = vl.isSavedMode ? `<span class="obj-scale">${obj.scale}</span>` : '';

    item.innerHTML = `
      <div class="object-item-head">
        <span class="object-name obj-name">${isLocal ? `${renderHexLocalSvg()} ` : ''}${safeName}</span>
        <button
          type="button"
          class="rail-fav-btn${isFav ? ' is-fav' : ''}"
          data-action="toggle-fav"
          tabindex="-1"
          aria-hidden="true"
          data-tooltip="${isFav ? 'Remove from Saved' : 'Bookmark to Saved'}"
        >${isFav ? renderStarFilledSvg() : renderStarOutlineSvg()}</button>
      </div>
      <div class="object-meta obj-meta">
        ${scaleTag}
        <span class="obj-suite" data-tooltip="${suiteTip}">${rowSuite}</span>
        ${timeHtml}
        <span class="obj-mass">${formattedMass}</span>
      </div>
    `;

    const favBtn = item.querySelector<HTMLButtonElement>('[data-action="toggle-fav"]');
    favBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleFavorite(obj.id);
    });

    item.addEventListener('click', () => {
      uisfx.play('select');
      store.selectObject(obj);
    });
    item.addEventListener('keydown', (e) => {
      if (e.target !== item) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        e.stopPropagation();
        this.pendingFocusObjectId = obj.id;
        this.toggleFavorite(obj.id);
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        let nextIdx = idx;
        if (e.key === 'ArrowDown') nextIdx = Math.min(vl.items.length - 1, idx + 1);
        else if (e.key === 'ArrowUp') nextIdx = Math.max(0, idx - 1);
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = vl.items.length - 1;
        const nextObj = vl.items[nextIdx];
        if (!nextObj) return;
        if (nextObj.id === store.get().activeObject.id) {
        this.focusRow(nextIdx);
        return;
      }
      this.pendingFocusObjectId = nextObj.id;
        uisfx.play('select');
        store.selectObject(nextObj);
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.pendingFocusObjectId = obj.id;
        uisfx.play('select');
        store.selectObject(obj);
      }
    });
    return item;
  }

  /** Read the probe row height; when it moved, resize the sizer, drop the stale rows and keep the top row anchored. */
  private remeasureRows(rebuild: boolean): void {
    const vl = this.vl;
    if (!vl) return;
    const h = Math.round(vl.probe.getBoundingClientRect().height);
    if (h > 0 && h !== vl.rowH) {
      const oldStride = this.rowStride();
      const list = this.objectListEl;
      const topIdx = list.scrollTop / oldStride;
      vl.rowH = h;
      if (rebuild) {
        for (const el of vl.rows.values()) el.remove();
        vl.rows.clear();
        list.scrollTop = topIdx * this.rowStride();
      }
    }
    vl.sizer.style.height = `${Math.max(0, vl.items.length * this.rowStride() - BROWSE_ROW_GAP)}px`;
    if (rebuild) this.renderWindow();
  }

  private rowStride(): number {
    return this.vl!.rowH + BROWSE_ROW_GAP;
  }

  /** Create, position and keep only the rows near the scroll view, plus the roving (tab stop) and the focused row. */
  private renderWindow(): void {
    const vl = this.vl;
    if (!vl) return;
    const stride = this.rowStride();
    const view = this.objectListEl.clientHeight || BROWSE_FALLBACK_VIEW;
    const top = this.objectListEl.scrollTop;
    const first = Math.max(0, Math.floor(top / stride) - BROWSE_BUFFER);
    const last = Math.min(vl.items.length - 1, Math.ceil((top + view) / stride) + BROWSE_BUFFER);
    for (const [i, el] of vl.rows) {
      if ((i < first || i > last) && i !== vl.roving && el !== document.activeElement) {
        el.remove();
        vl.rows.delete(i);
      }
    }
    const want = new Set<number>();
    for (let i = first; i <= last; i++) want.add(i);
    if (vl.roving >= 0 && vl.roving < vl.items.length) want.add(vl.roving);
    for (const i of [...want].sort((a, b) => a - b)) {
      if (vl.rows.has(i)) continue;
      const el = this.buildObjectRow(i);
      el.style.top = `${i * stride}px`;
      el.style.height = `${vl.rowH}px`;
      let next: HTMLElement | null = null;
      for (const [j, other] of vl.rows) if (j > i && (!next || j < Number(next.dataset.idx))) next = other;
      el.dataset.idx = String(i);
      vl.sizer.insertBefore(el, next);
      vl.rows.set(i, el);
    }
  }

  /** Scroll row idx into view, make it the tab stop and focus it. */
  private focusRow(idx: number): void {
    const vl = this.vl;
    if (!vl || idx < 0 || idx >= vl.items.length) return;
    const list = this.objectListEl;
    const top = idx * this.rowStride();
    const bottom = top + vl.rowH;
    const view = list.clientHeight || BROWSE_FALLBACK_VIEW;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + view) list.scrollTop = bottom - view;
    vl.roving = idx;
    this.renderWindow();
    for (const [i, el] of vl.rows) el.tabIndex = i === idx ? 0 : -1;
    vl.rows.get(idx)?.focus({ preventScroll: true });
  }

  /** Public entry for the first-run card: open Browse and put the cursor in search. */
  openBrowse(): void {
    if (!this.browseExpanded) this.browseToggleBtn.click();
    this.searchInput.focus({ preventScroll: true });
  }

  private selectScale(scaleId: ScaleId): void {
    const current = store.get();
    if (current.activeScale === scaleId) {
      if (isFavoritesFilter(current.suiteFilter)) {
        this.clearSearchDebounce();
        this.massBand = 'ALL';
        store.patch({ suiteFilter: 'ALL', searchQuery: '', sortBy: 'default' });
      }
      return;
    }
    this.clearSearchDebounce();
    uisfx.play('scale');
    void ensureFullCatalogLoaded();
    this.massBand = 'ALL';
    const first = this.collectRailObjects(current).find((o) => o.scale === scaleId);
    // An explicit scale switch leaves Saved and clears the search/sort (selectObject keeps Saved otherwise).
    store.patch({ suiteFilter: 'ALL', searchQuery: '', sortBy: 'default' });
    if (first) {
      store.selectObject(first);
    } else {
      store.patch({ activeScale: scaleId });
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.vlRaf) cancelAnimationFrame(this.vlRaf);
    this.vl?.ro?.disconnect();
    this.clearSearchDebounce();
    if (this.iconHydrateTimer !== null) {
      window.clearTimeout(this.iconHydrateTimer);
      this.iconHydrateTimer = null;
    }
    this.unsubStore?.();
    this.unsubStore = null;
    this.unsubShortcuts?.();
    this.unsubShortcuts = null;
    this.unsubSound?.();
    this.unsubSound = null;
    this.unsubWorkspace?.();
    this.unsubWorkspace = null;
    this.unsubCatalog?.();
    this.unsubCatalog = null;
    this.sections?.destroy();
    window.removeEventListener('storage', this.onWindowStorage);
    window.removeEventListener('resize', this.foldForWidth);
    this.el.remove();
  }
}
