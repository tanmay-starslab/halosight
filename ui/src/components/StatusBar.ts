import { store } from '../state/store';
import type { StudioState } from '../types';

export class StatusBar {
  readonly el: HTMLElement;
  private snapshotEl!: HTMLElement;
  private cellsEl!: HTMLElement;
  private rayLatEl!: HTMLElement;
  private voxLatEl!: HTMLElement;
  private memEl!: HTMLElement;
  private engineEl!: HTMLElement;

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
          <span class="status-dot" data-slot="engine-dot"></span>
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
          <span>Vox:</span>
          <span class="status-val" data-slot="vox-lat"></span>
        </span>
        <span class="status-sep"></span>
        <span class="status-item mono">
          <span>Mem:</span>
          <span class="status-val" data-slot="mem"></span>
        </span>
      </div>

      <div class="status-group">
        <span class="status-item mono" data-slot="engine-label" style="font-size:10.5px;"></span>
        <span class="status-sep"></span>
        <a
          class="status-link-btn"
          href="https://github.com/tanmay-starslab/cosmic-gas-studio"
          target="_blank"
          rel="noopener noreferrer"
          title="Cosmic Gas Studio on GitHub (Issues &amp; Releases)"
          style="text-decoration:none;"
        >
          GitHub ↗
        </a>
        <span class="status-sep"></span>
        <button class="status-link-btn" data-action="open-credits" title="Simulation Data Credits &amp; BibTeX Citations">
          Data Credits
        </button>
      </div>
    `;

    this.snapshotEl = this.el.querySelector('[data-slot="snapshot"]')!;
    this.cellsEl = this.el.querySelector('[data-slot="cells"]')!;
    this.rayLatEl = this.el.querySelector('[data-slot="ray-lat"]')!;
    this.voxLatEl = this.el.querySelector('[data-slot="vox-lat"]')!;
    this.memEl = this.el.querySelector('[data-slot="mem"]')!;
    this.engineEl = this.el.querySelector('[data-slot="engine-label"]')!;

    this.el.querySelector('[data-action="open-credits"]')?.addEventListener('click', () => {
      store.openHelp('credits');
    });
  }

  private sync(state: StudioState): void {
    const t = state.telemetry;
    const obj = state.activeObject;
    const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
    if (!isLocal) {
      this.snapshotEl.textContent = `[${obj.scale}] ${obj.name} · 256³ × 5 LOD · HF SSD Proxy`;
      this.cellsEl.textContent = '256³ × 5 LOD';
      this.rayLatEl.textContent = `${t.rayLatencyMs.toFixed(1)} ms`;
      this.voxLatEl.textContent = '< 2 ms SSD';
      this.memEl.textContent = `${Math.round(t.memoryMb)} MB`;
      this.engineEl.textContent = t.connected
        ? `Local SSD HF Proxy · ${t.cores} cores`
        : `Hosted Atlas · 901 objects`;
      return;
    }

    this.snapshotEl.textContent = `[Local HDF5] ${t.snapshotLabel}`;
    this.cellsEl.textContent = t.activeCells.toLocaleString();
    this.rayLatEl.textContent = `${t.rayLatencyMs.toFixed(1)} ms`;
    this.voxLatEl.textContent = `${t.voxelizeLatencyMs.toFixed(1)} ms`;
    this.memEl.textContent = `${Math.round(t.memoryMb)} MB`;
    this.engineEl.textContent = t.connected
      ? `Rust SALSA + CLOUDY c17.03 · ${t.cores} cores`
      : `Local Preview · 901 objects`;
  }
}
