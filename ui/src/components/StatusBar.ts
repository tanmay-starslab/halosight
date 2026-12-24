import { store } from '../state/store';
import {
  BACKGROUND_ACTIVITY_DRAWER_ID,
  activityStore,
  type ActivitySnapshot,
} from '../state/activityStore';
import {
  inFlightTracker,
  type InFlightSnapshot,
} from '../api/requestScheduler';
import { macroStore, type MacroStoreState } from '../state/macroStore';
import { settingsStore } from '../state/settingsStore';
import { workspaceRouter, type WorkspaceId } from '../state/workspaceRouter';
import { MAP_2D_FIELD_BY_ID, mapStoreFieldTo2DField } from '../lib/fitsFieldMeta';
import { TOOLKIT_REGISTRY_COUNT } from '../lib/toolkitIds';
import { LABS_HUB_COUNT } from '../data/defaultShortcuts';
import type { StudioState } from '../types';
import { uisfx } from '../utils/uisfx';
import { tactileSound } from '../utils/tactileSound';
import { renderCoreControlGlassIcon as renderControlGlassIcon } from '../icons/coreControlIcons';
import { renderShellGlassIcon } from '../icons/shellGlassIcons';
import { GITHUB_REPO_URL } from './TopHeader';

import { escapeHtml, spaceIonLabel } from '../utils/mathFormat';
import { noHostHaloReason, scaleHasHostHalo } from '../lib/controlRules';
import { setElementCursor } from '../lib/cursorState';
import { formatCompactGpuRenderer } from '../lib/gpuRendererFormat';

export { formatCompactGpuRenderer };

export type ProjectionAxisId = 'XY' | 'XZ' | 'YZ';
export type SpectraFrameMode = 'rest' | 'obs';

export interface StatusBarActions {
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
  onOpenPerfProfiler?: () => void;
  onTogglePerfHud?: () => void;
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
  /** Reasons from the 2D Maps rule table (FitsWorkspace), null when the control applies. */
  pvReason?: string | null;
  exportReason?: string | null;
}

export interface StatusBarSpectraState {
  activeIon: string;
  frameMode: SpectraFrameMode;
  /** LSF actually applied, from the Spectra rule table (SpectraPane). */
  lsfLabel?: string;
  /** Why the Rest/Obs toggle does nothing now (z_obs = 0), or null. */
  frameReason?: string | null;
  /** Redshift the absorber is observed at, when one is set. */
  zObs?: number;
}

const PROJECTION_AXES: readonly ProjectionAxisId[] = ['XY', 'XZ', 'YZ'];

/**
 * Tooltip title, or disabled with the reason as title when the rule tables say the control does not apply.
 * The reason takes the title slot because tooltip bodies are opt-in (Settings), so a reason in data-tip stays hidden.
 */
const ruleTitle = (title: string, reason: string | null | undefined): string =>
  reason
    ? `disabled data-cursor="not-allowed" data-tip-title="${escapeHtml(reason)}"`
    : `data-cursor="pointer" data-tip-title="${title}"`;

export interface FormattedInFlightStatus {
  busy: boolean;
  count: number;
  label: string;
  countText: string;
  ariaLabel: string;
}

/**
 * Format the live in-flight status readout for the StatusBar without layout jitter.
 */
export function formatInFlightStatus(snap: InFlightSnapshot): FormattedInFlightStatus {
  const count = Math.max(0, Math.floor(snap.activeCount || 0));
  const busy = count > 0;
  const label = (snap.primaryLabel && snap.primaryLabel.trim()) || 'Computing…';
  const countText = count > 1 ? String(count) : '';
  const ariaLabel = !busy
    ? 'Idle'
    : count > 1
      ? `${label} (${count} active requests)`
      : label;
  return { busy, count, label, countText, ariaLabel };
}

const WORKSPACE_STATUS_LABELS: Readonly<Record<WorkspaceId, string>> = {
  cgm: '3D View',
  fits: '2D Maps',
  spectra: 'Spectra',
  studio: 'Studio',
};

const SB_ACTIVITY_ICON = renderShellGlassIcon('rail-activity', 18, 'sb-icon');
const SB_CREDITS_ICON = renderShellGlassIcon('status-credits', 18, 'sb-icon');
const SB_GITHUB_ICON = renderShellGlassIcon('status-github', 18, 'sb-icon');
const renderSbGpuIcon = () => renderShellGlassIcon('status-gpu', 18, 'sb-icon');
const renderSbVirialIcon = () => renderShellGlassIcon('status-grid', 18, 'sb-icon');
const renderSbSyncIcon = () => renderShellGlassIcon('status-sync', 18, 'sb-icon');
const renderSbFitsIcon = () => renderShellGlassIcon('status-fits', 18, 'sb-icon');
const renderSbPngIcon = () => renderShellGlassIcon('status-png', 18, 'sb-icon');
const renderSbVoigtIcon = () => renderShellGlassIcon('status-voigt', 18, 'sb-icon');
const renderSbMacroIcon = () => renderShellGlassIcon('status-macro', 18, 'sb-icon');
const renderSbSearchIcon = () => renderShellGlassIcon('search-palette', 18, 'sb-icon');

