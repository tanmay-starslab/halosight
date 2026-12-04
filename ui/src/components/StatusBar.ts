import { store } from '../state/store';
import {
  BACKGROUND_ACTIVITY_DRAWER_ID,
  activityStore,
  type ActivitySnapshot,
} from '../state/activityStore';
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

import { escapeHtml } from '../utils/mathFormat';
import { noHostHaloReason, scaleHasHostHalo } from '../lib/controlRules';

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
const renderSbOrbitIcon = () => renderShellGlassIcon('status-orbit', 18, 'sb-icon');
const renderSbVirialIcon = () => renderShellGlassIcon('status-grid', 18, 'sb-icon');
const renderSbCameraIcon = () => renderShellGlassIcon('status-camera-snap', 18, 'sb-icon');
const renderSbSyncIcon = () => renderShellGlassIcon('status-sync', 18, 'sb-icon');
const renderSbFitsIcon = () => renderShellGlassIcon('status-fits', 18, 'sb-icon');
const renderSbPngIcon = () => renderShellGlassIcon('status-png', 18, 'sb-icon');
const renderSbVoigtIcon = () => renderShellGlassIcon('status-voigt', 18, 'sb-icon');
const renderSbMacroIcon = () => renderShellGlassIcon('status-macro', 18, 'sb-icon');
const renderSbSearchIcon = () => renderShellGlassIcon('search-palette', 18, 'sb-icon');
const renderSbSoundIcon = (enabled: boolean) =>
  renderShellGlassIcon(enabled ? 'sound-on' : 'sound-off', 18, 'sb-icon');

