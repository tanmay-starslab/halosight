import { openNativeSnapshot } from '../api/client';
import { NATIVE_BENCHMARK_CLUSTER, NATIVE_BENCHMARK_GALAXY } from '../data/catalog';
import { store } from '../state/store';
import type { CosmicObject } from '../types';
import { uisfx } from '../utils/uisfx';

export class Hdf5Modal {
  readonly el: HTMLElement;
  private pathInput!: HTMLInputElement;
  private dropzone!: HTMLElement;
  private feedbackEl!: HTMLElement;

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop';
    this.render();

    store.subscribe((state, changed) => {
      if (changed.has('hdf5ModalOpen')) {
        this.el.classList.toggle('open', state.hdf5ModalOpen);
        if (state.hdf5ModalOpen) {
          this.feedbackEl.textContent = '';
          this.feedbackEl.classList.remove('is-error');
          requestAnimationFrame(() => this.pathInput.focus());
        }
      }
    });
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="palette-card" style="width:min(520px, calc(100vw - 32px));padding:16px;gap:12px;" role="dialog" aria-modal="true" aria-label="Open Native HDF5">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <div>
            <div style="font-size:14px;font-weight:600;color:var(--text-primary);">Open Local HDF5 Simulation</div>
            <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">
              Streams Voronoi / SPH / AMR gas cells into Rust KD-tree via <span class="mono">POST /api/snapshot/open</span>
            </div>
          </div>
          <button class="icon-btn" data-action="close" aria-label="Close">✕</button>
        </div>

        <div class="hdf5-dropzone" data-slot="dropzone">
          <div style="font-weight:500;color:var(--text-primary);margin-bottom:4px;">Drop an .hdf5 / .h5 snapshot file here</div>
          <div style="font-size:11px;color:var(--text-muted);">Supports IllustrisTNG, FIRE-2, EAGLE, SIMBA, Auriga, Enzo/FOGGIE, Athena++</div>
        </div>

        <div style="display:flex;gap:6px;">
          <input
            type="text"
            class="studio-input mono"
            style="height:32px;"
            data-slot="path-input"
            placeholder="/data/simulations/TNG50-1/snap_099.hdf5"
          />
          <button class="primary-btn" style="height:32px;padding:0 14px;" data-action="submit-path">Open Snapshot</button>
        </div>

        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="mini-pill-btn" style="height:28px;flex:1;" data-action="preset-galaxy">Benchmark: TNG50-1 Galaxy Halo</button>
          <button class="mini-pill-btn" style="height:28px;flex:1;" data-action="preset-cluster">Benchmark: TNG-Cluster ICM Core</button>
        </div>

        <div class="mono hdf5-feedback" data-slot="feedback"></div>
      </div>
    `;

    this.pathInput = this.el.querySelector('[data-slot="path-input"]')!;
    this.dropzone = this.el.querySelector('[data-slot="dropzone"]')!;
    this.feedbackEl = this.el.querySelector('[data-slot="feedback"]')!;

    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        uisfx.play('popover-close');
        store.patch({ hdf5ModalOpen: false });
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      uisfx.play('popover-close');
      store.patch({ hdf5ModalOpen: false });
    });

    this.el.querySelector('[data-action="submit-path"]')?.addEventListener('click', () => {
      const p = this.pathInput.value.trim();
      if (p) {
        uisfx.play('select');
        void this.openPath(p);
      }
    });

    this.pathInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && this.pathInput.value.trim()) {
        uisfx.play('select');
        void this.openPath(this.pathInput.value.trim());
      } else if (e.key === 'Escape') {
        uisfx.play('popover-close');
        store.patch({ hdf5ModalOpen: false });
      }
    });

    this.el.querySelector('[data-action="preset-galaxy"]')?.addEventListener('click', () => {
      uisfx.play('select');
      void this.openPath('benchmark://tng50-1/halo_488530.hdf5', NATIVE_BENCHMARK_GALAXY);
    });

    this.el.querySelector('[data-action="preset-cluster"]')?.addEventListener('click', () => {
      uisfx.play('select');
      void this.openPath('benchmark://tng-cluster/h14258311.hdf5', NATIVE_BENCHMARK_CLUSTER);
    });

    this.dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.dropzone.classList.add('dragover');
    });
    this.dropzone.addEventListener('dragleave', () => {
      this.dropzone.classList.remove('dragover');
    });
    this.dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dropzone.classList.remove('dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        uisfx.play('select');
        this.pathInput.value = file.name;
        void this.openPath(file.name);
      }
    });
  }

  private async openPath(path: string, preset?: CosmicObject): Promise<void> {
    this.feedbackEl.classList.remove('is-error');
    this.feedbackEl.textContent = `Loading ${path} into Rust KD-tree…`;
    try {
      const res = await openNativeSnapshot(path, preset);
      const existing = store.get().nativeSnapshots.filter((s) => s.id !== res.object.id);
      store.patch({
        engineMode: 'rust-local',
        nativeSnapshots: [res.object, ...existing],
        hdf5ModalOpen: false,
      });
      store.selectObject(res.object);
      store.updateTelemetry({
        voxelizeLatencyMs: res.latencyMs,
        lastError: null,
      });
    } catch (err) {
      this.feedbackEl.classList.add('is-error');
      this.feedbackEl.textContent = `Failed to open snapshot: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
}
