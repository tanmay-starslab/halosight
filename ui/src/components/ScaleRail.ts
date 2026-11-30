import { CATALOG_OBJECTS, SCALE_ORDER, SCALES } from '../data/catalog';
import {
  FAVORITES_DATA_SUITE,
  SAVED_SUITE_FILTER,
  collectSuiteKeys,
  filterCatalogObjects,
  formatObjectOptionLabel,
  getMassBandOptions,
  isFavoritesFilter,
  shortSuiteLabel,
  type MassBandId,
} from '../lib/objectFilter';
import { store } from '../state/store';
import type { CatalogSortId, CosmicObject, ScaleId, StudioState } from '../types';
import { formatCatalogMassHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg, type IconName } from './IconSprite';

const FAVORITES_STORAGE_KEY = 'cgs_favorites_v1';

const STAR_OUTLINE_SVG = iconSvg('star', 13);
const STAR_FILLED_SVG = iconSvg('star-filled', 13);
const HEX_LOCAL_SVG = iconSvg('hex', 12, 'obj-local-icon');

export interface ScaleRailActions {
  onOpenLabsHub?: () => void;
  onOpenVoigtLab?: () => void;
  onOpenIonZoom?: () => void;
  onOpenBlindFinder?: () => void;
  onOpenMultiSimCompare?: () => void;
  onOpenRemoteCompute?: () => void;
}

export type ScaleRailOptions = ScaleRailActions;

interface ExploreShortcut {
  id: 'labs-hub' | 'voigt-lab' | 'ion-zoom' | 'blind-finder' | 'multisim-compare' | 'remote-compute';
  label: string;
  icon: IconName;
  tipTitle: string;
  tip: string;
  shortcut?: string;
}

const EXPLORE_SHORTCUTS: readonly ExploreShortcut[] = [
  {
    id: 'labs-hub',
    label: 'All Labs',
    icon: 'ifu-cube',
    tipTitle: 'All Labs',
    tip: 'Open the full Labs Hub window.',
    shortcut: '⌘⇧L',
  },
  {
    id: 'voigt-lab',
    label: 'Voigt & AOD',
    icon: 'explainer',
    tipTitle: 'Voigt & AOD',
    tip: 'Fit multi-component Voigt profiles and apparent optical depth.',
  },
  {
    id: 'ion-zoom',
    label: 'Ion Zoom',
    icon: 'search',
    tipTitle: 'Ion Zoom',
    tip: 'Inspect single-ion velocity profiles, LSF, and S/N.',
  },
  {
    id: 'blind-finder',
    label: 'Blind Finder',
    icon: 'scatter',
    tipTitle: 'Blind Line Finder',
    tip: 'Detect absorption doublets and redshift systems automatically.',
  },
  {
    id: 'multisim-compare',
    label: 'Multi-Sim',
    icon: 'compare',
    tipTitle: 'Multi-Sim Compare',
    tip: 'Compare TNG50, FIRE-2, SIMBA, and EAGLE CGM profiles.',
  },
  {
    id: 'remote-compute',
    label: 'Remote HPC',
    icon: 'server-cluster',
    tipTitle: 'Remote Compute (HPC)',
    tip: 'Connect SSH clusters and submit Slurm, PBS, or LSF jobs.',
  },
];

const SCALE_TOOLTIPS: Record<
  ScaleId,
  { title: string; body: string; physics: string; shortcut: string }
