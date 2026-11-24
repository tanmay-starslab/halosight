import { openNativeSnapshot } from '../api/client';
import {
  CATALOG_OBJECTS,
  NATIVE_BENCHMARK_CLUSTER,
  NATIVE_BENCHMARK_GALAXY,
  SCALE_ORDER,
  SCALES,
} from '../data/catalog';
import { store } from '../state/store';
import type { CosmicObject, ScaleId, StudioState } from '../types';

export class ScaleRail {
  readonly el: HTMLElement;
  private scalesWrap!: HTMLElement;
  private objectListEl!: HTMLElement;
  private objectCountEl!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private pathInput!: HTMLInputElement;
  private statusNoteEl!: HTMLElement;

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
        <span class="rail-section-title rail-hide-collapsed">Cosmic Scales</span>
        <button class="icon-btn" style="width:24px;height:24px;border:none;background:transparent;" data-action="collapse" title="Toggle Rail ([)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="3" y="4" width="18" height="16" rx="2"/>
            <path d="M9 4v16"/>
          </svg>
        </button>
      </div>

      <div class="rail-scales" data-slot="scales"></div>

      <div class="native-box rail-hide-collapsed">
        <div class="rail-section-title">Local Native Engine</div>
        <div class="native-input-row">
          <input
            type="text"
            class="studio-input mono"
            data-slot="hdf5-path"
            placeholder="/path/to/snap_099.hdf5"
            aria-label="Local HDF5 path"
          />
          <button class="mini-pill-btn" data-action="open-path" title="Open HDF5 via Rust POST /api/snapshot/open">Load</button>
        </div>
        <button class="benchmark-btn" data-action="load-benchmark-galaxy">
          <span>⚡</span>
          <span>Load Native Benchmark Galaxy</span>
        </button>
        <div class="benchmark-subrow">
          <button class="mini-pill-btn" data-action="load-benchmark-cluster">Benchmark Cluster</button>
          <button class="mini-pill-btn" data-action="open-hdf5-modal">Drop HDF5…</button>
        </div>
        <div class="mono" data-slot="native-note" style="font-size:10px;color:var(--text-muted);min-height:14px;"></div>
      </div>

