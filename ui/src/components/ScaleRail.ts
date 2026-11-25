import { CATALOG_OBJECTS, SCALE_ORDER, SCALES } from '../data/catalog';
import { store } from '../state/store';
import type { CatalogSortId, CosmicObject, ScaleId, StudioState } from '../types';
import { uisfx } from '../utils/uisfx';

function objectMassMetric(obj: CosmicObject): number {
  if (obj.scale === 'ICM') return obj.m200c ?? obj.mstar ?? 0;
  return obj.mstar ?? obj.m200c ?? obj.boxSize ?? 0;
}

export class ScaleRail {
  readonly el: HTMLElement;
  private scalesWrap!: HTMLElement;
  private suitesWrap!: HTMLElement;
  private objectListEl!: HTMLElement;
  private objectCountEl!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private sortSelect!: HTMLSelectElement;

  private lastListKey = '';

  constructor() {
    this.el = document.createElement('aside');
    this.el.className = 'scale-rail';
    this.render();
    this.sync(store.get());
    store.subscribe((state) => this.sync(state));
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="rail-top">
        <span class="rail-section-title rail-hide-collapsed">Atlas · 901 Objects</span>
        <button class="icon-btn-flat" data-action="collapse" title="Toggle Object Rail ([)" aria-label="Collapse sidebar">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <path d="M15 18l-6-6 6-6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
      </div>

      <div class="rail-top-actions rail-hide-collapsed">
        <button class="rail-local-hdf5-btn" data-action="open-hdf5-modal" title="Load a local .hdf5/.h5 snapshot into Rust SALSA + CLOUDY">
          <span>+ Open Local HDF5</span>
          <span class="mono" style="font-size:10px;opacity:0.85;">Rust</span>
        </button>
      </div>

      <div class="rail-scale-pills" data-slot="scales"></div>

      <div class="rail-objects-wrap rail-hide-collapsed">
        <div class="rail-objects-header">
          <span class="mono" data-slot="object-count">507 of 507 galaxies</span>
          <select class="rail-sort-select" data-slot="sort-select" aria-label="Sort objects">
            <option value="default">Default</option>
            <option value="mass-desc">Mass ↓</option>
            <option value="name-asc">Name</option>
          </select>
        </div>

        <input
          type="search"
          class="studio-input"
          data-slot="object-search"
          placeholder="Search halo, suite, cluster…"
          aria-label="Filter objects"
        />

        <div class="rail-suite-pills" data-slot="suite-pills"></div>

        <div class="rail-object-list" data-slot="object-list"></div>
      </div>
    `;

    this.scalesWrap = this.el.querySelector('[data-slot="scales"]')!;
    this.suitesWrap = this.el.querySelector('[data-slot="suite-pills"]')!;
    this.objectListEl = this.el.querySelector('[data-slot="object-list"]')!;
    this.objectCountEl = this.el.querySelector('[data-slot="object-count"]')!;
    this.searchInput = this.el.querySelector('[data-slot="object-search"]')!;
    this.sortSelect = this.el.querySelector('[data-slot="sort-select"]')!;

    this.el.querySelector('[data-action="collapse"]')?.addEventListener('click', () => {
      store.patch({ railCollapsed: !store.get().railCollapsed });
    });

    this.searchInput.addEventListener('input', () => {
      store.patch({ searchQuery: this.searchInput.value });
    });

    this.sortSelect.addEventListener('change', () => {
      store.patch({ sortBy: this.sortSelect.value as CatalogSortId });
    });

    this.el.querySelector('[data-action="open-hdf5-modal"]')?.addEventListener('click', () => {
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

    // 4 compact scale pills: ISM (6), CGM (507), ICM (382), IGM (6)
    this.scalesWrap.innerHTML = '';
    for (const scaleId of SCALE_ORDER) {
      const meta = SCALES[scaleId];
      const btn = document.createElement('button');
      btn.className = `rail-scale-pill${state.activeScale === scaleId ? ' active' : ''}`;
      btn.title = `${meta.id} — ${meta.rangeLabel} (${meta.statsLabel})`;

      if (state.railCollapsed) {
        btn.innerHTML = `<span class="scale-badge" style="font-size:10px;">${meta.id}</span>`;
      } else {
        btn.innerHTML = `
          <span class="scale-badge">${meta.id}</span>
          <span class="rail-scale-count mono">${meta.objectCount}</span>
        `;
      }

      btn.addEventListener('click', () => this.selectScale(scaleId));
      this.scalesWrap.appendChild(btn);
    }

    if (state.railCollapsed) return;

    const allForScale = [...state.nativeSnapshots, ...CATALOG_OBJECTS].filter(
      (obj) => obj.scale === state.activeScale,
    );

    const suiteCounts = new Map<string, number>();
    for (const obj of allForScale) {
      const key = obj.suite.startsWith('CAMELS') ? 'CAMELS' : obj.suite;
      suiteCounts.set(key, (suiteCounts.get(key) ?? 0) + 1);
    }
    const suiteKeys = Array.from(suiteCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => k);

    const listKey = `${state.activeScale}|${state.suiteFilter}|${state.searchQuery}|${state.sortBy}|${state.nativeSnapshots.length}|${state.activeObject.id}`;
    if (listKey === this.lastListKey) return;
    this.lastListKey = listKey;

    const pillsFrag = document.createDocumentFragment();
    const makePill = (label: string, value: string) => {
      const btn = document.createElement('button');
      btn.className = `suite-pill${state.suiteFilter === value ? ' active' : ''}`;
      btn.textContent = label;
      btn.addEventListener('click', () => {
        uisfx.play('select');
        store.patch({ suiteFilter: value });
      });
      return btn;
    };
    pillsFrag.appendChild(makePill('All', 'ALL'));
    for (const s of suiteKeys) {
      const shortLabel = s.length > 16 ? `${s.slice(0, 15)}…` : s;
      pillsFrag.appendChild(makePill(shortLabel, s));
    }
    this.suitesWrap.innerHTML = '';
    this.suitesWrap.appendChild(pillsFrag);

    const q = state.searchQuery.trim().toLowerCase();
    let filtered = allForScale.filter((obj) => {
      if (state.suiteFilter !== 'ALL') {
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
        obj.id.toLowerCase().includes(q)
      );
    });

    if (state.sortBy === 'mass-desc') {
      filtered = [...filtered].sort((a, b) => objectMassMetric(b) - objectMassMetric(a));
    } else if (state.sortBy === 'name-asc') {
      filtered = [...filtered].sort((a, b) => a.name.localeCompare(b.name));
    }

    const scaleMeta = SCALES[state.activeScale];
    this.objectCountEl.textContent = `${filtered.length} of ${allForScale.length} ${scaleMeta.pluralNoun}`;

    const frag = document.createDocumentFragment();
    for (const obj of filtered) {
      const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
      const item = document.createElement('button');
      item.className = `object-item${state.activeObject.id === obj.id ? ' active' : ''}`;
      item.dataset.objectId = obj.id;
      item.innerHTML = `
        <div class="object-name">${isLocal ? '⬡ ' : ''}${obj.name}</div>
        <div class="object-meta">
          <span>${obj.suite} · z=${obj.redshift.toFixed(1)}</span>
          <span class="mono">${obj.massLabel}</span>
        </div>
      `;
      item.addEventListener('click', () => {
        uisfx.play('select');
        store.selectObject(obj);
      });
      frag.appendChild(item);
    }
    this.objectListEl.innerHTML = '';
    this.objectListEl.appendChild(frag);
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
