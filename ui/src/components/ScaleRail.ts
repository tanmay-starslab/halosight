import { CATALOG_OBJECTS, SCALE_ORDER, SCALES } from '../data/catalog';
import { store } from '../state/store';
import type { CatalogSortId, CosmicObject, ScaleId, StudioState } from '../types';
import { uisfx } from '../utils/uisfx';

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
  return suite.length > 13 ? `${suite.slice(0, 12)}…` : suite;
}

export class ScaleRail {
  readonly el: HTMLElement;
  private atlasTitleEl!: HTMLElement;
  private scalesWrap!: HTMLElement;
  private suitesWrap!: HTMLElement;
  private suitesOuterEl!: HTMLElement;
  private suitesNextBtn!: HTMLButtonElement;
  private objectListEl!: HTMLElement;
  private objectCountEl!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private sortSelect!: HTMLSelectElement;

  private lastListKey = '';
  private lastScalesKey = '';
  private lastScale: ScaleId | null = null;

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
        <span class="rail-section-title rail-hide-collapsed" data-slot="atlas-title">Atlas · 901 Objects</span>
        <button class="icon-btn-flat rail-collapse-btn" data-action="collapse" title="Toggle Object Rail ([)" aria-label="Toggle Object Sidebar">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <path d="M15 18l-6-6 6-6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
      </div>

      <div class="rail-top-actions rail-hide-collapsed">
        <button class="rail-local-hdf5-btn" data-action="open-hdf5-modal" title="Load a local .hdf5/.h5 snapshot into Rust SALSA + CLOUDY">
          <span>+ Open Local HDF5</span>
          <span class="mono rail-rust-tag">Rust</span>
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

        <div class="rail-suite-pills-wrap" data-slot="suite-pills-wrap">
          <div class="rail-suite-pills" data-slot="suite-pills" title="Scroll horizontally to browse simulation suites"></div>
          <button type="button" class="rail-suite-scroll-btn" data-action="scroll-suites" title="More simulation suites" aria-label="Scroll simulation suites right">›</button>
        </div>

        <div class="rail-object-list" data-slot="object-list"></div>
      </div>
    `;

    this.atlasTitleEl = this.el.querySelector('[data-slot="atlas-title"]')!;
    this.scalesWrap = this.el.querySelector('[data-slot="scales"]')!;
    this.suitesOuterEl = this.el.querySelector('[data-slot="suite-pills-wrap"]')!;
    this.suitesWrap = this.el.querySelector('[data-slot="suite-pills"]')!;
    this.suitesNextBtn = this.el.querySelector('[data-action="scroll-suites"]')!;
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

    this.sortSelect.addEventListener('change', () => {
      uisfx.play('select');
      store.patch({ sortBy: this.sortSelect.value as CatalogSortId });
    });

    this.el.querySelector('[data-action="open-hdf5-modal"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      store.patch({ hdf5ModalOpen: true });
    });

    this.suitesWrap.addEventListener(
      'wheel',
      (e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          this.suitesWrap.scrollLeft += e.deltaY;
          e.preventDefault();
          this.updateSuiteOverflow();
        }
      },
      { passive: false },
    );
    this.suitesWrap.addEventListener('scroll', () => this.updateSuiteOverflow(), { passive: true });
    this.suitesNextBtn.addEventListener('click', () => {
      const remaining = this.suitesWrap.scrollWidth - this.suitesWrap.clientWidth - this.suitesWrap.scrollLeft;
      if (remaining <= 6) {
        this.suitesWrap.scrollTo({ left: 0, behavior: 'smooth' });
      } else {
        this.suitesWrap.scrollBy({ left: 110, behavior: 'smooth' });
      }
    });
  }

  private updateSuiteOverflow(): void {
    const el = this.suitesWrap;
    if (!el || !this.suitesOuterEl) return;
    const hasOverflow = el.scrollWidth - el.clientWidth > 4;
    const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
    const atStart = el.scrollLeft <= 4;
    this.suitesOuterEl.classList.toggle('has-overflow-right', hasOverflow && !atEnd);
    this.suitesOuterEl.classList.toggle('has-overflow-left', hasOverflow && !atStart);
    this.suitesNextBtn.hidden = !hasOverflow || atEnd;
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
    if (this.atlasTitleEl) {
      this.atlasTitleEl.textContent = `Atlas · ${totalObjects} Objects`;
    }

    // 4 compact scale pills: dynamic count includes loaded Local HDF5 snapshots (only re-render on real change)
    const scalesKey = `${state.activeScale}|${state.railCollapsed}|${state.nativeSnapshots.map((s) => s.scale).join(',')}`;
    if (scalesKey !== this.lastScalesKey) {
      this.lastScalesKey = scalesKey;
      this.scalesWrap.innerHTML = '';
      for (const scaleId of SCALE_ORDER) {
        const meta = SCALES[scaleId];
        const nativeCount = state.nativeSnapshots.filter((o) => o.scale === scaleId).length;
        const scaleCount = meta.objectCount + nativeCount;
        const btn = document.createElement('button');
        btn.className = `rail-scale-pill${state.activeScale === scaleId ? ' active' : ''}`;
        btn.title = `${meta.id} — ${meta.rangeLabel} (${meta.statsLabel})`;

        if (state.railCollapsed) {
          btn.innerHTML = `<span class="scale-badge" style="font-size:10px;">${meta.id}</span>`;
        } else {
          btn.innerHTML = `
            <span class="scale-badge">${meta.id}</span>
            <span class="rail-scale-count mono">${scaleCount}</span>
          `;
        }

        btn.addEventListener('click', () => this.selectScale(scaleId));
        this.scalesWrap.appendChild(btn);
      }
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
      btn.title = value === 'ALL' ? 'Show all simulation suites' : `Filter by ${value}`;
      btn.addEventListener('click', () => {
        uisfx.play('select');
        store.patch({ suiteFilter: value });
      });
      return btn;
    };
    pillsFrag.appendChild(makePill('All', 'ALL'));
    for (const s of suiteKeys) {
      pillsFrag.appendChild(makePill(shortSuiteLabel(s), s));
    }
    this.suitesWrap.innerHTML = '';
    this.suitesWrap.appendChild(pillsFrag);
    requestAnimationFrame(() => this.updateSuiteOverflow());
    const activePill = this.suitesWrap.querySelector<HTMLElement>('.suite-pill.active');
    if (activePill) {
      activePill.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }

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
