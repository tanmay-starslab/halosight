import { store } from '../state/store';
import type { StudioState } from '../types';

export class StatusBar {
  readonly el: HTMLElement;
  private snapshotEl!: HTMLElement;
  private cellsEl!: HTMLElement;
  private rayLatEl!: HTMLElement;
  private voxLatEl!: HTMLElement;
  private memEl!: HTMLElement;

  constructor() {
    this.el = document.createElement('footer');
    this.el.className = 'status-bar';
    this.render();
    this.sync(store.get());
    store.subscribe((state) => this.sync(state));
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="status-group">
        <span class="status-item">
          <span class="status-val" data-slot="snapshot"></span>
        </span>
        <span class="status-sep"></span>
        <span class="status-item mono">
          <span>Cells:</span>
          <span class="status-val" data-slot="cells"></span>
        </span>
        <span class="status-sep"></span>
        <span class="status-item mono">
          <span>Ray:</span>
          <span class="status-val" data-slot="ray-lat"></span>
        </span>
        <span class="status-sep"></span>
        <span class="status-item mono">
          <span>Voxelize:</span>
          <span class="status-val" data-slot="vox-lat"></span>
        </span>
        <span class="status-sep"></span>
        <span class="status-item mono">
          <span>Mem:</span>
          <span class="status-val" data-slot="mem"></span>
        </span>
      </div>

      <div class="status-group">
        <span class="status-item mono" style="font-size:10.5px;">
          ⌘K Palette · Space Cast Ray · 1/2/3 Layout · Dbl-Click Zoom
        </span>
      </div>
    `;

    this.snapshotEl = this.el.querySelector('[data-slot="snapshot"]')!;
    this.cellsEl = this.el.querySelector('[data-slot="cells"]')!;
    this.rayLatEl = this.el.querySelector('[data-slot="ray-lat"]')!;
    this.voxLatEl = this.el.querySelector('[data-slot="vox-lat"]')!;
    this.memEl = this.el.querySelector('[data-slot="mem"]')!;
  }

  private sync(state: StudioState): void {
    const t = state.telemetry;
    this.snapshotEl.textContent = `[${state.activeScale}] ${t.snapshotLabel}`;
    this.cellsEl.textContent = t.activeCells.toLocaleString();
    this.rayLatEl.textContent = `${t.rayLatencyMs.toFixed(1)} ms`;
    this.voxLatEl.textContent = `${t.voxelizeLatencyMs.toFixed(1)} ms`;
    this.memEl.textContent = `${Math.round(t.memoryMb)} MB`;
  }
}