function resolveEffectiveWorkspace(
  ws: WorkspaceId,
  _layoutMode?: StudioState['layoutMode'],
): WorkspaceId {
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
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      box-shadow: none;
    }
    .status-bar .status-link-btn {
      white-space: nowrap;
      flex-shrink: 0;
      font-size: 12px;
      min-height: 24px;
      min-width: 24px;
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
    /* Rule-table gated (ruleTitle): same look as [data-rule-off]:disabled in studio.css. */
    .status-bar .sb-icon-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
      background: transparent;
    }
    .status-bar .sb-activity-btn:focus-visible,
    .status-bar .sb-icon-btn:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 1px;
    }
    .status-bar .sb-workspace-ctx {
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 600;
      letter-spacing: 0.01em;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .status-bar .sb-readout {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 24px;
      padding: 0 4px;
      border-radius: 4px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 500;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .status-bar .sb-gpu-label {
      display: inline-block;
      max-width: 148px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      vertical-align: bottom;
    }
    .status-bar .sb-readout-btn {
      min-height: 24px;
      min-width: 24px;
      cursor: pointer;
      color: var(--text-primary);
      transition: background-color 140ms ease, color 140ms ease;
    }
    .status-bar .sb-readout-btn:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .status-bar .sb-readout-btn:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 1px;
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
    .status-bar .sb-activity-led.err {
      background: var(--accent-crimson);
    }
    .status-bar .sb-activity-count {
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      font-size: 11px;
      min-width: 18px;
      text-align: center;
      padding: 0 4px;
      border-radius: 4px;
      background: var(--accent-soft);
      color: var(--accent-text);
    }
    .status-bar .cgs-computing-pill--inline {
      min-width: 136px;
      max-width: 196px;
      contain: layout style;
      font-variant-numeric: tabular-nums;
      justify-content: flex-start;
    }
    .status-bar .sb-inflight-count {
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      font-size: 10.5px;
      font-weight: 600;
      min-width: 1.5ch;
      text-align: center;
      padding: 0 4px;
      border-radius: 4px;
      background: var(--accent-soft);
      color: var(--accent-text);
      margin-left: auto;
      flex-shrink: 0;
    }
    .status-bar .sb-inflight-count[hidden] {
      display: none;
    }
    .status-bar .sb-icon-btn.is-recording {
      border-color: rgba(239, 68, 68, 0.65);
      background: rgba(220, 38, 38, 0.16);
      color: var(--text-primary);
    }
    @media (prefers-reduced-motion: reduce) {
      .status-bar .sb-activity-btn,
      .status-bar .sb-icon-btn,
      .status-bar .sb-readout-btn {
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
  private wasConnected = false;
  private leftCtxEl!: HTMLElement;
  private centerCtxEl!: HTMLElement;
  private activityBtnEl!: HTMLButtonElement;
  private activityLedEl!: HTMLElement;
  private activityCountEl!: HTMLElement;
  private computingPillEl!: HTMLElement;
  private computingTextEl!: HTMLElement;
  private computingCountEl!: HTMLElement;
  private perfBtnEl!: HTMLButtonElement;
  private inFlightSnap: InFlightSnapshot = inFlightTracker.getSnapshot();
  private unsubInFlight: (() => void) | null = null;
  private renderedLeftWs: WorkspaceId | null = null;
  private renderedCenterWs: WorkspaceId | null = null;
  private lastStudioEngineRemote = false;
  private remoteHost: string | null = null;
  private activeWorkspace: WorkspaceId;
  private telemetrySample: StatusBarTelemetrySample = { fps: null, renderer: 'WebGL2' };
  private map2DState: StatusBarMap2DState = {
    axis: 'XY',
    fieldLabel:
      MAP_2D_FIELD_BY_ID[mapStoreFieldTo2DField(store.get().activeField) ?? 'OVI']?.label ?? 'O VI',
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
  private unsubMacro: (() => void) | null = null;
  private unsubSettings: (() => void) | null = null;
  private destroyed = false;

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
    this.syncInFlight(inFlightTracker.getSnapshot());

    this.unsubStore = store.subscribe((state) => {
      const nextWs = resolveEffectiveWorkspace(workspaceRouter.getActive(), state.layoutMode);
      this.activeWorkspace = nextWs;
      this.sync(state);
    });
    this.unsubActivity = activityStore.subscribe((snap) => this.syncActivity(snap));
    this.unsubInFlight = inFlightTracker.subscribe((snap) => this.syncInFlight(snap));
    this.unsubWorkspace = workspaceRouter.subscribe((ws) => {
      this.activeWorkspace = resolveEffectiveWorkspace(ws, store.get().layoutMode);
      this.sync(store.get());
    });
    this.unsubMacro = macroStore.subscribe((mState) => {
      this.macroState = mState;
      if (this.activeWorkspace === 'studio') {
        this.sync(store.get());
      }
    });
    this.unsubSettings = settingsStore.subscribe((settings, changed) => {
      if (changed.has('experienceMode')) {
        this.el.dataset.experienceMode = settings.experienceMode;
      }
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

  getPerfTriggerEl(): HTMLButtonElement {
    return this.perfBtnEl;
  }

  setPerfActive(active: boolean): void {
    if (!this.perfBtnEl) return;
    this.perfBtnEl.classList.toggle('active', active);
    this.perfBtnEl.setAttribute('aria-pressed', String(active));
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
    if (this.destroyed) return;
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
        <div
          class="cgs-computing-pill cgs-computing-pill--inline"
          data-slot="sb-computing-pill"
          data-inflight-count="0"
          data-inflight-state="idle"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          hidden
        >
          <span class="cgs-computing-dot" aria-hidden="true"></span>
          <span data-slot="sb-computing-text">Computing…</span>
          <span class="sb-inflight-count" data-slot="sb-computing-count" hidden></span>
        </div>
        <button
          type="button"
          class="sb-activity-btn"
          data-action="toggle-bg-activity"
          data-cursor="pointer"
          aria-expanded="false"
          aria-controls="${BACKGROUND_ACTIVITY_DRAWER_ID}"
          aria-label="Background Activity"
          data-tip-title="Background Activity"
          data-tip="Inspect live background activity, LOD streaming, downloads, and tasks."
        >
          ${SB_ACTIVITY_ICON}
          <span class="sb-activity-led" data-slot="activity-led" aria-hidden="true"></span>
          <span class="sb-btn-label">Activity</span>
          <span class="sb-activity-count" data-slot="activity-count" hidden>0</span>
        </button>
        <span class="status-sep sb-sep" aria-hidden="true"></span>
        <a
          class="status-link-btn"
          href="${GITHUB_REPO_URL}"
          target="_blank"
          rel="noopener noreferrer"
          data-cursor="pointer"
          aria-label="HaloSight on GitHub"
          data-tip-title="HaloSight on GitHub"
          data-tip="Open the GitHub repository for issues, discussions, and releases."
          style="text-decoration:none;"
          data-action="open-github"
        >
          ${SB_GITHUB_ICON}
          <span class="sb-btn-label">GitHub</span>
        </a>
        <span class="status-sep sb-sep" data-sep="credits" aria-hidden="true"></span>
        <button
          type="button"
          class="status-link-btn"
          data-action="open-credits"
          data-cursor="pointer"
          aria-label="Simulation Data Credits"
          data-tip-title="Simulation Data Credits"
          data-tip="View simulation data provenance and BibTeX citations."
        >
          ${SB_CREDITS_ICON}
          <span class="sb-btn-label">Data Credits</span>
        </button>
        <span class="status-sep sb-sep" aria-hidden="true"></span>
        <button
          type="button"
          class="status-link-btn status-perf-btn mono"
          data-toggle-perf-hud=""
          data-open-perf-profiler=""
          data-cursor="pointer"
          aria-pressed="false"
          aria-label="Performance and Memory Profiler"
          data-tip-title="Performance &amp; Memory Profiler"
          data-tip="Click to open Performance &amp; Memory Profiler (Shift+Click toggles compact GPU/FPS HUD)."
        >Perf</button>
      </div>
    `;

    this.dotEl = this.el.querySelector('[data-slot="engine-dot"]')!;
    this.leftCtxEl = this.el.querySelector('[data-slot="left-ctx"]')!;
    this.centerCtxEl = this.el.querySelector('[data-slot="center-ctx"]')!;
    this.activityBtnEl = this.el.querySelector('[data-action="toggle-bg-activity"]')!;
    this.activityLedEl = this.el.querySelector('[data-slot="activity-led"]')!;
    this.activityCountEl = this.el.querySelector('[data-slot="activity-count"]')!;
    this.computingPillEl = this.el.querySelector('[data-slot="sb-computing-pill"]')!;
    this.computingTextEl = this.el.querySelector('[data-slot="sb-computing-text"]')!;
    this.computingCountEl = this.el.querySelector('[data-slot="sb-computing-count"]')!;
    this.perfBtnEl = this.el.querySelector('[data-toggle-perf-hud]')!;

    this.perfBtnEl?.addEventListener('click', (e) => {
      if (e.shiftKey) {
        this.actions.onTogglePerfHud?.();
      } else {
        this.actions.onOpenPerfProfiler?.();
      }
    });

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

    this.el.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-sb-cmd]');
      if (!btn) return;
      const cmd = btn.dataset.sbCmd;
      if (!cmd || btn.getAttribute('aria-disabled') === 'true') return;
      this.runContextCommand(cmd);
    });
  }

  private runContextCommand(cmd: string): void {
    const st = store.get();
    switch (cmd) {
      case 'toggle-virial': {
        const next = !st.layers.virialShell;
        tactileSound.playToggle(next);
        store.updateLayers({ virialShell: next });
        break;
      }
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
        if (this.spectraState.frameReason) break;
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

  private syncInFlight(snap: InFlightSnapshot): void {
    if (this.destroyed) return;
    this.inFlightSnap = snap;
    const fmt = formatInFlightStatus(snap);
    if (this.computingPillEl) {
      this.computingPillEl.hidden = !fmt.busy;
      this.computingPillEl.dataset.inflightCount = String(fmt.count);
      this.computingPillEl.dataset.inflightState = fmt.busy ? 'busy' : 'idle';
      this.computingPillEl.setAttribute('aria-label', fmt.ariaLabel);
    }
    if (this.computingTextEl && this.computingTextEl.textContent !== fmt.label) {
      this.computingTextEl.textContent = fmt.label;
    }
    if (this.computingCountEl) {
      this.computingCountEl.hidden = fmt.count <= 1;
      if (this.computingCountEl.textContent !== fmt.countText) {
        this.computingCountEl.textContent = fmt.countText;
      }
    }
    this.syncActivity(activityStore.get());
  }

  private syncActivity(snap: ActivitySnapshot): void {
    if (this.destroyed) return;
    this.activityBtnEl.setAttribute('aria-expanded', String(snap.isOpen));
    const connected = store.get().telemetry.connected || snap.online;
    const activeCount = snap.online ? snap.totalActiveCount : 0;
    const failedCount = snap.online ? snap.totalFailedCount : 0;
    const anyBusy = activeCount > 0 || this.inFlightSnap.activeCount > 0;
    this.activityLedEl.classList.toggle('busy', anyBusy);
    this.activityLedEl.classList.toggle('err', !anyBusy && failedCount > 0);
    this.activityLedEl.classList.toggle('live', connected && !anyBusy && failedCount === 0);
    const labelParts = ['Background Activity'];
    if (activeCount > 0) labelParts.push(`${activeCount} active`);
    if (failedCount > 0) labelParts.push(`${failedCount} failed`);
    this.activityBtnEl.setAttribute('aria-label', labelParts.join(', '));
    if (activeCount > 0) {
      this.activityCountEl.textContent = String(activeCount);
      this.activityCountEl.hidden = false;
    } else {
      this.activityCountEl.hidden = true;
    }
  }

  private applyRuleButtonState(
    btn: HTMLButtonElement | null,
    title: string,
    reason: string | null | undefined,
  ): void {
    if (!btn) return;
    if (reason) {
      btn.disabled = true;
      btn.setAttribute('disabled', '');
      btn.setAttribute('data-tip-title', reason);
      setElementCursor(btn, 'not-allowed');
    } else {
      btn.disabled = false;
      btn.removeAttribute('disabled');
      btn.setAttribute('data-tip-title', title);
      setElementCursor(btn, 'pointer');
    }
  }

  private sync(state: StudioState): void {
    if (this.destroyed) return;
    const t = state.telemetry;
    const obj = state.activeObject;
    const ws = this.activeWorkspace;
    const wsLabel = WORKSPACE_STATUS_LABELS[ws] ?? 'Studio';

    this.el.dataset.activeTab = ws;
    this.el.dataset.workspaceLabel = wsLabel;
    this.el.dataset.experienceMode = settingsStore.get().experienceMode;
    this.dotEl.classList.toggle('connected', t.connected);
    if (t.connected) this.wasConnected = true;
    // Before the first answer the server may still be starting; after one, silence means it is gone.
    this.dotEl.classList.toggle('is-down', !t.connected && this.wasConnected);
    this.syncActivity(activityStore.get());

    const engineLabel = t.connected
      ? this.remoteHost
        ? `Remote: ${this.remoteHost}`
        : 'Connected'
      : this.wasConnected
        ? 'Server not reachable'
        : 'Not connected';

    if (ws === 'cgm') {
      const fpsText =
        this.telemetrySample.fps !== null ? `${this.telemetrySample.fps} fps` : 'Ready';
      const fullRenderer = (this.telemetrySample.renderer || 'WebGL2').trim() || 'WebGL2';
      const compactRenderer = formatCompactGpuRenderer(fullRenderer);
      const gpuTipBody = `${fullRenderer} — ${fpsText}`;
      const existingGpu =
        this.renderedLeftWs === 'cgm'
          ? this.leftCtxEl.querySelector<HTMLElement>('[data-slot="gpu-fps"]')
          : null;
      if (existingGpu && existingGpu.getAttribute('data-slot') === 'gpu-fps') {
        existingGpu.setAttribute('data-tip', gpuTipBody);
        const shortEl = existingGpu.querySelector<HTMLElement>('[data-slot="gpu-renderer-short"]');
        if (shortEl) shortEl.textContent = compactRenderer;
        const valEl = existingGpu.querySelector<HTMLElement>('[data-slot="gpu-fps-val"]');
        if (valEl) valEl.textContent = fpsText;
        const activeObjEl = this.leftCtxEl.querySelector<HTMLElement>('[data-slot="active-object"]');
        if (activeObjEl) {
          activeObjEl.setAttribute('data-tooltip', `${obj.scale} ${obj.name}`);
          activeObjEl.textContent = obj.name;
        }
      } else {
        this.renderedLeftWs = 'cgm';
        this.leftCtxEl.innerHTML = `
          <span class="sb-workspace-ctx" data-slot="workspace-ctx">${wsLabel}</span>
          <span class="sb-sep" aria-hidden="true"></span>
          <span
            class="sb-readout"
            data-slot="gpu-fps"
            data-tip="${escapeHtml(gpuTipBody)}"
            data-tip-placement="top"
          >
            ${renderSbGpuIcon()}
            <span class="sb-gpu-label" data-slot="gpu-renderer-short">${escapeHtml(compactRenderer)}</span>
            <span class="sb-sep" aria-hidden="true"></span>
            <span data-slot="gpu-fps-val">${fpsText}</span>
          </span>
          <span class="sb-sep" aria-hidden="true"></span>
          <span class="status-val sb-seg sb-seg-truncate" data-slot="active-object" data-tooltip="${escapeHtml(obj.scale)} ${escapeHtml(obj.name)}">${escapeHtml(obj.name)}</span>
        `;
      }

      const existingVirial =
        this.renderedCenterWs === 'cgm'
          ? this.centerCtxEl.querySelector<HTMLButtonElement>('[data-sb-cmd="toggle-virial"]')
          : null;
      if (existingVirial && existingVirial.getAttribute('data-sb-cmd') === 'toggle-virial') {
        existingVirial.classList.toggle('is-active', state.layers.virialShell);
        existingVirial.setAttribute('aria-pressed', String(state.layers.virialShell));
        if (scaleHasHostHalo(obj.scale)) {
          existingVirial.removeAttribute('aria-disabled');
          existingVirial.removeAttribute('data-tip');
          setElementCursor(existingVirial, 'pointer');
        } else {
          existingVirial.setAttribute('aria-disabled', 'true');
          existingVirial.setAttribute('data-tip', noHostHaloReason(obj.scale));
          setElementCursor(existingVirial, 'not-allowed');
        }
      } else {
        this.renderedCenterWs = 'cgm';
        this.centerCtxEl.innerHTML = `
          <button
            type="button"
            class="sb-icon-btn${state.layers.virialShell ? ' is-active' : ''}"
            data-sb-cmd="toggle-virial"
            data-cursor="${scaleHasHostHalo(obj.scale) ? 'pointer' : 'not-allowed'}"
            aria-pressed="${String(state.layers.virialShell)}"
            aria-label="Toggle Virial Ring and Grid"
            data-tip-title="Toggle Virial Ring and Grid"
            ${scaleHasHostHalo(obj.scale) ? '' : `aria-disabled="true" data-tip="${escapeHtml(noHostHaloReason(obj.scale))}"`}
          >
            ${renderSbVirialIcon()}
            <span class="sb-btn-label">Virial Ring</span>
          </button>
        `;
      }
      return;
    }

    if (ws === 'fits') {
      const rawFieldLabel = this.map2DState.fieldLabel || state.activeField;
      const existingAxisBtn =
        this.renderedLeftWs === 'fits'
          ? this.leftCtxEl.querySelector<HTMLButtonElement>('[data-sb-cmd="cycle-axis"]')
          : null;
      if (existingAxisBtn && existingAxisBtn.getAttribute('data-sb-cmd') === 'cycle-axis') {
        const axisLabelEl = existingAxisBtn.querySelector<HTMLElement>('[data-slot="axis-label"]');
        if (axisLabelEl) axisLabelEl.textContent = `Axis ${this.map2DState.axis}`;
        const mapFieldEl = this.leftCtxEl.querySelector<HTMLElement>('[data-slot="map-field"]');
        if (mapFieldEl) mapFieldEl.textContent = rawFieldLabel;
        const activeObjEl = this.leftCtxEl.querySelector<HTMLElement>('[data-slot="active-object"]');
        if (activeObjEl) activeObjEl.textContent = obj.name;
      } else {
        this.renderedLeftWs = 'fits';
        const fieldLabel = escapeHtml(rawFieldLabel);
        this.leftCtxEl.innerHTML = `
          <span class="sb-workspace-ctx" data-slot="workspace-ctx">${wsLabel}</span>
          <span class="sb-sep" aria-hidden="true"></span>
          <button
            type="button"
            class="sb-readout sb-readout-btn"
            data-sb-cmd="cycle-axis"
            data-cursor="pointer"
            aria-label="Cycle 2D Projection Axis"
            data-tip-title="Cycle Projection Axis (XY / XZ / YZ)"
          >
            <span data-slot="axis-label">Axis ${escapeHtml(this.map2DState.axis)}</span>
          </button>
          <span class="sb-sep" aria-hidden="true"></span>
          <span class="sb-readout" data-slot="map-field" data-tooltip="Active 2D Map Field">${fieldLabel}</span>
          <span class="sb-sep" aria-hidden="true"></span>
          <span class="status-val sb-seg sb-seg-truncate" data-slot="active-object">${escapeHtml(obj.name)}</span>
        `;
      }

      const existingLiveSync =
        this.renderedCenterWs === 'fits'
          ? this.centerCtxEl.querySelector<HTMLButtonElement>('[data-sb-cmd="toggle-live-sync"]')
          : null;
      if (existingLiveSync && existingLiveSync.getAttribute('data-sb-cmd') === 'toggle-live-sync') {
        existingLiveSync.classList.toggle('is-active', this.map2DState.liveSync);
        existingLiveSync.setAttribute('aria-pressed', String(this.map2DState.liveSync));
        const pvBtn = this.centerCtxEl.querySelector<HTMLButtonElement>('[data-sb-cmd="toggle-pv-slit"]');
        if (pvBtn) {
          pvBtn.classList.toggle('is-active', this.map2DState.pvSlitActive);
          pvBtn.setAttribute('aria-pressed', String(this.map2DState.pvSlitActive));
          this.applyRuleButtonState(
            pvBtn,
            'Toggle PV Slit Inspector',
            this.map2DState.pvSlitActive ? null : this.map2DState.pvReason,
          );
        }
        this.applyRuleButtonState(
          this.centerCtxEl.querySelector<HTMLButtonElement>('[data-sb-cmd="export-fits"]'),
          'Export FITS',
          this.map2DState.exportReason,
        );
        this.applyRuleButtonState(
          this.centerCtxEl.querySelector<HTMLButtonElement>('[data-sb-cmd="export-map-png"]'),
          'Export PNG',
          this.map2DState.exportReason,
        );
      } else {
        this.renderedCenterWs = 'fits';
        this.centerCtxEl.innerHTML = `
          <button
            type="button"
            class="sb-icon-btn${this.map2DState.liveSync ? ' is-active' : ''}"
            data-sb-cmd="toggle-live-sync"
            data-cursor="pointer"
            aria-pressed="${String(this.map2DState.liveSync)}"
            aria-label="Toggle Live 3D Sync"
            data-tip-title="Live 3D Sync"
          >
            ${renderSbSyncIcon()}
            <span class="sb-btn-label">3D Sync</span>
          </button>
          <button
            type="button"
            class="sb-icon-btn${this.map2DState.pvSlitActive ? ' is-active' : ''}"
            data-sb-cmd="toggle-pv-slit"
            aria-pressed="${String(this.map2DState.pvSlitActive)}"
            aria-label="Toggle Position-Velocity Slit"
            ${ruleTitle('Toggle PV Slit Inspector', this.map2DState.pvSlitActive ? null : this.map2DState.pvReason)}
          >
            ${renderControlGlassIcon('map-pv-slit', 18, 'sb-icon')}
            <span class="sb-btn-label">PV Slit</span>
          </button>
          <button
            type="button"
            class="sb-icon-btn"
            data-sb-cmd="export-fits"
            aria-label="Export 2D Map as FITS"
            ${ruleTitle('Export FITS', this.map2DState.exportReason)}
          >
            ${renderSbFitsIcon()}
            <span class="sb-btn-label">FITS</span>
          </button>
          <button
            type="button"
            class="sb-icon-btn"
            data-sb-cmd="export-map-png"
            aria-label="Export 2D Map as PNG"
            ${ruleTitle('Export PNG', this.map2DState.exportReason)}
          >
            ${renderSbPngIcon()}
            <span class="sb-btn-label">PNG</span>
          </button>
        `;
      }
      return;
    }

    if (ws === 'spectra') {
      const sc = state.spectraControls;
      const lsfLabel = this.spectraState.lsfLabel ?? `R ${Math.round(sc.rUV).toLocaleString()}`;
      const frameReason = this.spectraState.frameReason ?? null;
      const snrLabel = `SNR ${Math.round(sc.snr)}`;
      const isObs = this.spectraState.frameMode === 'obs';
      const ionLabelText = spaceIonLabel(this.spectraState.activeIon.replace(/_/g, ' '));
      const redshiftText = `z = ${(this.spectraState.zObs || obj.redshift).toFixed(2)}`;

      const existingIonSlot =
        this.renderedLeftWs === 'spectra'
          ? this.leftCtxEl.querySelector<HTMLElement>('[data-slot="spectra-ion"]')
          : null;
      if (existingIonSlot && existingIonSlot.getAttribute('data-slot') === 'spectra-ion') {
        const ionEl = existingIonSlot.querySelector<HTMLElement>('[data-slot="spectra-ion-label"]');
        if (ionEl) ionEl.textContent = ionLabelText;
        const zEl = existingIonSlot.querySelector<HTMLElement>('[data-slot="spectra-z"]');
        if (zEl) zEl.textContent = redshiftText;
        const lsfSlot = this.leftCtxEl.querySelector<HTMLElement>('[data-slot="spectra-lsf"]');
        if (lsfSlot) {
          const lsfValEl = lsfSlot.querySelector<HTMLElement>('[data-slot="spectra-lsf-val"]');
          if (lsfValEl) lsfValEl.textContent = lsfLabel;
          const snrValEl = lsfSlot.querySelector<HTMLElement>('[data-slot="spectra-snr-val"]');
          if (snrValEl) snrValEl.textContent = snrLabel;
        }
      } else {
        this.renderedLeftWs = 'spectra';
        this.leftCtxEl.innerHTML = `
          <span class="sb-workspace-ctx" data-slot="workspace-ctx">${wsLabel}</span>
          <span class="sb-sep" aria-hidden="true"></span>
          <span class="sb-readout" data-slot="spectra-ion" data-tooltip="Active Ion and Redshift">
            ${renderShellGlassIcon('status-ion-wave', 18, 'sb-icon')}
            <span data-slot="spectra-ion-label">${escapeHtml(ionLabelText)}</span>
            <span class="sb-sep" aria-hidden="true"></span>
            <span data-slot="spectra-z">${redshiftText}</span>
          </span>
          <span class="sb-sep" aria-hidden="true"></span>
          <span class="sb-readout" data-slot="spectra-lsf" data-tooltip="Line Spread Function and Signal-to-Noise">
            <span data-slot="spectra-lsf-val">${escapeHtml(lsfLabel)}</span>
            <span class="sb-sep" aria-hidden="true"></span>
            <span data-slot="spectra-snr-val">${escapeHtml(snrLabel)}</span>
          </span>
        `;
      }

      const existingFrameBtn =
        this.renderedCenterWs === 'spectra'
          ? this.centerCtxEl.querySelector<HTMLButtonElement>('[data-sb-cmd="toggle-spectra-frame"]')
          : null;
      if (existingFrameBtn && existingFrameBtn.getAttribute('data-sb-cmd') === 'toggle-spectra-frame') {
        existingFrameBtn.classList.toggle('is-active', isObs);
        existingFrameBtn.setAttribute('aria-pressed', String(isObs));
        this.applyRuleButtonState(existingFrameBtn, 'Switch Rest / Observed Frame', frameReason);
        const btnLabel = existingFrameBtn.querySelector<HTMLElement>('.sb-btn-label');
        if (btnLabel) btnLabel.textContent = isObs ? 'Obs Frame' : 'Rest Frame';
      } else {
        this.renderedCenterWs = 'spectra';
        this.centerCtxEl.innerHTML = `
          <button
            type="button"
            class="sb-icon-btn${isObs ? ' is-active' : ''}"
            data-sb-cmd="toggle-spectra-frame"
            aria-pressed="${String(isObs)}"
            aria-label="Toggle Rest or Observed Wavelength Frame"
            ${ruleTitle('Switch Rest / Observed Frame', frameReason)}
          >
            ${renderControlGlassIcon('spec-frame-rest', 18, 'sb-icon')}
            <span class="sb-btn-label">${isObs ? 'Obs Frame' : 'Rest Frame'}</span>
          </button>
          <button
            type="button"
            class="sb-icon-btn"
            data-sb-cmd="open-voigt-lab"
            data-cursor="pointer"
            aria-label="Open Voigt Fitting Lab"
            data-tip-title="Open Voigt Fitting Lab"
          >
            ${renderSbVoigtIcon()}
            <span class="sb-btn-label">Voigt Lab</span>
          </button>
          <button
            type="button"
            class="sb-icon-btn"
            data-sb-cmd="export-spectra-csv"
            data-cursor="pointer"
            aria-label="Export Spectrum CSV"
            data-tip-title="Export Spectrum (CSV)"
          >
            ${renderShellGlassIcon('status-csv', 18, 'sb-icon')}
            <span class="sb-btn-label">Export</span>
          </button>
        `;
      }
      return;
    }

    // Studio workspace
    const labsCount = LABS_HUB_COUNT;
    const toolkitsCount = TOOLKIT_REGISTRY_COUNT;
    const isRec = this.macroState.isRecording;
    const isRemote = Boolean(t.connected && this.remoteHost);
    const existingEngineSlot =
      this.renderedLeftWs === 'studio'
        ? this.leftCtxEl.querySelector<HTMLElement>('[data-slot="engine-label"]')
        : null;
    if (existingEngineSlot && existingEngineSlot.getAttribute('data-slot') === 'engine-label') {
      const labsEl = this.leftCtxEl.querySelector<HTMLElement>('[data-slot="studio-labs"]');
      if (labsEl) labsEl.textContent = `${labsCount} Labs`;
      const tkEl = this.leftCtxEl.querySelector<HTMLElement>('[data-slot="studio-toolkits"]');
      if (tkEl) tkEl.textContent = `${toolkitsCount} Toolkits`;
      if (isRemote !== this.lastStudioEngineRemote) {
        const iconWrap = existingEngineSlot.querySelector<HTMLElement>('[data-slot="engine-icon"]');
        if (iconWrap) iconWrap.innerHTML = isRemote ? renderSbSyncIcon() : renderSbGpuIcon();
        this.lastStudioEngineRemote = isRemote;
      }
      const engineTextEl = existingEngineSlot.querySelector<HTMLElement>('[data-slot="engine-text"]');
      if (engineTextEl) engineTextEl.textContent = engineLabel;
    } else {
      this.renderedLeftWs = 'studio';
      this.lastStudioEngineRemote = isRemote;
      this.leftCtxEl.innerHTML = `
        <span class="sb-workspace-ctx" data-slot="workspace-ctx">${wsLabel}</span>
        <span class="sb-sep" aria-hidden="true"></span>
        <span class="sb-readout" data-slot="studio-labs" data-tooltip="Registered Science Labs">${labsCount} Labs</span>
        <span class="sb-sep" aria-hidden="true"></span>
        <span class="sb-readout" data-slot="studio-toolkits" data-tooltip="Dual-Engine Astrophysics Toolkits">${toolkitsCount} Toolkits</span>
        <span class="sb-sep" aria-hidden="true"></span>
        <span class="status-val sb-inline-group" data-slot="engine-label" data-tooltip="Compute Engine Status">
          <span class="sb-inline-group" data-slot="engine-icon" aria-hidden="true">${isRemote ? renderSbSyncIcon() : renderSbGpuIcon()}</span>
          <span data-slot="engine-text">${escapeHtml(engineLabel)}</span>
        </span>
      `;
    }

    const existingMacroBtn =
      this.renderedCenterWs === 'studio'
        ? this.centerCtxEl.querySelector<HTMLButtonElement>('[data-sb-cmd="open-macro-recorder"]')
        : null;
    if (existingMacroBtn && existingMacroBtn.getAttribute('data-sb-cmd') === 'open-macro-recorder') {
      existingMacroBtn.classList.toggle('is-recording', isRec);
      existingMacroBtn.setAttribute('aria-pressed', String(isRec));
      const macroLabel = existingMacroBtn.querySelector<HTMLElement>('.sb-btn-label');
      if (macroLabel) macroLabel.textContent = isRec ? 'Recording' : 'Macro Recorder';
    } else {
      this.renderedCenterWs = 'studio';
      this.centerCtxEl.innerHTML = `
        <button
          type="button"
          class="sb-icon-btn"
          data-sb-cmd="open-palette"
          data-cursor="pointer"
          aria-label="Quick Search Command Palette"
          data-tip-title="Quick Search"
          data-tip-shortcut="⌘K"
        >
          ${renderSbSearchIcon()}
          <span class="sb-btn-label">Quick Search</span>
        </button>
        <button
          type="button"
          class="sb-icon-btn${isRec ? ' is-recording' : ''}"
          data-sb-cmd="open-macro-recorder"
          data-cursor="pointer"
          aria-pressed="${String(isRec)}"
          aria-label="Open Macro Recorder"
          data-tip-title="Macro Recorder"
        >
          ${renderSbMacroIcon()}
          <span class="sb-btn-label">${isRec ? 'Recording' : 'Macro Recorder'}</span>
        </button>
      `;
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unsubStore?.();
    this.unsubStore = null;
    this.unsubActivity?.();
    this.unsubActivity = null;
    this.unsubInFlight?.();
    this.unsubInFlight = null;
    this.unsubWorkspace?.();
    this.unsubWorkspace = null;
    this.unsubMacro?.();
    this.unsubMacro = null;
    this.unsubSettings?.();
    this.unsubSettings = null;
    this.el.remove();
  }
}
