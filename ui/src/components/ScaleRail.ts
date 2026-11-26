import { CATALOG_OBJECTS, SCALE_ORDER, SCALES } from '../data/catalog';
import { store } from '../state/store';
import type { CatalogSortId, CosmicObject, ScaleId, StudioState } from '../types';
import { uisfx } from '../utils/uisfx';
import { formatCatalogMassHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

const FAVORITES_STORAGE_KEY = 'cgs_favorites_v1';
const SAVED_SUITE_FILTER = 'SAVED';
const FAVORITES_DATA_SUITE = '__favorites__';

const STAR_OUTLINE_SVG = iconSvg('star', 13);
const STAR_FILLED_SVG = iconSvg('star-filled', 13);
const HEX_LOCAL_SVG = iconSvg('hex', 12, 'obj-local-icon');
const SCATTER_EXPLORER_SVG = iconSvg('scatter', 13);
const HISTORY_TREE_SVG = iconSvg('history-tree', 13);
const IFU_CUBE_SVG = iconSvg('ifu-cube', 13);
const MORPH_WEB_SVG = iconSvg('morph-web', 13);

export interface ScaleRailActions {
  onOpenScalingExplorer?: () => void;
  onOpenMergerHistory?: () => void;
  onOpenIfuViewer?: () => void;
  onOpenMorphEnv?: () => void;
  onOpenMultiMessenger?: () => void;
  onOpenShocksCavities?: () => void;
  onOpenRadioObservatory?: () => void;
  onOpenJwstAlma?: () => void;
}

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

function objectMassMetric(obj: CosmicObject): number {
  if (obj.scale === 'ICM') return obj.m200c ?? obj.mstar ?? 0;
  return obj.mstar ?? obj.m200c ?? obj.boxSize ?? 0;
}

function shortSuiteLabel(suite: string): string {
  if (suite.startsWith('Gronke-Oh')) return 'Gronke-Oh';
  if (suite.startsWith('STARFORGE')) return 'STARFORGE';
  if (suite.startsWith('TIGRESS / PRFM')) return 'TIGRESS-SB';
  if (suite.startsWith('McCourt-Gronke')) return 'McCourt';
  if (suite.startsWith('CAMELS')) return 'CAMELS';
  return suite.length > 18 ? `${suite.slice(0, 17)}…` : suite;
}

function isFavoritesFilter(value: string): boolean {
  return value === SAVED_SUITE_FILTER || value === FAVORITES_DATA_SUITE;
}

export class ScaleRail {
  readonly el: HTMLElement;
  private atlasCountEl!: HTMLElement;
  private scalesWrap!: HTMLElement;
  private suiteSelect!: HTMLSelectElement;
  private savedToggleBtn!: HTMLButtonElement;
  private objectListEl!: HTMLElement;
  private objectCountEl!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private sortSelect!: HTMLSelectElement;

  private favorites: Set<string>;
  private favoritesVersion = 0;
  private lastListKey = '';
  private lastViewKey = '';
  private lastScalesKey = '';
  private lastSuitesKey = '';
  private lastScale: ScaleId | null = null;
  private pendingFocusObjectId: string | null = null;
  private readonly actions: ScaleRailActions;

  constructor(actions: ScaleRailActions = {}) {
    this.actions = actions;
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
    this.el.innerHTML = `
      <div class="rail-top">
        <div class="rail-title-group rail-hide-collapsed" data-slot="atlas-title">
          <div class="rail-title-row">
            <span class="rail-title">Atlas</span>
            <span class="rail-count" data-slot="atlas-count">901 objects</span>
          </div>
          <div class="rail-explorer-row" role="group" aria-label="Analysis labs">
            <button
              type="button"
              class="rail-explorer-btn"
              data-open-scaling-explorer
              title="Catalog Scaling Explorer (901 objects)"
              aria-label="Open Catalog Scaling Explorer (901 objects)"
            >${SCATTER_EXPLORER_SVG}</button>
            <button
              type="button"
              class="rail-explorer-btn"
              data-open-merger-history
              title="Cosmic History &amp; Merger Tree (SubLink / SMBH)"
              aria-label="Open Cosmic History &amp; Merger Tree"
            >${HISTORY_TREE_SVG}</button>
            <button
              type="button"
              class="rail-explorer-btn"
              data-open-ifu-viewer
              title="3D FITS IFU Moment-Map Viewer (MUSE / KCWI / iMaNGA / ALMA / VLA)"
              aria-label="Open 3D FITS IFU Moment-Map Viewer"
            >${IFU_CUBE_SVG}</button>
            <button
              type="button"
              class="rail-explorer-btn"
              data-open-morph-env
              title="Optical Morphology, UVJ &amp; Cosmic Web (CAS / Gini-M20 / T-Web)"
              aria-label="Open Optical Morphology, UVJ &amp; Cosmic Web"
            >${MORPH_WEB_SVG}</button>
            <button
              type="button"
              class="rail-explorer-btn"
              data-open-multimessenger
              title="Multi-Messenger Maps &amp; X-Ray Microcalorimeter Studio"
              aria-label="Open Multi-Messenger Maps and X-Ray Microcalorimeter Studio"
            >${iconSvg('explainer', 13)}</button>
            <button
              type="button"
              class="rail-explorer-btn"
              data-open-shocks-cavities
              title="Shocks, Jellyfish &amp; X-Ray Cavities Lab"
              aria-label="Open Shocks, Jellyfish and X-Ray Cavities Lab"
            >${iconSvg('shockwave', 13)}</button>
            <button
              type="button"
              class="rail-explorer-btn"
              data-open-radio-observatory
              title="Radio Synchrotron, Stokes Q/U &amp; HI 21 cm Observatory"
              aria-label="Open Radio Synchrotron and HI 21 cm Observatory"
            >${iconSvg('radio-dish', 13)}</button>
            <button
              type="button"
              class="rail-explorer-btn"
              data-open-jwst-alma
              title="JWST NIRSpec/MIRI &amp; ALMA Nebular BPT, Metallicity &amp; Broadband SED Observatory"
              aria-label="Open JWST and ALMA Nebular and SED Observatory"
            >${iconSvg('jwst-prism', 13)}</button>
          </div>
        </div>
        <button type="button" class="icon-btn-flat rail-collapse-btn" data-action="collapse" title="Toggle Object Sidebar (\\ or ⌘B)" aria-label="Toggle Object Sidebar">
          ${iconSvg('chevron-left', 14)}
        </button>
      </div>

      <div class="rail-top-actions rail-hide-collapsed">
        <button type="button" class="rail-local-hdf5-btn" data-action="open-hdf5" title="Open local simulation snapshot, multi-file snapdir, FITS 3D cube, or NPZ (⌘O)">
          Open Simulation…
        </button>
      </div>

      <div class="rail-scale-pills" data-slot="scales" role="group" aria-label="Cosmic scales"></div>

      <div class="rail-objects-wrap rail-hide-collapsed">
        <input
          type="search"
          class="studio-input"
          data-slot="object-search"
          placeholder="Search halo, suite, cluster…"
          aria-label="Filter objects"
        />

        <div class="rail-filter-bar" data-slot="filter-bar">
          <select
            class="rail-select"
            data-suite-filter
            data-slot="suite-select"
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
            title="Show bookmarked objects across all scales"
          >${STAR_FILLED_SVG}<span>Saved (0)</span></button>
        </div>

        <div class="rail-objects-header">
          <span class="rail-object-count" data-slot="object-count">507 galaxies</span>
          <select class="rail-sort-select" data-slot="sort-select" aria-label="Sort objects">
            <option value="default">Default</option>
            <option value="mass-desc">Mass ↓</option>
            <option value="name-asc">Name</option>
          </select>
        </div>

        <div class="rail-object-list" data-slot="object-list" role="listbox" aria-label="Catalog objects"></div>
      </div>
    `;

    this.atlasCountEl = this.el.querySelector('[data-slot="atlas-count"]')!;
    this.scalesWrap = this.el.querySelector('[data-slot="scales"]')!;
    this.suiteSelect = this.el.querySelector('[data-suite-filter]')!;
    this.savedToggleBtn = this.el.querySelector('[data-favorites-toggle]')!;
    this.objectListEl = this.el.querySelector('[data-slot="object-list"]')!;
    this.objectCountEl = this.el.querySelector('[data-slot="object-count"]')!;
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

    this.savedToggleBtn.addEventListener('click', () => {
      const current = store.get();
      const nextFilter = isFavoritesFilter(current.suiteFilter) ? 'ALL' : SAVED_SUITE_FILTER;
      uisfx.play('select');
      store.patch({ suiteFilter: nextFilter });
    });

    this.el.querySelector('[data-action="open-hdf5"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      store.patch({ hdf5ModalOpen: true });
    });

    this.el.querySelector('[data-open-scaling-explorer]')?.addEventListener('click', () => {
      this.actions.onOpenScalingExplorer?.();
    });

    this.el.querySelector('[data-open-merger-history]')?.addEventListener('click', () => {
      this.actions.onOpenMergerHistory?.();
    });

    this.el.querySelector('[data-open-ifu-viewer]')?.addEventListener('click', () => {
      this.actions.onOpenIfuViewer?.();
    });

    this.el.querySelector('[data-open-morph-env]')?.addEventListener('click', () => {
      this.actions.onOpenMorphEnv?.();
    });

    this.el.querySelector('[data-open-multimessenger]')?.addEventListener('click', () => {
      this.actions.onOpenMultiMessenger?.();
    });

    this.el.querySelector('[data-open-shocks-cavities]')?.addEventListener('click', () => {
      this.actions.onOpenShocksCavities?.();
    });

    this.el.querySelector('[data-open-radio-observatory]')?.addEventListener('click', () => {
      this.actions.onOpenRadioObservatory?.();
    });

    this.el.querySelector('[data-open-jwst-alma]')?.addEventListener('click', () => {
      this.actions.onOpenJwstAlma?.();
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
        btn.title = `${meta.name} (${meta.rangeLabel})`;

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

    const suiteCounts = new Map<string, number>();
    for (const obj of allForScale) {
      const key = obj.suite.startsWith('CAMELS') ? 'CAMELS' : obj.suite;
      suiteCounts.set(key, (suiteCounts.get(key) ?? 0) + 1);
    }
    const suiteKeys = Array.from(suiteCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => k);

    const viewKey = `${state.activeScale}|${state.suiteFilter}|${state.searchQuery}|${state.sortBy}`;
    const listKey = `${viewKey}|${state.nativeSnapshots.length}|${state.activeObject.id}|fav:${this.favoritesVersion}`;
    if (listKey === this.lastListKey) return;
    const preserveScroll = viewKey === this.lastViewKey;
    const prevScrollTop = preserveScroll ? this.objectListEl.scrollTop : 0;
    this.lastListKey = listKey;
    this.lastViewKey = viewKey;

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
    this.savedToggleBtn.title = isSavedMode
      ? 'Return to all objects in this scale'
      : `Show ${savedCount} bookmarked objects across all scales`;

    const q = state.searchQuery.trim().toLowerCase();
    const sourcePool = isSavedMode ? savedAll : allForScale;
    let filtered = sourcePool.filter((obj) => {
      if (!isSavedMode && state.suiteFilter !== 'ALL') {
        if (state.suiteFilter === 'CAMELS') {
          if (!obj.suite.startsWith('CAMELS')) return false;
        } else if (obj.suite !== state.suiteFilter) {
          return false;
        }
      }
      if (!q) return true;
      return (
        obj.name.toLowerCase().includes(q) ||
        obj.suite.toLowerCase().includes(q) ||
        obj.massLabel.toLowerCase().includes(q) ||
        obj.id.toLowerCase().includes(q) ||
        (isSavedMode && obj.scale.toLowerCase().includes(q))
      );
    });

    if (state.sortBy === 'mass-desc') {
      filtered = [...filtered].sort((a, b) => objectMassMetric(b) - objectMassMetric(a));
    } else if (state.sortBy === 'name-asc') {
      filtered = [...filtered].sort((a, b) => a.name.localeCompare(b.name));
    }

    const scaleMeta = SCALES[state.activeScale];
    if (isSavedMode) {
      this.objectCountEl.textContent = q
        ? `${filtered.length} of ${savedCount} saved`
        : `${savedCount} saved`;
    } else if (filtered.length === allForScale.length) {
      this.objectCountEl.textContent = `${allForScale.length} ${scaleMeta.pluralNoun}`;
    } else {
      this.objectCountEl.textContent = `${filtered.length} of ${allForScale.length} ${scaleMeta.pluralNoun}`;
    }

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
          : 'No saved objects yet. Hover any row and click the star icon to pin favorite halos, clusters, or volumes.'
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
    this.lastScale = state.activeScale;
  }

  private selectScale(scaleId: ScaleId): void {
    const current = store.get();
    if (current.activeScale === scaleId) return;
    uisfx.play('scale');
    const first = [...current.nativeSnapshots, ...CATALOG_OBJECTS].find((o) => o.scale === scaleId);
    if (first) {
      store.selectObject(first);
    } else {
      store.patch({ activeScale: scaleId, suiteFilter: 'ALL' });
    }
  }
}