const ANGLE_VENDOR_PART_RE =
  /^(?:(?:apple|nvidia|amd|intel|google|ati|microsoft|qualcomm|arm|mesa(?:\/x\.org)?|vmware|parallels|broadcom|imagination|vivante|x\.org|advanced\s+micro\s+devices)(?:\s+(?:technologies|corporation|corp\.?|inc\.?|llc|ltd\.?|co\.?|semiconductor|graphics|electronics))*\.?(?:\s*\([^()]*\))?|inc\.?|corp\.?|llc|ltd\.?)$/i;

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(') depth += 1;
    else if (ch === ')' && depth > 0) depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

export function formatCompactGpuRenderer(raw: string, maxChars = 22): string {
  const cleaned = (raw ?? '').trim();
  if (!cleaned) return 'WebGL2';

  const limit = Number.isFinite(maxChars) ? Math.max(2, Math.floor(maxChars)) : 22;
  let label = cleaned;

  const angleMatch = label.match(/^ANGLE\s*\((.+)\)$/i);
  if (angleMatch) {
    const inner = angleMatch[1];
    const parts = splitTopLevelCommas(inner)
      .map((p) => p.trim())
      .filter(
        (p) =>
          p.length > 0 &&
          !/^unspecified version$/i.test(p) &&
          !/^(?:d3d11|d3d9|direct3d\d*|opengl(?:\s+es)?\s*[\d.]*|metal|vulkan(?:\s+[\d.]+)?|swiftshader\s+driver)$/i.test(
            p,
          ),
      );
    const nonVendor = parts.find((p) => !ANGLE_VENDOR_PART_RE.test(p));
    label = nonVendor ?? parts[1] ?? parts[0] ?? inner;
  }

  label = label
    .replace(/^ANGLE\s+(?:Metal|OpenGL|D3D\d*|Vulkan)\s+Renderer:\s*/i, '')
    .replace(/^Mesa\s+/i, '')
    .replace(/^Vulkan\s+[\d.]+\s*\((.+)\)$/i, '$1')
    .replace(/\((?:R|TM|C)\)/gi, '')
    .replace(/[®™]/g, '')
    .replace(/\bDirect3D\d*(?:\s+vs_\d+_\d+)?(?:\s+ps_\d+_\d+)?/gi, '')
    .replace(/\b(?:vs|ps)_\d+_\d+\b/gi, '')
    .replace(/\bUnspecified Version\b/gi, '')
    .replace(/\bOpenGL\s+(?:ES\s+)?(?:[\d.]+|Engine)\b/gi, '')
    .replace(/\bMetal\s+[\d.]+\b/gi, '')
    .replace(/\/PCIe(?:\/SSE\d+)?/gi, '')
    .replace(/\(\s*0x[0-9a-f]+\s*\)/gi, '')
    .replace(/(?:\s*\([^()]*\))+\s*$/g, '')
    .replace(/^NVIDIA\s+(?=(?:GeForce|Quadro|Tesla|TITAN|RTX|GTX)\b)/i, '')
    .replace(/^AMD\s+(?=Radeon\b)/i, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,:/-]+|[\s,:/-]+$/g, '')
    .replace(/\bIris\s+Xe\s+Graphics$/i, 'Iris Xe')
    .trim();

  if (!label) label = cleaned;
  if (label.length <= limit) return label;
  return `${label.slice(0, limit - 1).trimEnd()}…`;
}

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
    .status-bar .sb-activity-count {
      font-family: var(--font-mono);
      font-size: 11px;
      padding: 0 4px;
      border-radius: 4px;
      background: var(--accent-soft);
      color: var(--accent-text);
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
          data-tip-title="Background Activity"
          data-tip="Inspect live background activity, LOD streaming, downloads, and tasks."
        >
          ${SB_ACTIVITY_ICON}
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
          data-tip-title="Tactile Sound: Off"
          data-tip="Toggle subtle WebAudio micro-click feedback."
        >
          ${renderSbSoundIcon(false)}
        </button>
        <span class="status-sep sb-sep" aria-hidden="true"></span>
        <a
          class="status-link-btn"
          href="${GITHUB_REPO_URL}"
          target="_blank"
          rel="noopener noreferrer"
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
          aria-label="Simulation Data Credits"
          data-tip-title="Simulation Data Credits"
          data-tip="View simulation data provenance and BibTeX citations."
        >
          ${SB_CREDITS_ICON}
          <span class="sb-btn-label">Data Credits</span>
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
      if (!cmd || btn.getAttribute('aria-disabled') === 'true') return;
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
    this.soundBtnEl.innerHTML = renderSbSoundIcon(enabled);
    this.soundBtnEl.setAttribute('aria-pressed', String(enabled));
    const label = enabled ? 'Disable Tactile Sound' : 'Enable Tactile Sound';
    this.soundBtnEl.setAttribute('aria-label', label);
    this.soundBtnEl.dataset.tipTitle = enabled ? 'Tactile Sound: On' : 'Tactile Sound: Off';
  }

  private sync(state: StudioState): void {
    const t = state.telemetry;
    const obj = state.activeObject;
    const ws = this.activeWorkspace;
    const wsLabel = WORKSPACE_STATUS_LABELS[ws] ?? 'Studio';

    this.el.dataset.activeTab = ws;
    this.el.dataset.workspaceLabel = wsLabel;
    this.el.dataset.experienceMode = settingsStore.get().experienceMode;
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
      const fullRenderer = (this.telemetrySample.renderer || 'WebGL2').trim() || 'WebGL2';
      const compactRenderer = formatCompactGpuRenderer(fullRenderer);
      const gpuTipBody = `${fullRenderer} — ${fpsText}`;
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
          data-tip-title="Toggle Auto-Orbit"
          data-tip-shortcut="O"
        >
          ${renderSbOrbitIcon()}
          <span class="sb-btn-label">Orbit</span>
        </button>
        <button
          type="button"
          class="sb-icon-btn${state.layers.virialShell ? ' is-active' : ''}"
          data-sb-cmd="toggle-virial"
          aria-pressed="${String(state.layers.virialShell)}"
          aria-label="Toggle Virial Ring and Grid"
          data-tip-title="Toggle Virial Ring and Grid"
          ${scaleHasHostHalo(obj.scale) ? '' : `aria-disabled="true" data-tip="${escapeHtml(noHostHaloReason(obj.scale))}"`}
        >
          ${renderSbVirialIcon()}
          <span class="sb-btn-label">Virial Ring</span>
        </button>
        <button
          type="button"
          class="sb-icon-btn"
          data-sb-cmd="save-snapshot"
          aria-label="Save 3D Snapshot PNG"
          data-tip-title="Save 3D Snapshot (PNG)"
        >
          ${renderSbCameraIcon()}
          <span class="sb-btn-label">Snapshot</span>
        </button>
      `;
      return;
    }

    if (ws === 'fits') {
      const fieldLabel = escapeHtml(this.map2DState.fieldLabel || state.activeField);
      this.leftCtxEl.innerHTML = `
        <span class="sb-workspace-ctx" data-slot="workspace-ctx">${wsLabel}</span>
        <span class="sb-sep" aria-hidden="true"></span>
        <button
          type="button"
          class="sb-readout sb-readout-btn"
          data-sb-cmd="cycle-axis"
          aria-label="Cycle 2D Projection Axis"
          data-tip-title="Cycle Projection Axis (XY / XZ / YZ)"
        >
          <span>Axis ${escapeHtml(this.map2DState.axis)}</span>
        </button>
        <span class="sb-sep" aria-hidden="true"></span>
        <span class="sb-readout" data-slot="map-field" data-tooltip="Active 2D Map Field">${fieldLabel}</span>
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
          data-tip-title="Toggle PV Slit Inspector"
        >
          ${renderControlGlassIcon('map-pv-slit', 18, 'sb-icon')}
          <span class="sb-btn-label">PV Slit</span>
        </button>
        <button
          type="button"
          class="sb-icon-btn"
          data-sb-cmd="export-fits"
          aria-label="Export 2D Map as FITS"
          data-tip-title="Export FITS"
        >
          ${renderSbFitsIcon()}
          <span class="sb-btn-label">FITS</span>
        </button>
        <button
          type="button"
          class="sb-icon-btn"
          data-sb-cmd="export-map-png"
          aria-label="Export 2D Map as PNG"
          data-tip-title="Export PNG"
        >
          ${renderSbPngIcon()}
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
        <span class="sb-workspace-ctx" data-slot="workspace-ctx">${wsLabel}</span>
        <span class="sb-sep" aria-hidden="true"></span>
        <span class="sb-readout" data-slot="spectra-ion" data-tooltip="Active Ion and Redshift">
          ${renderShellGlassIcon('status-ion-wave', 18, 'sb-icon')}
          <span>${escapeHtml(this.spectraState.activeIon)}</span>
          <span class="sb-sep" aria-hidden="true"></span>
          <span>z = ${obj.redshift.toFixed(2)}</span>
        </span>
        <span class="sb-sep" aria-hidden="true"></span>
        <span class="sb-readout" data-slot="spectra-lsf" data-tooltip="Line Spread Function and Signal-to-Noise">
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
          data-tip-title="Switch Rest / Observed Frame"
        >
          ${renderControlGlassIcon('spec-frame-rest', 18, 'sb-icon')}
          <span class="sb-btn-label">${isObs ? 'Obs Frame' : 'Rest Frame'}</span>
        </button>
        <button
          type="button"
          class="sb-icon-btn"
          data-sb-cmd="open-voigt-lab"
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
          aria-label="Export Spectrum CSV"
          data-tip-title="Export Spectrum (CSV)"
        >
          ${renderShellGlassIcon('status-csv', 18, 'sb-icon')}
          <span class="sb-btn-label">Export</span>
        </button>
      `;
      return;
    }

    // Studio workspace
    const labsCount = LABS_HUB_COUNT;
    const toolkitsCount = TOOLKIT_REGISTRY_COUNT;
    const isRec = this.macroState.isRecording;
    this.leftCtxEl.innerHTML = `
      <span class="sb-workspace-ctx" data-slot="workspace-ctx">${wsLabel}</span>
      <span class="sb-sep" aria-hidden="true"></span>
      <span class="sb-readout" data-slot="studio-labs" data-tooltip="Registered Science Labs">${labsCount} Labs</span>
      <span class="sb-sep" aria-hidden="true"></span>
      <span class="sb-readout" data-slot="studio-toolkits" data-tooltip="Dual-Engine Astrophysics Toolkits">${toolkitsCount} Toolkits</span>
      <span class="sb-sep" aria-hidden="true"></span>
      <span class="status-val sb-inline-group" data-slot="engine-label" data-tooltip="Compute Engine Status">
        ${t.connected && this.remoteHost ? renderSbSyncIcon() : renderSbGpuIcon()}
        <span>${escapeHtml(engineLabel)}</span>
      </span>
    `;
    this.centerCtxEl.innerHTML = `
      <button
        type="button"
        class="sb-icon-btn"
        data-sb-cmd="open-palette"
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
        aria-pressed="${String(isRec)}"
        aria-label="Open Macro Recorder"
        data-tip-title="Macro Recorder Studio"
      >
        ${renderSbMacroIcon()}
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
