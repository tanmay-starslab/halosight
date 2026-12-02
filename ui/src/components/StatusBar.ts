import { store } from '../state/store';
import { activityStore, type ActivitySnapshot } from '../state/activityStore';
import type { StudioState } from '../types';
import { uisfx } from '../utils/uisfx';
import { renderShellGlassIcon } from '../icons/shellGlassIcons';
import { BACKGROUND_ACTIVITY_DRAWER_ID } from './BackgroundActivityDrawer';
import { GITHUB_REPO_URL } from './TopHeader';

const SB_ORBIT_ICON = renderShellGlassIcon('status-orbit', 14, 'sb-icon');
const SB_FITS_ICON = renderShellGlassIcon('status-fits', 14, 'sb-icon');
const SB_GPU_ICON = renderShellGlassIcon('status-gpu', 14, 'sb-icon');
const SB_SYNC_ICON = renderShellGlassIcon('status-sync', 14, 'sb-icon');
const SB_ACTIVITY_ICON = renderShellGlassIcon('rail-activity', 14, 'sb-icon');
const SB_CREDITS_ICON = renderShellGlassIcon('help-compass', 14, 'sb-icon');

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
    .status-bar .sb-activity-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 24px;
      min-width: 24px;
      padding: 0 7px;
      border-radius: 5px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .status-bar .sb-activity-btn:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .status-bar .sb-activity-btn[aria-expanded='true'] {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .status-bar .sb-activity-btn:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 2px;
    }
    .status-bar .sb-activity-led {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--text-muted);
      flex-shrink: 0;
    }
    .status-bar .sb-activity-led.live {
      background: var(--emerald);
    }
    .status-bar .sb-activity-led.busy {
      background: var(--gold);
    }
    .status-bar .sb-activity-count {
      font-family: var(--font-mono);
      font-size: 11px;
      padding: 0 4px;
      border-radius: 999px;
      background: var(--accent-soft);
      color: var(--accent-text);
      border: 1px solid var(--accent-border);
    }
    @media (max-width: 1120px) {
      .status-bar,
      .status-bar .status-link-btn,
      .status-bar .sb-activity-btn {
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
  private activityBtnEl!: HTMLButtonElement;
  private activityLedEl!: HTMLElement;
  private activityCountEl!: HTMLElement;
  private remoteHost: string | null = null;

  constructor() {
    ensureStatusBarStyles();
    this.el = document.createElement('footer');
    this.el.className = 'status-bar';
    this.render();
    this.sync(store.get());
    this.syncActivity(activityStore.get());
    store.subscribe((state) => this.sync(state));
    activityStore.subscribe((snap) => this.syncActivity(snap));
  }

  getActivityTriggerEl(): HTMLButtonElement {
    return this.activityBtnEl;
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
        <button
          type="button"
          class="sb-activity-btn"
          data-action="toggle-bg-activity"
          aria-expanded="false"
          aria-controls="${BACKGROUND_ACTIVITY_DRAWER_ID}"
          data-tip-title="Background Activity"
          data-tip="Inspect live background activity, LOD streaming, downloads, and tasks."
        >
          ${SB_ACTIVITY_ICON}
          <span class="sb-activity-led" data-slot="activity-led" aria-hidden="true"></span>
          <span>Activity</span>
          <span class="sb-activity-count" data-slot="activity-count" hidden>0</span>
        </button>
        <span class="status-sep sb-sep" aria-hidden="true"></span>
        <a
          class="status-link-btn"
          href="${GITHUB_REPO_URL}"
          target="_blank"
          rel="noopener noreferrer"
          data-tip-title="HaloSight on GitHub"
          data-tip="Open the GitHub repository for issues, discussions, and releases."
          style="text-decoration:none;"
          data-action="open-github"
        >
          GitHub ↗
        </a>
        <span class="status-sep sb-sep" data-sep="credits" aria-hidden="true"></span>
        <button
          class="status-link-btn"
          data-action="open-credits"
          data-tip-title="Simulation Data Credits"
          data-tip="View simulation data provenance and BibTeX citations."
        >
          ${SB_CREDITS_ICON}
          <span>Data Credits</span>
        </button>
      </div>
    `;

    this.dotEl = this.el.querySelector('[data-slot="engine-dot"]')!;
    this.snapshotEl = this.el.querySelector('[data-slot="snapshot"]')!;
    this.engineEl = this.el.querySelector('[data-slot="engine-label"]')!;
    this.activityBtnEl = this.el.querySelector('[data-action="toggle-bg-activity"]')!;
    this.activityLedEl = this.el.querySelector('[data-slot="activity-led"]')!;
    this.activityCountEl = this.el.querySelector('[data-slot="activity-count"]')!;

    this.activityBtnEl.addEventListener('click', () => {
      const opened = activityStore.toggle();
      uisfx.play(opened ? 'popover-open' : 'click');
    });

    this.el.querySelector('[data-action="open-credits"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      store.openHelp('credits');
    });

    this.el.querySelector('[data-action="open-github"]')?.addEventListener('click', () => {
      uisfx.play('click');
    });
  }

  private syncActivity(snap: ActivitySnapshot): void {
    this.activityBtnEl.setAttribute('aria-expanded', String(snap.isOpen));
    const connected = store.get().telemetry.connected || snap.online;
    this.activityLedEl.classList.toggle('busy', snap.totalActiveCount > 0);
    this.activityLedEl.classList.toggle('live', connected && snap.totalActiveCount === 0);
    if (snap.totalActiveCount > 0) {
      this.activityCountEl.textContent = String(snap.totalActiveCount);
      this.activityCountEl.hidden = false;
    } else {
      this.activityCountEl.hidden = true;
    }
  }

  private sync(state: StudioState): void {
    const t = state.telemetry;
    const obj = state.activeObject;
    const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');

    this.dotEl.classList.toggle('connected', t.connected);
    this.syncActivity(activityStore.get());
    const engineLabel = t.connected
      ? this.remoteHost
        ? `Remote: ${this.remoteHost}`
        : 'Connected'
      : 'Offline preview';
    const engineIcon = t.connected && this.remoteHost ? SB_SYNC_ICON : SB_GPU_ICON;
    this.engineEl.innerHTML = `${engineIcon}<span class="sb-seg">${escapeHtml(engineLabel)}</span>`;

    if (!isLocal) {
      this.snapshotEl.innerHTML = `${SB_ORBIT_ICON}${renderSegments([obj.scale, obj.name])}`;
      this.snapshotEl.dataset.tipTitle = obj.scale;
      this.snapshotEl.dataset.tip = obj.name;
      return;
    }

    const localPathLower = (obj.hdf5Path ?? '').toLowerCase();
    const localTag = /\.(fits|fit|fts)$/.test(localPathLower)
      ? 'Local FITS'
      : /\.(npz|npy)$/.test(localPathLower)
        ? 'Local NPZ'
        : 'Local HDF5';
    this.snapshotEl.innerHTML = `${SB_FITS_ICON}${renderSegments([localTag, t.snapshotLabel])}`;
    this.snapshotEl.dataset.tipTitle = localTag;
    this.snapshotEl.dataset.tip = t.snapshotLabel;
  }
}
