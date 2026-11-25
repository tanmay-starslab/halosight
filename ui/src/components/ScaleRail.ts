import { CATALOG_OBJECTS, SCALE_ORDER, SCALES } from '../data/catalog';
import { store } from '../state/store';
import type { CatalogSortId, CosmicObject, ScaleId, StudioState } from '../types';
import { uisfx } from '../utils/uisfx';

const FAVORITES_STORAGE_KEY = 'cgs_favorites_v1';
const SAVED_SUITE_FILTER = 'SAVED';
const RAIL_STYLE_ID = 'cgs-scale-rail-wave10-styles';

const STAR_OUTLINE_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.8l2.85 5.77 6.37.93-4.61 4.49 1.09 6.35L12 17.34l-5.7 3 1.09-6.35-4.61-4.49 6.37-.93L12 2.8z"/></svg>`;
const STAR_FILLED_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.8l2.85 5.77 6.37.93-4.61 4.49 1.09 6.35L12 17.34l-5.7 3 1.09-6.35-4.61-4.49 6.37-.93L12 2.8z"/></svg>`;

function ensureScaleRailStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(RAIL_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = RAIL_STYLE_ID;
  style.textContent = `
    :where(.rail-header-title) {
      display: inline-flex;
      align-items: baseline;
      gap: 7px;
      min-width: 0;
    }
    :where(.rail-atlas-heading) {
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--text-primary);
      line-height: 1.2;
    }
    :where(.rail-atlas-count) {
      font-size: 12px;
      font-weight: 450;
      color: var(--text-muted);
      white-space: nowrap;
    }
    .rail-scale-pills.rail-scale-segmented {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 2px;
      padding: 3px;
      margin: 8px 10px 4px;
      border-radius: 8px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
    }
    .scale-rail.collapsed .rail-scale-pills.rail-scale-segmented {
      grid-template-columns: 1fr;
      margin: 6px 5px;
      padding: 2px;
      gap: 4px;
      background: transparent;
      border: none;
    }
    .rail-scale-pills.rail-scale-segmented .rail-scale-pill {
      justify-content: center;
      height: 28px;
      padding: 0 4px;
      border-radius: 6px;
      border: 1px solid transparent;
      font-size: 12px;
      font-weight: 600;
    }
    .rail-scale-pills.rail-scale-segmented .rail-scale-pill .scale-badge {
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.01em;
    }
    .scale-rail.collapsed .rail-scale-pills.rail-scale-segmented .rail-scale-pill {
      height: 30px;
      padding: 0;
    }
    .scale-rail.collapsed .rail-scale-pills.rail-scale-segmented .rail-scale-pill .scale-badge {
      font-size: 10.5px;
    }
    :where(.rail-filter-row) {
      display: grid;
      grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
      gap: 6px;
      align-items: center;
    }
    :where(.rail-suite-select),
    :where(.rail-filter-row .rail-sort-select) {
      width: 100%;
      height: 30px;
      padding: 0 8px;
      border-radius: 7px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
      font-size: 12px;
      color: var(--text-primary);
      outline: none;
      cursor: pointer;
      min-width: 0;
    }
    :where(.rail-suite-select:hover),
    :where(.rail-filter-row .rail-sort-select:hover) {
      border-color: var(--border-strong);
    }
    :where(.rail-suite-select:focus-visible) {
      outline: 2px solid var(--focus-ring);
      outline-offset: -1px;
      border-color: var(--accent-border);
      box-shadow: 0 0 0 3px var(--focus-ring-soft);
    }
    :where(.rail-quick-filters) {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    :where(.rail-objects-header) {
      font-size: 12px;
      min-height: 24px;
    }
    :where(.rail-count-label) {
      font-size: 12px;
      color: var(--text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    :where(.rail-quick-filters .suite-pill) {
      height: 24px;
      padding: 0 8px;
      font-size: 11.5px;
      border-radius: 6px;
    }
    :where(.rail-search-input) {
      height: 32px;
      padding: 0 10px;
      font-size: 13px;
      border-radius: 7px;
    }
    :where(.rail-object-list .object-item) {
      padding: 8px 10px;
      gap: 4px;
      border-radius: 7px;
    }
    :where(.rail-object-list .object-name) {
      font-size: 13.5px;
      font-weight: 600;
      line-height: 1.3;
    }
    :where(.rail-object-list .object-meta) {
      font-size: 12px;
      gap: 8px;
      line-height: 1.25;
    }
    :where(.object-meta-left) {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      overflow: hidden;
    }
    :where(.object-meta-left > span) {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    :where(.object-meta-scale) {
      font-weight: 600;
      color: var(--accent-text);
      flex-shrink: 0;
    }
    :where(.object-meta-z) {
      flex-shrink: 0;
      color: var(--text-muted);
    }
    :where(.object-meta-mass) {
      flex-shrink: 0;
      white-space: nowrap;
      color: var(--text-secondary);
    }
    :where(.rail-footer-actions) {
      padding: 8px 10px 10px;
      border-top: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }
    :where(.rail-footer-actions .rail-local-hdf5-btn) {
      justify-content: center;
      height: 32px;
      font-size: 12.5px;
      font-weight: 500;
      border-radius: 7px;
    }
  `;
  document.head.appendChild(style);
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

export class ScaleRail {
  readonly el: HTMLElement;
  private atlasCountEl!: HTMLElement;
  private scalesWrap!: HTMLElement;
  private suiteSelect!: HTMLSelectElement;
  private allToggleBtn!: HTMLButtonElement;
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
  private lastScale: ScaleId | null = null;

  constructor() {
    ensureScaleRailStyles();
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
        <div class="rail-header-title rail-hide-collapsed" data-slot="atlas-title">
          <span class="rail-atlas-heading">Atlas</span>
          <span class="rail-atlas-count" data-slot="atlas-count">901 objects</span>
        </div>
        <button class="icon-btn-flat rail-collapse-btn" data-action="collapse" title="Toggle Object Rail ([)" aria-label="Toggle Object Sidebar">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <path d="M15 18l-6-6 6-6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
      </div>

      <div class="rail-scale-pills rail-scale-segmented" data-slot="scales" role="tablist" aria-label="Cosmic scales"></div>

      <div class="rail-objects-wrap rail-hide-collapsed">
        <input
          type="search"
          class="studio-input rail-search-input"
          data-slot="object-search"
          placeholder="Search galaxies, suites…"
          aria-label="Filter objects"
        />

        <div class="rail-filter-row">
          <select class="rail-suite-select" data-slot="suite-select" aria-label="Filter by simulation suite">
            <option value="ALL">All Suites</option>
          </select>
          <select class="rail-sort-select" data-slot="sort-select" aria-label="Sort objects">
            <option value="default">Default</option>
            <option value="mass-desc">Mass ↓</option>
            <option value="name-asc">Name</option>
          </select>
        </div>

        <div class="rail-objects-header">
          <span class="rail-count-label" data-slot="object-count">507 of 507 galaxies</span>
          <div class="rail-quick-filters" data-slot="quick-filters">
            <button
              type="button"
              class="suite-pill rail-all-toggle"
              data-suite="ALL"
              title="Show all simulation suites"
            >All</button>
            <button
              type="button"
              class="suite-pill suite-pill-saved rail-saved-toggle"
              data-suite="SAVED"
              title="Show bookmarked objects across all scales"
            >★ Saved</button>
          </div>
        </div>

        <div class="rail-object-list" data-slot="object-list"></div>
      </div>

      <div class="rail-footer-actions rail-hide-collapsed">
        <button type="button" class="rail-local-hdf5-btn" data-action="open-hdf5-modal" title="Load a local .hdf5/.h5 snapshot into Rust SALSA + CLOUDY">
          <span>Open Local HDF5…</span>
        </button>
      </div>
    `;

    this.atlasCountEl = this.el.querySelector('[data-slot="atlas-count"]')!;
    this.scalesWrap = this.el.querySelector('[data-slot="scales"]')!;
    this.suiteSelect = this.el.querySelector('[data-slot="suite-select"]')!;
    this.allToggleBtn = this.el.querySelector('[data-suite="ALL"]')!;
    this.savedToggleBtn = this.el.querySelector('[data-suite="SAVED"]')!;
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

    this.suiteSelect.addEventListener('change', () => {
      uisfx.play('select');
      store.patch({ suiteFilter: this.suiteSelect.value });
    });

    this.sortSelect.addEventListener('change', () => {
      uisfx.play('select');
      store.patch({ sortBy: this.sortSelect.value as CatalogSortId });
    });

    this.allToggleBtn.addEventListener('click', () => {
      uisfx.play('select');
      store.patch({ suiteFilter: 'ALL' });
    });

    this.savedToggleBtn.addEventListener('click', () => {
      uisfx.play('select');
      const next = store.get().suiteFilter === SAVED_SUITE_FILTER ? 'ALL' : SAVED_SUITE_FILTER;
      store.patch({ suiteFilter: next });
    });

    this.el.querySelector('[data-action="open-hdf5-modal"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      store.patch({ hdf5ModalOpen: true });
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
      this.atlasCountEl.textContent = `${totalObjects} objects`;
    }

    // Single-row 4-way segmented Scale Switcher (ISM | CGM | ICM | IGM)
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
        btn.dataset.scale = meta.id;
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', String(isActive));
        btn.title = `${meta.id} — ${meta.rangeLabel} (${scaleCount} ${meta.pluralNoun})`;
        btn.innerHTML = `<span class="scale-badge">${meta.id}</span>`;
        btn.addEventListener('click', () => this.selectScale(scaleId));
        this.scalesWrap.appendChild(btn);
      }
    }

    if (state.railCollapsed) return;

    const allObjects = [...state.nativeSnapshots, ...CATALOG_OBJECTS];
    const allForScale = allObjects.filter((obj) => obj.scale === state.activeScale);
    const savedAll = allObjects.filter((obj) => this.favorites.has(obj.id));
    const savedCount = savedAll.length;
    const isSavedMode = state.suiteFilter === SAVED_SUITE_FILTER;

    const suiteCounts = new Map<string, number>();
    for (const obj of allForScale) {
      const key = obj.suite.startsWith('CAMELS') ? 'CAMELS' : obj.suite;
      suiteCounts.set(key, (suiteCounts.get(key) ?? 0) + 1);
    }
    const suiteEntries = Array.from(suiteCounts.entries()).sort((a, b) => b[1] - a[1]);

    const viewKey = `${state.activeScale}|${state.suiteFilter}|${state.searchQuery}|${state.sortBy}`;
    const listKey = `${viewKey}|${state.nativeSnapshots.length}|${state.activeObject.id}|fav:${this.favoritesVersion}`;
    if (listKey === this.lastListKey) return;
    const preserveScroll = viewKey === this.lastViewKey;
    const prevScrollTop = preserveScroll ? this.objectListEl.scrollTop : 0;
    this.lastListKey = listKey;
    this.lastViewKey = viewKey;

    // Populate Suite Filter <select> dropdown
    const optionsFrag = document.createDocumentFragment();
    const allOpt = document.createElement('option');
    allOpt.value = 'ALL';
    allOpt.textContent = 'All Suites';
    optionsFrag.appendChild(allOpt);

    const savedOpt = document.createElement('option');
    savedOpt.value = SAVED_SUITE_FILTER;
    savedOpt.textContent = `★ Saved (${savedCount})`;
    optionsFrag.appendChild(savedOpt);

    for (const [suiteName, count] of suiteEntries) {
      const opt = document.createElement('option');
      opt.value = suiteName;
      opt.textContent = `${suiteName} (${count})`;
      optionsFrag.appendChild(opt);
    }
    this.suiteSelect.innerHTML = '';
    this.suiteSelect.appendChild(optionsFrag);
    const validValues = new Set(['ALL', SAVED_SUITE_FILTER, ...suiteEntries.map(([k]) => k)]);
    this.suiteSelect.value = validValues.has(state.suiteFilter) ? state.suiteFilter : 'ALL';

    // Sync compact All / ★ Saved quick-filter buttons
    this.allToggleBtn.classList.toggle('active', state.suiteFilter === 'ALL');
    this.allToggleBtn.setAttribute('aria-pressed', String(state.suiteFilter === 'ALL'));

    this.savedToggleBtn.classList.toggle('active', isSavedMode);
    this.savedToggleBtn.classList.toggle('has-saved', savedCount > 0);
    this.savedToggleBtn.setAttribute('aria-pressed', String(isSavedMode));
    this.savedToggleBtn.textContent = savedCount > 0 ? `★ Saved (${savedCount})` : '★ Saved';
    this.savedToggleBtn.title = `Show ${savedCount} bookmarked objects across all scales`;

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
        : `${savedCount} saved / ${allObjects.length} atlas`;
    } else {
      this.objectCountEl.textContent =
        filtered.length === allForScale.length
          ? `${allForScale.length} ${scaleMeta.pluralNoun}`
          : `${filtered.length} of ${allForScale.length} ${scaleMeta.pluralNoun}`;
    }

    const frag = document.createDocumentFragment();
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'rail-empty-state';
      empty.textContent = isSavedMode
        ? q
          ? 'No saved objects match this search.'
          : 'No saved objects yet. Hover any row and click ★ to pin favorite halos, clusters, or volumes.'
        : 'No matching objects.';
      frag.appendChild(empty);
    } else {
      for (const obj of filtered) {
        const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
        const isFav = this.favorites.has(obj.id);
        const item = document.createElement('div');
        item.className = `object-item${state.activeObject.id === obj.id ? ' active' : ''}${isFav ? ' is-fav' : ''}`;
        item.setAttribute('role', 'button');
        item.tabIndex = 0;
        item.dataset.objectId = obj.id;

        const scaleSpan = isSavedMode ? `<span class="object-meta-scale">${obj.scale}</span>` : '';

        item.innerHTML = `
          <div class="object-item-head">
            <div class="object-name">${isLocal ? '⬡ ' : ''}${obj.name}</div>
            <button
              type="button"
              class="rail-fav-btn${isFav ? ' is-fav' : ''}"
              data-action="toggle-fav"
              data-fav-toggle="${obj.id}"
              aria-pressed="${isFav}"
              aria-label="${isFav ? `Remove ${obj.name} from saved objects` : `Save ${obj.name} to favorites`}"
              title="${isFav ? 'Remove from Saved' : 'Bookmark to Saved'}"
            >${isFav ? STAR_FILLED_SVG : STAR_OUTLINE_SVG}</button>
          </div>
          <div class="object-meta">
            <span class="object-meta-left">${scaleSpan}<span>${obj.suite}</span><span class="mono object-meta-z">z=${obj.redshift.toFixed(1)}</span></span>
            <span class="mono object-meta-mass">${obj.massLabel}</span>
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
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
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
