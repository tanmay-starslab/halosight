import {
  CATALOG_OBJECTS,
  EMISSION_LINES_12,
  FIELDS,
  NATIVE_BENCHMARK_CLUSTER,
  NATIVE_BENCHMARK_GALAXY,
  SCALE_ORDER,
  SCALES,
} from '../data/catalog';
import { store } from '../state/store';

interface PaletteItem {
  group: string;
  title: string;
  subtitle: string;
  keywords: string;
  run: () => void;
}

export class CommandPalette {
  readonly el: HTMLElement;
  private input!: HTMLInputElement;
  private resultsEl!: HTMLElement;
  private items: PaletteItem[] = [];
  private filtered: PaletteItem[] = [];
  private selectedIndex = 0;

  constructor(private onCastRay: () => void) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop';
    this.render();
    this.rebuildCatalogItems();

    store.subscribe((state, changed) => {
      if (changed.has('nativeSnapshots')) {
        this.rebuildCatalogItems();
      }
      if (changed.has('paletteOpen')) {
        this.el.classList.toggle('open', state.paletteOpen);
        if (state.paletteOpen) {
          this.input.value = '';
          this.selectedIndex = 0;
          this.filterAndRender('');
          requestAnimationFrame(() => this.input.focus());
        }
      }
    });
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="palette-card" role="dialog" aria-modal="true" aria-label="Command Palette">
        <div class="palette-input-wrap">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2">
            <circle cx="11" cy="11" r="7"/>
            <path d="M20 20l-3.5-3.5" stroke-linecap="round"/>
          </svg>
          <input
            type="text"
            class="palette-input"
            placeholder="Search ISM / CGM / ICM / IGM, 901 objects, TEMET fields, HDF5…"
          />
          <span class="kbd">ESC</span>
        </div>
        <div class="palette-results" data-slot="results"></div>
      </div>
    `;

    this.input = this.el.querySelector('.palette-input')!;
    this.resultsEl = this.el.querySelector('[data-slot="results"]')!;

    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) store.patch({ paletteOpen: false });
    });

    this.input.addEventListener('input', () => {
      this.selectedIndex = 0;
      this.filterAndRender(this.input.value);
    });

    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.selectedIndex = Math.min(this.filtered.length - 1, this.selectedIndex + 1);
        this.renderRows();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.selectedIndex = Math.max(0, this.selectedIndex - 1);
        this.renderRows();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const item = this.filtered[this.selectedIndex];
        if (item) {
          store.patch({ paletteOpen: false });
          item.run();
        }
      } else if (e.key === 'Escape') {
        store.patch({ paletteOpen: false });
      }
    });
  }

  private rebuildCatalogItems(): void {
    const items: PaletteItem[] = [
      {
        group: 'Actions',
        title: '+ Open Local HDF5 Simulation…',
        subtitle: 'POST /api/snapshot/open · Rust KD-Tree',
        keywords: 'hdf5 open local native snapshot file load',
        run: () => store.patch({ hdf5ModalOpen: true }),
      },
      {
        group: 'Actions',
        title: 'Load Native Benchmark Galaxy (TNG50-1 #472)',
        subtitle: 'CGM · 4.8M cells · < 30 ms L3/L4',
        keywords: 'benchmark galaxy tng50 native rust',
        run: () => {
          store.patch({ engineMode: 'rust-local' });
          store.selectObject(NATIVE_BENCHMARK_GALAXY);
        },
      },
      {
        group: 'Actions',
        title: 'Load Native Benchmark Cluster (TNG-Cluster #001)',
        subtitle: 'ICM · 14.2M cells · Cool-Core',
        keywords: 'benchmark cluster icm tng-cluster native rust',
        run: () => {
          store.patch({ engineMode: 'rust-local' });
          store.selectObject(NATIVE_BENCHMARK_CLUSTER);
        },
      },
      {
        group: 'Actions',
        title: 'Cast Sightline Ray (16-Ion Voigt Spectra)',
        subtitle: 'Space · Rust /api/ray/cast',
        keywords: 'ray cast spectra voigt',
        run: () => this.onCastRay(),
      },
      {
        group: 'Actions',
        title: 'Toggle Dark / Light Theme',
        subtitle: 'Obsidian Dark ↔ Daylight Light',
        keywords: 'theme dark light mode',
        run: () => store.patch({ theme: store.get().theme === 'dark' ? 'light' : 'dark' }),
      },
    ];

    for (const scaleId of SCALE_ORDER) {
      const s = SCALES[scaleId];
      items.push({
        group: 'Cosmic Scales',
        title: `${s.id} — ${s.name}`,
        subtitle: `${s.rangeLabel} · ${s.statsLabel}`,
        keywords: `${s.id} ${s.name} ${s.rangeLabel} scale`,
        run: () => {
          const first = CATALOG_OBJECTS.find((o) => o.scale === scaleId);
          if (first) store.selectObject(first);
        },
      });
    }

    for (const field of FIELDS) {
      items.push({
        group: `Fields · ${field.group}`,
        title: field.label,
        subtitle: `${field.shortLabel} (${field.unit})`,
        keywords: `${field.id} ${field.label} ${field.group} temet ion`,
        run: () => store.patch({ activeField: field.id }),
      });
    }

    for (const line of EMISSION_LINES_12) {
      items.push({
        group: `CLOUDY c17.03 Emission · ${line.band}`,
        title: `${line.label} Surface Brightness`,
        subtitle: `SB_${line.id} · [${line.sb_min}, ${line.sb_max}] erg s⁻¹ cm⁻² arcsec⁻²`,
        keywords: `emission sb cloudy ${line.id} ${line.label} ${line.short} ${line.band}`,
        run: () => store.patch({ renderMode: 'emission', activeEmissionLine: line.id }),
      });
    }

    const allObjs = [...store.get().nativeSnapshots, ...CATALOG_OBJECTS];
    for (const obj of allObjs) {
      items.push({
        group: `Objects · ${obj.scale}`,
        title: obj.name,
        subtitle: `${obj.suite} · ${obj.massLabel} · z=${obj.redshift}`,
        keywords: `${obj.name} ${obj.suite} ${obj.scale} ${obj.massLabel}`,
        run: () => store.selectObject(obj),
      });
    }

    this.items = items;
  }

  private filterAndRender(query: string): void {
    const q = query.trim().toLowerCase();
    if (!q) {
      this.filtered = this.items.slice(0, 18);
    } else {
      const tokens = q.split(/\s+/);
      this.filtered = this.items
        .filter((it) => {
          const hay = `${it.title} ${it.subtitle} ${it.keywords}`.toLowerCase();
          return tokens.every((t) => hay.includes(t));
        })
        .slice(0, 28);
    }
    this.renderRows();
  }

  private renderRows(): void {
    this.resultsEl.innerHTML = '';
    if (this.filtered.length === 0) {
      this.resultsEl.innerHTML = `<div style="padding:18px;text-align:center;color:var(--text-muted);">No matching scales, objects, or TEMET fields.</div>`;
      return;
    }

    let lastGroup = '';
    this.filtered.forEach((item, idx) => {
      if (item.group !== lastGroup) {
        lastGroup = item.group;
        const header = document.createElement('div');
        header.className = 'palette-group-title';
        header.textContent = item.group;
        this.resultsEl.appendChild(header);
      }

      const row = document.createElement('button');
      row.className = `palette-row${idx === this.selectedIndex ? ' selected' : ''}`;
      row.innerHTML = `
        <span class="palette-row-title">${item.title}</span>
        <span class="palette-row-sub mono">${item.subtitle}</span>
      `;
      row.addEventListener('mouseenter', () => {
        this.selectedIndex = idx;
        this.resultsEl.querySelectorAll('.palette-row').forEach((r, i) => {
          r.classList.toggle('selected', i === idx);
        });
      });
      row.addEventListener('click', () => {
        store.patch({ paletteOpen: false });
        item.run();
      });
      this.resultsEl.appendChild(row);
    });
  }
}