      <div class="rail-objects-wrap rail-hide-collapsed">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span class="rail-section-title">Catalog Objects</span>
          <span class="mono" data-slot="object-count" style="font-size:10px;color:var(--text-muted);"></span>
        </div>
        <input
          type="search"
          class="studio-input"
          data-slot="object-search"
          placeholder="Filter suite, halo, cluster…"
          aria-label="Filter objects"
        />
        <div class="rail-object-list" data-slot="object-list"></div>
      </div>
    `;

    this.scalesWrap = this.el.querySelector('[data-slot="scales"]')!;
    this.objectListEl = this.el.querySelector('[data-slot="object-list"]')!;
    this.objectCountEl = this.el.querySelector('[data-slot="object-count"]')!;
    this.searchInput = this.el.querySelector('[data-slot="object-search"]')!;
    this.pathInput = this.el.querySelector('[data-slot="hdf5-path"]')!;
    this.statusNoteEl = this.el.querySelector('[data-slot="native-note"]')!;

    this.el.querySelector('[data-action="collapse"]')?.addEventListener('click', () => {
      store.patch({ railCollapsed: !store.get().railCollapsed });
    });

    this.searchInput.addEventListener('input', () => {
      store.patch({ searchQuery: this.searchInput.value });
    });

    this.el.querySelector('[data-action="open-path"]')?.addEventListener('click', () => {
      const p = this.pathInput.value.trim();
      if (p) void this.loadNativePath(p);
    });

    this.pathInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && this.pathInput.value.trim()) {
        void this.loadNativePath(this.pathInput.value.trim());
      }
    });

    this.el.querySelector('[data-action="load-benchmark-galaxy"]')?.addEventListener('click', () => {
      void this.loadNativePath('benchmark://tng50-1/halo_472.hdf5', NATIVE_BENCHMARK_GALAXY);
    });

    this.el.querySelector('[data-action="load-benchmark-cluster"]')?.addEventListener('click', () => {
      void this.loadNativePath('benchmark://tng-cluster/halo_001.hdf5', NATIVE_BENCHMARK_CLUSTER);
    });

    this.el.querySelector('[data-action="open-hdf5-modal"]')?.addEventListener('click', () => {
      store.patch({ hdf5ModalOpen: true });
    });
  }

  private async loadNativePath(path: string, preset?: CosmicObject): Promise<void> {
    this.statusNoteEl.textContent = 'Opening HDF5 & building KD-tree…';
    const res = await openNativeSnapshot(path, preset);
    const existing = store.get().nativeSnapshots.filter((s) => s.id !== res.object.id);
    store.patch({
      engineMode: 'rust-local',
      nativeSnapshots: [res.object, ...existing],
    });
    store.selectObject(res.object);
    store.updateTelemetry({
      voxelizeLatencyMs: res.latencyMs,
      lastError: null,
    });
    this.statusNoteEl.textContent =
      res.source === 'rust-local'
        ? `Rust KD-tree ready in ${res.latencyMs.toFixed(1)} ms`
        : `Ready (${res.latencyMs.toFixed(1)} ms · local synth)`;
  }

  private sync(state: StudioState): void {
    this.el.classList.toggle('collapsed', state.railCollapsed);

    // Render 4 scale switchers
    this.scalesWrap.innerHTML = '';
    for (const scaleId of SCALE_ORDER) {
      const meta = SCALES[scaleId];
      const btn = document.createElement('button');
      btn.className = `scale-card${state.activeScale === scaleId ? ' active' : ''}`;
      btn.style.setProperty('--scale-accent', meta.accentHex);
      btn.title = `${meta.id} — ${meta.rangeLabel} (${meta.statsLabel})`;

      if (state.railCollapsed) {
        btn.innerHTML = `<span class="scale-badge" style="font-size:10.5px;">${meta.id}</span>`;
      } else {
        btn.innerHTML = `
          <div class="scale-card-row">
            <span class="scale-badge">${meta.id}</span>
            <span class="scale-range mono">${meta.rangeLabel}</span>
          </div>
          <div class="scale-stats">${meta.statsLabel}</div>
        `;
      }

      btn.addEventListener('click', () => this.selectScale(scaleId));
      this.scalesWrap.appendChild(btn);
    }

    // Filter objects for active scale
    const allObjects = [...state.nativeSnapshots, ...CATALOG_OBJECTS];
    const q = state.searchQuery.trim().toLowerCase();
    const filtered = allObjects.filter((obj) => {
      if (obj.scale !== state.activeScale) return false;
      if (!q) return true;
      return (
        obj.name.toLowerCase().includes(q) ||
        obj.suite.toLowerCase().includes(q) ||
        obj.massLabel.toLowerCase().includes(q)
      );
    });

    const scaleMeta = SCALES[state.activeScale];
    this.objectCountEl.textContent = `${filtered.length} / ${scaleMeta.objectCount}`;

    this.objectListEl.innerHTML = '';
    for (const obj of filtered) {
      const item = document.createElement('button');
      item.className = `object-item${state.activeObject.id === obj.id ? ' active' : ''}`;
      item.innerHTML = `
        <div class="object-name">${obj.name}</div>
        <div class="object-meta">
          <span>${obj.suite} · z=${obj.redshift.toFixed(1)}</span>
          <span class="mono">${obj.massLabel}</span>
        </div>
      `;
      item.addEventListener('click', () => store.selectObject(obj));
      this.objectListEl.appendChild(item);
    }
  }

  private selectScale(scaleId: ScaleId): void {
    const current = store.get();
    if (current.activeScale === scaleId) return;
    const first = [...current.nativeSnapshots, ...CATALOG_OBJECTS].find((o) => o.scale === scaleId);
    if (first) {
      store.selectObject(first);
    } else {
      store.patch({ activeScale: scaleId });
    }
  }
}
