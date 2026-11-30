import { store } from '../state/store';
import type { StudioState } from '../types';
import { uisfx } from '../utils/uisfx';
import { GITHUB_REPO_URL } from './TopHeader';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderSegments(parts: readonly string[]): string {
  return parts
    .map((part, idx) => {
      const cls = idx === parts.length - 1 ? 'sb-seg sb-seg-truncate' : 'sb-seg';
      return `<span class="${cls}">${escapeHtml(part)}</span>`;
    })
    .join('<span class="status-sep sb-sep" aria-hidden="true"></span>');
}

let statusBarStylesInjected = false;
function ensureStatusBarStyles(): void {
  if (statusBarStylesInjected || typeof document === 'undefined') return;
  statusBarStylesInjected = true;
  if (document.getElementById('cgs-statusbar-ux-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-statusbar-ux-styles';
  style.textContent = `
    .status-bar {
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    .status-bar .status-link-btn {
      font-size: 12px;
    }
    .status-bar .sb-sep {
      display: inline-block;
      width: 1px;
      height: 11px;
      background: var(--border-hairline);
      flex-shrink: 0;
    }
    .status-bar .sb-inline-group {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }
    .status-bar .sb-seg {
      white-space: nowrap;
      flex-shrink: 0;
    }
    .status-bar .sb-seg-truncate {
      overflow: hidden;
      text-overflow: ellipsis;
      flex-shrink: 1;
      min-width: 0;
    }
    @media (max-width: 1120px) {
      .status-bar,
      .status-bar .status-link-btn {
        font-size: 11px;
      }
    }
  `;
  document.head.appendChild(style);
}

export class StatusBar {
  readonly el: HTMLElement;
  private dotEl!: HTMLElement;
  private snapshotEl!: HTMLElement;
  private engineEl!: HTMLElement;
  private remoteHost: string | null = null;

  constructor() {
    ensureStatusBarStyles();
    this.el = document.createElement('footer');
    this.el.className = 'status-bar';
    this.render();
    this.sync(store.get());
    store.subscribe((state) => this.sync(state));
  }

  setRemoteHost(host: string | null): void {
    const normalized = host && host.trim() ? host.trim() : null;
    if (this.remoteHost === normalized) return;
    this.remoteHost = normalized;
    this.sync(store.get());
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="status-group status-group-left">
        <span class="status-item status-snapshot-item">
          <span class="status-dot" data-slot="engine-dot"></span>
          <span class="status-val status-snapshot-val sb-inline-group" data-slot="snapshot"></span>
        </span>
      </div>

      <div class="status-group">
        <span class="status-item sb-inline-group" data-slot="engine-label"></span>
        <span class="status-sep sb-sep" aria-hidden="true"></span>
        <a
          class="status-link-btn"
          href="${GITHUB_REPO_URL}"
          target="_blank"
          rel="noopener noreferrer"
          title="Cosmic Gas Studio on GitHub (Issues &amp; Releases)"
          style="text-decoration:none;"
          data-action="open-github"
        >
          GitHub ↗
        </a>
        <span class="status-sep sb-sep" data-sep="credits" aria-hidden="true"></span>
        <button class="status-link-btn" data-action="open-credits" title="Simulation Data Credits &amp; BibTeX Citations">
          Data Credits
        </button>
      </div>
    `;

    this.dotEl = this.el.querySelector('[data-slot="engine-dot"]')!;
    this.snapshotEl = this.el.querySelector('[data-slot="snapshot"]')!;
    this.engineEl = this.el.querySelector('[data-slot="engine-label"]')!;

    this.el.querySelector('[data-action="open-credits"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      store.openHelp('credits');
    });

    this.el.querySelector('[data-action="open-github"]')?.addEventListener('click', () => {
      uisfx.play('click');
    });
  }

  private sync(state: StudioState): void {
    const t = state.telemetry;
    const obj = state.activeObject;
    const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');

    this.dotEl.classList.toggle('connected', t.connected);
    this.engineEl.textContent = t.connected
      ? this.remoteHost
        ? `Remote: ${this.remoteHost}`
        : 'Connected'
      : 'Offline preview';

    if (!isLocal) {
      this.snapshotEl.innerHTML = renderSegments([obj.scale, obj.name]);
      this.snapshotEl.title = `${obj.scale}: ${obj.name}`;
      return;
    }

    const localPathLower = (obj.hdf5Path ?? '').toLowerCase();
    const localTag = /\.(fits|fit|fts)$/.test(localPathLower)
      ? 'Local FITS'
      : /\.(npz|npy)$/.test(localPathLower)
        ? 'Local NPZ'
        : 'Local HDF5';
    this.snapshotEl.innerHTML = renderSegments([localTag, t.snapshotLabel]);
    this.snapshotEl.title = `${localTag}: ${t.snapshotLabel}`;
  }
}
