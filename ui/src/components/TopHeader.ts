import { store } from '../state/store';
import type { LayoutMode, StudioState } from '../types';

export class TopHeader {
  readonly el: HTMLElement;
  private engineBtn!: HTMLButtonElement;
  private telemetryEl!: HTMLElement;
  private layoutBtns = new Map<LayoutMode, HTMLButtonElement>();
  private themeBtn!: HTMLButtonElement;

  constructor() {
    this.el = document.createElement('header');
    this.el.className = 'top-header';
    this.render();
    this.sync(store.get());
    store.subscribe((state) => this.sync(state));
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="header-left">
        <div class="brand-mark">
          <div class="brand-icon" aria-hidden="true">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.2">
              <circle cx="12" cy="12" r="8" opacity="0.9"/>
              <path d="M3 16L21 8" stroke-linecap="round"/>
              <circle cx="12" cy="12" r="2.2" fill="#ffffff"/>
            </svg>
          </div>
          <span>Cosmic Gas Studio</span>
        </div>

        <button class="engine-pill" data-action="toggle-engine" title="Switch between Rust Local Native Engine and Hugging Face Cloud">
          <span class="engine-dot"></span>
          <span data-slot="engine-label">Rust Local Native</span>
        </button>

        <div class="telemetry-chip mono" data-slot="telemetry" title="Live Rust KD-tree / ray-cast latency and CPU cores">
          <span class="bolt">⚡</span>
          <span>4.2 ms · 16 cores</span>
        </div>
      </div>

      <button class="palette-trigger" data-action="open-palette" title="Open Command Palette (⌘K / Ctrl+K)">
        <span class="palette-trigger-left">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="11" cy="11" r="7"/>
            <path d="M20 20l-3.5-3.5" stroke-linecap="round"/>
          </svg>
          <span>Jump to scale, 901 objects, TEMET fields, HDF5…</span>
        </span>
        <span class="kbd">⌘K</span>
      </button>

      <div class="header-right">
        <div class="segmented" role="group" aria-label="Workspace layout">
          <button class="segmented-btn" data-layout="split" title="Split 3D + Spectra (1)">Split 3D + Spectra</button>
          <button class="segmented-btn" data-layout="3d" title="3D Focus (2)">3D Focus</button>
          <button class="segmented-btn" data-layout="spectra" title="Spectra Focus (3)">Spectra Focus</button>
        </div>

        <button class="icon-btn" data-action="toggle-theme" title="Toggle Dark / Light Theme (T)" aria-label="Toggle Theme"></button>

        <button class="primary-btn" data-action="open-hdf5" title="Open Local HDF5 Simulation Snapshot">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M12 5v14M5 12h14" stroke-linecap="round"/>
          </svg>
          <span>Open Native HDF5</span>
        </button>
      </div>
    `;

    this.engineBtn = this.el.querySelector('[data-action="toggle-engine"]')!;
    this.telemetryEl = this.el.querySelector('[data-slot="telemetry"]')!;
    this.themeBtn = this.el.querySelector('[data-action="toggle-theme"]')!;

    this.el.querySelectorAll<HTMLButtonElement>('[data-layout]').forEach((btn) => {
      const mode = btn.dataset.layout as LayoutMode;
      this.layoutBtns.set(mode, btn);
      btn.addEventListener('click', () => store.patch({ layoutMode: mode }));
    });

    this.engineBtn.addEventListener('click', () => {
      const next = store.get().engineMode === 'rust-local' ? 'hf-cloud' : 'rust-local';
      store.patch({ engineMode: next });
    });

    this.el.querySelector('[data-action="open-palette"]')?.addEventListener('click', () => {
      store.patch({ paletteOpen: true });
    });

    this.themeBtn.addEventListener('click', () => {
      const next = store.get().theme === 'dark' ? 'light' : 'dark';
      store.patch({ theme: next });
    });

    this.el.querySelector('[data-action="open-hdf5"]')?.addEventListener('click', () => {
      store.patch({ hdf5ModalOpen: true });
    });
  }

  private sync(state: StudioState): void {
    const isCloud = state.engineMode === 'hf-cloud';
    this.engineBtn.classList.toggle('cloud', isCloud);
    const labelEl = this.engineBtn.querySelector('[data-slot="engine-label"]');
    if (labelEl) {
      labelEl.textContent = isCloud ? 'Hugging Face Cloud' : 'Rust Local Native';
    }

    this.telemetryEl.innerHTML = `<span class="bolt">⚡</span><span>${state.telemetry.rayLatencyMs.toFixed(1)} ms · ${state.telemetry.cores} cores</span>`;

    for (const [mode, btn] of this.layoutBtns) {
      btn.classList.toggle('active', state.layoutMode === mode);
    }

    this.themeBtn.innerHTML =
      state.theme === 'dark'
        ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" stroke-linecap="round"/></svg>`
        : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z"/></svg>`;
  }
}
