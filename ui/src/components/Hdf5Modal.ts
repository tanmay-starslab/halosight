import { API_BASE, openNativeSnapshot } from '../api/client';
import { NATIVE_BENCHMARK_CLUSTER, NATIVE_BENCHMARK_GALAXY } from '../data/catalog';
import { store } from '../state/store';
import type { CosmicObject } from '../types';
import { uisfx } from '../utils/uisfx';

interface FsEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size_bytes: number;
  is_hdf5: boolean;
}

interface FsShortcut {
  label: string;
  path: string;
}

interface FsListResponse {
  current_dir: string;
  parent_dir: string | null;
  entries: FsEntry[];
  home_dir?: string | null;
  shortcuts?: FsShortcut[];
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const gb = 1024 * 1024 * 1024;
  const mb = 1024 * 1024;
  const kb = 1024;
  if (bytes >= gb) return `${(bytes / gb).toFixed(2)} GB`;
  if (bytes >= mb) return `${(bytes / mb).toFixed(1)} MB`;
  if (bytes >= kb) return `${(bytes / kb).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

let browserStylesInjected = false;
function ensureBrowserStyles(): void {
  if (browserStylesInjected || typeof document === 'undefined') return;
  browserStylesInjected = true;
  const style = document.createElement('style');
  style.id = 'cgs-hdf5-browser-styles';
  style.textContent = `
    .hdf5-fs-panel {
      display: flex;
      flex-direction: column;
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      background: var(--bg-canvas);
      overflow: hidden;
    }
    .hdf5-fs-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 10px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-hover);
      flex-wrap: wrap;
    }
    .hdf5-fs-title-wrap {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }
    .hdf5-fs-title {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.03em;
      text-transform: uppercase;
      color: var(--text-secondary);
    }
    .hdf5-fs-count {
      font-size: 10px;
      color: var(--text-muted);
    }
    .hdf5-fs-toolbar {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
    }
    .hdf5-fs-pill {
      height: 22px;
      padding: 0 8px;
      border-radius: 5px;
      font-size: 10.5px;
      font-weight: 500;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .hdf5-fs-pill:hover:not(:disabled) {
      border-color: var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-text);
    }
    .hdf5-fs-pill:disabled {
      opacity: 0.42;
      cursor: not-allowed;
    }
    .hdf5-fs-pathbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 10px;
      border-bottom: 1px solid var(--border-hairline);
      font-size: 10.5px;
      color: var(--text-muted);
      background: var(--bg-canvas);
    }
    .hdf5-fs-path-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      direction: ltr;
      text-align: left;
      flex: 1;
      min-width: 0;
      color: var(--text-secondary);
    }
    .hdf5-fs-list {
      max-height: 210px;
      min-height: 92px;
      overflow-y: auto;
      padding: 4px;
      display: flex;
      flex-direction: column;
      gap: 1px;
    }
    .hdf5-fs-row {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 6px 8px;
      border-radius: 6px;
      text-align: left;
      font-size: 11.5px;
      color: var(--text-primary);
      border: 1px solid transparent;
    }
    .hdf5-fs-row:hover {
      background: var(--bg-hover);
      border-color: var(--border-hairline);
    }
    .hdf5-fs-row.is-hdf5 {
      background: color-mix(in srgb, var(--accent-soft) 45%, transparent);
    }
    .hdf5-fs-row.is-hdf5:hover {
      background: var(--accent-soft);
      border-color: var(--accent-border);
    }
    .hdf5-fs-row-left {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
      flex: 1;
    }
    .hdf5-fs-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .hdf5-fs-row.is-hdf5 .hdf5-fs-name {
      color: var(--accent-text);
      font-weight: 500;
    }
    .hdf5-fs-row-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
      font-size: 10.5px;
      color: var(--text-muted);
    }
    .hdf5-fs-size-badge {
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 10px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
    }
    .hdf5-fs-empty {
      padding: 22px 12px;
      text-align: center;
      font-size: 11.5px;
      color: var(--text-muted);
    }
  `;
  document.head.appendChild(style);
}

export class Hdf5Modal {
  readonly el: HTMLElement;
  private pathInput!: HTMLInputElement;
  private dropzone!: HTMLElement;
  private feedbackEl!: HTMLElement;
  private fsCountEl!: HTMLElement;
  private fsShortcutsEl!: HTMLElement;
  private fsUpBtn!: HTMLButtonElement;
  private fsCurrentDirEl!: HTMLElement;
  private fsEntriesEl!: HTMLElement;

  private currentDir: string | null = null;
  private parentDir: string | null = null;
  private browseReqId = 0;

  constructor() {
    ensureBrowserStyles();
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop';
    this.render();

    store.subscribe((state, changed) => {
      if (changed.has('hdf5ModalOpen')) {
        this.el.classList.toggle('open', state.hdf5ModalOpen);
        if (state.hdf5ModalOpen) {
          this.feedbackEl.textContent = '';
          this.feedbackEl.classList.remove('is-error');
          void this.browseDir(this.currentDir ?? undefined);
          requestAnimationFrame(() => this.pathInput.focus());
        }
      }
    });
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="palette-card" style="width:min(620px, calc(100vw - 32px));max-height:calc(100vh - 14vh);overflow-y:auto;padding:16px;gap:10px;" role="dialog" aria-modal="true" aria-label="Open Native HDF5">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <div>
            <div style="font-size:14px;font-weight:600;color:var(--text-primary);">Open Local HDF5 Simulation</div>
            <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">
              Streams Voronoi / SPH / AMR gas cells into Rust KD-tree via <span class="mono">POST /api/snapshot/open</span>
            </div>
          </div>
          <button class="icon-btn" data-action="close" aria-label="Close">✕</button>
        </div>

        <div class="hdf5-dropzone" style="padding:12px 14px;" data-slot="dropzone">
          <div style="font-weight:500;color:var(--text-primary);margin-bottom:3px;">Drop an .hdf5 / .h5 snapshot file here</div>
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

        <div class="hdf5-fs-panel" data-slot="fs-browser" aria-label="Browse Local Files">
          <div class="hdf5-fs-header">
            <div class="hdf5-fs-title-wrap">
              <span class="hdf5-fs-title">Browse Local Files</span>
              <span class="mono hdf5-fs-count" data-slot="fs-count">Loading…</span>
            </div>
            <div class="hdf5-fs-toolbar">
              <span class="hdf5-fs-toolbar" data-slot="fs-shortcuts"></span>
              <button
                type="button"
                class="hdf5-fs-pill"
                data-action="fs-up"
                title="Go to parent directory"
                disabled
              >↑ Up</button>
              <button
                type="button"
                class="hdf5-fs-pill"
                data-action="fs-refresh"
                title="Refresh directory listing"
                aria-label="Refresh directory listing"
              >↻</button>
            </div>
          </div>
          <div class="hdf5-fs-pathbar">
            <span class="mono hdf5-fs-path-text" data-slot="fs-current-dir" title="">…</span>
          </div>
          <div class="hdf5-fs-list" data-slot="fs-entries" role="listbox" aria-label="Local directories and HDF5 files">
            <div class="hdf5-fs-empty">Scanning local filesystem…</div>
          </div>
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
    this.fsCountEl = this.el.querySelector('[data-slot="fs-count"]')!;
    this.fsShortcutsEl = this.el.querySelector('[data-slot="fs-shortcuts"]')!;
    this.fsUpBtn = this.el.querySelector('[data-action="fs-up"]')!;
    this.fsCurrentDirEl = this.el.querySelector('[data-slot="fs-current-dir"]')!;
    this.fsEntriesEl = this.el.querySelector('[data-slot="fs-entries"]')!;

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

    this.fsUpBtn.addEventListener('click', () => {
      if (!this.parentDir) return;
      uisfx.play('click');
      void this.browseDir(this.parentDir);
    });

    this.el.querySelector('[data-action="fs-refresh"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.browseDir(this.currentDir ?? undefined);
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

  private async browseDir(dir?: string): Promise<void> {
    const reqId = ++this.browseReqId;
    this.fsCountEl.textContent = 'Scanning…';
    const query = dir ? `?dir=${encodeURIComponent(dir)}` : '';

    try {
      const res = await fetch(`${API_BASE}/api/fs/list${query}`);
      if (reqId !== this.browseReqId) return;
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const errJson = (await res.json()) as { error?: string };
          if (errJson.error) detail = errJson.error;
        } catch {
          // ignore parse failure
        }
        this.fsCountEl.textContent = 'Unavailable';
        this.fsEntriesEl.innerHTML = '';
        const empty = document.createElement('div');
        empty.className = 'hdf5-fs-empty';
        empty.textContent = `Could not browse directory (${detail}). Enter a path manually above.`;
        this.fsEntriesEl.appendChild(empty);
        return;
      }

      const data = (await res.json()) as FsListResponse;
      if (reqId !== this.browseReqId) return;

      this.currentDir = data.current_dir;
      this.parentDir = data.parent_dir ?? null;
      this.fsCurrentDirEl.textContent = data.current_dir;
      this.fsCurrentDirEl.title = data.current_dir;
      this.fsUpBtn.disabled = !this.parentDir;

      this.renderShortcuts(data);
      this.renderEntries(data.entries ?? []);
    } catch {
      if (reqId !== this.browseReqId) return;
      this.fsCountEl.textContent = 'Offline';
      this.fsEntriesEl.innerHTML = '';
      const empty = document.createElement('div');
      empty.className = 'hdf5-fs-empty';
      empty.textContent = 'Local filesystem browser requires cgs-server. Enter a path or choose a benchmark below.';
      this.fsEntriesEl.appendChild(empty);
    }
  }

  private renderShortcuts(data: FsListResponse): void {
    const shortcuts: FsShortcut[] = Array.isArray(data.shortcuts) ? [...data.shortcuts] : [];
    if (shortcuts.length === 0 && data.home_dir) {
      shortcuts.push({ label: 'Home', path: data.home_dir });
    }

    this.fsShortcutsEl.innerHTML = '';
    for (const sc of shortcuts) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hdf5-fs-pill';
      btn.dataset.action = 'fs-shortcut';
      btn.dataset.fsShortcutPath = sc.path;
      btn.textContent = sc.label;
      btn.title = `Jump to ${sc.path}`;
      btn.addEventListener('click', () => {
        uisfx.play('click');
        void this.browseDir(sc.path);
      });
      this.fsShortcutsEl.appendChild(btn);
    }
  }

  private renderEntries(entries: FsEntry[]): void {
    let dirCount = 0;
    let hdf5Count = 0;
    for (const e of entries) {
      if (e.is_dir) dirCount += 1;
      else if (e.is_hdf5) hdf5Count += 1;
    }

    const parts: string[] = [];
    if (dirCount > 0) parts.push(`${dirCount} ${dirCount === 1 ? 'folder' : 'folders'}`);
    if (hdf5Count > 0) parts.push(`${hdf5Count} HDF5`);
    this.fsCountEl.textContent = parts.length > 0 ? parts.join(' · ') : '0 items';

    this.fsEntriesEl.innerHTML = '';
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'hdf5-fs-empty';
      empty.textContent = 'No subdirectories or .hdf5 / .h5 files in this folder.';
      this.fsEntriesEl.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const entry of entries) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `hdf5-fs-row${entry.is_hdf5 ? ' is-hdf5' : ''}`;
      row.setAttribute('role', 'option');
      row.dataset.fsPath = entry.path;
      row.dataset.fsKind = entry.is_dir ? 'dir' : 'hdf5';
      row.title = entry.path;

      const left = document.createElement('span');
      left.className = 'hdf5-fs-row-left';

      const icon = document.createElement('span');
      icon.setAttribute('aria-hidden', 'true');
      icon.style.display = 'inline-flex';
      icon.style.flexShrink = '0';
      icon.style.color = entry.is_hdf5 ? 'var(--gold)' : 'var(--text-secondary)';
      icon.innerHTML = entry.is_dir
        ? `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M1.8 3.5h4.2l1.4 1.6h6.8v7.4H1.8z"/></svg>`
        : `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M3.5 1.8h6l3 3v9.4h-9z"/><path d="M9.5 1.8v3h3"/><path d="M5.5 8.5h5M5.5 11h3.5"/></svg>`;

      const nameEl = document.createElement('span');
      nameEl.className = entry.is_hdf5 ? 'hdf5-fs-name mono' : 'hdf5-fs-name';
      nameEl.textContent = entry.name;

      left.append(icon, nameEl);

      const right = document.createElement('span');
      right.className = 'hdf5-fs-row-right mono';
      if (entry.is_dir) {
        right.textContent = '›';
      } else {
        const sizeBadge = document.createElement('span');
        sizeBadge.className = 'hdf5-fs-size-badge';
        sizeBadge.textContent = formatFileSize(entry.size_bytes);
        const loadTag = document.createElement('span');
        loadTag.style.color = 'var(--accent-text)';
        loadTag.textContent = 'Load';
        right.append(sizeBadge, loadTag);
      }

      row.append(left, right);

      row.addEventListener('click', () => {
        if (entry.is_dir) {
          uisfx.play('click');
          void this.browseDir(entry.path);
        } else {
          uisfx.play('select');
          this.pathInput.value = entry.path;
          void this.openPath(entry.path);
        }
      });

      frag.appendChild(row);
    }

    this.fsEntriesEl.appendChild(frag);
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