> = {
  ISM: {
    title: 'ISM — Interstellar Medium',
    body: 'Parsec-scale turbulent molecular clouds, supernovae, and multiphase disk slabs.',
    physics: 'L ~ 1 pc to 1 kpc  |  n_H ~ 10⁻¹–10⁴ cm⁻³  |  TIGRESS / STARFORGE',
    shortcut: 'Shift+1',
  },
  CGM: {
    title: 'CGM — Circumgalactic Medium',
    body: 'Galactic halos spanning disk-halo interfaces, inflows, and biconical outflows.',
    physics: 'L ~ 10–300 kpc  |  T ~ 10⁴–10⁶.⁵ K  |  TNG50 / FIRE-2 / SIMBA / EAGLE',
    shortcut: 'Shift+2',
  },
  ICM: {
    title: 'ICM — Intracluster Medium',
    body: 'Massive virialized galaxy clusters, cool cores, AGN cavities, and accretion shocks.',
    physics: 'L ~ 0.1–5 Mpc  |  T ~ 10⁷–10⁸ K  |  TNG-Cluster / X-ray & SZ',
    shortcut: 'Shift+3',
  },
  IGM: {
    title: 'IGM — Intergalactic Medium',
    body: 'Large-scale cosmic web filaments, WHIM bridges, and cosmological voids.',
    physics: 'L ~ 5–100 Mpc  |  n_H ~ 10⁻⁶–10⁻⁴ cm⁻³  |  CAMELS / Cosmic Web',
    shortcut: 'Shift+4',
  },
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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

export class ScaleRail {
  readonly el: HTMLElement;
  private readonly opts: ScaleRailOptions;
  private atlasCountEl!: HTMLElement;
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

  private favorites: Set<string>;
  private favoritesVersion = 0;
  private massBand: MassBandId = 'ALL';
  private browseExpanded = false;
  private filteredObjects: CosmicObject[] = [];
  private lastListKey = '';
  private lastViewKey = '';
  private lastScalesKey = '';
  private lastSuitesKey = '';
  private lastMassScale: ScaleId | null = null;
  private lastScale: ScaleId | null = null;
  private pendingFocusObjectId: string | null = null;

  constructor(opts: ScaleRailActions = {}) {
    this.opts = opts;
    this.favorites = readSavedFavorites();
    this.el = document.createElement('aside');
    this.el.className = 'scale-rail';
    this.render();
    this.sync(store.get());
    store.subscribe((state) => this.sync(state));
    window.addEventListener('storage', (ev) => {
      if (ev.key !== FAVORITES_STORAGE_KEY) return;
      this.favorites = readSavedFavorites();
      this.favoritesVersion += 1;
      this.sync(store.get());
    });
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
    const exploreMarkup = EXPLORE_SHORTCUTS.map(
      (item) => `
        <button
          type="button"
          class="rail-explore-btn"
          data-rail-lab="${item.id}"
          data-tip-title="${escapeHtml(item.tipTitle)}"
          data-tip="${escapeHtml(item.tip)}"
          ${item.shortcut ? `data-tip-shortcut="${escapeHtml(item.shortcut)}"` : ''}
          data-tip-placement="right"
        >
          ${iconSvg(item.icon, 14, 'rail-explore-icon')}
          <span class="rail-explore-label">${escapeHtml(item.label)}</span>
        </button>
      `,
    ).join('');

    this.el.innerHTML = `
      <div class="rail-top">
        <div class="rail-title-group rail-hide-collapsed" data-slot="atlas-title">
          <div class="rail-title-row">
            <span class="rail-title">Atlas</span>
            <span class="rail-count" data-slot="atlas-count"></span>
          </div>
        </div>
        <button
          type="button"
          class="icon-btn-flat rail-collapse-btn"
          data-action="collapse"
          data-tip-title="Collapse or Expand Sidebar"
          data-tip="Toggle the Cosmic Atlas rail between full catalog view and compact 48px scale strip."
          data-tip-shortcut="⌘B"
          aria-label="Toggle Object Sidebar"
        >
          ${iconSvg('chevron-left', 14)}
        </button>
      </div>

      <div class="rail-scale-pills" data-slot="scales" role="group" aria-label="Cosmic scales"></div>

      <div class="rail-body rail-hide-collapsed">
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
              data-tip-shortcut="F"
              data-tip-placement="right"
            >${STAR_FILLED_SVG}<span>Saved (0)</span></button>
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
            <span class="rail-object-count" data-slot="object-count">507 galaxies</span>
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
        </section>

        <section class="rail-explore-panel" aria-label="Explore and Labs">
          <div class="rail-explore-head">
            <span class="rail-section-title">Explore &amp; Labs</span>
          </div>
          <div class="rail-explore-grid">
            ${exploreMarkup}
          </div>
        </section>
      </div>

      <section class="rail-quick-shortcuts rail-hide-collapsed" aria-label="Quick Shortcuts">
        <div class="rail-shortcuts-head">Quick Shortcuts</div>
        <div class="rail-shortcuts-grid">
          <button
            type="button"
            class="rail-shortcut-btn rail-shortcut-primary"
            data-shortcut="labs-hub"
            data-tip-title="All Labs"
            data-tip="Open the full Labs Hub window."
            data-tip-shortcut="⌘⇧L"
            data-tip-placement="right"
          >
            ${iconSvg('ifu-cube', 13, 'rail-shortcut-icon')}
            <span>All Labs</span>
          </button>
          <button
            type="button"
            class="rail-shortcut-btn"
            data-shortcut="voigt-lab"
            data-tip-title="Voigt & AOD"
            data-tip="Fit multi-component Voigt profiles and apparent optical depth."
            data-tip-placement="right"
          >
            ${iconSvg('explainer', 13, 'rail-shortcut-icon')}
            <span>Voigt &amp; AOD</span>
          </button>
          <button
            type="button"
            class="rail-shortcut-btn"
            data-shortcut="ion-zoom"
            data-tip-title="Ion Zoom"
            data-tip="Inspect single-ion velocity profiles, LSF, and S/N."
            data-tip-placement="right"
          >
            ${iconSvg('search', 13, 'rail-shortcut-icon')}
            <span>Ion Zoom</span>
          </button>
          <button
            type="button"
            class="rail-shortcut-btn"
            data-shortcut="blind-finder"
            data-tip-title="Blind Line Finder"
            data-tip="Detect absorption doublets and redshift systems automatically."
            data-tip-placement="right"
          >
            ${iconSvg('scatter', 13, 'rail-shortcut-icon')}
            <span>Blind Finder</span>
          </button>
          <button
            type="button"
            class="rail-shortcut-btn"
            data-shortcut="multisim-compare"
            data-tip-title="Multi-Sim Compare"
            data-tip="Compare TNG50, FIRE-2, SIMBA, and EAGLE CGM profiles."
            data-tip-placement="right"
          >
            ${iconSvg('compare', 13, 'rail-shortcut-icon')}
            <span>Multi-Sim</span>
          </button>
          <button
            type="button"
            class="rail-shortcut-btn"
            data-shortcut="remote-compute"
            data-tip-title="Remote Compute (HPC)"
            data-tip="Connect SSH clusters and submit Slurm, PBS, or LSF jobs."
            data-tip-placement="right"
          >
            ${iconSvg('server-cluster', 13, 'rail-shortcut-icon')}
            <span>Remote HPC</span>
          </button>
        </div>
      </section>
    `;

    this.atlasCountEl = this.el.querySelector('[data-slot="atlas-count"]')!;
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

    this.el.querySelector('[data-action="collapse"]')?.addEventListener('click', () => {
      uisfx.play('click');
      store.patch({ railCollapsed: !store.get().railCollapsed });
    });

    this.searchInput.addEventListener('input', () => {
      store.patch({ searchQuery: this.searchInput.value });
    });

    // Two-stage Esc: 1st Esc clears active search text (keeping focus); 2nd Esc blurs input
    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (this.searchInput.value.length > 0) {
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
      uisfx.play('select');
      store.patch({ suiteFilter: this.suiteSelect.value });
    });

    this.massSelect.addEventListener('change', () => {
      uisfx.play('select');
      this.massBand = this.massSelect.value as MassBandId;
      this.sync(store.get());
    });

    this.savedToggleBtn.addEventListener('click', () => {
      const current = store.get();
      const nextFilter = isFavoritesFilter(current.suiteFilter) ? 'ALL' : SAVED_SUITE_FILTER;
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
      this.massBand = 'ALL';
      store.patch({ searchQuery: '', suiteFilter: 'ALL', sortBy: 'default' });
      this.sync(store.get());
    });

    this.browseToggleBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.browseExpanded = !this.browseExpanded;
      this.sync(store.get());
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-rail-lab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        uisfx.play('popover-open');
        const id = btn.dataset.railLab as ExploreShortcut['id'];
        switch (id) {
          case 'labs-hub':
            this.opts.onOpenLabsHub?.();
            break;
          case 'voigt-lab':
            this.opts.onOpenVoigtLab?.();
            break;
          case 'ion-zoom':
            this.opts.onOpenIonZoom?.();
            break;
          case 'blind-finder':
            this.opts.onOpenBlindFinder?.();
            break;
          case 'multisim-compare':
            this.opts.onOpenMultiSimCompare?.();
            break;
          case 'remote-compute':
            this.opts.onOpenRemoteCompute?.();
            break;
        }
      });
    });
  }

  private renderActiveObjectCard(obj: CosmicObject): void {
    const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
    const isFav = this.favorites.has(obj.id);
    const safeName = escapeHtml(obj.name);
    const safeSuite = escapeHtml(shortSuiteLabel(obj.suite));
    const fullSuite = escapeHtml(obj.suite);
    const formattedMass = formatCatalogMassHtml(obj.massLabel);

    this.activeCardEl.innerHTML = `
      <div class="rail-active-head">
        <span class="rail-active-name" title="${safeName}">${isLocal ? `${HEX_LOCAL_SVG} ` : ''}${safeName}</span>
        <button
          type="button"
          class="rail-fav-btn rail-active-fav${isFav ? ' is-fav' : ''}"
          data-action="toggle-active-fav"
          aria-pressed="${isFav}"
          aria-label="${isFav ? `Remove ${safeName} from saved objects` : `Save ${safeName} to favorites`}"
          title="${isFav ? 'Remove from Saved' : 'Bookmark to Saved'}"
        >${isFav ? STAR_FILLED_SVG : STAR_OUTLINE_SVG}</button>
      </div>
      <div class="rail-active-metrics">
        <div class="rail-metric">
          <span class="rail-metric-label">Suite</span>
          <span class="rail-metric-val" title="${fullSuite}">${safeSuite}</span>
        </div>
        <div class="rail-metric">
          <span class="rail-metric-label">Redshift</span>
          <span class="rail-metric-val cgs-math"><var class="cgs-var">z</var> = ${obj.redshift.toFixed(1)}</span>
        </div>
        <div class="rail-metric">
          <span class="rail-metric-label">Mass</span>
          <span class="rail-metric-val">${formattedMass}</span>
        </div>
      </div>
    `;

    this.activeCardEl
      .querySelector<HTMLButtonElement>('[data-action="toggle-active-fav"]')
      ?.addEventListener('click', () => {
        this.toggleFavorite(obj.id);
      });
  }

  private sync(state: StudioState): void {
    this.el.classList.toggle('collapsed', state.railCollapsed);
    if (this.searchInput.value !== state.searchQuery) {
      this.searchInput.value = state.searchQuery;
    }
    if (this.sortSelect.value !== state.sortBy) {
      this.sortSelect.value = state.sortBy;
    }

    const totalObjects = CATALOG_OBJECTS.length + state.nativeSnapshots.length;
    if (this.atlasCountEl) {
      this.atlasCountEl.textContent = `${totalObjects} ${totalObjects === 1 ? 'object' : 'objects'}`;
    }

    // Reset mass band when switching scale
    if (this.lastScale !== null && this.lastScale !== state.activeScale) {
      this.massBand = 'ALL';
    }

    // 4-column scale switcher: dynamic count includes loaded Local HDF5 snapshots
    const scalesKey = `${state.activeScale}|${state.railCollapsed}|${state.nativeSnapshots.map((s) => s.scale).join(',')}`;
    if (scalesKey !== this.lastScalesKey) {
      this.lastScalesKey = scalesKey;
      this.scalesWrap.innerHTML = '';
      for (const scaleId of SCALE_ORDER) {
        const meta = SCALES[scaleId];
        const nativeCount = state.nativeSnapshots.filter((o) => o.scale === scaleId).length;
        const scaleCount = meta.objectCount + nativeCount;
        const isActive = state.activeScale === scaleId;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `rail-scale-pill${isActive ? ' active' : ''}`;
        btn.dataset.scale = scaleId;
        btn.setAttribute('aria-pressed', String(isActive));
        const tipInfo = SCALE_TOOLTIPS[scaleId];
        btn.dataset.tipTitle = tipInfo.title;
        btn.dataset.tip = `${tipInfo.body} (${scaleCount} objects)`;
        btn.dataset.tipPhysics = tipInfo.physics;
        btn.dataset.tipShortcut = tipInfo.shortcut;
        btn.dataset.tipPlacement = 'right';

        if (state.railCollapsed) {
          btn.innerHTML = `<span class="scale-badge">${meta.id}</span>`;
        } else {
          btn.innerHTML = `
            <span class="scale-badge">${meta.id}</span>
            <span class="rail-scale-count">${scaleCount}</span>
          `;
        }

        btn.addEventListener('click', () => this.selectScale(scaleId));
        this.scalesWrap.appendChild(btn);
      }
    }

    if (state.railCollapsed) return;

    const allObjects = [...state.nativeSnapshots, ...CATALOG_OBJECTS];
    const allForScale = allObjects.filter((obj) => obj.scale === state.activeScale);
    const savedAll = allObjects.filter((obj) => this.favorites.has(obj.id));
    const savedCount = savedAll.length;
    const isSavedMode = isFavoritesFilter(state.suiteFilter);

    const suiteKeys = collectSuiteKeys(allForScale);

    const viewKey = `${state.activeScale}|${state.suiteFilter}|${this.massBand}|${state.searchQuery}|${state.sortBy}`;
    const listKey = `${viewKey}|${state.nativeSnapshots.length}|${state.activeObject.id}|fav:${this.favoritesVersion}|browse:${this.browseExpanded}`;
    if (listKey === this.lastListKey) return;
    const preserveScroll = viewKey === this.lastViewKey;
    const prevScrollTop = preserveScroll ? this.objectListEl.scrollTop : 0;
    this.lastListKey = listKey;
    this.lastViewKey = viewKey;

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
    if (this.massSelect.value !== this.massBand) {
      this.massSelect.value = this.massBand;
    }

    // Sync native Suite <select> without clobbering options unnecessarily
    const suitesKey = `${state.activeScale}|${suiteKeys.join(',')}`;
    if (suitesKey !== this.lastSuitesKey) {
      this.lastSuitesKey = suitesKey;
      const optionsFrag = document.createDocumentFragment();
      const allOpt = document.createElement('option');
      allOpt.value = 'ALL';
      allOpt.textContent = 'All Suites';
      optionsFrag.appendChild(allOpt);
      for (const s of suiteKeys) {
        const opt = document.createElement('option');
        opt.value = s;
        opt.textContent = shortSuiteLabel(s);
        optionsFrag.appendChild(opt);
      }
      this.suiteSelect.innerHTML = '';
      this.suiteSelect.appendChild(optionsFrag);
    }

    const selectTargetValue =
      isSavedMode || (state.suiteFilter !== 'ALL' && !suiteKeys.includes(state.suiteFilter))
        ? 'ALL'
        : state.suiteFilter;
    if (this.suiteSelect.value !== selectTargetValue) {
      this.suiteSelect.value = selectTargetValue;
    }
    this.suiteSelect.classList.toggle('is-saved-mode', isSavedMode);

    // Sync Saved toggle button
    this.savedToggleBtn.innerHTML = `${STAR_FILLED_SVG}<span>Saved (${savedCount})</span>`;
    this.savedToggleBtn.classList.toggle('active', isSavedMode);
    this.savedToggleBtn.classList.toggle('has-saved', savedCount > 0);
    this.savedToggleBtn.setAttribute('aria-pressed', String(isSavedMode));
    this.savedToggleBtn.dataset.tipTitle = isSavedMode
      ? 'Viewing Saved Bookmarks'
      : `Bookmarked Saved Objects (${savedCount})`;
    this.savedToggleBtn.dataset.tip = isSavedMode
      ? 'Click to return to all objects in the active cosmic scale.'
      : `Show ${savedCount} bookmarked objects across all scales.`;

    const filtered = filterCatalogObjects(allObjects, {
      scale: state.activeScale,
      suiteFilter: state.suiteFilter,
      searchQuery: state.searchQuery,
      massBand: this.massBand,
      sortBy: state.sortBy,
      favoritesOnly: isSavedMode,
      favorites: this.favorites,
    });
    this.filteredObjects = filtered;

    const q = state.searchQuery.trim();
    const hasActiveFilter =
      q.length > 0 || state.suiteFilter !== 'ALL' || this.massBand !== 'ALL' || state.sortBy !== 'default';
    this.resetFiltersBtn.hidden = !hasActiveFilter;

    const scaleMeta = SCALES[state.activeScale];
    if (isSavedMode) {
      this.objectCountEl.textContent =
        q || this.massBand !== 'ALL'
          ? `${filtered.length} of ${savedCount} saved`
          : `${savedCount} saved`;
    } else if (filtered.length === allForScale.length) {
      this.objectCountEl.textContent = `${allForScale.length} ${scaleMeta.pluralNoun}`;
    } else {
      this.objectCountEl.textContent = `${filtered.length} / ${allForScale.length}`;
    }

    // Populate compact <select> object picker with ALL matching objects
    const pickerFrag = document.createDocumentFragment();
    const activeInFiltered = filtered.some((o) => o.id === state.activeObject.id);
    if (filtered.length === 0) {
      const emptyOpt = document.createElement('option');
      emptyOpt.value = '';
      emptyOpt.textContent = 'No matching objects';
      emptyOpt.disabled = true;
      emptyOpt.selected = true;
      pickerFrag.appendChild(emptyOpt);
    } else {
      if (!activeInFiltered) {
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = `Choose from ${filtered.length} matches…`;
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
    this.objectSelect.disabled = filtered.length === 0;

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

      const frag = document.createDocumentFragment();
      if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'rail-empty-state';
        empty.textContent = isSavedMode
          ? q
            ? 'No saved objects match this search.'
            : 'No saved objects yet. Click the star icon to pin favorite halos, clusters, or volumes.'
          : 'No matching objects.';
        frag.appendChild(empty);
      } else {
        for (let idx = 0; idx < filtered.length; idx++) {
          const obj = filtered[idx];
          const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
          const isFav = this.favorites.has(obj.id);
          const isActive = state.activeObject.id === obj.id;
          const isRovingTarget = idx === rovingIdx;
          const item = document.createElement('div');
          item.className = `object-item${isActive ? ' active' : ''}${isFav ? ' is-fav' : ''}`;
          item.setAttribute('role', 'option');
          item.setAttribute('aria-selected', String(isActive));
          item.tabIndex = isRovingTarget ? 0 : -1;
          item.dataset.objectId = obj.id;

          const safeName = escapeHtml(obj.name);
          const safeSuite = escapeHtml(obj.suite);
          const formattedMass = formatCatalogMassHtml(obj.massLabel);
          const scaleTag = isSavedMode ? `<span class="obj-scale">${obj.scale}</span>` : '';

          item.innerHTML = `
            <div class="object-item-head">
              <span class="object-name obj-name">${isLocal ? `${HEX_LOCAL_SVG} ` : ''}${safeName}</span>
              <button
                type="button"
                class="rail-fav-btn${isFav ? ' is-fav' : ''}"
                data-action="toggle-fav"
                tabindex="-1"
                aria-pressed="${isFav}"
                aria-label="${isFav ? `Remove ${safeName} from saved objects` : `Save ${safeName} to favorites`}"
                title="${isFav ? 'Remove from Saved' : 'Bookmark to Saved'}"
              >${isFav ? STAR_FILLED_SVG : STAR_OUTLINE_SVG}</button>
            </div>
            <div class="object-meta obj-meta">
              ${scaleTag}
              <span class="obj-suite" title="${safeSuite}">${safeSuite}</span>
              <span class="obj-z cgs-math"><var class="cgs-var">z</var> = ${obj.redshift.toFixed(1)}</span>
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
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
              e.preventDefault();
              let nextIdx = idx;
              if (e.key === 'ArrowDown') nextIdx = Math.min(filtered.length - 1, idx + 1);
              else if (e.key === 'ArrowUp') nextIdx = Math.max(0, idx - 1);
              else if (e.key === 'Home') nextIdx = 0;
              else if (e.key === 'End') nextIdx = filtered.length - 1;
              const nextObj = filtered[nextIdx];
              if (!nextObj) return;
              if (nextObj.id === store.get().activeObject.id) {
                const options = this.objectListEl.querySelectorAll<HTMLElement>('[role="option"]');
                options.forEach((opt, i) => {
                  opt.tabIndex = i === nextIdx ? 0 : -1;
                });
                const nextEl = options[nextIdx];
                nextEl?.focus();
                nextEl?.scrollIntoView({ block: 'nearest' });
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
          frag.appendChild(item);
        }
      }
      this.objectListEl.innerHTML = '';
      this.objectListEl.appendChild(frag);
      this.objectListEl.scrollTop = prevScrollTop;

      const focusTargetId = this.pendingFocusObjectId ?? (hadFocusInList ? state.activeObject.id : null);
      this.pendingFocusObjectId = null;
      if (focusTargetId) {
        const options = Array.from(this.objectListEl.querySelectorAll<HTMLElement>('[role="option"]'));
        const targetEl =
          options.find((opt) => opt.dataset.objectId === focusTargetId) ??
          options.find((opt) => opt.tabIndex === 0) ??
          null;
        if (targetEl) {
          targetEl.focus({ preventScroll: true });
          targetEl.scrollIntoView({ block: 'nearest' });
        }
      }
      if (this.lastScale !== null && this.lastScale !== state.activeScale) {
        this.objectListEl.classList.remove('scale-enter');
        void this.objectListEl.offsetWidth;
        this.objectListEl.classList.add('scale-enter');
      }
    }
    this.lastScale = state.activeScale;
  }

  private selectScale(scaleId: ScaleId): void {
    const current = store.get();
    if (current.activeScale === scaleId) return;
    uisfx.play('scale');
    this.massBand = 'ALL';
    const first = [...current.nativeSnapshots, ...CATALOG_OBJECTS].find((o) => o.scale === scaleId);
    if (first) {
      store.selectObject(first);
    } else {
      store.patch({ activeScale: scaleId, suiteFilter: 'ALL' });
    }
  }
}
