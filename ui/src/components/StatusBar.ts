import { store } from '../state/store';
import { activityStore, type ActivitySnapshot } from '../state/activityStore';
import { macroStore, type MacroStoreState } from '../state/macroStore';
import { settingsStore } from '../state/settingsStore';
import { workspaceRouter, type WorkspaceId } from '../state/workspaceRouter';
import { MAP_2D_FIELD_BY_ID, mapStoreFieldTo2DField } from '../lib/fitsWorkspaceSync';
import { getToolkitRegistry } from '../lib/toolkitRegistry';
import type { StudioState } from '../types';
import { uisfx } from '../utils/uisfx';
import { tactileSound } from '../utils/tactileSound';
import { BACKGROUND_ACTIVITY_DRAWER_ID } from './BackgroundActivityDrawer';
import { iconSvg } from './IconSprite';
import { LABS_HUB_CATALOG } from './LabsHubModal';
import { GITHUB_REPO_URL } from './TopHeader';

export type ProjectionAxisId = 'XY' | 'XZ' | 'YZ';
export type SpectraFrameMode = 'rest' | 'obs';

export interface StatusBarActions {
  onSaveSnapshot?: () => void;
  onCycleProjectionAxis?: (nextAxis: ProjectionAxisId) => void;
  onToggleLive3DSync?: () => void;
  onTogglePvSlit?: () => void;
  onExportFits?: () => void;
  onExportMapPng?: () => void;
  onToggleSpectraFrame?: (nextFrame: SpectraFrameMode) => void;
  onOpenVoigtLab?: () => void;
  onExportSpectraCsv?: () => void;
  onOpenCommandPalette?: () => void;
  onOpenMacroRecorder?: () => void;
}

export interface StatusBarTelemetrySample {
  fps: number | null;
  renderer: string;
}

export interface StatusBarMap2DState {
  axis: ProjectionAxisId;
  fieldLabel: string;
  liveSync: boolean;
  pvSlitActive: boolean;
}

export interface StatusBarSpectraState {
  activeIon: string;
  frameMode: SpectraFrameMode;
}

const PROJECTION_AXES: readonly ProjectionAxisId[] = ['XY', 'XZ', 'YZ'];

const SVG_GPU =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="2"/><rect x="6" y="6" width="4" height="4" rx="0.6"/><path d="M6 1.5V3M10 1.5V3M6 13v1.5M10 13v1.5M1.5 6H3M1.5 10H3M13 6h1.5M13 10h1.5"/></svg>';
const SVG_ORBIT =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="8" cy="8" rx="6.2" ry="3.1" transform="rotate(-24 8 8)"/><circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none"/></svg>';
const SVG_VIRIAL =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.8" stroke-dasharray="2.6 2"/><circle cx="8" cy="8" r="2.2"/></svg>';
const SVG_CAMERA =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 5.2h2.2l1.1-1.7h5l1.1 1.7h2.2v7.3H2.2Z"/><circle cx="8" cy="8.7" r="2.2"/></svg>';
const SVG_SYNC =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 5.5A5.4 5.4 0 0 0 3.7 4.2"/><path d="M3 2.6v2.8h2.8"/><path d="M3 10.5a5.4 5.4 0 0 0 9.3 1.3"/><path d="M13 13.4v-2.8h-2.8"/></svg>';
const SVG_SLIT =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.6 12.6 13.4 3.4"/><circle cx="4.2" cy="11.2" r="1.4"/><circle cx="11.8" cy="4.8" r="1.4"/></svg>';
const SVG_WAVE =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.8 8h2.4l1.5-4.4 2.2 8.6 1.8-5.6 1.5 1.4h3"/></svg>';
const SVG_FRAME =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 5.2h11M10.5 2.6 13.5 5.2 10.5 7.8M13.5 10.8h-11M5.5 8.2 2.5 10.8 5.5 13.4"/></svg>';
const SVG_REC =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.6"/><circle cx="8" cy="8" r="2.4" fill="currentColor" stroke="none"/></svg>';
const SVG_ENGINE =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2 13.4 5.2v5.6L8 13.8 2.6 10.8V5.2Z"/><path d="M8 8v5.8M2.6 5.2 8 8l5.4-2.8"/></svg>';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveEffectiveWorkspace(
  ws: WorkspaceId,
  layoutMode: StudioState['layoutMode'],
): WorkspaceId {
  if (ws === 'cgm' && layoutMode === 'spectra') return 'spectra';
  if (ws === 'spectra' && layoutMode !== 'spectra') return 'cgm';
  return ws;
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
      gap: 6px;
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
    .status-bar .sb-activity-btn,
    .status-bar .sb-icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      min-height: 24px;
      min-width: 24px;
      padding: 0 7px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
      transition:
        background-color 150ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)),
        border-color 150ms ease,
        color 150ms ease;
    }
    .status-bar .sb-activity-btn:hover,
    .status-bar .sb-icon-btn:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .status-bar .sb-activity-btn[aria-expanded='true'],
    .status-bar .sb-icon-btn[aria-pressed='true'],
    .status-bar .sb-icon-btn.is-active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .status-bar .sb-activity-btn:focus-visible,
    .status-bar .sb-icon-btn:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 1px;
    }
    .status-bar .sb-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 22px;
      padding: 0 8px;
      border-radius: 999px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      color: var(--text-primary);
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 500;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .status-bar .sb-pill-btn {
      cursor: pointer;
      transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease;
    }
    .status-bar .sb-pill-btn:hover {
      border-color: var(--accent-border);
      color: var(--accent-text);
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
    .status-bar .sb-icon-btn.is-recording {
      border-color: rgba(239, 68, 68, 0.65);
      background: rgba(220, 38, 38, 0.16);
      color: var(--text-primary);
    }
    @media (prefers-reduced-motion: reduce) {
      .status-bar .sb-activity-btn,
      .status-bar .sb-icon-btn,
      .status-bar .sb-pill-btn {
        transition: none !important;
        animation: none !important;
      }
    }
    @media (max-width: 1120px) {
      .status-bar,
      .status-bar .status-link-btn,
      .status-bar .sb-activity-btn,
      .status-bar .sb-icon-btn {
        font-size: 11px;
      }
      .status-bar .sb-btn-label {
        display: none;
      }
    }
  `;
  document.head.appendChild(style);
}

export class StatusBar {
  readonly el: HTMLElement;
  private readonly actions: StatusBarActions;
  private dotEl!: HTMLElement;
  private leftCtxEl!: HTMLElement;
  private centerCtxEl!: HTMLElement;
  private activityBtnEl!: HTMLButtonElement;
  private activityLedEl!: HTMLElement;
  private activityCountEl!: HTMLElement;
  private soundBtnEl!: HTMLButtonElement;
  private remoteHost: string | null = null;
  private activeWorkspace: WorkspaceId;
  private telemetrySample: StatusBarTelemetrySample = { fps: null, renderer: 'WebGL2' };
  private map2DState: StatusBarMap2DState = {
    axis: 'XY',
    fieldLabel:
      MAP_2D_FIELD_BY_ID[mapStoreFieldTo2DField(store.get().activeField)]?.label ?? 'O VI',
    liveSync: true,
    pvSlitActive: false,
  };
  private spectraState: StatusBarSpectraState = {
    activeIon: 'O VI',
    frameMode: settingsStore.get().velocityFrame === 'observed' ? 'obs' : 'rest',
  };
  private macroState: MacroStoreState = macroStore.get();
  private unsubStore: (() => void) | null = null;
  private unsubActivity: (() => void) | null = null;
  private unsubWorkspace: (() => void) | null = null;
  private unsubSound: (() => void) | null = null;
  private unsubMacro: (() => void) | null = null;
  private unsubSettings: (() => void) | null = null;

  constructor(actions: StatusBarActions = {}) {
    ensureStatusBarStyles();
    this.actions = actions;
    this.activeWorkspace = resolveEffectiveWorkspace(
      workspaceRouter.getActive(),
      store.get().layoutMode,
    );
    this.el = document.createElement('footer');
    this.el.className = 'status-bar';
    this.el.setAttribute('role', 'contentinfo');
    this.el.setAttribute('aria-label', 'Workbench status bar');
    this.renderShell();
    this.sync(store.get());
    this.syncActivity(activityStore.get());
    this.syncSound(tactileSound.isEnabled());

    this.unsubStore = store.subscribe((state) => {
      const nextWs = resolveEffectiveWorkspace(workspaceRouter.getActive(), state.layoutMode);
      this.activeWorkspace = nextWs;
      this.sync(state);
    });
    this.unsubActivity = activityStore.subscribe((snap) => this.syncActivity(snap));
    this.unsubWorkspace = workspaceRouter.subscribe((ws) => {
      this.activeWorkspace = resolveEffectiveWorkspace(ws, store.get().layoutMode);
      this.sync(store.get());
    });
    this.unsubSound = tactileSound.subscribe((enabled) => this.syncSound(enabled));
    this.unsubMacro = macroStore.subscribe((mState) => {
      this.macroState = mState;
      if (this.activeWorkspace === 'studio') {
        this.sync(store.get());
      }
    });
    this.unsubSettings = settingsStore.subscribe((settings) => {
      const nextFrame: SpectraFrameMode =
        settings.velocityFrame === 'observed' ? 'obs' : 'rest';
      if (this.spectraState.frameMode !== nextFrame) {
        this.spectraState = { ...this.spectraState, frameMode: nextFrame };
        if (this.activeWorkspace === 'spectra') {
          this.sync(store.get());
        }
      }
    });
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

  setActiveWorkspace(ws: WorkspaceId): void {
    if (this.activeWorkspace === ws) return;
    this.activeWorkspace = ws;
    this.sync(store.get());
  }

  setTelemetry(sample: Partial<StatusBarTelemetrySample>): void {
    const nextFps =
      sample.fps !== undefined && sample.fps !== null && Number.isFinite(sample.fps)
        ? Math.round(sample.fps)
        : sample.fps === null
          ? null
          : this.telemetrySample.fps;
    const nextRenderer =
      typeof sample.renderer === 'string' && sample.renderer.trim().length > 0
        ? sample.renderer.trim()
        : this.telemetrySample.renderer;
    if (nextFps === this.telemetrySample.fps && nextRenderer === this.telemetrySample.renderer) {
      return;
    }
    this.telemetrySample = { fps: nextFps, renderer: nextRenderer };
    if (this.activeWorkspace === 'cgm') {
      this.sync(store.get());
    }
  }

  setMap2DState(patch: Partial<StatusBarMap2DState>): void {
    this.map2DState = { ...this.map2DState, ...patch };
    if (this.activeWorkspace === 'fits') {
      this.sync(store.get());
    }
  }

  setSpectraState(patch: Partial<StatusBarSpectraState>): void {
    this.spectraState = { ...this.spectraState, ...patch };
    if (this.activeWorkspace === 'spectra') {
      this.sync(store.get());
    }
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="status-group status-group-left">
        <span class="status-dot" data-slot="engine-dot" aria-hidden="true"></span>
        <div class="sb-inline-group status-zone-left" data-slot="left-ctx"></div>
      </div>

      <div class="status-group status-group-center" data-slot="center-ctx"></div>

      <div class="status-group status-group-right">
        <button
          type="button"
          class="sb-activity-btn"
          data-action="toggle-bg-activity"
          aria-expanded="false"
          aria-controls="${BACKGROUND_ACTIVITY_DRAWER_ID}"
          aria-label="Background Activity"
          data-tooltip="Background Activity"
          data-tip-title="Background Activity"
          data-tip="Inspect live background activity, LOD streaming, downloads, and tasks."
        >
          <span class="sb-activity-led" data-slot="activity-led" aria-hidden="true"></span>
          <span class="sb-btn-label">Activity</span>
          <span class="sb-activity-count" data-slot="activity-count" hidden>0</span>
        </button>
        <button
          type="button"
          class="sb-icon-btn"
          data-action="toggle-tactile-sound"
          aria-pressed="false"
          aria-label="Enable Tactile Sound"
          data-tooltip="Tactile Sound: Off"
          data-tip-title="Tactile Sound"
          data-tip="Toggle subtle WebAudio micro-click feedback."
        >
          ${iconSvg('sound-off', 13)}
        </button>
        <span class="status-sep sb-sep" aria-hidden="true"></span>
        <a
          class="status-link-btn"
          href="${GITHUB_REPO_URL}"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="HaloSight on GitHub"
          data-tooltip="HaloSight on GitHub"
          data-tip-title="HaloSight on GitHub"
          data-tip="Open the GitHub repository for issues, discussions, and releases."
          style="text-decoration:none;"
          data-action="open-github"
        >
          ${iconSvg('github', 12)}
          <span class="sb-btn-label">GitHub</span>
        </a>
        <span class="status-sep sb-sep" data-sep="credits" aria-hidden="true"></span>
        <button
          type="button"
          class="status-link-btn"
          data-action="open-credits"
          aria-label="Simulation Data Credits"
          data-tooltip="Simulation Data Credits"
          data-tip-title="Simulation Data Credits"
          data-tip="View simulation data provenance and BibTeX citations."
        >
          Data Credits
        </button>
      </div>
    `;

    this.dotEl = this.el.querySelector('[data-slot="engine-dot"]')!;
    this.leftCtxEl = this.el.querySelector('[data-slot="left-ctx"]')!;
    this.centerCtxEl = this.el.querySelector('[data-slot="center-ctx"]')!;
    this.activityBtnEl = this.el.querySelector('[data-action="toggle-bg-activity"]')!;
    this.activityLedEl = this.el.querySelector('[data-slot="activity-led"]')!;
    this.activityCountEl = this.el.querySelector('[data-slot="activity-count"]')!;
    this.soundBtnEl = this.el.querySelector('[data-action="toggle-tactile-sound"]')!;

    this.activityBtnEl.addEventListener('click', () => {
      const opened = activityStore.toggle();
      uisfx.play(opened ? 'popover-open' : 'click');
    });

    this.soundBtnEl.addEventListener('click', () => {
      const next = tactileSound.toggle();
      this.syncSound(next);
    });

    this.el.querySelector('[data-action="open-credits"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      store.openHelp('credits');
    });

    this.el.querySelector('[data-action="open-github"]')?.addEventListener('click', () => {
      uisfx.play('click');
    });

    this.el.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-sb-cmd]');
      if (!btn) return;
      const cmd = btn.dataset.sbCmd;
      if (!cmd) return;
      this.runContextCommand(cmd);
    });
  }

  private runContextCommand(cmd: string): void {
    const st = store.get();
    switch (cmd) {
      case 'toggle-orbit': {
        const next = !st.autoOrbit;
        tactileSound.playToggle(next);
        store.patch({ autoOrbit: next });
        break;
      }
      case 'toggle-virial': {
        const next = !st.layers.virialShell;
        tactileSound.playToggle(next);
        store.updateLayers({ virialShell: next });
        break;
      }
      case 'save-snapshot':
        tactileSound.playClick();
        this.actions.onSaveSnapshot?.();
        break;
      case 'cycle-axis': {
        const idx = PROJECTION_AXES.indexOf(this.map2DState.axis);
        const nextAxis = PROJECTION_AXES[(idx + 1) % PROJECTION_AXES.length];
        tactileSound.playTab();
        if (this.actions.onCycleProjectionAxis) {
          this.actions.onCycleProjectionAxis(nextAxis);
        } else {
          this.map2DState = { ...this.map2DState, axis: nextAxis };
          this.sync(st);
        }
        break;
      }
      case 'toggle-live-sync':
        tactileSound.playToggle(!this.map2DState.liveSync);
        if (this.actions.onToggleLive3DSync) {
          this.actions.onToggleLive3DSync();
        } else {
          this.map2DState = { ...this.map2DState, liveSync: !this.map2DState.liveSync };
          this.sync(st);
        }
        break;
      case 'toggle-pv-slit':
        tactileSound.playToggle(!this.map2DState.pvSlitActive);
        if (this.actions.onTogglePvSlit) {
          this.actions.onTogglePvSlit();
        } else {
          this.map2DState = { ...this.map2DState, pvSlitActive: !this.map2DState.pvSlitActive };
          this.sync(st);
        }
        break;
      case 'export-fits':
        tactileSound.playClick();
        this.actions.onExportFits?.();
        break;
      case 'export-map-png':
        tactileSound.playClick();
        this.actions.onExportMapPng?.();
        break;
      case 'toggle-spectra-frame': {
        const nextFrame: SpectraFrameMode = this.spectraState.frameMode === 'rest' ? 'obs' : 'rest';
        tactileSound.playTab();
        if (this.actions.onToggleSpectraFrame) {
          this.actions.onToggleSpectraFrame(nextFrame);
        } else {
          settingsStore.update({ velocityFrame: nextFrame === 'obs' ? 'observed' : 'rest' });
        }
        this.spectraState = {
          ...this.spectraState,
          frameMode: settingsStore.get().velocityFrame === 'observed' ? 'obs' : 'rest',
        };
        this.sync(st);
        break;
      }
      case 'open-voigt-lab':
        tactileSound.playClick();
        this.actions.onOpenVoigtLab?.();
        break;
      case 'export-spectra-csv':
        tactileSound.playClick();
        this.actions.onExportSpectraCsv?.();
        break;
      case 'open-palette':
        tactileSound.playClick();
        if (this.actions.onOpenCommandPalette) {
          this.actions.onOpenCommandPalette();
        } else {
          store.closeAllModals();
          store.patch({ paletteOpen: true });
        }
        break;
      case 'open-macro-recorder':
        tactileSound.playClick();
        this.actions.onOpenMacroRecorder?.();
        break;
    }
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

  private syncSound(enabled: boolean): void {
    if (!this.soundBtnEl) return;
    this.soundBtnEl.innerHTML = iconSvg(enabled ? 'sound-on' : 'sound-off', 13);
    this.soundBtnEl.setAttribute('aria-pressed', String(enabled));
    const label = enabled ? 'Disable Tactile Sound' : 'Enable Tactile Sound';
    this.soundBtnEl.setAttribute('aria-label', label);
    this.soundBtnEl.dataset.tooltip = enabled ? 'Tactile Sound: On' : 'Tactile Sound: Off';
    this.soundBtnEl.dataset.tipTitle = enabled ? 'Tactile Sound: On' : 'Tactile Sound: Off';
  }

  private sync(state: StudioState): void {
    const t = state.telemetry;
    const obj = state.activeObject;
    const ws = this.activeWorkspace;

    this.el.dataset.activeTab = ws;
    this.dotEl.classList.toggle('connected', t.connected);
    this.syncActivity(activityStore.get());

    const engineLabel = t.connected
      ? this.remoteHost
        ? `Remote: ${this.remoteHost}`
        : 'Connected'
      : 'Offline preview';

    if (ws === 'cgm') {
      const fpsText =
        this.telemetrySample.fps !== null ? `${this.telemetrySample.fps} fps` : 'Ready';
      const rendererLabel = escapeHtml(this.telemetrySample.renderer || 'WebGL2');
      this.leftCtxEl.innerHTML = `
        <span class="sb-pill" data-slot="gpu-fps" data-tooltip="3D Renderer and Frame Rate">
          ${SVG_GPU}
          <span>${rendererLabel}</span>
          <span class="sb-sep" aria-hidden="true"></span>
          <span>${fpsText}</span>
        </span>
        <span class="sb-sep" aria-hidden="true"></span>
        <span class="status-val sb-seg sb-seg-truncate" data-slot="active-object" data-tooltip="${escapeHtml(obj.scale)} ${escapeHtml(obj.name)}">${escapeHtml(obj.name)}</span>
      `;
      this.centerCtxEl.innerHTML = `
        <button
          type="button"
          class="sb-icon-btn${state.autoOrbit ? ' is-active' : ''}"
          data-sb-cmd="toggle-orbit"
          aria-pressed="${String(state.autoOrbit)}"
          aria-label="Toggle Auto-Orbit"
          data-tooltip="Toggle Auto-Orbit (O)"
          data-tip-title="Auto-Orbit"
          data-tip-shortcut="O"
        >
          ${SVG_ORBIT}
          <span class="sb-btn-label">Orbit</span>
        </button>
        <button
          type="button"
          class="sb-icon-btn${state.layers.virialShell ? ' is-active' : ''}"
          data-sb-cmd="toggle-virial"
          aria-pressed="${String(state.layers.virialShell)}"
          aria-label="Toggle Virial Ring and Grid"
          data-tooltip="Toggle Virial Ring and Grid"
          data-tip-title="Virial Ring and Grid"
        >
          ${SVG_VIRIAL}
          <span class="sb-btn-label">Virial Ring</span>
        </button>
        <button
          type="button"
          class="sb-icon-btn"
          data-sb-cmd="save-snapshot"
          aria-label="Save 3D Snapshot PNG"
          data-tooltip="Save 3D Snapshot (PNG)"
          data-tip-title="Save 3D Snapshot"
        >
          ${SVG_CAMERA}
          <span class="sb-btn-label">Snapshot</span>
        </button>
      `;
      return;
    }

    if (ws === 'fits') {
      const fieldLabel = escapeHtml(this.map2DState.fieldLabel || state.activeField);
      this.leftCtxEl.innerHTML = `
        <button
          type="button"
          class="sb-pill sb-pill-btn"
          data-sb-cmd="cycle-axis"
          aria-label="Cycle 2D Projection Axis"
          data-tooltip="Cycle Projection Axis (XY / XZ / YZ)"
          data-tip-title="Projection Axis"
        >
          <span>Axis ${escapeHtml(this.map2DState.axis)}</span>
        </button>
        <span class="sb-pill" data-slot="map-field" data-tooltip="Active 2D Map Field">${fieldLabel}</span>
        <span class="sb-sep" aria-hidden="true"></span>
        <span class="status-val sb-seg sb-seg-truncate" data-slot="active-object">${escapeHtml(obj.name)}</span>
      `;
      this.centerCtxEl.innerHTML = `
        <button
          type="button"
          class="sb-icon-btn${this.map2DState.liveSync ? ' is-active' : ''}"
          data-sb-cmd="toggle-live-sync"
          aria-pressed="${String(this.map2DState.liveSync)}"
          aria-label="Toggle Live 3D Sync"
          data-tooltip="Live 3D Sync"
          data-tip-title="Live 3D Sync"
        >
          ${SVG_SYNC}
          <span class="sb-btn-label">3D Sync</span>
        </button>
        <button
          type="button"
          class="sb-icon-btn${this.map2DState.pvSlitActive ? ' is-active' : ''}"
          data-sb-cmd="toggle-pv-slit"
          aria-pressed="${String(this.map2DState.pvSlitActive)}"
          aria-label="Toggle Position-Velocity Slit"
          data-tooltip="Toggle PV Slit Inspector"
          data-tip-title="PV Slit"
        >
          ${SVG_SLIT}
          <span class="sb-btn-label">PV Slit</span>
        </button>
        <button
          type="button"
          class="sb-icon-btn"
          data-sb-cmd="export-fits"
          aria-label="Export 2D Map as FITS"
          data-tooltip="Export FITS"
          data-tip-title="Export FITS"
        >
          ${iconSvg('download', 13)}
          <span class="sb-btn-label">FITS</span>
        </button>
        <button
          type="button"
          class="sb-icon-btn"
          data-sb-cmd="export-map-png"
          aria-label="Export 2D Map as PNG"
          data-tooltip="Export PNG"
          data-tip-title="Export PNG"
        >
          ${SVG_CAMERA}
          <span class="sb-btn-label">PNG</span>
        </button>
      `;
      return;
    }

    if (ws === 'spectra') {
      const sc = state.spectraControls;
      const lsfLabel = sc.uvLsf ? 'COS LSF' : `R ${Math.round(sc.rUV).toLocaleString()}`;
      const snrLabel = `SNR ${Math.round(sc.snr)}`;
      const isObs = this.spectraState.frameMode === 'obs';
      this.leftCtxEl.innerHTML = `
        <span class="sb-pill" data-slot="spectra-ion" data-tooltip="Active Ion and Redshift">
          ${SVG_WAVE}
          <span>${escapeHtml(this.spectraState.activeIon)}</span>
          <span class="sb-sep" aria-hidden="true"></span>
          <span>z = ${obj.redshift.toFixed(2)}</span>
        </span>
        <span class="sb-pill" data-slot="spectra-lsf" data-tooltip="Line Spread Function and Signal-to-Noise">
          <span>${escapeHtml(lsfLabel)}</span>
          <span class="sb-sep" aria-hidden="true"></span>
          <span>${escapeHtml(snrLabel)}</span>
        </span>
      `;
      this.centerCtxEl.innerHTML = `
        <button
          type="button"
          class="sb-icon-btn${isObs ? ' is-active' : ''}"
          data-sb-cmd="toggle-spectra-frame"
          aria-pressed="${String(isObs)}"
          aria-label="Toggle Rest or Observed Wavelength Frame"
          data-tooltip="Switch Rest / Observed Frame"
          data-tip-title="Wavelength Frame"
        >
          ${SVG_FRAME}
          <span class="sb-btn-label">${isObs ? 'Obs Frame' : 'Rest Frame'}</span>
        </button>
        <button
          type="button"
          class="sb-icon-btn"
          data-sb-cmd="open-voigt-lab"
          aria-label="Open Voigt Fitting Lab"
          data-tooltip="Open Voigt Fitting Lab"
          data-tip-title="Voigt Lab"
        >
          ${iconSvg('sliders', 13)}
          <span class="sb-btn-label">Voigt Lab</span>
        </button>
        <button
          type="button"
          class="sb-icon-btn"
          data-sb-cmd="export-spectra-csv"
          aria-label="Export Spectrum CSV"
          data-tooltip="Export Spectrum (CSV)"
          data-tip-title="Export Spectrum"
        >
          ${iconSvg('download', 13)}
          <span class="sb-btn-label">Export</span>
        </button>
      `;
      return;
    }

    // Studio workspace
    const labsCount = LABS_HUB_CATALOG.length;
    const toolkitsCount = getToolkitRegistry().length;
    const isRec = this.macroState.isRecording;
    this.leftCtxEl.innerHTML = `
      <span class="sb-pill" data-slot="studio-labs" data-tooltip="Registered Science Labs">${labsCount} Labs</span>
      <span class="sb-pill" data-slot="studio-toolkits" data-tooltip="Dual-Engine Astrophysics Toolkits">${toolkitsCount} Toolkits</span>
      <span class="sb-sep" aria-hidden="true"></span>
      <span class="status-val sb-inline-group" data-slot="engine-label" data-tooltip="Compute Engine Status">
        ${SVG_ENGINE}
        <span>${escapeHtml(engineLabel)}</span>
      </span>
    `;
    this.centerCtxEl.innerHTML = `
      <button
        type="button"
        class="sb-icon-btn"
        data-sb-cmd="open-palette"
        aria-label="Quick Search Command Palette"
        data-tooltip="Quick Search (⌘K)"
        data-tip-title="Quick Search"
        data-tip-shortcut="⌘K"
      >
        ${iconSvg('search', 13)}
        <span class="sb-btn-label">Quick Search</span>
      </button>
      <button
        type="button"
        class="sb-icon-btn${isRec ? ' is-recording' : ''}"
        data-sb-cmd="open-macro-recorder"
        aria-pressed="${String(isRec)}"
        aria-label="Open Macro Recorder"
        data-tooltip="Macro Recorder Studio"
        data-tip-title="Macro Recorder"
      >
        ${SVG_REC}
        <span class="sb-btn-label">${isRec ? 'Recording' : 'Macro Recorder'}</span>
      </button>
    `;
  }

  destroy(): void {
    this.unsubStore?.();
    this.unsubStore = null;
    this.unsubActivity?.();
    this.unsubActivity = null;
    this.unsubWorkspace?.();
    this.unsubWorkspace = null;
    this.unsubSound?.();
    this.unsubSound = null;
    this.unsubMacro?.();
    this.unsubMacro = null;
    this.unsubSettings?.();
    this.unsubSettings = null;
    this.el.remove();
  }
}
