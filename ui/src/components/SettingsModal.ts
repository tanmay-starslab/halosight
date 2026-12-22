import '../styles/settings-modal.css';
import '../styles/settings-accent-theme.css';
import '../styles/accent-themes-optional.css';
import { triggerBlobDownload } from '../lib/exportUtils';
import { canInstallBackend, installBackendPackage, installFailureLine } from '../lib/backendInstall';
import { ManagedEnvsSection } from './ManagedEnvsSection';
import { renderShellGlassIcon } from '../icons/shellGlassIcons';
import { API_BASE, getClientCacheBytes, syncServerCacheQuota } from '../api/client';
import {
  cancelDesktopOpenRouterOAuthListener,
  fetchBackendsStatusJson,
  isTauriRuntime,
} from '../api/coreClient';
import {
  buildOpenRouterAuthUrl,
  createPkcePair,
  detectLocalAiProviders,
  generateOAuthState,
  runDesktopOpenRouterOAuth,
  storeOAuthState,
  storePkceVerifier,
  type DetectedAiProviders,
} from '../lib/aiAuth';
import {
  buildAiAuthDiscoverySummary,
  renderDetectedAuthSummaryHtml,
  resolveDetectedProviderPatch,
  type AiAuthDiscoverySummary,
} from '../lib/aiAuthDiscovery';
import {
  ACCENT_THEME_OPTIONS,
  AI_PROVIDER_DEFAULTS,
  AI_PROVIDER_ORDER,
  AI_TOOL_CATALOG,
  BRAND_LOGO_OPTIONS,
  ICON_STYLE_OPTIONS,
  WORKSPACE_LAYOUT_PRESETS,
  clearAiProviderApiKey,
  getAiKeyStorageMode,
  getDefaultSettings,
  getAiModelCapabilities,
  getAiProviderApiKey,
  getEffectiveAiKeyStorageMode,
  isAiSessionStorageOptIn,
  sanitizeBaseUrl,
  setAiKeyStorageMode,
  setAiProviderApiKey,
  settingsStore,
  type AccentThemeId,
  type AiFallbackProviderId,
  type AiKeyStorageMode,
  type AiProviderId,
  type AiProviderProfile,
  type AiReasoningEffort,
  type AiToolId,
  type AiToolPolicy,
  type BackendExecutionMode,
  type BrandLogoId,
  type IconStyleId,
  type CacheQuotaMb,
  type CameraProjectionMode,
  type ContinuumOrder,
  type CosmologyPreset,
  type ExperienceMode,
  type FontScalePct,
  type FpsCapOption,
  type InstrumentPreset,
  type IonizationTableId,
  type LsfMode,
  type MathTypographyMode,
  type GpuTierChoice,
  type StudioSettings,
  type SvoBrickBudgetMb,
  type ThemePreference,
  type TooltipDelayMs,
  type UiDensityMode,
  type VelocityFrame,
  type WorkspaceLayoutPreset,
} from '../state/settingsStore';
import { store } from '../state/store';
import {
  getTngSessionApiKey,
  isTngRememberSessionEnabled,
  setTngRememberSessionEnabled,
  setTngSessionApiKey,
} from '../state/tngKey';
import type { ScaleId } from '../types';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { SHORTCUT_GROUPS, shortcutScope } from './ShortcutsModal';
import { formatShortcutLabel, isPtyShellTarget } from '../lib/shortcutKeys';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { getCachedBackendsStatus, setCachedBackendsStatus } from '../lib/backendProvenance';
import { escapeHtml } from '../utils/mathFormat';
import { RESET_DISPLAY_EVENT } from '../state/displayPrefs';
import {
  FPS_CAP_OPTIONS,
  IONIZATION_TABLE_OPTIONS,
  activeLayoutPresetId,
  backendUpstreamState,
  controlState,
  effectiveBackendMode,
  effectiveFpsCap,
  effectiveRendererPreference,
  settingsControlRules,
} from '../lib/controlRules';
import {
  bindBackdropClickGuard,
  consumeEscapeEvent,
  hasOpenModalOverlay,
} from '../lib/modalOverlayGuard';
import { bindRovingTablist } from '../lib/rovingTablist';
import {
  OFFLINE_PACK_CLI_COMMAND,
  clearBrowserDatasetMetadataCache,
  formatByteCount,
  getPreferLocalOfflinePacks,
  probeOfflinePacksStatus,
  renderOfflinePackTiersHtml,
  setPreferLocalOfflinePacks,
  type OfflinePacksStatusSummary,
} from '../lib/offlineDataPacks';
export type SettingsCategoryId =
  | 'general'
  | 'appearance'
  | 'rendering'
  | 'spectra'
  | 'data_hpc'
  | 'terminal'
  | 'scientific_backends'
  | 'ai_providers'
  | 'shortcuts';

/** Backward-compatible tab union supporting legacy callers. */
export type SettingsTabId = SettingsCategoryId | 'tooltips' | 'audio' | 'diagnostics';

export interface SettingsModalOptions {
  onOpenTngApiTab?: () => void;
  onOpenShortcuts?: () => void;
  onNotify?: (message: string, sub?: string) => void;
}

interface ChatStatusPayload {
  enabled?: boolean;
  mode?: string;
  model?: string;
  client_daily_used?: number;
  client_daily_limit?: number;
  global_daily_used?: number;
  global_daily_limit?: number;
  burst_remaining?: number;
  burst_limit?: number;
  per_hour_limit?: number;
}

interface TngSimulationsPayload {
  simulations?: unknown[];
  has_server_key?: boolean;
  cached_cutouts?: unknown[];
}

interface TelemetryPayload {
  rss_mb?: number;
  cache_files?: number;
  cache_mb?: number;
  uptime_sec?: number;
  core_version?: string;
  engine_mode?: string;
  cpu_cores?: number;
  object_cache_hits?: number;
  object_cache_misses?: number;
  disk_cache_hits?: number;
  disk_cache_misses?: number;
  local_viz_hits?: number;
  local_viz_misses?: number;
}

const CATEGORY_ORDER: readonly SettingsCategoryId[] = [
  'general',
  'appearance',
  'rendering',
  'spectra',
  'data_hpc',
  'terminal',
  'scientific_backends',
  'ai_providers',
  'shortcuts',
];

/** Rows that edit the active AI provider's profile: their default depends on that provider. */
const AI_PROFILE_KEYS: Readonly<Record<string, keyof AiProviderProfile>> = {
  aiModelId: 'modelId',
  aiBaseUrl: 'baseUrl',
  aiReasoningEffort: 'reasoningEffort',
  aiTemperature: 'temperature',
  aiMaxOutputTokens: 'maxOutputTokens',
};

/** Store keys a row edits: from its bound controls, or data-setting-keys where controls have their own handlers. */
function rowSettingKeys(row: HTMLElement): string[] {
  const keys = new Set((row.dataset.settingKeys ?? '').split(' ').filter(Boolean));
  row
    .querySelectorAll<HTMLElement>(
      '[data-setting], [data-setting-seg], [data-setting-range], [data-setting-select], [data-setting-input], [data-setting-number]',
    )
    .forEach(({ dataset: d }) => {
      keys.add((d.setting ?? d.settingSeg ?? d.settingRange ?? d.settingSelect ?? d.settingInput ?? d.settingNumber)!);
    });
  return [...keys];
}

interface UpdatesModule {
  UpdateSettingsSection: new (host: HTMLElement, closeSettings?: () => void) => { render(): void; destroy(): void };
}

/** shortcut: a glob, because the Updates block lands in its own PR; use a plain import once it is on main. */
function findUpdatesModule(): UpdatesModule | undefined {
  try {
    return import.meta.glob<UpdatesModule>('./UpdateSettingsSection.ts', { eager: true })['./UpdateSettingsSection.ts'];
  } catch {
    return undefined; // not built by Vite (unit tests)
  }
}

/** Older versions stored a renderer choice here: auto and webgpu allow the overlay, webgl2 and cpu do not. */
function webGpuOverlayAllowed(s: StudioSettings, powerSave = false): boolean {
  return effectiveRendererPreference(s.rendererPreference, powerSave) !== 'webgl2';
}

/** Compares what is stored, not what Power-Save or a missing WebGPU leaves in effect. */
function isSettingModified(key: string, cur: StudioSettings, def: StudioSettings): boolean {
  const field = AI_PROFILE_KEYS[key];
  // An on/off switch over the four values older versions stored.
  if (key === 'rendererPreference') return !webGpuOverlayAllowed(cur);
  if (field) return cur.aiProfiles[cur.aiProvider]?.[field] !== def.aiProfiles[cur.aiProvider]?.[field];
  return JSON.stringify(cur[key as keyof StudioSettings]) !== JSON.stringify(def[key as keyof StudioSettings]);
}

export interface BackendPackageStatusItem {
  id: string;
  toolkit_id: string;
  name: string;
  category: string;
  kind: 'python' | 'binary' | string;
  import_name: string;
  pip_package: string;
  binary_name?: string | null;
  binary_path?: string | null;
  installed: boolean;
  version: string | null;
  mode: BackendExecutionMode;
  effective_mode?: string;
  /** False when the package is detected but HaloSight does not execute it (built-in engine runs). */
  upstream_exec?: boolean;
  install_cmd: string;
  upgrade_cmd?: string;
  mamba_cmd?: string;
  env_group?: string | null;
}

export interface BackendsStatusPayload {
  ok: boolean;
  python_version: string;
  python_executable: string;
  env_type: 'conda' | 'mamba' | 'venv' | 'system' | string;
  env_name?: string | null;
  probe_duration_ms?: number;
  probe_cached?: boolean;
  probe_error?: string | null;
  probe_warning?: string | null;
  total_packages: number;
  installed_packages: number;
  toolkit_count?: number;
  modes?: Record<string, BackendExecutionMode>;
  packages: BackendPackageStatusItem[];
}

type BackendFilterStatus = 'all' | 'installed' | 'preview';
export type BackendCmdFlavor = 'pip' | 'mamba' | 'upgrade';

function resolveBackendPackageCommand(
  pkg: BackendPackageStatusItem,
  flavor: BackendCmdFlavor,
): string {
  const installCmd = typeof pkg.install_cmd === 'string' ? pkg.install_cmd.trim() : '';
  const pipPkg = typeof pkg.pip_package === 'string' ? pkg.pip_package.trim() : '';
  if (flavor === 'upgrade') {
    const upgradeCmd = typeof pkg.upgrade_cmd === 'string' ? pkg.upgrade_cmd.trim() : '';
    return (upgradeCmd || (pipPkg ? `pip install --upgrade ${pipPkg}` : '')).trim();
  }
  if (flavor === 'mamba') {
    const mambaCmd = typeof pkg.mamba_cmd === 'string' ? pkg.mamba_cmd.trim() : '';
    return (mambaCmd || installCmd).trim();
  }
  return installCmd;
}

/**
 * Builds a bulk install/upgrade command for missing non-binary backends while
 * preserving catalog-specific companion packages (e.g., `h5py illustris_python`)
 * and installer-specific fallbacks (e.g., `pip install ...` entries inside `mamba_cmd`).
 */
export function buildBulkMissingBackendsCommand(
  packages: readonly BackendPackageStatusItem[],
  flavor: BackendCmdFlavor,
): string | null {
  if (!Array.isArray(packages)) return null;
  const missingPy = packages.filter((p) => Boolean(p) && !p.installed && p.kind !== 'binary');
  if (missingPy.length === 0) return null;

  const mambaForgePkgs: string[] = [];
  const pipUpgradePkgs: string[] = [];
  const pipInstallPkgs: string[] = [];
  const extraCmds: string[] = [];

  const pushUnique = (target: string[], items: readonly string[]) => {
    for (const item of items) {
      if (item && !target.includes(item)) target.push(item);
    }
  };

  for (const pkg of missingPy) {
    const raw = resolveBackendPackageCommand(pkg, flavor);
    if (!raw) continue;
    const mambaMatch = /^mamba\s+install\s+-c\s+conda-forge\s+(.+)$/.exec(raw);
    if (mambaMatch) {
      pushUnique(mambaForgePkgs, mambaMatch[1].trim().split(/\s+/));
      continue;
    }
    const pipUpgradeMatch = /^pip\s+install\s+--upgrade\s+(.+)$/.exec(raw);
    if (pipUpgradeMatch) {
      pushUnique(pipUpgradePkgs, pipUpgradeMatch[1].trim().split(/\s+/));
      continue;
    }
    const pipMatch = /^pip\s+install\s+(.+)$/.exec(raw);
    if (pipMatch) {
      pushUnique(pipInstallPkgs, pipMatch[1].trim().split(/\s+/));
      continue;
    }
    // Source-build hints ("No pip package: ...") are not shell commands; keep them out of the chain.
    if (/^(pip|mamba|conda)\s/.test(raw)) pushUnique(extraCmds, [raw]);
  }

  const parts: string[] = [];
  if (mambaForgePkgs.length > 0) {
    parts.push(`mamba install -c conda-forge ${mambaForgePkgs.join(' ')}`);
  }
  if (pipUpgradePkgs.length > 0) {
    parts.push(`pip install --upgrade ${pipUpgradePkgs.join(' ')}`);
  }
  if (pipInstallPkgs.length > 0) {
    parts.push(`pip install ${pipInstallPkgs.join(' ')}`);
  }
  for (const cmd of extraCmds) {
    parts.push(cmd);
  }
  return parts.length > 0 ? parts.join(' && ') : null;
}

function normalizeTabId(tab: SettingsTabId): SettingsCategoryId {
  if (tab === 'tooltips' || tab === 'audio') return 'general';
  if (tab === 'diagnostics') return 'data_hpc';
  return CATEGORY_ORDER.includes(tab) ? tab : 'general';
}

function parseFiniteInputNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function clampToInputBounds(input: HTMLInputElement, value: number): number {
  const min = parseFiniteInputNumber(input.min);
  const max = parseFiniteInputNumber(input.max);
  let out = value;
  if (min !== null) out = Math.max(min, out);
  if (max !== null) out = Math.min(max, out);
  return out;
}

function formatChatModeLabel(mode: string | undefined, enabled: boolean | undefined): string {
  if (!enabled || mode === 'disabled') return 'Local Physics';
  if (mode === 'direct') return 'Direct Anthropic';
  if (mode === 'upstream_proxy') return 'Claude AI Proxy';
  return mode ? mode : 'Local Physics';
}

function formatDuration(sec: number | undefined): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return '0s';
  const s = Math.floor(sec);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function finiteNonNegative(value: unknown, fallback = 0): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

interface AiProxyTestPayload {
  ok?: boolean;
  status?: string;
  provider?: string;
  model?: string;
  latency_ms?: number;
  http_status?: number;
  message?: string;
  error?: string;
}

function resolveAiToolsEndpointUrl(): string {
  try {
    if (API_BASE && /^https?:\/\//i.test(API_BASE)) {
      return `${API_BASE.replace(/\/+$/, '')}/api/ai/tools`;
    }
    if (typeof window !== 'undefined' && window.location?.origin) {
      return `${window.location.origin}${API_BASE}/api/ai/tools`;
    }
  } catch {
    // fallback below
  }
  return '/api/ai/tools';
}

function buildMcpBridgeSnippet(toolsUrl: string, settings: StudioSettings): string {
  const allowedTools = AI_TOOL_CATALOG.filter((t) => settings.aiToolAllowlist[t.id]).map(
    (t) => t.id,
  );
  return JSON.stringify(
    {
      mcpServers: {
        'cosmic-gas-studio': {
          transport: 'http-tools',
          manifestUrl: toolsUrl,
          toolPolicy: settings.aiToolPolicy,
          allowedTools,
        },
      },
    },
    null,
    2,
  );
}

function renderProviderProfileCards(): string {
  return AI_PROVIDER_ORDER.map((id) => {
    const def = AI_PROVIDER_DEFAULTS[id];
    return `
      <button
        type="button"
        class="settings-provider-card${id === 'anthropic' ? ' active' : ''}"
        data-ai-provider-card="${id}"
        aria-pressed="${id === 'anthropic' ? 'true' : 'false'}"
      >
        <div class="settings-provider-card-top">
          <span class="settings-provider-name">${escapeHtml(def.shortLabel)}</span>
          <span class="settings-provider-dot" data-ai-provider-dot="${id}" aria-hidden="true"></span>
        </div>
        <div class="settings-provider-model mono" data-ai-provider-model="${id}">${escapeHtml(def.modelId)}</div>
        <div class="settings-provider-meta" data-ai-provider-status="${id}">${def.requiresKey ? 'No key' : 'Local'}</div>
      </button>
    `;
  }).join('');
}

function renderToolAllowlistChips(): string {
  return AI_TOOL_CATALOG.map(
    (tool) => `
      <label class="settings-tool-chip" data-ai-tool-chip="${tool.id}">
        <input
          type="checkbox"
          data-ai-tool-toggle="${tool.id}"
          ${tool.defaultEnabled ? 'checked' : ''}
        />
        <span class="settings-tool-name mono">${escapeHtml(tool.label)}</span>
        <span class="settings-tool-scope is-${tool.scope}">${escapeHtml(tool.scope)}</span>
      </label>
    `,
  ).join('');
}

function renderShortcutTableRows(): string {
  return SHORTCUT_GROUPS.map((group) => {
    const rows = group.items
      .map((item) => {
        const keysHtml = item.keys
          .map((k) => `<kbd class="kbd settings-shortcut-key">${escapeHtml(formatShortcutLabel(k))}</kbd>`)
          .join('<span class="settings-shortcut-or" aria-hidden="true">/</span>');
        const keywords = `${group.title} ${item.description} ${item.keys.map((k) => formatShortcutLabel(k)).join(' ')}`.toLowerCase();
        return `
          <tr class="settings-shortcut-row" data-shortcut-item data-search-text="${escapeHtml(keywords)}">
            <td class="settings-shortcut-cat">${escapeHtml(group.title)}</td>
            <td class="settings-shortcut-desc">${escapeHtml(item.description)}${
              shortcutScope(group, item)
                ? ` <span class="shortcuts-scope">${escapeHtml(shortcutScope(group, item))}</span>`
                : ''
            }</td>
            <td class="settings-shortcut-keys">${keysHtml}</td>
          </tr>
        `;
      })
      .join('');
    return rows;
  }).join('');
}

export class SettingsModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => bindRovingTablist(tl));
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  private _focusTrap: ModalFocusTrap | null = null;
  private backdropClickCleanup: (() => void) | null = null;
  private docEscapeCleanup: (() => void) | null = null;
  private readonly listenerCleanups: Array<() => void> = [];
  private destroyed = false;
  readonly el: HTMLDivElement;
  private openState = false;
  private activeTab: SettingsCategoryId = 'general';
  private searchQuery = '';
  private readonly opts: SettingsModalOptions;
  private diagAbort: AbortController | null = null;
  private backendsAbort: AbortController | null = null;
  private syncModesAbort: AbortController | null = null;
  private backendsPayload: BackendsStatusPayload | null = null;
  private backendsSearch = '';
  private backendsFilterStatus: BackendFilterStatus = 'all';
  private backendsCmdFlavor: BackendCmdFlavor = 'pip';
  private backendsLoading = false;
  private backendsError: string | null = null;
  /** The running or last finished in-app install, shown under its row. */
  private backendInstall: { id: string; line: string; running: boolean } | null = null;
  private updates: InstanceType<UpdatesModule['UpdateSettingsSection']> | null = null;
  private managedEnvs: ManagedEnvsSection | null = null;
  private aiTestAbort: AbortController | null = null;
  private aiKeyVisible = false;
  private detectAbort: AbortController | null = null;
  private desktopOAuthListenerId: string | null = null;
  private lastDetected: DetectedAiProviders | null = null;
  private lastDiscoverySummary: AiAuthDiscoverySummary | null = null;
  private detectError: string | null = null;
  private readonly backendModeAborts = new Map<string, AbortController>();
  private readonly pendingBackendModeKeys = new Set<string>();
  private readonly copyBtnTimers = new Map<HTMLButtonElement, number>();
  private readonly resetConfirmTimers = new Map<HTMLButtonElement, number>();
  private unsubSettings: (() => void) | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(opts: SettingsModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop settings-modal-backdrop';
    this.el.setAttribute('data-settings-modal', '');
    this.el.setAttribute('aria-hidden', 'true');
    this._focusTrap = this.createFocusTrap();
    this.render();
    this.bindEvents();
    this.addRowResets();
    this.mountUpdates();
    this.renderSubnav();
    this.syncUI(settingsStore.get());

    this.unsubSettings = settingsStore.subscribe((settings) => {
      this.syncUI(settings);
    });
    this.unsubStore = store.subscribe((st, changed) => {
      if (changed.has('swapPanes')) {
        this.syncWorkspaceSwitches(st.swapPanes);
      }
    });
    this.syncWorkspaceSwitches(store.get().swapPanes);
  }

  isOpen(): boolean {
    return this.openState;
  }

  private listen<K extends keyof HTMLElementEventMap>(
    target: EventTarget | null | undefined,
    type: K,
    handler: (ev: HTMLElementEventMap[K]) => void,
    capture?: boolean,
  ): void;
  private listen(
    target: EventTarget | null | undefined,
    type: string,
    handler: (ev: Event) => void,
    capture?: boolean,
  ): void;
  private listen(
    target: EventTarget | null | undefined,
    type: string,
    handler: (ev: never) => void,
    capture = false,
  ): void {
    if (!target || typeof target.addEventListener !== 'function') return;
    const wrapped = handler as EventListener;
    target.addEventListener(type, wrapped, capture);
    this.listenerCleanups.push(() => {
      target.removeEventListener?.(type, wrapped, capture);
    });
  }

  private handleEscape(): void {
    if (!this.openState || this.destroyed) return;
    if (this.searchQuery.trim().length > 0) {
      this.setSearchQuery('');
      return;
    }
    if (this.searchQuery.length > 0) {
      this.setSearchQuery('');
    }
    this.close();
  }

  private createFocusTrap(): ModalFocusTrap {
    return new ModalFocusTrap(this.el);
  }

  private clearBackdropClickGuard(): void {
    this.backdropClickCleanup?.();
    this.backdropClickCleanup = null;
  }

  private clearDocEscapeListener(): void {
    this.docEscapeCleanup?.();
    this.docEscapeCleanup = null;
  }

  private handleScopedEscapeEvent(e: KeyboardEvent): void {
    if (
      e.key === 'Escape' &&
      this.openState &&
      !this.destroyed &&
      !e.defaultPrevented &&
      !e.isComposing &&
      e.keyCode !== 229 &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !isPtyShellTarget(e.target) &&
      !hasOpenModalOverlay(this.el)
    ) {
      consumeEscapeEvent(e);
      this.handleEscape();
    }
  }

  private blurFocusedDescendant(): void {
    if (
      typeof document !== 'undefined' &&
      typeof HTMLElement !== 'undefined' &&
      document.activeElement instanceof HTMLElement &&
      this.el.contains(document.activeElement)
    ) {
      try {
        document.activeElement.blur();
      } catch {
        // Ignore in headless/mock DOM
      }
    }
  }

  private clearTimeoutSafe(timer: number): void {
    if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
      window.clearTimeout(timer);
    } else {
      clearTimeout(timer);
    }
  }

  private setTimeoutSafe(fn: () => void, ms: number): number {
    if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      return window.setTimeout(fn, ms);
    }
    return setTimeout(fn, ms) as unknown as number;
  }

  open(tab?: SettingsTabId): void {
    if (this.destroyed) return;
    const wasOpen = this.openState;
    if (tab) this.setTab(tab);
    if (!this.openState) {
      this.openState = true;
      this.el.classList.add('open');
      this.el.setAttribute('aria-hidden', 'false');
      this.clearBackdropClickGuard();
      this.backdropClickCleanup = bindBackdropClickGuard(this.el, () => {
        if (this.openState && !this.destroyed) {
          this.close();
        }
      });
      this.clearDocEscapeListener();
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        const onDocKeyDown = (e: KeyboardEvent) => this.handleScopedEscapeEvent(e);
        document.addEventListener('keydown', onDocKeyDown, true);
        this.docEscapeCleanup = () => {
          document.removeEventListener('keydown', onDocKeyDown, true);
        };
      }
      (this._focusTrap ??= this.createFocusTrap()).activate();
      uisfx.play('popover-open');
      this.focusSearch();
    } else {
      (this._focusTrap ??= this.createFocusTrap()).activate();
    }
    this.syncUI(settingsStore.get());
    this.updates?.render();
    if (!wasOpen || !tab) {
      if (this.activeTab === 'data_hpc' || this.activeTab === 'ai_providers') {
        void this.refreshDiagnostics();
      }
      if (this.activeTab === 'ai_providers') {
        void this.runLocalProviderDetection();
      }
      if (this.activeTab === 'scientific_backends') {
        void this.refreshBackendsStatus(false);
        void this.managedEnvs?.refresh();
      }
    }
    this._bindRovingTablists();
  }

  close(opts: { silent?: boolean } = {}): void {
    this._unbindRovingTablists();
    this.clearBackdropClickGuard();
    this.clearDocEscapeListener();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.blurFocusedDescendant();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.diagAbort?.abort();
    this.diagAbort = null;
    this.abortBackendsProbe();
    this.abortAiTestProbe();
    this.resetAiKeyInputState();
    this.resetTngKeyInputState();
    this.abortDetectProbe();
    this.abortDesktopOAuth();
    this.clearAllCopyButtonTimers();
    this.disarmResetButtons();
    if (!opts.silent) {
      uisfx.play('popover-close');
    }
  }

  toggle(tab?: SettingsTabId): void {
    if (this.destroyed) return;
    if (this.openState) {
      this.close();
    } else {
      this.open(tab);
    }
  }

  setTab(tab: SettingsTabId): void {
    if (this.destroyed) return;
    const normalized = normalizeTabId(tab);
    this.activeTab = normalized;
    if (this.searchQuery) {
      this.setSearchQuery('');
    }
    this.applyVisibility();
    this.renderSubnav();
    const content = this.el.querySelector<HTMLElement>('.settings-content');
    if (content) content.scrollTop = 0;
    if ((normalized === 'data_hpc' || normalized === 'ai_providers') && this.openState) {
      void this.refreshDiagnostics();
    }
    if (normalized === 'ai_providers' && this.openState) {
      void this.runLocalProviderDetection();
    }
    if (normalized === 'scientific_backends' && this.openState) {
      void this.refreshBackendsStatus(false);
      void this.managedEnvs?.refresh();
    }
  }

  private setSearchQuery(next: string): void {
    this.searchQuery = next;
    const input = this.el.querySelector<HTMLInputElement>('[data-slot="settings-search"]');
    if (input && input.value !== next) {
      input.value = next;
    }
    const clearBtn = this.el.querySelector<HTMLButtonElement>('[data-action="clear-search"]');
    if (clearBtn) {
      clearBtn.hidden = next.trim().length === 0;
    }
    this.applyVisibility();
  }

  /** Section links under the active category. The tablist may only own tabs, so they sit beside it and are placed by flex order. */
  private renderSubnav(): void {
    const nav = this.el.querySelector<HTMLElement>('[data-slot="settings-subnav"]');
    const pane = this.el.querySelector<HTMLElement>(`[data-settings-pane="${this.activeTab}"]`);
    if (!nav || !pane) return;
    this.el.querySelectorAll<HTMLElement>('[data-settings-nav]').forEach((btn) => {
      btn.style?.setProperty?.('order', String(CATEGORY_ORDER.indexOf(btn.dataset.settingsNav as SettingsCategoryId) * 2));
    });
    nav.style?.setProperty?.('order', String(CATEGORY_ORDER.indexOf(this.activeTab) * 2 + 1));
    const links = Array.from(pane.querySelectorAll<HTMLElement>('.settings-group-heading, [data-settings-section]')).map((section) => {
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'settings-subnav-btn';
      link.textContent = section.dataset.settingsSection ?? section.textContent ?? '';
      link.addEventListener('click', () => section.scrollIntoView({ block: 'start' }));
      return link;
    });
    nav.replaceChildren?.(...links);
    nav.hidden = links.length === 0 || this.searchQuery.trim().length > 0;
  }

  /** Without the module the slot stays empty and hidden, so neither the section list nor search shows it. */
  private mountUpdates(mod = findUpdatesModule()): void {
    const slot = this.el.querySelector<HTMLElement>('[data-slot="settings-updates"]');
    if (!mod || !slot) return;
    slot.innerHTML = '<div class="settings-group"><div class="settings-group-heading">Updates</div><div></div></div>';
    slot.hidden = false;
    this.updates = new mod.UpdateSettingsSection(slot.querySelector<HTMLElement>('.settings-group > :last-child')!, () => this.close());
  }

  private focusSearch(): void {
    const input = this.el.querySelector<HTMLInputElement>('[data-slot="settings-search"]');
    try {
      input?.focus?.({ preventScroll: true });
      input?.select?.();
    } catch {
      // Ignore in headless/mock DOM
    }
  }

  /** One reset button per row that edits stored settings; CSS shows it only while the row is modified. */
  private addRowResets(): void {
    this.el.querySelectorAll<HTMLElement>('[data-search-row]').forEach((row) => {
      const keys = rowSettingKeys(row);
      const title = row.querySelector<HTMLElement>('.settings-row-title, .settings-ai-label');
      // Base URL already has its own "Reset default" button.
      if (keys.length === 0 || !title || row.querySelector('[data-action="reset-ai-url"]')) return;
      const name = (title.querySelector('span') ?? title).textContent?.trim() ?? '';
      const also = keys.includes('workspaceLayoutPreset') ? ', with density and split' : '';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'settings-row-reset';
      btn.setAttribute('aria-label', `Reset ${name} to default${also}`);
      btn.dataset.tooltip = `Reset to default${also}`;
      btn.innerHTML = iconSvg('refresh', 12);
      this.listen(btn, 'click', () => {
        uisfx.play('select');
        this.resetSettings(keys);
        // The button hides with the marker: keep keyboard focus nearby.
        const next = row.hidden
          ? null
          : row.querySelector<HTMLElement>(':is(button, input, select):not(.settings-row-reset, [tabindex="-1"], [aria-disabled="true"])');
        if (next) next.focus();
        else this.focusSearch();
      });
      if (title.classList.contains('settings-ai-label')) row.appendChild(btn);
      else title.appendChild(btn);
    });
  }

  private resetSettings(keys: readonly string[]): void {
    const defaults = getDefaultSettings();
    for (const key of keys) {
      const field = AI_PROFILE_KEYS[key];
      if (field) {
        const provider = settingsStore.get().aiProvider;
        settingsStore.updateAiProviderProfile(provider, { [field]: defaults.aiProfiles[provider][field] });
      } else if (key === 'aiProvider') {
        this.selectAiProvider(defaults.aiProvider);
      } else if (key === 'cacheQuotaMb') {
        this.setCacheQuota(defaults.cacheQuotaMb);
      } else {
        settingsStore.update({ [key]: defaults[key as keyof StudioSettings] });
      }
    }
  }

  private setCacheQuota(cacheQuotaMb: CacheQuotaMb): void {
    settingsStore.update({ cacheQuotaMb });
    void syncServerCacheQuota(cacheQuotaMb).then(() => {
      if (!this.destroyed && this.openState) void this.refreshDiagnostics();
    });
  }

  private selectAiProvider(aiProvider: AiProviderId): void {
    this.abortAiTestProbe();
    this.resetAiKeyInputState();
    this.setAiTestFeedback('', 'idle');
    this.setAiUrlHint('');
    settingsStore.update({ aiProvider });
  }

  /** Flag each row whose stored value differs from its default; @modified filters on that flag. */
  private syncModified(settings: StudioSettings): void {
    const defaults = getDefaultSettings();
    let count = 0;
    this.el.querySelectorAll<HTMLElement>('[data-search-row]').forEach((row) => {
      const modified = rowSettingKeys(row).some((key) => isSettingModified(key, settings, defaults));
      row.classList.toggle('is-modified', modified);
      if (modified) count += 1;
    });
    const label = this.el.querySelector<HTMLElement>('[data-slot="settings-modified-count"]');
    if (label) label.textContent = `Modified (${count})`;
    if (this.searchQuery.toLowerCase().includes('@modified')) this.applyVisibility();
  }

  private applyVisibility(): void {
    const terms = this.searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const isSearching = terms.length > 0;
    const onlyModified = terms.includes('@modified');
    const words = terms.filter((t) => t !== '@modified');
    const matches = (hay: string, modified = false) => (modified || !onlyModified) && words.every((w) => hay.includes(w));
    this.el.querySelector('[data-action="show-modified"]')?.setAttribute('aria-pressed', String(onlyModified));
    const subnav = this.el.querySelector<HTMLElement>('[data-slot="settings-subnav"]');
    if (subnav) subnav.hidden = isSearching || !subnav.firstElementChild;

    this.el.querySelectorAll<HTMLButtonElement>('[data-settings-nav]').forEach((btn) => {
      const isCurrentTab = btn.dataset.settingsNav === this.activeTab;
      const isActive = !isSearching && isCurrentTab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
      btn.setAttribute('tabindex', isCurrentTab ? '0' : '-1');
    });

    const banner = this.el.querySelector<HTMLElement>('[data-slot="settings-search-banner"]');
    const bannerCount = this.el.querySelector<HTMLElement>('[data-slot="settings-search-count"]');
    const emptyState = this.el.querySelector<HTMLElement>('[data-slot="settings-search-empty"]');

    let totalMatches = 0;

    this.el.querySelectorAll<HTMLElement>('[data-settings-pane]').forEach((pane) => {
      const paneId = pane.dataset.settingsPane as SettingsCategoryId;
      const rows = Array.from(pane.querySelectorAll<HTMLElement>('[data-search-row]')).filter(
        // The Updates block hides this row itself while no version is skipped.
        (r) => r.querySelector('[data-slot="update-skipped-version"]')?.textContent !== '',
      );
      const shortcutRows = Array.from(pane.querySelectorAll<HTMLElement>('[data-shortcut-item]'));
      const groups = Array.from(pane.querySelectorAll<HTMLElement>('.settings-group, .settings-diag-card'));

      if (!isSearching) {
        pane.hidden = paneId !== this.activeTab;
        rows.forEach((r) => {
          r.hidden = false;
        });
        shortcutRows.forEach((r) => {
          r.hidden = false;
        });
        groups.forEach((g) => {
          g.hidden = false;
        });
        return;
      }

      let paneMatches = 0;
      for (const row of rows) {
        const hay = `${rowSettingKeys(row).join(' ')} ${row.dataset.searchKeywords ?? ''} ${row.textContent ?? ''}`.toLowerCase();
        const match = matches(hay, row.classList.contains('is-modified'));
        row.hidden = !match;
        if (match) paneMatches += 1;
      }

      for (const srow of shortcutRows) {
        const hay = (srow.dataset.searchText ?? srow.textContent ?? '').toLowerCase();
        const match = matches(hay);
        srow.hidden = !match;
        if (match) paneMatches += 1;
      }

      for (const grp of groups) {
        if (grp.hasAttribute('data-search-row') && !grp.hidden) {
          continue;
        }
        const childRows = Array.from(grp.querySelectorAll<HTMLElement>('[data-search-row], [data-shortcut-item]'));
        if (childRows.length > 0) {
          grp.hidden = !childRows.some((c) => !c.hidden);
        } else {
          const hay = (grp.textContent ?? '').toLowerCase();
          const match = matches(hay);
          grp.hidden = !match;
          if (match) paneMatches += 1;
        }
      }

      pane.hidden = paneMatches === 0;
      totalMatches += paneMatches;
    });

    if (banner) banner.hidden = !isSearching;
    if (bannerCount) {
      bannerCount.textContent =
        totalMatches === 1 ? '1 matching setting' : `${totalMatches} matching settings`;
    }
    if (emptyState) {
      emptyState.hidden = !isSearching || totalMatches > 0;
    }
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="settings-card" role="dialog" aria-modal="true" aria-labelledby="cgs-settings-title" tabindex="-1">
        <header class="settings-header">
          <div class="settings-header-left">
            <span class="settings-header-icon" aria-hidden="true">${renderShellGlassIcon('settings-gear', 22)}</span>
            <h2 id="cgs-settings-title" class="settings-title">Settings</h2>
            <kbd class="kbd settings-shortcut-badge">${escapeHtml(formatShortcutLabel('Mod+,'))}</kbd>
          </div>
          <div class="settings-header-actions">
            <button
              type="button"
              class="icon-btn-flat settings-close-btn"
              data-action="close-settings"
              data-tip-title="Close Settings"
              data-tip-shortcut="Esc"
              aria-label="Close Settings"
            >${iconSvg('close', 14)}</button>
          </div>
        </header>

        <div class="settings-body">
          <aside class="settings-sidebar" aria-label="Settings navigation">
            <div class="settings-search-box">
              <span class="settings-search-icon" aria-hidden="true">${renderShellGlassIcon('search-palette', 15)}</span>
              <input
                type="search"
                class="settings-search-input"
                data-slot="settings-search"
                placeholder="Search, or type @modified"
                aria-label="Search settings"
                autocomplete="off"
                spellcheck="false"
              />
              <button
                type="button"
                class="settings-search-clear"
                data-action="clear-search"
                aria-label="Clear search"
                hidden
              >${iconSvg('close', 11)}</button>
            </div>

            <nav class="settings-nav-list" aria-label="Settings categories">
              <button type="button" class="settings-nav-btn settings-nav-modified" data-action="show-modified" aria-pressed="false">
                <span class="settings-nav-icon" aria-hidden="true">${iconSvg('sliders', 16)}</span>
                <span class="settings-nav-label" data-slot="settings-modified-count">Modified (0)</span>
              </button>
              <div class="settings-nav-tabs" role="tablist" aria-orientation="vertical" aria-label="Settings categories">
                <button type="button" id="cgs-settings-tab-general" class="settings-nav-btn active" role="tab" aria-selected="true" aria-controls="cgs-settings-panel-general" tabindex="0" data-settings-nav="general">
                  <span class="settings-nav-icon" aria-hidden="true">${renderShellGlassIcon('settings-gear', 16)}</span>
                  <span class="settings-nav-label">General</span>
                </button>
                <button type="button" id="cgs-settings-tab-appearance" class="settings-nav-btn" role="tab" aria-selected="false" aria-controls="cgs-settings-panel-appearance" tabindex="-1" data-settings-nav="appearance">
                  <span class="settings-nav-icon" aria-hidden="true">${renderShellGlassIcon('theme-light', 16)}</span>
                  <span class="settings-nav-label">Appearance</span>
                </button>
                <button type="button" id="cgs-settings-tab-rendering" class="settings-nav-btn" role="tab" aria-selected="false" aria-controls="cgs-settings-panel-rendering" tabindex="-1" data-settings-nav="rendering">
                  <span class="settings-nav-icon" aria-hidden="true">${renderShellGlassIcon('rail-render3d', 16)}</span>
                  <span class="settings-nav-label">3D and GPU</span>
                </button>
                <button type="button" id="cgs-settings-tab-spectra" class="settings-nav-btn" role="tab" aria-selected="false" aria-controls="cgs-settings-panel-spectra" tabindex="-1" data-settings-nav="spectra">
                  <span class="settings-nav-icon" aria-hidden="true">${renderShellGlassIcon('tab-spectra', 16)}</span>
                  <span class="settings-nav-label">Spectra</span>
                </button>
                <button type="button" id="cgs-settings-tab-data_hpc" class="settings-nav-btn" role="tab" aria-selected="false" aria-controls="cgs-settings-panel-data_hpc" tabindex="-1" data-settings-nav="data_hpc">
                  <span class="settings-nav-icon" aria-hidden="true">${renderShellGlassIcon('status-gpu', 16)}</span>
                  <span class="settings-nav-label">Data and Compute</span>
                </button>
                <button type="button" id="cgs-settings-tab-terminal" class="settings-nav-btn" role="tab" aria-selected="false" aria-controls="cgs-settings-panel-terminal" tabindex="-1" data-settings-nav="terminal">
                  <span class="settings-nav-icon" aria-hidden="true">${iconSvg('terminal', 16)}</span>
                  <span class="settings-nav-label">Terminal</span>
                </button>
                <button type="button" id="cgs-settings-tab-scientific_backends" class="settings-nav-btn" role="tab" aria-selected="false" aria-controls="cgs-settings-panel-scientific_backends" tabindex="-1" data-settings-nav="scientific_backends">
                  <span class="settings-nav-icon" aria-hidden="true">${renderShellGlassIcon('rail-labs', 16)}</span>
                  <span class="settings-nav-label">Scientific Backends</span>
                </button>
                <button type="button" id="cgs-settings-tab-ai_providers" class="settings-nav-btn" role="tab" aria-selected="false" aria-controls="cgs-settings-panel-ai_providers" tabindex="-1" data-settings-nav="ai_providers">
                  <span class="settings-nav-icon" aria-hidden="true">${renderShellGlassIcon('ask-ai', 16)}</span>
                  <span class="settings-nav-label">AI and Agents</span>
                </button>
                <button type="button" id="cgs-settings-tab-shortcuts" class="settings-nav-btn" role="tab" aria-selected="false" aria-controls="cgs-settings-panel-shortcuts" tabindex="-1" data-settings-nav="shortcuts">
                  <span class="settings-nav-icon" aria-hidden="true">${renderShellGlassIcon('shortcuts-keys', 16)}</span>
                  <span class="settings-nav-label">Keyboard Shortcuts</span>
                </button>
              </div>
              <div class="settings-subnav" data-slot="settings-subnav" role="group" aria-label="Sections" hidden></div>
            </nav>

            <div class="settings-sidebar-footer">
              <button type="button" class="settings-sidebar-reset" data-action="reset-settings">Reset Defaults</button>
            </div>
          </aside>

          <div class="settings-content">
            <div class="settings-search-banner" data-slot="settings-search-banner" hidden>
              <span class="settings-search-count" data-slot="settings-search-count" role="status" aria-live="polite" aria-atomic="true">0 matching settings</span>
              <button type="button" class="mini-pill-btn" data-action="clear-search-banner">Clear Search</button>
            </div>
            <div class="settings-search-empty" data-slot="settings-search-empty" role="status" aria-live="polite" aria-atomic="true" hidden>
              No settings match your filter.
            </div>

            <!-- 1. General -->
            <section id="cgs-settings-panel-general" class="settings-pane" data-settings-pane="general" role="tabpanel" aria-labelledby="cgs-settings-tab-general">
              <div class="settings-pane-head">
                <h3 class="settings-pane-title">General</h3>
                <p class="settings-pane-desc">Experience, tooltips, sound, updates, and backup.</p>
              </div>

              <div class="settings-group" data-slot="experience-mode-group">
                <div class="settings-group-heading">Experience</div>
                <div class="settings-row" data-search-row data-search-keywords="experience mode beginner guided advanced hints explanations physical intuition onboarding">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Workspace Experience</div>
                    <div class="settings-row-sub">Guided turns Physical Intuition cards on by default in Spectra and the Labs Hub. Every tool stays available in both modes.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Workspace experience mode">
                    <button type="button" class="segmented-btn" data-setting-seg="experienceMode" data-value="guided" aria-pressed="false">Guided</button>
                    <button type="button" class="segmented-btn active" data-setting-seg="experienceMode" data-value="advanced" aria-pressed="true">Advanced</button>
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="default cosmic scale ism cgm icm igm">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Default Cosmic Scale</div>
                    <div class="settings-row-sub">Starting regime when opening a new workspace.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Default cosmic scale">
                    <button type="button" class="segmented-btn" data-setting-seg="defaultScale" data-value="ISM">ISM</button>
                    <button type="button" class="segmented-btn active" data-setting-seg="defaultScale" data-value="CGM">CGM</button>
                    <button type="button" class="segmented-btn" data-setting-seg="defaultScale" data-value="ICM">ICM</button>
                    <button type="button" class="segmented-btn" data-setting-seg="defaultScale" data-value="IGM">IGM</button>
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="status bar footer connection credits">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Show Status Bar</div>
                    <div class="settings-row-sub">Bottom status bar with connection state (Alt+B).</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="true"
                    class="settings-switch"
                    data-setting="showPerfFooter"
                    aria-label="Show Status Bar"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>
              </div>

              <div class="settings-group" data-slot="tooltip-options-group">
                <div class="settings-group-heading">Tooltips</div>
                <div class="settings-row" data-search-row data-search-keywords="tooltips hover guidance cards">
                  <div class="settings-row-text">
                    <div class="settings-row-title">
                      <span>Tooltips</span>
                      <span class="settings-status-pill is-on" data-slot="tooltips-live-badge">Active</span>
                    </div>
                    <div class="settings-row-sub">Floating labels across panels and 3D stage.</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="true"
                    class="settings-switch"
                    data-setting="tooltipsEnabled"
                    aria-label="Enable Tooltips"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="tooltip delay hover timing ms">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Tooltip Hover Delay</div>
                    <div class="settings-row-sub">Wait duration before tooltips appear.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Tooltip delay">
                    <button type="button" class="segmented-btn" data-setting-seg="tooltipDelayMs" data-value="120">120 ms</button>
                    <button type="button" class="segmented-btn active" data-setting-seg="tooltipDelayMs" data-value="350">350 ms</button>
                    <button type="button" class="segmented-btn" data-setting-seg="tooltipDelayMs" data-value="650">650 ms</button>
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="tooltip shortcuts keycap badges">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Tooltip Shortcut Badges</div>
                    <div class="settings-row-sub">Show keycap pills in tooltip headers.</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="true"
                    class="settings-switch"
                    data-setting="tooltipShowShortcuts"
                    aria-label="Show Keyboard Shortcuts in Tooltips"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="tooltip details description body">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Detailed Tooltips</div>
                    <div class="settings-row-sub">Show explanatory body text on hover.</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="false"
                    class="settings-switch"
                    data-setting="tooltipShowDetails"
                    aria-label="Detailed Tooltips"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="tooltip physics equations units">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Tooltip Physics Footers</div>
                    <div class="settings-row-sub">Include physical units and ionization equations.</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="false"
                    class="settings-switch"
                    data-setting="tooltipShowPhysics"
                    aria-label="Show Physics Equations and Units in Tooltips"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>
              </div>

              <div class="settings-group">
                <div class="settings-group-heading">Sound and Motion</div>
                <div class="settings-row" data-search-row data-search-keywords="sound cues audio effects web audio">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Sound Cues</div>
                    <div class="settings-row-sub">Subtle Web Audio feedback on sightlines and controls.</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="false"
                    class="settings-switch"
                    data-setting="soundEnabled"
                    aria-label="Sound Cues"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="reduced motion animation transitions accessibility">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Reduced Motion</div>
                    <div class="settings-row-sub">Minimizes transitions and fades across the studio.</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="false"
                    class="settings-switch"
                    data-setting="reducedMotion"
                    aria-label="Reduced Motion"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>
              </div>

              <div data-slot="settings-updates" hidden></div>

              <div class="settings-group">
                <div class="settings-group-heading">Reset and Backup</div>
                <div class="settings-row" data-search-row data-search-keywords="export import settings json backup file cgs_studio_settings_v1">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Settings File</div>
                    <div class="settings-row-sub">Save every setting to a JSON file or load one. API keys are left out.</div>
                  </div>
                  <div class="settings-row-actions">
                    <button type="button" class="mini-pill-btn" data-action="export-settings" aria-label="Export settings JSON">Export JSON</button>
                    <button type="button" class="mini-pill-btn" data-action="import-settings" aria-label="Import settings JSON">Import JSON</button>
                    <input type="file" accept="application/json,.json" data-slot="settings-import-input" hidden />
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="reset display defaults layers color map">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Reset Display Settings</div>
                    <div class="settings-row-sub">Layers, color map, transfer and render mode return to defaults. Panel width is kept.</div>
                  </div>
                  <button type="button" class="settings-danger-btn" data-action="reset-display">
                    Reset Display
                  </button>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="reset all settings defaults restore">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Reset All Settings</div>
                    <div class="settings-row-sub">Restore workspace, 3D, spectra, HPC, and AI provider preferences to defaults.</div>
                  </div>
                  <button type="button" class="settings-danger-btn" data-action="reset-settings">
                    Reset Defaults
                  </button>
                </div>
              </div>
            </section>

            <!-- 2. Appearance -->
            <section id="cgs-settings-panel-appearance" class="settings-pane" data-settings-pane="appearance" role="tabpanel" aria-labelledby="cgs-settings-tab-appearance" hidden>
              <div class="settings-pane-head">
                <h3 class="settings-pane-title">Appearance</h3>
                <p class="settings-pane-desc">Theme, text, layout, and brand.</p>
              </div>

              <div class="settings-group">
                <div class="settings-group-heading">Theme</div>
                <div class="settings-row" data-search-row data-search-keywords="theme dark light system surface color">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Theme</div>
                    <div class="settings-row-sub">Synced with header toggle and 3D stage.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Workspace theme">
                    <button type="button" class="segmented-btn active" data-setting-seg="themePreference" data-value="dark">Dark</button>
                    <button type="button" class="segmented-btn" data-setting-seg="themePreference" data-value="light">Light</button>
                    <button type="button" class="segmented-btn" data-setting-seg="themePreference" data-value="system">System</button>
                  </div>
                </div>

                <div class="settings-row settings-row-stacked" data-search-row data-search-keywords="accent theme color palette sapphire solar emerald amethyst graphite contrast">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Accent Theme</div>
                    <div class="settings-row-sub">Accent color for dark and light modes.</div>
                  </div>
                  <div class="settings-accent-grid" role="group" aria-label="Accent theme">
                    ${ACCENT_THEME_OPTIONS.map(
                      (opt) => `
                        <button
                          type="button"
                          class="settings-accent-btn${opt.id === 'sapphire' ? ' active' : ''}"
                          data-setting-seg="accentTheme"
                          data-value="${opt.id}"
                          aria-pressed="${opt.id === 'sapphire' ? 'true' : 'false'}"
                        >
                          <span
                            class="settings-accent-swatch"
                            style="--swatch-dark:${opt.swatchDark};--swatch-light:${opt.swatchLight}"
                            aria-hidden="true"
                          ></span>
                          <span class="settings-accent-label">${escapeHtml(opt.label)}</span>
                        </button>
                      `,
                    ).join('')}
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="colorblind cvd palette cividis okabe ito">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Colorblind-Safe Palette</div>
                    <div class="settings-row-sub">Locks 3D maps to Cividis and 2D series to Okabe-Ito.</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="false"
                    class="settings-switch"
                    data-setting="colorblindSafe"
                    aria-label="Colorblind-Safe Palette"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="ui brightness display contrast luminance overall">
                  <div class="settings-row-text">
                    <div class="settings-row-title">
                      <span>UI Brightness</span>
                      <span class="settings-value-badge mono" data-slot="ui-brightness-val">100%</span>
                    </div>
                    <div class="settings-row-sub">Overall application display brightness (80% to 135%).</div>
                  </div>
                  <div class="settings-range-wrap">
                    <input
                      type="range"
                      min="80"
                      max="135"
                      step="5"
                      value="100"
                      class="settings-range"
                      data-setting-range="uiBrightness"
                      aria-label="UI Brightness percentage"
                    />
                  </div>
                </div>
              </div>

              <div class="settings-group">
                <div class="settings-group-heading">Text and Density</div>
                <div class="settings-row" data-search-row data-search-keywords="density compact standard spacing laptop">
                  <div class="settings-row-text">
                    <div class="settings-row-title">UI Density</div>
                    <div class="settings-row-sub">Compact spacing for smaller screens.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="UI density">
                    <button type="button" class="segmented-btn active" data-setting-seg="uiDensity" data-value="standard">Standard</button>
                    <button type="button" class="segmented-btn" data-setting-seg="uiDensity" data-value="compact">Compact</button>
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="font scale size zoom text readability">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Font Scale</div>
                    <div class="settings-row-sub">Global UI text scaling.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Font scale">
                    <button type="button" class="segmented-btn" data-setting-seg="fontScale" data-value="90">90%</button>
                    <button type="button" class="segmented-btn active" data-setting-seg="fontScale" data-value="100">100%</button>
                    <button type="button" class="segmented-btn" data-setting-seg="fontScale" data-value="110">110%</button>
                    <button type="button" class="segmented-btn" data-setting-seg="fontScale" data-value="120">120%</button>
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="math typography latex monospace symbols">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Math Typography</div>
                    <div class="settings-row-sub">Publication serif math or plain monospace labels.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Math typography mode">
                    <button type="button" class="segmented-btn active" data-setting-seg="mathTypography" data-value="latex">LaTeX</button>
                    <button type="button" class="segmented-btn" data-setting-seg="mathTypography" data-value="plain">Plain</button>
                  </div>
                </div>
              </div>

              <div class="settings-group">
                <div class="settings-group-heading">Layout</div>
                <div class="settings-row" data-search-row data-search-keywords="workspace layout preset balanced spectra focus canvas focus compact split density">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Workspace Layout Preset</div>
                    <div class="settings-row-sub">One-click pane split ratio and panel density.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Workspace layout preset">
                    ${WORKSPACE_LAYOUT_PRESETS.map(
                      (preset) => `
                        <button
                          type="button"
                          class="segmented-btn${preset.id === 'balanced' ? ' active' : ''}"
                          data-setting-seg="workspaceLayoutPreset"
                          data-value="${preset.id}"
                          aria-pressed="${preset.id === 'balanced' ? 'true' : 'false'}"
                        >${escapeHtml(preset.label)}</button>
                      `,
                    ).join('')}
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="spectra split ratio width pane layout">
                  <div class="settings-row-text">
                    <div class="settings-row-title">
                      <span>Default Spectra Split</span>
                      <span class="settings-value-badge mono" data-slot="spectra-split-val">58%</span>
                    </div>
                    <div class="settings-row-sub">Share of workspace width given to spectra.</div>
                  </div>
                  <div class="settings-range-wrap">
                    <input
                      type="range"
                      min="30"
                      max="75"
                      step="1"
                      value="58"
                      class="settings-range"
                      data-setting-range="defaultSpectraSplitPct"
                      aria-label="Default Spectra Split percentage"
                    />
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="cgs_workspace_v1 swappanes swap sides 3d spectra panes left right">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Swap 3D / Spectra Sides</div>
                    <div class="settings-row-sub">Place spectra on the left and 3D on the right (Alt+S).</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="false"
                    class="settings-switch"
                    data-workspace-setting="swapPanes"
                    aria-label="Swap 3D and Spectra Sides"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>
              </div>

              <div class="settings-group" data-slot="cosmetic-identity-group">
                <div class="settings-group-heading">Brand</div>
                <div class="settings-row settings-row-stacked" data-search-row data-search-keywords="app logo style brand icon halosight solar sapphire liquid crystal obsidian gloss chromatic glass favicon">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Logo Style</div>
                    <div class="settings-row-sub">Choose your Prismatic Halo mark for the header and browser tab icon.</div>
                  </div>
                  <div class="settings-logo-grid" role="group" aria-label="HaloSight logo style">
                    ${BRAND_LOGO_OPTIONS.map(
                      (opt) => `
                        <button
                          type="button"
                          class="settings-logo-tile${opt.id === 'solar_sapphire' ? ' active' : ''}"
                          data-setting-seg="brandLogo"
                          data-value="${opt.id}"
                          aria-pressed="${opt.id === 'solar_sapphire' ? 'true' : 'false'}"
                        >
                          <img
                            class="settings-logo-tile-img"
                            src="${opt.src}"
                            alt=""
                            width="44"
                            height="44"
                            loading="lazy"
                            decoding="async"
                          />
                          <span class="settings-logo-tile-label">${escapeHtml(opt.label)}</span>
                          <span class="settings-logo-tile-sub">${escapeHtml(opt.subtitle)}</span>
                        </button>
                      `,
                    ).join('')}
                  </div>
                </div>

                <div class="settings-row settings-row-stacked" data-search-row data-search-keywords="icon style theme monochrome integrated hairline minimal liquid crystal obsidian titanium tactile 3d enamel cloisonne spatial frosted satin vibrant">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Icon Style</div>
                    <div class="settings-row-sub">Choose calm monochrome-integrated line icons (default) or expressive material finishes.</div>
                  </div>
                  <div class="settings-icon-style-grid" role="group" aria-label="HaloSight icon style">
                    ${ICON_STYLE_OPTIONS.map(
                      (opt) => `
                        <button
                          type="button"
                          class="settings-icon-style-tile${opt.id === 'monochrome-integrated' ? ' active' : ''}"
                          data-setting-seg="iconStyle"
                          data-value="${opt.id}"
                          aria-pressed="${opt.id === 'monochrome-integrated' ? 'true' : 'false'}"
                        >
                          <span class="settings-icon-style-preview" data-icon-style="${opt.id}" aria-hidden="true">
                            ${renderShellGlassIcon('tab-3d', 22)}
                            ${renderShellGlassIcon('rail-labs', 22)}
                            ${renderShellGlassIcon('status-voigt', 22)}
                          </span>
                          <span class="settings-logo-tile-label">${escapeHtml(opt.label)}</span>
                          <span class="settings-logo-tile-sub">${escapeHtml(opt.subtitle)}</span>
                        </button>
                      `,
                    ).join('')}
                  </div>
                </div>
              </div>
            </section>

            <!-- 3. 3D and GPU -->
            <section id="cgs-settings-panel-rendering" class="settings-pane" data-settings-pane="rendering" role="tabpanel" aria-labelledby="cgs-settings-tab-rendering" hidden>
              <div class="settings-pane-head">
                <h3 class="settings-pane-title">3D and GPU</h3>
                <p class="settings-pane-desc">Defaults for the 3D view.</p>
              </div>

              <div class="settings-group">
                <div class="settings-group-heading">Quality</div>
                <div class="settings-row" data-search-row data-search-keywords="gpu tier quality stars dust resolution local snapshot grid 128 256 mac apple low mid high">
                  <div class="settings-row-text">
                    <div class="settings-row-title">3D Quality Tier</div>
                    <div class="settings-row-sub">Auto follows your device. Low loads local snapshots on a 128³ grid, the other tiers on 256³. Applies to the next load. Copy Diagnostics shows the tier in use.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="3D quality tier">
                    <button type="button" class="segmented-btn active" data-setting-seg="gpuTier" data-value="auto">Auto</button>
                    <button type="button" class="segmented-btn" data-setting-seg="gpuTier" data-value="low">Low</button>
                    <button type="button" class="segmented-btn" data-setting-seg="gpuTier" data-value="mid">Mid</button>
                    <button type="button" class="segmented-btn" data-setting-seg="gpuTier" data-value="high">High</button>
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="webgpu overlay renderer webgl2 backend gpu refined bricks">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Allow WebGPU Overlay</div>
                    <div class="settings-row-sub">WebGL2 draws the 3D view. When on, the 3D panel can add refined bricks with WebGPU.</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="true"
                    class="settings-switch"
                    data-setting="rendererPreference"
                    data-value="webgpu"
                    aria-label="Allow WebGPU Overlay"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="svo brick budget memory vram octree lod">
                  <div class="settings-row-text">
                    <div class="settings-row-title">SVO Brick Budget</div>
                    <div class="settings-row-sub">Maximum GPU memory allocated for octree volume bricks.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="SVO brick budget">
                    <button type="button" class="segmented-btn" data-setting-seg="svoBrickBudgetMb" data-value="256">256 MB</button>
                    <button type="button" class="segmented-btn active" data-setting-seg="svoBrickBudgetMb" data-value="512">512 MB</button>
                    <button type="button" class="segmented-btn" data-setting-seg="svoBrickBudgetMb" data-value="1024">1 GB</button>
                    <button type="button" class="segmented-btn" data-setting-seg="svoBrickBudgetMb" data-value="2048">2 GB</button>
                  </div>
                </div>
              </div>

              <div class="settings-group">
                <div class="settings-group-heading">Performance</div>
                <div class="settings-row" data-search-row data-search-keywords="power save battery thermal throttle gpu">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Power-Save Mode</div>
                    <div class="settings-row-sub">Reduces idle frame rendering and lowers ray step count on battery.</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="false"
                    class="settings-switch"
                    data-setting="powerSaveMode"
                    aria-label="Power-Save Mode"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="fps cap frame rate limit refresh">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Frame Rate Cap</div>
                    <div class="settings-row-sub">Maximum 3D viewport frames per second.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Frame rate cap">
                    ${FPS_CAP_OPTIONS.map(
                      (o) =>
                        `<button type="button" class="segmented-btn${o.value === 60 ? ' active' : ''}" data-setting-seg="fpsCap" data-value="${o.value}">${o.label}</button>`,
                    ).join('')}
                  </div>
                </div>
              </div>

              <div class="settings-group">
                <div class="settings-group-heading">Camera</div>
                <div class="settings-row" data-search-row data-search-keywords="camera projection perspective orthographic 3d">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Default Camera Projection</div>
                    <div class="settings-row-sub">Perspective depth or parallel orthographic projection.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Default camera projection">
                    <button type="button" class="segmented-btn active" data-setting-seg="defaultCameraProjection" data-value="perspective">Perspective</button>
                    <button type="button" class="segmented-btn" data-setting-seg="defaultCameraProjection" data-value="orthographic">Orthographic</button>
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="3d brightness exposure volume luminance postfx">
                  <div class="settings-row-text">
                    <div class="settings-row-title">
                      <span>3D Brightness (Exposure)</span>
                      <span class="settings-value-badge mono" data-slot="viewport-exposure-val">1.00x</span>
                    </div>
                    <div class="settings-row-sub">Live GPU post-processing exposure multiplier for the 3D viewport (0.5x to 3.5x).</div>
                  </div>
                  <div class="settings-range-wrap">
                    <input
                      type="range"
                      min="0.5"
                      max="3.5"
                      step="0.05"
                      value="1"
                      class="settings-range"
                      data-setting-range="viewportExposure"
                      aria-label="3D Brightness Exposure multiplier"
                    />
                  </div>
                </div>
              </div>
            </section>

            <!-- 4. Spectra -->
            <section id="cgs-settings-panel-spectra" class="settings-pane" data-settings-pane="spectra" role="tabpanel" aria-labelledby="cgs-settings-tab-spectra" hidden>
              <div class="settings-pane-head">
                <h3 class="settings-pane-title">Spectra</h3>
                <p class="settings-pane-desc">Default spectrograph, LSF, velocity frame, ionization table, and cosmology.</p>
              </div>

              <div class="settings-group">
                <div class="settings-row" data-search-row data-search-keywords="instrument spectrograph cos stis hires uves xrism">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Default Instrument</div>
                    <div class="settings-row-sub">Initial spectrograph preset for synthetic sightlines.</div>
                  </div>
                  <select class="settings-select" data-setting-select="defaultInstrument" aria-label="Default Instrument">
                    <option value="COS_G130M">HST/COS G130M</option>
                    <option value="COS_G160M">HST/COS G160M</option>
                    <option value="STIS_E140M">HST/STIS E140M</option>
                    <option value="HIRES">Keck/HIRES</option>
                    <option value="UVES">VLT/UVES</option>
                    <option value="XRISM_RESOLVE">XRISM/Resolve</option>
                  </select>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="lsf line spread function convolution gaussian">
                  <div class="settings-row-text">
                    <div class="settings-row-title">LSF Mode</div>
                    <div class="settings-row-sub">Line-spread function applied to model absorption lines.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="LSF mode">
                    <button type="button" class="segmented-btn active" data-setting-seg="lsfMode" data-value="instrument">Instrument</button>
                    <button type="button" class="segmented-btn" data-setting-seg="lsfMode" data-value="gaussian">Gaussian</button>
                    <button type="button" class="segmented-btn" data-setting-seg="lsfMode" data-value="none">None</button>
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="velocity frame rest observed redshift">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Velocity Frame</div>
                    <div class="settings-row-sub">Default spectral axis reference frame.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Velocity frame">
                    <button type="button" class="segmented-btn active" data-setting-seg="velocityFrame" data-value="rest">Rest Frame</button>
                    <button type="button" class="segmented-btn" data-setting-seg="velocityFrame" data-value="observed">Observed</button>
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="ionization table fg11 hm12 fg20 cie cloudy uvb">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Ionization Table Default</div>
                    <div class="settings-row-sub">Ion-fraction table for spectra and the CLOUDY toolkit background.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Ionization table">
                    ${IONIZATION_TABLE_OPTIONS.map(
                      (o) =>
                        `<button type="button" class="segmented-btn${o.value === 'fg11' ? ' active' : ''}" data-setting-seg="ionizationTable" data-value="${o.value}" data-tooltip="${escapeHtml(o.tip)}">${o.label}</button>`,
                    ).join('')}
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="continuum polynomial order fit degree">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Continuum Polynomial Order</div>
                    <div class="settings-row-sub">Default polynomial degree for local continuum fitting.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Continuum polynomial order">
                    <button type="button" class="segmented-btn" data-setting-seg="continuumOrder" data-value="1">1</button>
                    <button type="button" class="segmented-btn active" data-setting-seg="continuumOrder" data-value="2">2</button>
                    <button type="button" class="segmented-btn" data-setting-seg="continuumOrder" data-value="3">3</button>
                    <button type="button" class="segmented-btn" data-setting-seg="continuumOrder" data-value="4">4</button>
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="cosmology planck wmap9 tng hubble">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Cosmology Preset</div>
                    <div class="settings-row-sub">Background cosmology for angular diameter and virial radii.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Cosmology preset">
                    <button type="button" class="segmented-btn active" data-setting-seg="cosmologyPreset" data-value="planck18">Planck 18</button>
                    <button type="button" class="segmented-btn" data-setting-seg="cosmologyPreset" data-value="wmap9">WMAP9</button>
                    <button type="button" class="segmented-btn" data-setting-seg="cosmologyPreset" data-value="tng">TNG</button>
                  </div>
                </div>
              </div>
            </section>

            <!-- 5. Data and Compute -->
            <section id="cgs-settings-panel-data_hpc" class="settings-pane" data-settings-pane="data_hpc" role="tabpanel" aria-labelledby="cgs-settings-tab-data_hpc" hidden>
              <div class="settings-pane-head settings-pane-head-row">
                <div>
                  <h3 class="settings-pane-title">Data and Compute</h3>
                  <p class="settings-pane-desc">TNG access, caches, offline packs, and SLURM defaults.</p>
                </div>
                <button type="button" class="mini-pill-btn" data-action="refresh-diag">
                  ${renderShellGlassIcon('status-sync', 13)}
                  <span>Refresh</span>
                </button>
              </div>

              <div class="settings-group">
                <div class="settings-group-heading">TNG Access</div>
                <div class="settings-row settings-row-stack" data-search-row data-search-keywords="cgs_tng_api_key cgs_tng_session_api_key cgs_tng_session_only cgs_tng_remember_session tng api key illustris session secret token">
                  <div class="settings-row-top">
                    <div class="settings-row-text">
                      <div class="settings-row-title">
                        <span>IllustrisTNG API Key</span>
                        <span class="settings-status-pill" data-diag="tng-key-badge">Checking...</span>
                      </div>
                      <div class="settings-row-sub" data-diag="tng-meta">Stored in browser localStorage when "Remember key locally" is checked (never logged or exported).</div>
                    </div>
                    <button type="button" class="mini-pill-btn" data-action="open-tng-tab">Open TNG Tab</button>
                  </div>
                  <div class="settings-inline-form">
                    <input
                      type="password"
                      class="settings-text-input mono"
                      data-slot="tng-key-input"
                      placeholder="Paste TNG API key"
                      aria-label="IllustrisTNG API key"
                      autocomplete="off"
                      spellcheck="false"
                    />
                    <button type="button" class="mini-pill-btn" data-action="save-tng-key">Save Key</button>
                    <button type="button" class="mini-pill-btn" data-action="clear-tng-key" hidden>Clear saved key</button>
                  </div>
                  <div class="settings-inline-check">
                    <label class="settings-checkbox-label">
                      <input type="checkbox" data-slot="tng-remember-session" checked />
                      <span>Remember key locally (uncheck for tab session only)</span>
                    </label>
                  </div>
                </div>
              </div>

              <div class="settings-group">
                <div class="settings-group-heading">Cache</div>
                <div class="settings-row" data-search-row data-search-keywords="cache quota disk ssd mb gb storage">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Local Cache Quota</div>
                    <div class="settings-row-sub">Target ceiling for cached HDF5 cutouts and volume bricks.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Local cache quota">
                    <button type="button" class="segmented-btn" data-setting-seg="cacheQuotaMb" data-value="256">256 MB</button>
                    <button type="button" class="segmented-btn" data-setting-seg="cacheQuotaMb" data-value="512">512 MB</button>
                    <button type="button" class="segmented-btn active" data-setting-seg="cacheQuotaMb" data-value="1024">1 GB</button>
                    <button type="button" class="segmented-btn" data-setting-seg="cacheQuotaMb" data-value="2048">2 GB</button>
                    <button type="button" class="segmented-btn" data-setting-seg="cacheQuotaMb" data-value="4096">4 GB</button>
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="clear browser dataset metadata cache storage reset">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Browser Dataset Metadata Cache</div>
                    <div class="settings-row-sub" data-diag="offline-browser-cache">
                      In-memory catalog and sightline metadata cache: 0 B
                    </div>
                  </div>
                  <button
                    type="button"
                    class="settings-offline-btn"
                    data-action="clear-browser-dataset-cache"
                    data-tooltip="Clear browser-side dataset metadata and sightline caches without removing settings or keys"
                  >Clear Metadata Cache</button>
                </div>
              </div>

              <div class="settings-diag-card settings-diag-card-wide" data-diag-card="cache">
                <div class="settings-diag-head">
                  <span class="settings-diag-title">SSD &amp; Memory Cache</span>
                  <span class="settings-status-pill" data-diag="engine-mode-badge">Checking...</span>
                </div>
                <div class="settings-diag-stats mono">
                  <div class="settings-diag-stat">
                    <span class="settings-diag-stat-lbl">Hit Rate</span>
                    <span class="settings-diag-stat-val" data-diag="cache-hit-rate">—</span>
                  </div>
                  <div class="settings-diag-stat">
                    <span class="settings-diag-stat-lbl">SSD Disk</span>
                    <span class="settings-diag-stat-val" data-diag="cache-disk">—</span>
                  </div>
                  <div class="settings-diag-stat">
                    <span class="settings-diag-stat-lbl">Process RSS</span>
                    <span class="settings-diag-stat-val" data-diag="cache-rss">—</span>
                  </div>
                  <div class="settings-diag-stat">
                    <span class="settings-diag-stat-lbl">Compute / Uptime</span>
                    <span class="settings-diag-stat-val" data-diag="cache-uptime">—</span>
                  </div>
                </div>
              </div>

              <div class="settings-group settings-offline-packs-section" data-section="offline-data-packs">
                <div class="settings-group-heading">Offline Packs</div>
                <div
                  class="settings-row settings-row-stacked settings-offline-header-row"
                  data-search-row
                  data-search-keywords="offline data packs local cache cgs-pack preview 64 256 mmap hugging face archive streaming"
                >
                  <div class="settings-offline-head">
                    <div class="settings-row-text">
                      <div class="settings-row-title">Offline Data Packs</div>
                      <div class="settings-row-sub" data-diag="offline-cache-summary" role="status" aria-live="polite">
                        Checking local pack cache and connectivity status...
                      </div>
                    </div>
                    <span
                      class="settings-offline-status-badge is-ready"
                      data-diag="offline-connectivity-badge"
                      data-tooltip="Current connectivity and local offline pack readiness"
                    >Local-First Ready</span>
                  </div>

                  <div class="settings-offline-tiers" role="list" aria-label="Offline data pack tiers" data-slot="offline-pack-tiers">
                    ${renderOfflinePackTiersHtml()}
                  </div>

                  <div class="settings-offline-cli-box">
                    <div class="settings-offline-cli-meta">
                      <span class="settings-offline-cli-label">Build / Verify Local Pack CLI</span>
                      <code class="settings-offline-cli-code mono" data-slot="offline-pack-cli-cmd">${escapeHtml(OFFLINE_PACK_CLI_COMMAND)}</code>
                    </div>
                    <button
                      type="button"
                      class="settings-offline-btn"
                      data-action="copy-offline-pack-cli"
                      data-tooltip="Copy CLI command to build and verify local offline data packs"
                    >Copy Command</button>
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="cgs.offline.preferlocalpacks prefer local offline packs hugging face remote fetch skip">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Prefer Local Offline Packs</div>
                    <div class="settings-row-sub">Skip remote Hugging Face fetch when local pack exists.</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="true"
                    class="settings-switch is-checked"
                    data-offline-setting="preferLocalPacks"
                    aria-label="Prefer Local Offline Packs"
                    data-tooltip="Prefer local .cgs-pack volumes before contacting remote archive hosts"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>
              </div>

              <div class="settings-group">
                <div class="settings-group-heading">HPC</div>
                <div class="settings-row" data-search-row data-search-keywords="slurm partition hpc remote compute queue sol">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Default SLURM Partition</div>
                    <div class="settings-row-sub">Cluster partition used by Remote HPC jobs.</div>
                  </div>
                  <input
                    type="text"
                    class="settings-text-input settings-text-input-sm mono"
                    data-setting-input="slurmPartition"
                    value="general"
                    aria-label="Default SLURM Partition"
                    autocomplete="off"
                    spellcheck="false"
                  />
                </div>

                <div class="settings-row" data-search-row data-search-keywords="slurm cores cpu threads hpc remote compute">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Default SLURM Cores</div>
                    <div class="settings-row-sub">CPU cores requested per remote worker allocation (1 to 128).</div>
                  </div>
                  <input
                    type="number"
                    min="1"
                    max="128"
                    step="1"
                    class="settings-text-input settings-text-input-xs mono"
                    data-setting-number="slurmCores"
                    value="8"
                    aria-label="Default SLURM Cores"
                  />
                </div>
              </div>
            </section>

            <!-- 6. Terminal -->
            <section id="cgs-settings-panel-terminal" class="settings-pane" data-settings-pane="terminal" role="tabpanel" aria-labelledby="cgs-settings-tab-terminal" hidden>
              <div class="settings-pane-head">
                <h3 class="settings-pane-title">Terminal</h3>
                <p class="settings-pane-desc">Integrated terminal drawer.</p>
              </div>

              <div class="settings-group" data-slot="terminal-developer-group">
                <div class="settings-row" data-search-row data-search-keywords="terminal font size px monospace developer drawer">
                  <div class="settings-row-text">
                    <div class="settings-row-title">
                      <span>Terminal Font Size</span>
                      <span class="settings-value-badge mono" data-slot="terminal-font-size-val">12 px</span>
                    </div>
                    <div class="settings-row-sub">Monospace font size inside the integrated terminal (11 to 16 px).</div>
                  </div>
                  <div class="settings-range-wrap">
                    <input
                      type="range"
                      min="11"
                      max="16"
                      step="1"
                      value="12"
                      class="settings-range"
                      data-setting-range="terminalFontSize"
                      aria-label="Terminal Font Size in pixels"
                    />
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="terminal height px drawer dimensions developer">
                  <div class="settings-row-text">
                    <div class="settings-row-title">
                      <span>Terminal Drawer Height</span>
                      <span class="settings-value-badge mono" data-slot="terminal-height-val">360 px</span>
                    </div>
                    <div class="settings-row-sub">Height of the bottom terminal drawer (180 to 520 px).</div>
                  </div>
                  <div class="settings-range-wrap">
                    <input
                      type="range"
                      min="180"
                      max="520"
                      step="10"
                      value="360"
                      class="settings-range"
                      data-setting-range="terminalHeightPx"
                      aria-label="Terminal Drawer Height in pixels"
                    />
                  </div>
                </div>

                <div class="settings-row" data-search-row data-search-keywords="terminal auto save artifacts output developer">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Auto-Save Terminal Artifacts</div>
                    <div class="settings-row-sub">Automatically save successful terminal command outputs as artifacts.</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="false"
                    class="settings-switch"
                    data-setting="terminalAutoSaveArtifacts"
                    aria-label="Auto-Save Terminal Artifacts"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>
              </div>
            </section>

            <!-- 7. Scientific Backends & Upstream Dependencies -->
            <section id="cgs-settings-panel-scientific_backends" class="settings-pane settings-backends-pane" data-settings-pane="scientific_backends" role="tabpanel" aria-labelledby="cgs-settings-tab-scientific_backends" hidden>
              <div class="settings-pane-head settings-pane-head-row">
                <div>
                  <h3 class="settings-pane-title">Scientific Backends</h3>
                  <p class="settings-pane-desc">Live upstream astrophysics package detection and per-toolkit execution mode routing.</p>
                </div>
                <button
                  type="button"
                  class="mini-pill-btn"
                  data-action="refresh-backends"
                  data-tooltip="Re-scan active Python environment for installed upstream packages"
                >
                  ${renderShellGlassIcon('status-sync', 13)}
                  <span>Re-scan</span>
                </button>
              </div>

              <div class="settings-diag-card settings-backends-env-card" data-settings-section="Runtime" data-search-row data-search-keywords="scientific backends python conda mamba venv upstream packages dependencies">
                <div class="settings-backends-env-head">
                  <div class="settings-backends-env-title">
                    <span class="settings-row-title">Active Python Runtime</span>
                    <span class="settings-backends-env-pill" data-slot="backends-env-type">Probing</span>
                  </div>
                  <div class="settings-backends-summary-pill" data-slot="backends-installed-summary" role="status" aria-live="polite">
                    Checking environment...
                  </div>
                </div>
                <div class="settings-backends-env-grid">
                  <div class="settings-diag-stat">
                    <span class="settings-diag-stat-lbl">Python Version</span>
                    <span class="settings-diag-stat-val mono" data-slot="backends-python-version">—</span>
                  </div>
                  <div class="settings-diag-stat">
                    <span class="settings-diag-stat-lbl">Environment</span>
                    <span class="settings-diag-stat-val mono" data-slot="backends-env-name">—</span>
                  </div>
                  <div class="settings-diag-stat settings-backends-exe-stat">
                    <span class="settings-diag-stat-lbl">Executable Path</span>
                    <span class="settings-diag-stat-val mono settings-backends-exe-val" data-slot="backends-python-exe" data-tooltip="Resolved Python interpreter path">—</span>
                  </div>
                </div>
                <div class="settings-backends-error" data-slot="backends-error" role="alert" hidden></div>
              </div>

              <div class="settings-diag-card settings-backends-env-card settings-envs-card" data-slot="managed-envs" data-settings-section="Environments" data-search-row data-search-keywords="managed environments install update remove repair uv lock pinned disk cache">
                <div class="cgs-skeleton-stack" role="status" aria-busy="true" aria-label="Loading managed environments">
                  <div class="cgs-skeleton-card">
                    <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:42%"></div>
                    <div class="cgs-skeleton-line" style="width:76%"></div>
                  </div>
                  <div class="cgs-skeleton-card">
                    <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:36%"></div>
                    <div class="cgs-skeleton-line" style="width:68%"></div>
                  </div>
                </div>
              </div>

              <div class="settings-group settings-backends-toolbar" data-settings-section="Packages" data-search-row data-search-keywords="backendmodebytoolkit filter search pip mamba upgrade install command upstream preview">
                <div class="settings-backends-controls-row">
                  <input
                    type="search"
                    class="settings-search-input settings-backends-search"
                    data-slot="backends-search"
                    placeholder="Filter packages by name, import, or category..."
                    aria-label="Filter scientific backend packages"
                    autocomplete="off"
                    spellcheck="false"
                  />
                  <div class="segmented settings-seg" role="group" aria-label="Filter packages by status">
                    <button type="button" class="segmented-btn active" data-backends-filter="all" aria-pressed="true">All</button>
                    <button type="button" class="segmented-btn" data-backends-filter="installed" aria-pressed="false">Installed</button>
                    <button type="button" class="segmented-btn" data-backends-filter="preview" aria-pressed="false">Preview Only</button>
                  </div>
                </div>
                <div class="settings-backends-controls-row settings-backends-controls-secondary">
                  <div class="settings-backends-flavor-wrap">
                    <span class="settings-diag-stat-lbl">Command Style</span>
                    <div class="segmented settings-seg" role="group" aria-label="Install command format">
                      <button type="button" class="segmented-btn active" data-backends-cmd-flavor="pip" aria-pressed="true" data-tooltip="Use pip install commands">pip</button>
                      <button type="button" class="segmented-btn" data-backends-cmd-flavor="mamba" aria-pressed="false" data-tooltip="Use mamba conda-forge install commands">mamba</button>
                      <button type="button" class="segmented-btn" data-backends-cmd-flavor="upgrade" aria-pressed="false" data-tooltip="Use upgrade commands for installed packages">upgrade</button>
                    </div>
                  </div>
                  <button
                    type="button"
                    class="mini-pill-btn"
                    data-action="copy-missing-backends"
                    data-tooltip="Copy one-click install command for all missing Python packages"
                  >
                    Copy Missing Install Cmd
                  </button>
                </div>
              </div>

              <div class="settings-backends-list" data-slot="backends-list" role="list" aria-label="Upstream astrophysics packages">
                <div class="cgs-skeleton-stack" role="status" aria-busy="true" aria-label="Loading scientific backends">
                  <div class="cgs-skeleton-card">
                    <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:34%"></div>
                    <div class="cgs-skeleton-line" style="width:78%"></div>
                  </div>
                  <div class="cgs-skeleton-card">
                    <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:28%"></div>
                    <div class="cgs-skeleton-line" style="width:72%"></div>
                  </div>
                  <div class="cgs-skeleton-card">
                    <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:40%"></div>
                    <div class="cgs-skeleton-line" style="width:64%"></div>
                  </div>
                </div>
              </div>
            </section>

            <!-- 8. AI and Agents -->
            <section id="cgs-settings-panel-ai_providers" class="settings-pane settings-ai-pane" data-settings-pane="ai_providers" role="tabpanel" aria-labelledby="cgs-settings-tab-ai_providers" hidden>
              <div class="settings-pane-head settings-pane-head-row">
                <div>
                  <h3 class="settings-pane-title">AI and Agents</h3>
                  <p class="settings-pane-desc">Multi-provider BYO-LLM profiles, local detection, OpenRouter OAuth PKCE, credential governance, tool allowlist, and MCP bridge.</p>
                </div>
                <button type="button" class="mini-pill-btn" data-action="refresh-diag">
                  ${renderShellGlassIcon('status-sync', 13)}
                  <span>Refresh</span>
                </button>
              </div>

              <!-- 5.0 Zero-Friction Authentication -->
              <div class="settings-group">
                <div class="settings-group-heading">Sign-In</div>
                <div class="settings-row settings-row-stack" data-search-row data-search-keywords="detect local providers env ollama vllm claude codex gemini cli openrouter oauth google pkce sign in">
                  <div class="settings-row-top">
                    <div class="settings-row-text">
                      <div class="settings-row-title">AI Provider Sign-In</div>
                      <div class="settings-row-sub">Detect server environment keys (never sent to browser), local Ollama models, and installed CLIs (claude, codex, gemini, ollama, vllm), or sign in via OpenRouter OAuth PKCE.</div>
                    </div>
                  </div>
                  <div class="settings-auth-actions">
                    <button type="button" class="mini-pill-btn" data-action="detect-local-ai" aria-label="Detect local AI providers">
                      ${renderShellGlassIcon('search-palette', 13)}
                      <span>Detect Local Providers</span>
                    </button>
                    <button type="button" class="mini-pill-btn" data-action="openrouter-oauth-signin" aria-label="Sign in with OpenRouter using OAuth or Google">
                      <span>Sign in with OpenRouter (OAuth / Google)</span>
                    </button>
                    <button type="button" class="mini-pill-btn" data-action="use-detected-ollama" hidden>
                      <span>Use Detected Ollama</span>
                    </button>
                  </div>
                  <div class="settings-detected-badges" data-slot="ai-detected-badges" role="list" aria-label="Detected local AI providers">
                    <span class="settings-status-pill is-off" role="listitem" data-detect-badge="env">Env</span>
                    <span class="settings-status-pill is-off" role="listitem" data-detect-badge="ollama">Ollama</span>
                    <span class="settings-status-pill is-off" role="listitem" data-detect-badge="claude">Claude CLI</span>
                    <span class="settings-status-pill is-off" role="listitem" data-detect-badge="codex">Codex CLI</span>
                    <span class="settings-status-pill is-off" role="listitem" data-detect-badge="gemini">Gemini CLI</span>
                    <span class="settings-status-pill is-off" role="listitem" data-detect-badge="vllm">vLLM CLI</span>
                  </div>
                  <div class="settings-row-sub" data-slot="ai-detect-status" role="status" aria-live="polite" aria-atomic="true">Click Detect Local Providers to probe server env flags, local CLIs, and loopback Ollama.</div>
                  <div data-slot="ai-auth-discovery-summary"></div>
                </div>
              </div>

              <!-- 5a. Multi-Provider Profile Cards -->
              <div class="settings-group">
                <div class="settings-group-heading">Provider</div>
                <div class="settings-row settings-row-stacked" data-search-row data-setting-keys="aiProvider" data-search-keywords="ai provider anthropic openai gemini openrouter ollama local custom llm profile">
                  <div class="settings-row-text">
                    <div class="settings-row-title">AI Provider</div>
                    <div class="settings-row-sub">Used by Ask and agent tools. Each provider keeps its own model, URL, and key.</div>
                  </div>
                  <div class="settings-provider-grid" role="group" aria-label="AI provider profiles">
                    ${renderProviderProfileCards()}
                  </div>
                </div>
              </div>

              <!-- 5b. Active Provider Configuration & Key Storage -->
              <div class="settings-group settings-ai-profile-card">
                <div class="settings-group-heading">Model and Key</div>
                <div class="settings-ai-card-head" data-search-row data-search-keywords="test connection health check latency provider status">
                  <div class="settings-ai-card-title-wrap">
                    <span class="settings-ai-card-title" data-slot="ai-active-provider-title">Anthropic</span>
                    <span class="settings-status-pill is-off" data-slot="ai-key-badge">No Key</span>
                  </div>
                  <div class="settings-ai-test-wrap">
                    <span class="settings-ai-test-result mono" data-slot="ai-test-result" role="status" aria-live="polite"></span>
                    <button type="button" class="mini-pill-btn settings-ai-test-btn" data-action="test-ai-connection">
                      ${renderShellGlassIcon('status-gpu', 13)}
                      <span>Test Connection</span>
                    </button>
                  </div>
                </div>

                <div class="settings-ai-form-grid">
                  <div class="settings-ai-field" data-search-row data-search-keywords="ai model preset picker claude gpt gemini openrouter llama">
                    <label class="settings-ai-label" for="cgs-ai-model-preset">Model Preset</label>
                    <select id="cgs-ai-model-preset" class="settings-select settings-ai-select mono" data-slot="ai-model-preset" aria-label="AI model preset"></select>
                  </div>

                  <div class="settings-ai-field" data-search-row data-search-keywords="ai model id custom override claude gpt gemini llama">
                    <label class="settings-ai-label" for="cgs-ai-model-id">Model ID (Custom Override)</label>
                    <input
                      id="cgs-ai-model-id"
                      type="text"
                      class="settings-text-input mono"
                      data-setting-input="aiModelId"
                      value="claude-sonnet-4-20250514"
                      aria-label="AI model identifier"
                      autocomplete="off"
                      spellcheck="false"
                    />
                  </div>

                  <div class="settings-ai-field settings-ai-field-span2" data-search-row data-search-keywords="ai base url endpoint api host ollama openrouter custom">
                    <div class="settings-ai-label-row">
                      <label class="settings-ai-label" for="cgs-ai-base-url">Base URL (credential-free HTTP/HTTPS)</label>
                      <button type="button" class="settings-link-btn" data-action="reset-ai-url">Reset default</button>
                    </div>
                    <input
                      id="cgs-ai-base-url"
                      type="url"
                      class="settings-text-input mono"
                      data-setting-input="aiBaseUrl"
                      value="https://api.anthropic.com"
                      aria-label="AI provider base URL"
                      autocomplete="off"
                      spellcheck="false"
                    />
                    <div class="settings-ai-hint" data-slot="ai-url-hint" hidden></div>
                  </div>
                </div>

                <div class="settings-ai-tuning-row">
                  <div class="settings-ai-tuning-item" data-search-row data-setting-keys="aiReasoningEffort" data-search-keywords="ai reasoning effort low medium high">
                    <span class="settings-ai-label">Reasoning Effort</span>
                    <div class="segmented settings-seg" role="group" aria-label="Reasoning effort">
                      <button type="button" class="segmented-btn" data-ai-effort="low">Low</button>
                      <button type="button" class="segmented-btn active" data-ai-effort="medium">Med</button>
                      <button type="button" class="segmented-btn" data-ai-effort="high">High</button>
                    </div>
                  </div>

                  <div class="settings-ai-tuning-item" data-search-row data-setting-keys="aiTemperature" data-search-keywords="ai sampling temperature">
                    <label class="settings-ai-label" for="cgs-ai-temp">Temperature</label>
                    <input
                      id="cgs-ai-temp"
                      type="number"
                      class="settings-text-input settings-text-input-xs mono"
                      data-slot="ai-temperature"
                      min="0"
                      max="2"
                      step="0.1"
                      value="0.2"
                      aria-label="Sampling temperature"
                    />
                  </div>

                  <div class="settings-ai-tuning-item" data-search-row data-setting-keys="aiMaxOutputTokens" data-search-keywords="ai max output tokens">
                    <label class="settings-ai-label" for="cgs-ai-max-tokens">Max Output Tokens</label>
                    <input
                      id="cgs-ai-max-tokens"
                      type="number"
                      class="settings-text-input settings-text-input-sm mono"
                      data-slot="ai-max-tokens"
                      min="256"
                      max="32768"
                      step="256"
                      value="4096"
                      aria-label="Max output tokens"
                    />
                  </div>
                </div>

                <div class="settings-ai-key-box" data-search-row data-search-keywords="cgs_ai_device_api_key cgs_ai_session_api_key cgs_ai_key_storage_mode cgs_ai_session_opt_in ai api key secret token session remember device storage">
                  <div class="settings-ai-key-head">
                    <div>
                      <div class="settings-row-title">Provider API Key</div>
                      <div class="settings-row-sub">Strictly excluded from JSON exports and server logs.</div>
                    </div>
                    <div class="segmented settings-seg" role="group" aria-label="API key storage mode">
                      <button type="button" class="segmented-btn active" data-ai-key-mode="session">Session Only</button>
                      <button type="button" class="segmented-btn" data-ai-key-mode="device">Remember on Device</button>
                    </div>
                  </div>
                  <div class="settings-inline-form">
                    <input
                      type="password"
                      class="settings-text-input mono"
                      data-slot="ai-key-input"
                      placeholder="Paste provider API key..."
                      aria-label="AI provider API key"
                      autocomplete="off"
                      spellcheck="false"
                    />
                    <button type="button" class="mini-pill-btn" data-action="toggle-ai-key-vis" aria-pressed="false">Show</button>
                    <button type="button" class="mini-pill-btn" data-action="save-ai-key">Save</button>
                    <button type="button" class="mini-pill-btn" data-action="clear-ai-key" hidden>Clear</button>
                  </div>
                </div>
              </div>

              <!-- 5c. Agent Runtime & Tool Governance -->
              <div class="settings-group">
                <div class="settings-group-heading">Tools</div>
                <div class="settings-row" data-search-row data-search-keywords="tool execution policy agent ask auto compute">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Tool Execution Policy</div>
                    <div class="settings-row-sub">Confirmation gate before agents invoke scientific compute tools.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Tool execution policy">
                    <button type="button" class="segmented-btn active" data-setting-seg="aiToolPolicy" data-value="ask">Ask Before Compute</button>
                    <button type="button" class="segmented-btn" data-setting-seg="aiToolPolicy" data-value="auto_readonly">Auto Read-Only</button>
                    <button type="button" class="segmented-btn" data-setting-seg="aiToolPolicy" data-value="full_auto">Full Auto</button>
                  </div>
                </div>

                <div class="settings-row settings-row-stack" data-search-row data-setting-keys="aiToolAllowlist" data-search-keywords="tool allowlist raycast voigt_fit tng_spectra field_map survey export slurm permissions">
                  <div class="settings-row-top">
                    <div class="settings-row-text">
                      <div class="settings-row-title">Per-Tool Allowlist</div>
                      <div class="settings-row-sub">Enable or restrict individual scientific tools exposed to the agent runtime.</div>
                    </div>
                  </div>
                  <div class="settings-tool-grid" role="group" aria-label="Agent tool allowlist">
                    ${renderToolAllowlistChips()}
                  </div>
                </div>

                <div class="settings-ai-gov-grid">
                  <div class="settings-ai-field" data-search-row data-setting-keys="aiFallbackProvider" data-search-keywords="ai fallback provider chain">
                    <label class="settings-ai-label" for="cgs-ai-fallback">Fallback Provider</label>
                    <select id="cgs-ai-fallback" class="settings-select settings-ai-select" data-slot="ai-fallback-provider" aria-label="Fallback AI provider">
                      <option value="none">None (fail fast)</option>
                      <option value="anthropic">Anthropic</option>
                      <option value="openai">OpenAI</option>
                      <option value="gemini">Google Gemini</option>
                      <option value="openrouter">OpenRouter</option>
                      <option value="ollama">Local Ollama / Custom</option>
                    </select>
                  </div>

                  <div class="settings-ai-field" data-search-row data-setting-keys="aiMaxToolSteps" data-search-keywords="ai agent max tool steps">
                    <label class="settings-ai-label" for="cgs-ai-max-steps">Max Tool Steps</label>
                    <input
                      id="cgs-ai-max-steps"
                      type="number"
                      class="settings-text-input mono"
                      data-slot="ai-max-steps"
                      min="1"
                      max="5"
                      step="1"
                      value="5"
                      aria-label="Maximum tool steps per run"
                    />
                  </div>

                  <div class="settings-ai-field" data-search-row data-setting-keys="aiTokenBudget" data-search-keywords="ai agent token budget cap">
                    <label class="settings-ai-label" for="cgs-ai-token-budget">Token Budget Cap</label>
                    <input
                      id="cgs-ai-token-budget"
                      type="number"
                      class="settings-text-input mono"
                      data-slot="ai-token-budget"
                      min="2048"
                      max="200000"
                      step="1024"
                      value="32000"
                      aria-label="Agent token budget cap"
                    />
                  </div>
                </div>
              </div>

              <!-- 5d. External Agent / MCP Bridge -->
              <div class="settings-diag-card settings-diag-card-wide settings-mcp-card" data-settings-section="MCP Bridge" data-search-row data-search-keywords="mcp external agent bridge orca claude code codex antigravity api ai tools copy config">
                <div class="settings-diag-head">
                  <div class="settings-ai-card-title-wrap">
                    <span class="settings-diag-title">External Agent / MCP Bridge</span>
                    <code class="settings-mcp-url mono" data-slot="ai-tools-url">GET /api/ai/tools</code>
                  </div>
                  <button type="button" class="mini-pill-btn" data-action="copy-mcp-config">Copy Config</button>
                </div>
                <pre class="settings-mcp-pre mono" data-slot="ai-mcp-snippet"></pre>
              </div>

              <!-- 5e. Built-in Ask Endpoint Status -->
              <div class="settings-diag-card settings-diag-card-wide" data-diag-card="chat">
                <div class="settings-diag-head">
                  <span class="settings-diag-title">Built-in Ask Endpoint Status</span>
                  <span class="settings-status-pill" data-diag="chat-mode">Checking...</span>
                </div>
                <div class="settings-diag-meta mono" data-diag="chat-model">Model: —</div>
                <div class="settings-quota-wrap">
                  <div class="settings-quota-labels mono">
                    <span>Daily Quota</span>
                    <span data-diag="chat-quota-text">—</span>
                  </div>
                  <div class="settings-quota-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-diag="chat-quota-bar-wrap">
                    <div class="settings-quota-fill" data-diag="chat-quota-fill" style="width:0%"></div>
                  </div>
                  <div class="settings-diag-sub mono" data-diag="chat-global-text">Global daily usage: —</div>
                </div>
              </div>
            </section>

            <!-- 9. Keyboard Shortcuts -->
            <section id="cgs-settings-panel-shortcuts" class="settings-pane" data-settings-pane="shortcuts" role="tabpanel" aria-labelledby="cgs-settings-tab-shortcuts" hidden>
              <div class="settings-pane-head settings-pane-head-row">
                <div>
                  <h3 class="settings-pane-title">Keyboard Shortcuts</h3>
                  <p class="settings-pane-desc">Navigation, 3D camera, spectra analysis, and workspace hotkeys.</p>
                </div>
                <button type="button" class="mini-pill-btn" data-action="open-shortcuts">
                  Popout Reference <kbd class="kbd" style="margin-left:4px;">?</kbd>
                </button>
              </div>

              <div class="settings-group settings-shortcuts-table-wrap">
                <table class="settings-shortcuts-table" aria-label="Keyboard shortcuts">
                  <thead>
                    <tr>
                      <th scope="col">Group</th>
                      <th scope="col">Action</th>
                      <th scope="col">Keys</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${renderShortcutTableRows()}
                  </tbody>
                </table>
              </div>

            </section>
          </div>
        </div>
      </div>
    `;
  }

  private bindEvents(): void {
    // Capture phase: a control marked aria-disabled by applyControlRules never acts.
    this.listen(
      this.el,
      'click',
      (e) => {
        if ((e.target as Element | null)?.closest?.('[aria-disabled="true"]')) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      },
      true,
    );
    this.listen(this.el, 'keydown', (e) => {
      this.handleScopedEscapeEvent(e);
      if (e.altKey || e.shiftKey || e.isComposing) return;
      const mod = e.ctrlKey || e.metaKey;
      const typing = (e.target as Element | null)?.closest?.('input, select, textarea');
      if (mod ? e.key.toLowerCase() === 'f' : e.key === '/' && !typing) {
        e.preventDefault();
        e.stopPropagation();
        this.focusSearch();
      }
    });

    this.listen(this.el.querySelector('[data-action="close-settings"]'), 'click', () => {
      this.close();
    });

    // Search input
    const searchInput = this.el.querySelector<HTMLInputElement>('[data-slot="settings-search"]');
    this.listen(searchInput, 'input', () => {
      if (searchInput) this.setSearchQuery(searchInput.value);
    });
    this.listen(this.el.querySelector('[data-action="clear-search"]'), 'click', () => {
      this.setSearchQuery('');
      searchInput?.focus();
    });
    this.listen(this.el.querySelector('[data-action="clear-search-banner"]'), 'click', () => {
      this.setSearchQuery('');
      searchInput?.focus();
    });

    this.listen(this.el.querySelector('[data-action="show-modified"]'), 'click', (e) => {
      const on = (e.currentTarget as HTMLElement).getAttribute('aria-pressed') === 'true';
      uisfx.play('select');
      this.setSearchQuery(on ? '' : '@modified');
    });

    // Left-rail navigation (keyboard roving handled by bindRovingTablist on open)
    const navBtns = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-settings-nav]'));
    navBtns.forEach((btn) => {
      this.listen(btn, 'click', () => {
        const tab = btn.dataset.settingsNav as SettingsCategoryId | undefined;
        if (tab && CATEGORY_ORDER.includes(tab)) {
          uisfx.play('select');
          this.setTab(tab);
        }
      });
    });

    // Boolean switches
    this.el.querySelectorAll<HTMLButtonElement>('[data-setting]').forEach((btn) => {
      this.listen(btn, 'click', () => {
        const key = btn.dataset.setting as keyof StudioSettings | undefined;
        if (!key) return;
        const cur = settingsStore.get();
        const next = key === 'rendererPreference' ? !webGpuOverlayAllowed(cur) : !cur[key];
        if (key !== 'soundEnabled') {
          uisfx.play(next ? 'toggle-on' : 'toggle-off');
        }
        settingsStore.update(
          key === 'rendererPreference' ? { rendererPreference: next ? 'auto' : 'webgl2' } : ({ [key]: next } as Partial<StudioSettings>),
        );
      });
    });

    // Workspace switches (StudioStore-backed)
    this.el.querySelectorAll<HTMLButtonElement>('[data-workspace-setting]').forEach((btn) => {
      this.listen(btn, 'click', () => {
        if (btn.dataset.workspaceSetting === 'swapPanes') {
          const next = store.toggleSwapPanes();
          uisfx.play(next ? 'toggle-on' : 'toggle-off');
        }
      });
    });

    this.bindBackendsEvents();
    const envsHost = this.el.querySelector<HTMLElement>('[data-slot="managed-envs"]');
    if (envsHost) this.managedEnvs = new ManagedEnvsSection(envsHost, (title, detail) => this.opts.onNotify?.(title, detail));

    // Segmented controls
    this.el.querySelectorAll<HTMLButtonElement>('[data-setting-seg]').forEach((btn) => {
      this.listen(btn, 'click', () => {
        const key = btn.dataset.settingSeg;
        const val = btn.dataset.value;
        if (!key || val === undefined) return;
        uisfx.play('select');

        switch (key) {
          case 'experienceMode':
            settingsStore.update({ experienceMode: val as ExperienceMode });
            break;
          case 'gpuTier':
            settingsStore.update({ gpuTier: val as GpuTierChoice });
            break;
          case 'tooltipDelayMs':
            settingsStore.update({ tooltipDelayMs: Number(val) as TooltipDelayMs });
            break;
          case 'themePreference':
            settingsStore.update({ themePreference: val as ThemePreference });
            break;
          case 'accentTheme':
            settingsStore.update({ accentTheme: val as AccentThemeId });
            break;
          case 'workspaceLayoutPreset':
            settingsStore.update({ workspaceLayoutPreset: val as WorkspaceLayoutPreset });
            break;
          case 'brandLogo':
            settingsStore.update({ brandLogo: val as BrandLogoId });
            break;
          case 'iconStyle':
            settingsStore.update({ iconStyle: val as IconStyleId });
            break;
          case 'mathTypography':
            settingsStore.update({ mathTypography: val as MathTypographyMode });
            break;
          case 'uiDensity':
            settingsStore.update({ uiDensity: val as UiDensityMode });
            break;
          case 'fontScale':
            settingsStore.update({ fontScale: Number(val) as FontScalePct });
            break;
          case 'defaultScale':
            settingsStore.update({ defaultScale: val as ScaleId });
            break;
          case 'svoBrickBudgetMb':
            settingsStore.update({ svoBrickBudgetMb: Number(val) as SvoBrickBudgetMb });
            break;
          case 'fpsCap':
            settingsStore.update({ fpsCap: Number(val) as FpsCapOption });
            break;
          case 'defaultCameraProjection':
            settingsStore.update({ defaultCameraProjection: val as CameraProjectionMode });
            break;
          case 'lsfMode':
            settingsStore.update({ lsfMode: val as LsfMode });
            break;
          case 'velocityFrame':
            settingsStore.update({ velocityFrame: val as VelocityFrame });
            break;
          case 'ionizationTable':
            settingsStore.update({ ionizationTable: val as IonizationTableId });
            break;
          case 'continuumOrder':
            settingsStore.update({ continuumOrder: Number(val) as ContinuumOrder });
            break;
          case 'cosmologyPreset':
            settingsStore.update({ cosmologyPreset: val as CosmologyPreset });
            break;
          case 'cacheQuotaMb':
            this.setCacheQuota(Number(val) as CacheQuotaMb);
            break;
          case 'aiProvider':
            this.selectAiProvider(val as AiProviderId);
            break;
          case 'aiToolPolicy':
            settingsStore.update({ aiToolPolicy: val as AiToolPolicy });
            break;
        }
      });
    });

    // Multi-provider profile cards
    this.el.querySelectorAll<HTMLButtonElement>('[data-ai-provider-card]').forEach((card) => {
      this.listen(card, 'click', () => {
        const nextProvider = card.dataset.aiProviderCard as AiProviderId;
        if (!nextProvider) return;
        uisfx.play('select');
        this.selectAiProvider(nextProvider);
      });
    });

    // Model preset selector -> updates active provider profile modelId
    const presetSel = this.el.querySelector<HTMLSelectElement>('[data-slot="ai-model-preset"]');
    this.listen(presetSel, 'change', () => {
      if (!presetSel) return;
      if (presetSel.value === '__custom__') {
        const modelInput = this.el.querySelector<HTMLInputElement>('[data-setting-input="aiModelId"]');
        modelInput?.focus();
        modelInput?.select();
        return;
      }
      uisfx.play('select');
      const cur = settingsStore.get();
      settingsStore.updateAiProviderProfile(cur.aiProvider, { modelId: presetSel.value });
    });

    // Reset Base URL to provider default
    this.listen(this.el.querySelector('[data-action="reset-ai-url"]'), 'click', () => {
      const cur = settingsStore.get();
      const defUrl = AI_PROVIDER_DEFAULTS[cur.aiProvider].baseUrl;
      uisfx.play('select');
      this.setAiUrlHint('');
      settingsStore.updateAiProviderProfile(cur.aiProvider, { baseUrl: defUrl });
    });

    // Reasoning effort segmented buttons
    this.el.querySelectorAll<HTMLButtonElement>('[data-ai-effort]').forEach((btn) => {
      this.listen(btn, 'click', () => {
        if (btn.getAttribute('aria-disabled') === 'true') return;
        const effort = btn.dataset.aiEffort as AiReasoningEffort;
        if (!effort) return;
        uisfx.play('select');
        const cur = settingsStore.get();
        settingsStore.updateAiProviderProfile(cur.aiProvider, { reasoningEffort: effort });
      });
    });

    // Temperature & Max Output Tokens
    const tempInput = this.el.querySelector<HTMLInputElement>('[data-slot="ai-temperature"]');
    this.listen(tempInput, 'change', () => {
      if (!tempInput) return;
      const cur = settingsStore.get();
      if (tempInput.readOnly || tempInput.getAttribute('aria-disabled') === 'true') {
        const activeProfile = cur.aiProfiles[cur.aiProvider];
        const caps = getAiModelCapabilities(cur.aiProvider, activeProfile?.modelId ?? '');
        tempInput.value = String(
          caps.fixedTemperature !== null ? caps.fixedTemperature : (activeProfile?.temperature ?? 0.2),
        );
        return;
      }
      const n = parseFiniteInputNumber(tempInput.value);
      if (n !== null) {
        settingsStore.updateAiProviderProfile(cur.aiProvider, { temperature: n });
      }
      const next = settingsStore.get();
      tempInput.value = String(next.aiProfiles[next.aiProvider]?.temperature ?? 0.2);
    });
    const maxTokInput = this.el.querySelector<HTMLInputElement>('[data-slot="ai-max-tokens"]');
    this.listen(maxTokInput, 'change', () => {
      if (!maxTokInput) return;
      const cur = settingsStore.get();
      const n = parseFiniteInputNumber(maxTokInput.value);
      if (n !== null) {
        settingsStore.updateAiProviderProfile(cur.aiProvider, { maxOutputTokens: n });
      }
      const next = settingsStore.get();
      maxTokInput.value = String(next.aiProfiles[next.aiProvider]?.maxOutputTokens ?? 4096);
    });

    // Tool allowlist checkboxes
    this.el.querySelectorAll<HTMLInputElement>('[data-ai-tool-toggle]').forEach((cb) => {
      this.listen(cb, 'change', () => {
        const toolId = cb.dataset.aiToolToggle as AiToolId;
        if (!toolId) return;
        uisfx.play(cb.checked ? 'toggle-on' : 'toggle-off');
        settingsStore.setAiToolAllowed(toolId, cb.checked);
      });
    });

    // Fallback provider, max tool steps, token budget
    const fallbackSel = this.el.querySelector<HTMLSelectElement>('[data-slot="ai-fallback-provider"]');
    this.listen(fallbackSel, 'change', () => {
      if (!fallbackSel) return;
      uisfx.play('select');
      settingsStore.update({
        aiFallbackProvider: fallbackSel.value as AiFallbackProviderId,
      });
    });
    const maxStepsInput = this.el.querySelector<HTMLInputElement>('[data-slot="ai-max-steps"]');
    this.listen(maxStepsInput, 'change', () => {
      if (!maxStepsInput) return;
      const n = parseFiniteInputNumber(maxStepsInput.value);
      if (n !== null) {
        settingsStore.update({ aiMaxToolSteps: n });
      }
      maxStepsInput.value = String(settingsStore.get().aiMaxToolSteps);
    });
    const tokenBudgetInput = this.el.querySelector<HTMLInputElement>('[data-slot="ai-token-budget"]');
    this.listen(tokenBudgetInput, 'change', () => {
      if (!tokenBudgetInput) return;
      const n = parseFiniteInputNumber(tokenBudgetInput.value);
      if (n !== null) {
        settingsStore.update({ aiTokenBudget: n });
      }
      tokenBudgetInput.value = String(settingsStore.get().aiTokenBudget);
    });

    // Test Connection button
    this.listen(this.el.querySelector('[data-action="test-ai-connection"]'), 'click', () => {
      uisfx.play('click');
      void this.testAiProviderConnection();
    });

    // Copy MCP / External Agent config snippet
    this.listen(this.el.querySelector('[data-action="copy-mcp-config"]'), 'click', async () => {
      const btn = this.el.querySelector<HTMLButtonElement>('[data-action="copy-mcp-config"]');
      const snippet = buildMcpBridgeSnippet(resolveAiToolsEndpointUrl(), settingsStore.get());
      const copied = await this.writeClipboardText(snippet);
      if (this.destroyed) return;
      if (copied) {
        uisfx.play('select');
        if (btn && this.openState) {
          this.flashCopyButtonFeedback(btn, 'Copied!', 'Copy Config', 1500);
        }
        this.opts.onNotify?.('MCP config copied', 'Ready to paste into Orca, Claude Code, Codex, or Antigravity');
      } else {
        this.opts.onNotify?.('Copy failed', 'Select and copy the JSON snippet directly');
      }
    });

    // Range sliders
    this.el.querySelectorAll<HTMLInputElement>('[data-setting-range]').forEach((input) => {
      this.listen(input, 'input', () => {
        const key = input.dataset.settingRange;
        const parsed = parseFiniteInputNumber(input.value);
        if (parsed !== null) {
          const bounded = clampToInputBounds(input, parsed);
          if (key === 'defaultSpectraSplitPct') {
            settingsStore.update({ defaultSpectraSplitPct: bounded });
          } else if (key === 'viewportExposure') {
            settingsStore.update({ viewportExposure: bounded });
          } else if (key === 'uiBrightness') {
            settingsStore.update({ uiBrightness: bounded / 100 });
          } else if (key === 'terminalFontSize') {
            settingsStore.update({ terminalFontSize: bounded });
          } else if (key === 'terminalHeightPx') {
            settingsStore.update({ terminalHeightPx: bounded });
          }
        }
        const next = settingsStore.get();
        if (key === 'defaultSpectraSplitPct') {
          input.value = String(next.defaultSpectraSplitPct);
        } else if (key === 'viewportExposure') {
          input.value = String(next.viewportExposure);
        } else if (key === 'uiBrightness') {
          input.value = String(Math.round(next.uiBrightness * 100));
        } else if (key === 'terminalFontSize') {
          input.value = String(next.terminalFontSize);
        } else if (key === 'terminalHeightPx') {
          input.value = String(next.terminalHeightPx);
        }
      });
    });

    // Select dropdowns
    this.el.querySelectorAll<HTMLSelectElement>('[data-setting-select]').forEach((sel) => {
      this.listen(sel, 'change', () => {
        const key = sel.dataset.settingSelect;
        if (key === 'defaultInstrument') {
          uisfx.play('select');
          settingsStore.update({ defaultInstrument: sel.value as InstrumentPreset });
        }
      });
    });

    // Text inputs
    this.el.querySelectorAll<HTMLInputElement>('[data-setting-input]').forEach((input) => {
      this.listen(input, 'change', () => {
        const key = input.dataset.settingInput;
        if (key === 'slurmPartition') {
          settingsStore.update({ slurmPartition: input.value });
          input.value = settingsStore.get().slurmPartition;
        } else if (key === 'aiBaseUrl') {
          const cur = settingsStore.get();
          const defUrl = AI_PROVIDER_DEFAULTS[cur.aiProvider].baseUrl;
          const sanitized = sanitizeBaseUrl(input.value, '');
          if (!sanitized) {
            this.setAiUrlHint('Invalid URL (must be credential-free http:// or https://). Restored previous value.');
            input.value = cur.aiProfiles[cur.aiProvider]?.baseUrl ?? defUrl;
            return;
          }
          this.setAiUrlHint('');
          settingsStore.updateAiProviderProfile(cur.aiProvider, { baseUrl: sanitized });
        } else if (key === 'aiModelId') {
          const cur = settingsStore.get();
          settingsStore.updateAiProviderProfile(cur.aiProvider, { modelId: input.value });
          input.value = settingsStore.get().aiModelId;
        }
      });
    });

    // Number inputs
    this.el.querySelectorAll<HTMLInputElement>('[data-setting-number]').forEach((input) => {
      this.listen(input, 'change', () => {
        const key = input.dataset.settingNumber;
        if (key === 'slurmCores') {
          const n = parseFiniteInputNumber(input.value);
          if (n !== null) {
            settingsStore.update({ slurmCores: n });
          }
          input.value = String(settingsStore.get().slurmCores);
        }
      });
    });

    // TNG API key session controls
    const tngInput = this.el.querySelector<HTMLInputElement>('[data-slot="tng-key-input"]');
    const tngRemember = this.el.querySelector<HTMLInputElement>('[data-slot="tng-remember-session"]');
    this.listen(tngRemember, 'change', () => {
      if (!tngRemember) return;
      setTngRememberSessionEnabled(tngRemember.checked);
      this.syncKeyBadges();
      if (this.openState) void this.refreshDiagnostics();
    });
    this.listen(this.el.querySelector('[data-action="save-tng-key"]'), 'click', () => {
      if (!tngInput) return;
      const saved = setTngSessionApiKey(tngInput.value, tngRemember?.checked ?? true);
      tngInput.value = '';
      uisfx.play('select');
      if (saved) {
        settingsStore.update({ aiUseServerEnv: false });
        this.opts.onNotify?.(
          'IllustrisTNG API key saved',
          (tngRemember?.checked ?? true)
            ? 'Saved in browser localStorage across sessions'
            : 'Stored for this browser tab session only',
        );
      } else {
        this.opts.onNotify?.('IllustrisTNG key cleared', 'Input was empty or invalid');
      }
      this.syncKeyBadges();
      void this.refreshDiagnostics();
    });
    this.listen(this.el.querySelector('[data-action="clear-tng-key"]'), 'click', () => {
      setTngSessionApiKey('');
      this.resetTngKeyInputState();
      uisfx.play('select');
      this.opts.onNotify?.('IllustrisTNG API key forgotten', 'Removed from browser storage');
      this.syncKeyBadges();
      void this.refreshDiagnostics();
    });

    // Wave 84E: Offline Data Packs & Local Cache controls
    const preferLocalBtn = this.el.querySelector<HTMLButtonElement>(
      '[data-offline-setting="preferLocalPacks"]',
    );
    this.listen(preferLocalBtn, 'click', () => {
      const next = !getPreferLocalOfflinePacks();
      setPreferLocalOfflinePacks(next);
      uisfx.play(next ? 'toggle-on' : 'toggle-off');
      this.syncOfflineDataPacksUI();
      this.opts.onNotify?.(
        next ? 'Local offline packs preferred' : 'On-demand remote archive enabled',
        next
          ? 'Remote Hugging Face fetch will be skipped when a local pack exists'
          : 'Remote archive streaming permitted when needed',
      );
      void this.refreshDiagnostics();
    });

    this.listen(this.el.querySelector('[data-action="copy-offline-pack-cli"]'), 'click', async () => {
      const btn = this.el.querySelector<HTMLButtonElement>('[data-action="copy-offline-pack-cli"]');
      const copied = await this.writeClipboardText(OFFLINE_PACK_CLI_COMMAND);
      if (this.destroyed) return;
      if (copied) {
        uisfx.play('select');
        if (btn && this.openState) {
          this.flashCopyButtonFeedback(btn, 'Copied', 'Copy Command', 1500);
        }
        this.opts.onNotify?.('CLI command copied', OFFLINE_PACK_CLI_COMMAND);
      } else {
        this.opts.onNotify?.('Copy failed', 'Select and copy the pack verification command directly');
      }
    });

    this.listen(this.el.querySelector('[data-action="clear-browser-dataset-cache"]'), 'click', () => {
      const result = clearBrowserDatasetMetadataCache();
      uisfx.play('select');
      const totalItems = result.memoryEntries + result.storageKeysRemoved;
      const detail =
        totalItems > 0
          ? `Cleared ${result.memoryEntries} in-memory entries (${formatByteCount(result.memoryBytes)}) and ${result.storageKeysRemoved} stored metadata keys`
          : 'Browser dataset metadata cache was already empty';
      this.opts.onNotify?.('Dataset metadata cache cleared', detail);
      this.syncOfflineDataPacksUI();
      void this.refreshDiagnostics();
    });

    // BYO-AI key storage controls (per-provider)
    const aiKeyInput = this.el.querySelector<HTMLInputElement>('[data-slot="ai-key-input"]');
    const toggleKeyVisBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-ai-key-vis"]');
    this.listen(toggleKeyVisBtn, 'click', () => {
      this.aiKeyVisible = !this.aiKeyVisible;
      if (aiKeyInput) {
        aiKeyInput.type = this.aiKeyVisible ? 'text' : 'password';
      }
      if (toggleKeyVisBtn) {
        toggleKeyVisBtn.textContent = this.aiKeyVisible ? 'Hide' : 'Show';
        toggleKeyVisBtn.setAttribute('aria-pressed', String(this.aiKeyVisible));
      }
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ai-key-mode]').forEach((btn) => {
      this.listen(btn, 'click', () => {
        const mode = btn.dataset.aiKeyMode as AiKeyStorageMode;
        if (mode !== 'session' && mode !== 'device') return;
        const provider = settingsStore.get().aiProvider;
        setAiKeyStorageMode(provider, mode);
        uisfx.play('select');
        this.syncKeyBadges();
      });
    });

    this.listen(this.el.querySelector('[data-action="save-ai-key"]'), 'click', () => {
      if (!aiKeyInput) return;
      const provider = settingsStore.get().aiProvider;
      const mode = getAiKeyStorageMode(provider);
      const saved = setAiProviderApiKey(provider, aiKeyInput.value, mode);
      this.resetAiKeyInputState();
      uisfx.play('select');
      if (saved) {
        settingsStore.update({ aiUseServerEnv: false });
        this.opts.onNotify?.(
          `${AI_PROVIDER_DEFAULTS[provider].shortLabel} API key saved`,
          mode === 'device'
            ? 'Remembered on this device (excluded from JSON exports)'
            : 'Stored for this browser session only',
        );
      } else {
        this.opts.onNotify?.('API key rejected or empty', 'No key saved (keys must have no spaces or control characters)');
      }
      this.syncKeyBadges();
    });

    this.listen(this.el.querySelector('[data-action="clear-ai-key"]'), 'click', () => {
      const provider = settingsStore.get().aiProvider;
      clearAiProviderApiKey(provider);
      this.resetAiKeyInputState();
      uisfx.play('select');
      this.opts.onNotify?.(
        `${AI_PROVIDER_DEFAULTS[provider].shortLabel} API key cleared`,
        'Removed from memory, sessionStorage, and localStorage',
      );
      this.syncKeyBadges();
    });

    // Zero-Friction AI Auth: Detect Local Providers + OpenRouter OAuth PKCE
    this.listen(this.el.querySelector('[data-action="detect-local-ai"]'), 'click', () => {
      uisfx.play('click');
      void this.runLocalProviderDetection();
    });
    this.listen(this.el.querySelector('[data-action="openrouter-oauth-signin"]'), 'click', () => {
      uisfx.play('select');
      void this.startOpenRouterOAuth();
    });
    this.listen(this.el.querySelector('[data-action="use-detected-ollama"]'), 'click', () => {
      const firstModel = this.lastDetected?.ollama.models[0] || AI_PROVIDER_DEFAULTS.ollama.modelId;
      uisfx.play('select');
      this.abortAiTestProbe();
      this.resetAiKeyInputState();
      settingsStore.update({
        aiProvider: 'ollama',
        aiBaseUrl: AI_PROVIDER_DEFAULTS.ollama.baseUrl,
        aiModelId: firstModel,
        aiUseServerEnv: false,
      });
      this.opts.onNotify?.('Switched to Local Ollama', `Model set to ${firstModel}`);
    });
    this.listen(this.el.querySelector('[data-slot="ai-auth-discovery-summary"]'), 'click', (ev) => {
      const target = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>(
        '[data-action="use-detected-provider"]',
      );
      if (!target) return;
      const candidateId = target.dataset.candidateId ?? '';
      const candidate = this.lastDiscoverySummary?.candidates.find((c) => c.id === candidateId);
      if (!candidate || !candidate.oneClickSelectable || !candidate.ready) return;
      uisfx.play('select');
      this.abortAiTestProbe();
      this.resetAiKeyInputState();
      const patch = resolveDetectedProviderPatch(candidate);
      settingsStore.update(patch);
      this.opts.onNotify?.(
        `Switched to ${candidate.label}`,
        candidate.sourceKind === 'env_key'
          ? `Active provider set to ${AI_PROVIDER_DEFAULTS[candidate.providerId].shortLabel} (Server Env)`
          : `Active provider set to ${AI_PROVIDER_DEFAULTS[candidate.providerId].shortLabel}`,
      );
    });

    // Export / Import JSON
    this.listen(this.el.querySelector('[data-action="export-settings"]'), 'click', () => {
      uisfx.play('click');
      const json = settingsStore.exportJson();
      const blob = new Blob([json], { type: 'application/json' });
      triggerBlobDownload(blob, 'halosight-settings.json');
      this.opts.onNotify?.('Settings exported', 'Non-secret preferences saved as JSON');
    });

    const importInput = this.el.querySelector<HTMLInputElement>('[data-slot="settings-import-input"]');
    this.listen(this.el.querySelector('[data-action="import-settings"]'), 'click', () => {
      importInput?.click();
    });
    this.listen(importInput, 'change', async () => {
      if (!importInput) return;
      const file = importInput.files?.[0];
      importInput.value = '';
      if (!file) return;
      if (typeof file.size === 'number' && file.size > 5 * 1024 * 1024) {
        this.opts.onNotify?.('Import failed', 'Settings file exceeds 5 MB limit');
        return;
      }
      try {
        const text = await file.text();
        if (this.destroyed) return;
        if (text.length > 5 * 1024 * 1024) {
          this.opts.onNotify?.('Import failed', 'Settings file exceeds 5 MB limit');
          return;
        }
        const res = settingsStore.importJson(text);
        if (res.ok) {
          uisfx.play('select');
          const imported = settingsStore.get();
          if (res.appliedKeys.includes('cacheQuotaMb')) {
            void syncServerCacheQuota(imported.cacheQuotaMb).then(() => {
              if (!this.destroyed && this.openState) void this.refreshDiagnostics();
            });
          }
          if (res.appliedKeys.includes('backendModeByToolkit')) {
            void this.syncImportedBackendModes(imported.backendModeByToolkit);
          }
          this.opts.onNotify?.('Settings imported', `Applied ${res.appliedKeys.length} preferences`);
        } else {
          this.opts.onNotify?.('Import failed', res.error ?? 'Invalid settings JSON');
        }
      } catch {
        if (!this.destroyed) {
          this.opts.onNotify?.('Import failed', 'Could not read selected file');
        }
      }
    });

    // Navigation shortcuts & diagnostics refresh & reset
    this.listen(this.el.querySelector('[data-action="open-shortcuts"]'), 'click', () => {
      this.close({ silent: true });
      this.opts.onOpenShortcuts?.();
    });

    this.listen(this.el.querySelector('[data-action="open-tng-tab"]'), 'click', () => {
      this.close({ silent: true });
      this.opts.onOpenTngApiTab?.();
    });

    this.el.querySelectorAll('[data-action="refresh-diag"]').forEach((btn) => {
      this.listen(btn, 'click', () => {
        uisfx.play('click');
        void this.refreshDiagnostics();
      });
    });

    this.listen(this.el.querySelector('[data-action="reset-display"]'), 'click', () => {
      uisfx.play('select');
      if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent(RESET_DISPLAY_EVENT));
      }
      this.opts.onNotify?.('Display settings restored to defaults');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-action="reset-settings"]').forEach((btn) => {
      this.listen(btn, 'click', () => {
        if (btn.dataset.resetArmed !== 'true') {
          if (!btn.dataset.origLabel) {
            btn.dataset.origLabel = btn.textContent?.trim() || 'Reset Defaults';
          }
          btn.dataset.resetArmed = 'true';
          btn.textContent = 'Click again to confirm reset';
          btn.classList.add('is-armed');
          const prevTimer = this.resetConfirmTimers.get(btn);
          if (prevTimer !== undefined) {
            this.clearTimeoutSafe(prevTimer);
          }
          const timer = this.setTimeoutSafe(() => {
            this.disarmResetButton(btn);
          }, 4000);
          this.resetConfirmTimers.set(btn, timer);
          uisfx.play('click');
          this.opts.onNotify?.('Confirm reset', 'Click Reset again within 4s to restore all defaults');
          return;
        }
        this.disarmResetButtons();
        uisfx.play('select');
        settingsStore.reset();
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent(RESET_DISPLAY_EVENT));
        }
        store.patch({ swapPanes: false });
        setPreferLocalOfflinePacks(true);
        this.syncOfflineDataPacksUI();
        this.resetBackendModes();
        void syncServerCacheQuota(settingsStore.get().cacheQuotaMb).then(() => {
          if (!this.destroyed && this.openState) void this.refreshDiagnostics();
        });
        this.opts.onNotify?.('Settings restored to defaults', 'All categories reset');
      });
    });
  }

  private disarmResetButton(btn: HTMLButtonElement): void {
    const timer = this.resetConfirmTimers?.get(btn);
    if (timer !== undefined) {
      this.clearTimeoutSafe(timer);
      this.resetConfirmTimers.delete(btn);
    }
    delete btn.dataset.resetArmed;
    btn.classList.remove('is-armed');
    if (btn.dataset.origLabel) {
      btn.textContent = btn.dataset.origLabel;
    }
  }

  private disarmResetButtons(): void {
    if (this.resetConfirmTimers) {
      for (const [btn, timer] of this.resetConfirmTimers) {
        this.clearTimeoutSafe(timer);
        delete btn.dataset.resetArmed;
        btn.classList.remove('is-armed');
        if (btn.dataset.origLabel) {
          btn.textContent = btn.dataset.origLabel;
        }
      }
      this.resetConfirmTimers.clear();
    }
    this.el?.querySelectorAll?.<HTMLButtonElement>('[data-action="reset-settings"]')?.forEach((btn) => {
      delete btn.dataset.resetArmed;
      btn.classList.remove('is-armed');
      if (btn.dataset.origLabel) {
        btn.textContent = btn.dataset.origLabel;
      }
    });
  }

  private clearAllCopyButtonTimers(): void {
    if (!this.copyBtnTimers) return;
    for (const [btn, timer] of this.copyBtnTimers.entries()) {
      this.clearTimeoutSafe(timer);
      if (btn.dataset.origLabel) {
        btn.textContent = btn.dataset.origLabel;
      }
      btn.classList.remove('is-copied');
    }
    this.copyBtnTimers.clear();
  }

  private async writeClipboardText(text: string): Promise<boolean> {
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to execCommand fallback
      }
    }
    if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
      let ta: HTMLTextAreaElement | null = null;
      try {
        ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        ta.style.pointerEvents = 'none';
        document.body?.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        return Boolean(ok);
      } catch {
        return false;
      } finally {
        ta?.remove();
      }
    }
    return false;
  }

  private flashCopyButtonFeedback(
    btn: HTMLButtonElement,
    copiedLabel: string,
    fallbackOrig: string,
    durationMs: number,
  ): void {
    if (this.destroyed || !this.openState) return;
    if (!btn.dataset.origLabel) {
      btn.dataset.origLabel = btn.textContent?.trim() || fallbackOrig;
    }
    const prevTimer = this.copyBtnTimers.get(btn);
    if (prevTimer !== undefined) {
      this.clearTimeoutSafe(prevTimer);
    }
    btn.textContent = copiedLabel;
    btn.classList.add('is-copied');
    const timer = this.setTimeoutSafe(() => {
      this.copyBtnTimers.delete(btn);
      if (this.destroyed) return;
      btn.textContent = btn.dataset.origLabel || fallbackOrig;
      btn.classList.remove('is-copied');
    }, durationMs);
    this.copyBtnTimers.set(btn, timer);
  }

  private abortBackendsProbe(): void {
    this.backendsAbort?.abort();
    this.backendsAbort = null;
    this.backendsLoading = false;
    const refreshBtn = this.el?.querySelector?.<HTMLButtonElement>('[data-action="refresh-backends"]');
    if (refreshBtn) refreshBtn.disabled = false;
  }

  private abortDetectProbe(): void {
    const wasProbing = this.detectAbort !== null;
    this.detectAbort?.abort();
    this.detectAbort = null;
    const detectBtn = this.el?.querySelector?.<HTMLButtonElement>('[data-action="detect-local-ai"]');
    if (detectBtn) detectBtn.disabled = false;
    if (wasProbing) {
      const statusEl = this.el?.querySelector?.<HTMLElement>('[data-slot="ai-detect-status"]');
      if (statusEl && statusEl.textContent?.startsWith('Probing ')) {
        statusEl.textContent = '';
      }
      this.renderAuthDiscoverySummary?.(false);
    }
  }

  private abortDesktopOAuth(): void {
    const listenerId = this.desktopOAuthListenerId;
    if (!listenerId) return;
    this.desktopOAuthListenerId = null;
    void cancelDesktopOpenRouterOAuthListener(listenerId);
  }

  private resetTngKeyInputState(): void {
    const tngInput = this.el?.querySelector?.<HTMLInputElement>('[data-slot="tng-key-input"]');
    if (tngInput) {
      tngInput.value = '';
    }
  }

  private resetAiKeyInputState(): void {
    const aiKeyInput = this.el?.querySelector?.<HTMLInputElement>('[data-slot="ai-key-input"]');
    const toggleKeyVisBtn = this.el?.querySelector?.<HTMLButtonElement>(
      '[data-action="toggle-ai-key-vis"]',
    );
    this.aiKeyVisible = false;
    if (aiKeyInput) {
      aiKeyInput.value = '';
      aiKeyInput.type = 'password';
    }
    if (toggleKeyVisBtn) {
      toggleKeyVisBtn.textContent = 'Show';
      toggleKeyVisBtn.setAttribute('aria-pressed', 'false');
    }
  }

  private abortAiTestProbe(): void {
    this.aiTestAbort?.abort();
    this.aiTestAbort = null;
    const btn = this.el?.querySelector?.<HTMLButtonElement>('[data-action="test-ai-connection"]');
    if (btn) btn.disabled = false;
  }

  private setAiUrlHint(msg: string): void {
    const hint = this.el.querySelector<HTMLElement>('[data-slot="ai-url-hint"]');
    if (!hint) return;
    hint.textContent = msg;
    hint.hidden = !msg;
  }

  private setAiTestFeedback(text: string, tone: 'idle' | 'pending' | 'ok' | 'err'): void {
    const el = this.el.querySelector<HTMLElement>('[data-slot="ai-test-result"]');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-ok', tone === 'ok');
    el.classList.toggle('is-err', tone === 'err');
    el.classList.toggle('is-pending', tone === 'pending');
  }

  private async testAiProviderConnection(): Promise<void> {
    if (this.destroyed) return;
    this.aiTestAbort?.abort();
    const controller = new AbortController();
    this.aiTestAbort = controller;

    const btn = this.el.querySelector<HTMLButtonElement>('[data-action="test-ai-connection"]');
    if (btn) btn.disabled = true;
    this.setAiTestFeedback('Probing...', 'pending');

    const settings = settingsStore.get();
    const provider = settings.aiProvider;
    const profile = settings.aiProfiles[provider];
    const apiKey = getAiProviderApiKey(provider);
    const supportsServerEnv =
      provider === 'anthropic' ||
      provider === 'openai' ||
      provider === 'gemini' ||
      provider === 'openrouter';
    const useServerEnv = !apiKey && Boolean(settings.aiUseServerEnv) && supportsServerEnv;

    try {
      const res = await fetch(`${API_BASE}/api/ai/proxy/test`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          provider,
          model: profile.modelId,
          endpoint_url: profile.baseUrl,
          api_key: apiKey ?? undefined,
          ...(useServerEnv ? { use_server_env: true } : {}),
        }),
      });
      const raw = await res.json().catch(() => ({}));
      if (controller.signal.aborted || this.destroyed) return;
      const data = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as AiProxyTestPayload;

      if (!res.ok) {
        this.setAiTestFeedback(data.error || `HTTP ${res.status}`, 'err');
        return;
      }

      const lat = typeof data.latency_ms === 'number' && Number.isFinite(data.latency_ms) ? `${data.latency_ms} ms` : '';
      if (data.ok) {
        this.setAiTestFeedback(lat ? `${data.message || 'Connected'}, ${lat}` : (data.message || 'Connected'), 'ok');
      } else {
        const msg = data.message || data.status || 'Connection failed';
        this.setAiTestFeedback(lat && data.status !== 'missing_key' ? `${msg}, ${lat}` : msg, 'err');
      }
    } catch (err) {
      if (controller.signal.aborted || this.destroyed) return;
      this.setAiTestFeedback(err instanceof Error ? err.message : 'Probe failed', 'err');
    } finally {
      if (this.aiTestAbort === controller) {
        this.aiTestAbort = null;
        if (btn && !this.destroyed) btn.disabled = false;
      }
    }
  }

  private syncKeyBadges(): void {
    const hasTng = Boolean(getTngSessionApiKey());
    const clearTngBtn = this.el?.querySelector?.<HTMLButtonElement>('[data-action="clear-tng-key"]');
    if (clearTngBtn) clearTngBtn.hidden = !hasTng;
    const tngRemember = this.el?.querySelector?.<HTMLInputElement>('[data-slot="tng-remember-session"]');
    if (tngRemember) tngRemember.checked = isTngRememberSessionEnabled();

    const settings = settingsStore.get();
    const activeProvider = settings.aiProvider;
    const activeDef = AI_PROVIDER_DEFAULTS[activeProvider];
    const hasAi = Boolean(getAiProviderApiKey(activeProvider));
    const mode = getAiKeyStorageMode(activeProvider);
    const serverEnvAllowed = this.lastDetected?.server_env_allowed !== false;

    const aiBadge = this.el?.querySelector?.<HTMLElement>('[data-slot="ai-key-badge"]');
    if (aiBadge) {
      if (!activeDef.requiresKey && !hasAi) {
        aiBadge.textContent = 'Local (No Key)';
        aiBadge.classList.add('is-on');
        aiBadge.classList.remove('is-off');
      } else if (hasAi) {
        aiBadge.textContent = mode === 'device' ? 'Device Saved' : 'Session Key';
        aiBadge.classList.add('is-on');
        aiBadge.classList.remove('is-off');
      } else if (settings.aiUseServerEnv) {
        aiBadge.textContent = serverEnvAllowed ? 'Server Env' : 'Env Locked';
        aiBadge.classList.toggle('is-on', serverEnvAllowed);
        aiBadge.classList.toggle('is-off', !serverEnvAllowed);
      } else {
        aiBadge.textContent = 'No Key';
        aiBadge.classList.remove('is-on');
        aiBadge.classList.add('is-off');
      }
    }
    const clearAiBtn = this.el?.querySelector?.<HTMLButtonElement>('[data-action="clear-ai-key"]');
    if (clearAiBtn) clearAiBtn.hidden = !hasAi;

    this.el?.querySelectorAll?.<HTMLButtonElement>('[data-ai-key-mode]')?.forEach((btn) => {
      const isActive = btn.dataset.aiKeyMode === mode;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    });

    // Update per-provider card status indicators
    for (const p of AI_PROVIDER_ORDER) {
      const def = AI_PROVIDER_DEFAULTS[p];
      const pHasKey = Boolean(getAiProviderApiKey(p));
      const pMode = getAiKeyStorageMode(p);
      const pServerEnv =
        def.requiresKey &&
        !pHasKey &&
        p === activeProvider &&
        Boolean(settings.aiUseServerEnv);
      const dot = this.el?.querySelector?.<HTMLElement>(`[data-ai-provider-dot="${p}"]`);
      if (dot) {
        dot.classList.toggle('is-ready', pHasKey || !def.requiresKey || (pServerEnv && serverEnvAllowed));
      }
      const statusEl = this.el?.querySelector?.<HTMLElement>(`[data-ai-provider-status="${p}"]`);
      if (statusEl) {
        if (!def.requiresKey && !pHasKey) {
          statusEl.textContent = 'Local';
        } else if (pHasKey) {
          statusEl.textContent = pMode === 'device' ? 'Device key' : 'Session key';
        } else if (pServerEnv) {
          statusEl.textContent = serverEnvAllowed ? 'Server env' : 'Env locked';
        } else {
          statusEl.textContent = 'No key';
        }
      }
    }
    this.renderAuthDiscoverySummary?.(this.detectAbort !== null);
  }

  private syncAiProvidersUI(settings: StudioSettings): void {
    const active = settings.aiProvider;
    const def = AI_PROVIDER_DEFAULTS[active];
    const profile = settings.aiProfiles[active];
    if (!def || !profile) return;

    // Profile cards
    for (const p of AI_PROVIDER_ORDER) {
      const card = this.el.querySelector<HTMLButtonElement>(`[data-ai-provider-card="${p}"]`);
      if (card) {
        const isActive = p === active;
        card.classList.toggle('active', isActive);
        card.setAttribute('aria-pressed', String(isActive));
      }
      const modelEl = this.el.querySelector<HTMLElement>(`[data-ai-provider-model="${p}"]`);
      if (modelEl && settings.aiProfiles[p]) {
        modelEl.textContent = settings.aiProfiles[p].modelId;
      }
    }

    const titleEl = this.el.querySelector<HTMLElement>('[data-slot="ai-active-provider-title"]');
    if (titleEl) titleEl.textContent = def.label;

    // Model preset dropdown
    const presetSel = this.el.querySelector<HTMLSelectElement>('[data-slot="ai-model-preset"]');
    if (presetSel) {
      const optionsHtml = [
        ...def.modelPresets.map(
          (m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`,
        ),
        '<option value="__custom__">Custom model ID...</option>',
      ].join('');
      if (presetSel.dataset.provider !== active) {
        presetSel.innerHTML = optionsHtml;
        presetSel.dataset.provider = active;
      }
      presetSel.value = def.modelPresets.includes(profile.modelId) ? profile.modelId : '__custom__';
    }

    const caps = getAiModelCapabilities(active, profile.modelId);
    const modelLabel = profile.modelId.trim() || 'This model';

    // Reasoning effort
    this.el.querySelectorAll<HTMLButtonElement>('[data-ai-effort]').forEach((btn) => {
      if (!caps.supportsEffort) {
        btn.setAttribute('aria-disabled', 'true');
        btn.dataset.tooltip = `${modelLabel} does not support reasoning effort`;
        btn.classList.remove('active');
        btn.setAttribute('aria-pressed', 'false');
      } else {
        btn.removeAttribute('aria-disabled');
        delete btn.dataset.tooltip;
        const isActive = btn.dataset.aiEffort === profile.reasoningEffort;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-pressed', String(isActive));
      }
    });

    // Temperature & Max Output Tokens
    const tempInput = this.el.querySelector<HTMLInputElement>('[data-slot="ai-temperature"]');
    if (tempInput) {
      if (caps.fixedTemperature !== null) {
        tempInput.readOnly = true;
        tempInput.setAttribute('aria-disabled', 'true');
        tempInput.dataset.tooltip = `${modelLabel} fixes temperature at ${caps.fixedTemperature} (omitted from requests)`;
        tempInput.value = String(caps.fixedTemperature);
      } else {
        tempInput.readOnly = false;
        tempInput.removeAttribute('aria-disabled');
        delete tempInput.dataset.tooltip;
        if (document.activeElement !== tempInput) {
          tempInput.value = String(profile.temperature);
        }
      }
    }
    const maxTokInput = this.el.querySelector<HTMLInputElement>('[data-slot="ai-max-tokens"]');
    if (maxTokInput && document.activeElement !== maxTokInput) {
      maxTokInput.value = String(profile.maxOutputTokens);
    }

    // Key placeholder
    const aiKeyInput = this.el.querySelector<HTMLInputElement>('[data-slot="ai-key-input"]');
    if (aiKeyInput) {
      aiKeyInput.placeholder = def.requiresKey
        ? `Paste ${def.shortLabel} API key...`
        : 'Optional bearer token for custom local endpoint...';
    }

    // Per-tool allowlist checkboxes
    this.el.querySelectorAll<HTMLInputElement>('[data-ai-tool-toggle]').forEach((cb) => {
      const id = cb.dataset.aiToolToggle as AiToolId;
      if (id && Object.prototype.hasOwnProperty.call(settings.aiToolAllowlist, id)) {
        cb.checked = Boolean(settings.aiToolAllowlist[id]);
        cb.closest('[data-ai-tool-chip]')?.classList.toggle('is-enabled', cb.checked);
      }
    });

    // Fallback provider (disable active provider to prevent self-fallback)
    const fallbackSel = this.el.querySelector<HTMLSelectElement>('[data-slot="ai-fallback-provider"]');
    if (fallbackSel) {
      Array.from(fallbackSel.options).forEach((opt) => {
        opt.disabled = opt.value === active;
      });
      fallbackSel.value =
        settings.aiFallbackProvider === active ? 'none' : settings.aiFallbackProvider;
    }

    const maxStepsInput = this.el.querySelector<HTMLInputElement>('[data-slot="ai-max-steps"]');
    if (maxStepsInput && document.activeElement !== maxStepsInput) {
      maxStepsInput.value = String(settings.aiMaxToolSteps);
    }
    const tokenBudgetInput = this.el.querySelector<HTMLInputElement>('[data-slot="ai-token-budget"]');
    if (tokenBudgetInput && document.activeElement !== tokenBudgetInput) {
      tokenBudgetInput.value = String(settings.aiTokenBudget);
    }

    // MCP bridge URL & snippet
    const toolsUrl = resolveAiToolsEndpointUrl();
    const urlEl = this.el.querySelector<HTMLElement>('[data-slot="ai-tools-url"]');
    if (urlEl) urlEl.textContent = `GET ${toolsUrl}`;
    const snippetEl = this.el.querySelector<HTMLElement>('[data-slot="ai-mcp-snippet"]');
    if (snippetEl) snippetEl.textContent = buildMcpBridgeSnippet(toolsUrl, settings);
  }

  private bindBackendsEvents(): void {
    this.listen(this.el.querySelector('[data-action="refresh-backends"]'), 'click', () => {
      uisfx.play('select');
      void this.refreshBackendsStatus(true);
      void this.managedEnvs?.refresh(true);
    });

    const searchInput = this.el.querySelector<HTMLInputElement>('[data-slot="backends-search"]');
    this.listen(searchInput, 'input', () => {
      if (!searchInput) return;
      this.backendsSearch = searchInput.value;
      this.renderBackendsList();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-backends-filter]').forEach((btn) => {
      this.listen(btn, 'click', () => {
        const next = btn.dataset.backendsFilter as BackendFilterStatus | undefined;
        if (!next) return;
        this.backendsFilterStatus = next;
        this.el.querySelectorAll<HTMLButtonElement>('[data-backends-filter]').forEach((b) => {
          const isActive = b === btn;
          b.classList.toggle('active', isActive);
          b.setAttribute('aria-pressed', String(isActive));
        });
        uisfx.play('select');
        this.renderBackendsList();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-backends-cmd-flavor]').forEach((btn) => {
      this.listen(btn, 'click', () => {
        const next = btn.dataset.backendsCmdFlavor as BackendCmdFlavor | undefined;
        if (!next) return;
        this.backendsCmdFlavor = next;
        this.el.querySelectorAll<HTMLButtonElement>('[data-backends-cmd-flavor]').forEach((b) => {
          const isActive = b === btn;
          b.classList.toggle('active', isActive);
          b.setAttribute('aria-pressed', String(isActive));
        });
        uisfx.play('select');
        this.renderBackendsList();
      });
    });

    this.listen(this.el.querySelector('[data-action="copy-missing-backends"]'), 'click', () => {
      if (!this.backendsPayload) return;
      const cmd = buildBulkMissingBackendsCommand(
        this.backendsPayload.packages,
        this.backendsCmdFlavor,
      );
      if (!cmd) {
        this.opts.onNotify?.('All Python backends installed', 'No missing Python packages detected');
        return;
      }
      void this.copyBackendCommand(cmd, 'Bulk install command copied');
    });

    const listEl = this.el.querySelector<HTMLElement>('[data-slot="backends-list"]');
    this.listen(listEl, 'click', (ev) => {
      const target = ev.target instanceof HTMLElement ? ev.target : null;
      if (!target) return;

      const modeBtn = target.closest<HTMLButtonElement>('[data-backend-mode-btn]');
      if (modeBtn) {
        const pkgId = modeBtn.dataset.backendId;
        const mode = modeBtn.dataset.backendMode as BackendExecutionMode | undefined;
        if (pkgId && mode) {
          uisfx.play('select');
          void this.handleBackendModeSelect(pkgId, mode);
        }
        return;
      }

      const installBtn = target.closest<HTMLButtonElement>('[data-action="install-backend"]');
      if (installBtn) {
        const pkgId = installBtn.dataset.backendId;
        if (pkgId && !this.backendInstall?.running) {
          uisfx.play('select');
          void this.runBackendInstall(pkgId);
        }
        return;
      }

      const copyBtn = target.closest<HTMLButtonElement>('[data-action="copy-backend-cmd"]');
      if (copyBtn) {
        const cmd = copyBtn.dataset.cmd ?? '';
        if (cmd) {
          uisfx.play('select');
          const isCmd = /^(pip|mamba|conda)\s/.test(cmd);
          void this.copyBackendCommand(cmd, isCmd ? 'Install command copied' : 'Install note copied', copyBtn);
        }
      }
    });
  }

  private async copyBackendCommand(
    cmd: string,
    toastTitle: string,
    btn?: HTMLButtonElement,
  ): Promise<void> {
    const copied = await this.writeClipboardText(cmd);
    if (this.destroyed) return;
    if (copied) {
      if (btn && this.openState) {
        this.flashCopyButtonFeedback(btn, 'Copied', 'Copy Cmd', 1400);
      }
      this.opts.onNotify?.(toastTitle, cmd);
    } else {
      this.opts.onNotify?.('Copy failed', cmd);
    }
  }

  private async runBackendInstall(pkgId: string): Promise<void> {
    if (this.destroyed) return;
    const pkg = this.backendsPayload?.packages.find((p) => p.id === pkgId);
    const name = pkg?.name ?? pkgId;
    this.backendInstall = { id: pkgId, line: 'Starting pip', running: true };
    this.renderBackendsList();
    let lastLog: string | null = null;
    const showLine = (line: string) => {
      if (this.destroyed || this.backendInstall?.id !== pkgId) return;
      this.backendInstall.line = line;
      this.el.querySelectorAll<HTMLElement>('[data-backend-progress]').forEach((el) => {
        if (el.dataset.backendProgress === pkgId) el.textContent = line;
      });
    };
    let ok = false;
    try {
      const result = await installBackendPackage(pkgId, (line) => {
        lastLog = line;
        showLine(line);
      });
      if (this.destroyed) return;
      ok = result.ok;
      if (!ok) showLine(installFailureLine(result, lastLog));
      this.opts.onNotify?.(ok ? `Installed ${name}` : `Install failed: ${name}`, ok ? undefined : this.backendInstall?.line);
    } catch (err) {
      if (this.destroyed) return;
      showLine(err instanceof Error ? err.message : String(err));
      this.opts.onNotify?.(`Install failed: ${name}`, this.backendInstall?.line);
    }
    if (this.destroyed) return;
    if (this.backendInstall?.id === pkgId) this.backendInstall.running = false;
    if (ok) {
      this.backendInstall = null;
      await this.refreshBackendsStatus(true);
    } else {
      this.renderBackendsList();
    }
  }

  private resolveCommandForPackage(pkg: BackendPackageStatusItem): string {
    return resolveBackendPackageCommand(pkg, this.backendsCmdFlavor);
  }

  private async syncImportedBackendModes(
    modes: Record<string, BackendExecutionMode>,
  ): Promise<void> {
    if (this.destroyed || !modes || typeof modes !== 'object' || Array.isArray(modes)) return;
    this.syncModesAbort?.abort();
    const syncCtrl = new AbortController();
    this.syncModesAbort = syncCtrl;
    for (const ctrl of this.backendModeAborts.values()) {
      ctrl.abort();
    }
    this.backendModeAborts.clear();
    this.pendingBackendModeKeys.clear();
    const cleanModes: Record<string, BackendExecutionMode> = {};
    for (const [k, v] of Object.entries(modes)) {
      const nk = k.trim().toLowerCase();
      if (nk && (v === 'upstream' || v === 'preview')) {
        cleanModes[nk] = v;
      }
    }
    if (this.backendsPayload) {
      this.backendsPayload.modes = { ...cleanModes };
      for (const pkg of this.backendsPayload.packages) {
        const nk = (pkg.id ?? '').trim().toLowerCase();
        const mode: BackendExecutionMode = Object.prototype.hasOwnProperty.call(cleanModes, nk)
          ? cleanModes[nk]
          : 'auto';
        pkg.mode = mode;
        pkg.effective_mode =
          mode === 'preview' ? 'preview' : pkg.installed ? 'upstream' : 'preview';
      }
      setCachedBackendsStatus(this.backendsPayload);
      this.renderBackendsList();
    }
    try {
      const resetResp = await fetch(`${API_BASE}/api/backends/mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reset: true }),
        signal: syncCtrl.signal,
      });
      if (this.destroyed || syncCtrl.signal.aborted) return;
      if (!resetResp.ok) {
        this.opts.onNotify?.('Imported locally', 'Server backend mode sync returned an error');
        return;
      }
      for (const [toolkit, mode] of Object.entries(cleanModes)) {
        const resp = await fetch(`${API_BASE}/api/backends/mode`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ toolkit, mode }),
          signal: syncCtrl.signal,
        });
        if (this.destroyed || syncCtrl.signal.aborted) return;
        if (!resp.ok) {
          this.opts.onNotify?.('Imported locally', 'Server backend mode sync returned an error');
          return;
        }
      }
    } catch {
      if (this.destroyed || syncCtrl.signal.aborted) return;
      this.opts.onNotify?.('Imported locally', 'Server unreachable while syncing backend modes');
    } finally {
      if (this.syncModesAbort === syncCtrl) {
        this.syncModesAbort = null;
      }
    }
  }

  private resetBackendModes(): void {
    this.syncModesAbort?.abort();
    this.syncModesAbort = null;
    for (const ctrl of this.backendModeAborts.values()) {
      ctrl.abort();
    }
    this.backendModeAborts.clear();
    this.pendingBackendModeKeys.clear();
    if (this.backendsPayload) {
      this.backendsPayload.modes = {};
      for (const pkg of this.backendsPayload.packages) {
        pkg.mode = 'auto';
        pkg.effective_mode = pkg.installed ? 'upstream' : 'preview';
      }
      setCachedBackendsStatus(this.backendsPayload);
      this.renderBackendsList();
    } else {
      const cached = getCachedBackendsStatus();
      if (cached) {
        setCachedBackendsStatus({
          ...cached,
          modes: {},
          packages: cached.packages.map((pkg) => ({
            ...pkg,
            mode: 'auto',
            effective_mode: pkg.installed ? 'upstream' : 'preview',
          })),
        });
      }
    }
    const resetCtrl = new AbortController();
    this.syncModesAbort = resetCtrl;
    void fetch(`${API_BASE}/api/backends/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reset: true }),
      signal: resetCtrl.signal,
    })
      .then((resp) => {
        if (resetCtrl.signal.aborted || this.destroyed) return;
        if (!resp.ok) {
          this.opts.onNotify?.('Reset locally', 'Server backend mode reset returned an error');
        }
      })
      .catch(() => {
        if (resetCtrl.signal.aborted || this.destroyed) return;
        this.opts.onNotify?.('Reset locally', 'Server unreachable while resetting backend modes');
      })
      .finally(() => {
        if (this.syncModesAbort === resetCtrl) {
          this.syncModesAbort = null;
        }
      });
  }

  private async handleBackendModeSelect(
    pkgId: string,
    mode: BackendExecutionMode,
  ): Promise<void> {
    if (this.destroyed) return;
    const normId = pkgId.trim().toLowerCase();
    if (!normId || (mode !== 'auto' && mode !== 'upstream' && mode !== 'preview')) return;
    const prevMode = settingsStore.getBackendMode(normId);
    if (this.backendsPayload) {
      this.backendsPayload.modes = {
        ...(this.backendsPayload.modes ?? {}),
        [normId]: mode,
      };
      const target = this.backendsPayload.packages.find(
        (p) => (p.id ?? '').trim().toLowerCase() === normId,
      );
      if (target) {
        target.mode = mode;
        target.effective_mode =
          mode === 'preview' ? 'preview' : target.installed ? 'upstream' : 'preview';
      }
      setCachedBackendsStatus(this.backendsPayload);
    }
    this.pendingBackendModeKeys.add(normId);
    settingsStore.setBackendMode(normId, mode);
    // If settingsStore mode did not change, syncUI was not triggered; re-render once here.
    if (prevMode === mode && this.backendsPayload) {
      this.renderBackendsList();
    }

    this.backendModeAborts.get(normId)?.abort();
    const ctrl = new AbortController();
    this.backendModeAborts.set(normId, ctrl);

    try {
      const resp = await fetch(`${API_BASE}/api/backends/mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toolkit: normId, mode }),
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted || this.destroyed) return;
      if (!resp.ok) {
        this.opts.onNotify?.('Saved locally', 'Server backend mode sync returned an error');
      }
    } catch {
      if (ctrl.signal.aborted || this.destroyed) return;
      this.opts.onNotify?.('Saved locally', 'Server unreachable while saving backend mode');
    } finally {
      if (this.backendModeAborts.get(normId) === ctrl) {
        this.backendModeAborts.delete(normId);
        this.pendingBackendModeKeys.delete(normId);
      }
    }
  }

  async refreshBackendsStatus(forceRefresh = false): Promise<void> {
    if (this.destroyed) return;
    this.backendsAbort?.abort();
    const controller = new AbortController();
    this.backendsAbort = controller;
    this.backendsLoading = true;
    this.backendsError = null;

    const refreshBtn = this.el.querySelector<HTMLButtonElement>('[data-action="refresh-backends"]');
    if (refreshBtn) refreshBtn.disabled = true;
    const summaryEl = this.el.querySelector<HTMLElement>('[data-slot="backends-installed-summary"]');
    if (summaryEl && !this.backendsPayload) {
      summaryEl.textContent = 'Scanning Python environment...';
    }

    try {
      // Coalesced GET /api/backends/status (appends ?refresh=true when forceRefresh is set)
      const data = await fetchBackendsStatusJson<BackendsStatusPayload>({
        refresh: forceRefresh,
        signal: controller.signal,
      });
      if (controller.signal.aborted || this.destroyed) return;
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('Invalid backend status payload');
      }
      const packages = Array.isArray(data.packages)
        ? data.packages.filter(
            (p): p is BackendPackageStatusItem =>
              Boolean(p && typeof p === 'object' && typeof p.id === 'string'),
          )
        : [];
      const sanitizedPayload: BackendsStatusPayload = {
        ...data,
        packages,
      };
      this.backendsPayload = sanitizedPayload;
      const hasManagedEnv = packages.some((p) => Boolean(p.env_group));
      this.backendsError = data.probe_error ?? (!hasManagedEnv ? (data.probe_warning ?? null) : null);
      setCachedBackendsStatus(sanitizedPayload);

      // Merge server-persisted modes into local settings store without clobbering local overrides
      if (data.modes && typeof data.modes === 'object' && !Array.isArray(data.modes)) {
        const localModes = settingsStore.get().backendModeByToolkit;
        const merged: Record<string, BackendExecutionMode> = { ...localModes };
        let changed = false;
        for (const [k, v] of Object.entries(data.modes)) {
          const nk = k.trim().toLowerCase();
          if (!nk || this.pendingBackendModeKeys.has(nk)) continue;
          if (v !== 'auto' && v !== 'upstream' && v !== 'preview') continue;
          if (!(nk in localModes) && merged[nk] !== v) {
            merged[nk] = v;
            changed = true;
          }
        }
        if (changed) {
          settingsStore.update({ backendModeByToolkit: merged });
        }
      }

      this.renderBackendsEnvSummary();
      this.renderBackendsList();
    } catch (err) {
      if (controller.signal.aborted || this.destroyed) return;
      this.backendsError =
        err instanceof Error
          ? `Backend status probe unavailable (${err.message}).`
          : 'Backend status probe unavailable.';
      this.renderBackendsEnvSummary();
      this.renderBackendsList();
    } finally {
      if (this.backendsAbort === controller) {
        this.backendsAbort = null;
        this.backendsLoading = false;
        if (refreshBtn && !this.destroyed) refreshBtn.disabled = false;
      }
    }
  }

  private renderBackendsEnvSummary(): void {
    const payload = this.backendsPayload;
    const envTypeEl = this.el.querySelector<HTMLElement>('[data-slot="backends-env-type"]');
    const pyVerEl = this.el.querySelector<HTMLElement>('[data-slot="backends-python-version"]');
    const envNameEl = this.el.querySelector<HTMLElement>('[data-slot="backends-env-name"]');
    const exeEl = this.el.querySelector<HTMLElement>('[data-slot="backends-python-exe"]');
    const summaryEl = this.el.querySelector<HTMLElement>('[data-slot="backends-installed-summary"]');
    const errEl = this.el.querySelector<HTMLElement>('[data-slot="backends-error"]');

    if (errEl) {
      errEl.hidden = !this.backendsError;
      errEl.textContent = this.backendsError ?? '';
    }

    if (!payload) {
      if (envTypeEl) envTypeEl.textContent = this.backendsLoading ? 'Probing' : 'Offline';
      if (summaryEl) {
        summaryEl.textContent = this.backendsLoading
          ? 'Scanning Python environment...'
          : 'Probe unavailable';
      }
      return;
    }

    if (envTypeEl) envTypeEl.textContent = String(payload.env_type || 'system').toUpperCase();
    if (pyVerEl) pyVerEl.textContent = payload.python_version || 'unknown';
    if (envNameEl) envNameEl.textContent = payload.env_name || payload.env_type || 'system';
    if (exeEl) {
      exeEl.textContent = payload.python_executable || 'python3';
      exeEl.setAttribute('data-tooltip', payload.python_executable || 'python3');
    }
    if (summaryEl) {
      const pkgs = Array.isArray(payload.packages) ? payload.packages : [];
      const nativeUpstreamCount =
        pkgs.length > 0
          ? pkgs.filter((p) => p.installed && p.upstream_exec !== false).length
          : finiteNonNegative(payload.installed_packages, 0);
      const totalCount =
        pkgs.length > 0 ? pkgs.length : finiteNonNegative(payload.total_packages, 0);
      summaryEl.textContent = `${nativeUpstreamCount} / ${totalCount} Native Upstream`;
    }
  }

  private renderBackendsList(): void {
    const listEl = this.el.querySelector<HTMLElement>('[data-slot="backends-list"]');
    if (!listEl) return;

    let focusSelector: string | null = null;
    if (typeof document !== 'undefined') {
      const active = document.activeElement;
      if (active instanceof HTMLElement && listEl.contains(active)) {
        const esc = (v: string) =>
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(v)
            : v.replace(/["\\]/g, '\\$&');
        if (active.hasAttribute('data-backend-mode-btn')) {
          const bid = active.getAttribute('data-backend-id');
          const bmode = active.getAttribute('data-backend-mode');
          if (bid && bmode) {
            focusSelector = `[data-backend-mode-btn][data-backend-id="${esc(bid)}"][data-backend-mode="${esc(bmode)}"]`;
          }
        } else if (active.getAttribute('data-action') === 'copy-backend-cmd') {
          const row = active.closest<HTMLElement>('[data-backend-row]');
          const rid = row?.getAttribute('data-backend-row');
          if (rid) {
            focusSelector = `[data-backend-row="${esc(rid)}"] [data-action="copy-backend-cmd"]`;
          }
        }
      }
    }

    if (!this.backendsPayload) {
      if (this.backendsLoading) {
        listEl.innerHTML = `<div class="cgs-skeleton-stack" role="status" aria-busy="true" aria-label="Scanning Python environment">
          <div class="cgs-skeleton-card">
            <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:34%"></div>
            <div class="cgs-skeleton-line" style="width:78%"></div>
          </div>
          <div class="cgs-skeleton-card">
            <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:28%"></div>
            <div class="cgs-skeleton-line" style="width:72%"></div>
          </div>
          <div class="cgs-skeleton-card">
            <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:40%"></div>
            <div class="cgs-skeleton-line" style="width:64%"></div>
          </div>
        </div>`;
      } else {
        listEl.innerHTML = '<div class="settings-backends-empty">Unable to load backend package catalog.</div>';
      }
      return;
    }

    const q = this.backendsSearch.trim().toLowerCase();
    const localModes = settingsStore.get().backendModeByToolkit;
    const packages = Array.isArray(this.backendsPayload.packages)
      ? this.backendsPayload.packages
      : [];
    const filtered = packages.filter((pkg) => {
      if (!pkg || typeof pkg !== 'object') return false;
      if (this.backendsFilterStatus === 'installed' && !pkg.installed) return false;
      if (this.backendsFilterStatus === 'preview' && pkg.installed) return false;
      if (!q) return true;
      const hay = `${pkg.id ?? ''} ${pkg.toolkit_id ?? ''} ${pkg.name ?? ''} ${pkg.category ?? ''} ${pkg.import_name ?? ''} ${pkg.pip_package ?? ''}`.toLowerCase();
      return hay.includes(q);
    });

    if (filtered.length === 0) {
      listEl.innerHTML =
        '<div class="settings-backends-empty">No upstream packages match the active filter.</div>';
      return;
    }

    listEl.innerHTML = filtered
      .map((pkg) => {
        const pkgId = typeof pkg.id === 'string' ? pkg.id : '';
        const pkgName = typeof pkg.name === 'string' ? pkg.name : pkgId;
        const pkgCat = typeof pkg.category === 'string' ? pkg.category : '';
        const pkgImport = typeof pkg.import_name === 'string' ? pkg.import_name : '';
        const pkgPip = typeof pkg.pip_package === 'string' ? pkg.pip_package : '';
        const normKey = pkgId.trim().toLowerCase();
        const upstreamState = backendUpstreamState(pkg);
        const modeOverride = Object.prototype.hasOwnProperty.call(localModes, normKey)
          ? localModes[normKey]
          : undefined;
        const activeMode: BackendExecutionMode = effectiveBackendMode(
          modeOverride ?? pkg.mode ?? 'auto',
          pkg,
        );
        const runsUpstream = pkg.installed && pkg.upstream_exec !== false;
        const verText = pkg.version && pkg.version !== 'installed' ? `v${pkg.version}` : 'Installed';
        const statusText = runsUpstream
          ? `Native Upstream ${verText}`
          : pkg.installed
            ? `Detected ${verText}`
            : 'Built-in Preview';
        const statusClass = runsUpstream ? 'is-native' : 'is-preview';
        const statusTip = pkg.installed && !runsUpstream
          ? ' data-tooltip="Installed; the toolkit still runs the built-in engine"'
          : '';
        const cmd = this.resolveCommandForPackage(pkg);
        const install = this.backendInstall?.id === pkgId ? this.backendInstall : null;
        const installBtn = canInstallBackend(pkg)
          ? `<button
                type="button"
                class="mini-pill-btn settings-backend-install-btn"
                data-action="install-backend"
                data-backend-id="${escapeHtml(pkgId)}"
                data-tooltip="Run ${escapeHtml(pkg.install_cmd)} in the server environment"
                ${this.backendInstall?.running ? 'disabled' : ''}
              >${install?.running ? 'Installing' : 'Install'}</button>`
          : '';
        const progress = install
          ? `<div class="settings-backend-progress mono" role="status" data-backend-progress="${escapeHtml(pkgId)}">${escapeHtml(install.line)}</div>`
          : '';
        const cmdBtnLabel =
          this.backendsCmdFlavor === 'upgrade'
            ? 'Copy Upgrade'
            : this.backendsCmdFlavor === 'mamba'
              ? 'Copy mamba'
              : 'Copy pip';

        return `
          <div class="settings-backend-item" role="listitem" data-backend-row="${escapeHtml(pkgId)}">
            <div class="settings-backend-main">
              <div class="settings-backend-head">
                <span class="settings-backend-name">${escapeHtml(pkgName)}</span>
                <span class="settings-backend-cat">${escapeHtml(pkgCat)}</span>
                <span class="settings-backend-badge ${statusClass}" data-backend-status="${escapeHtml(pkgId)}"${statusTip}>${escapeHtml(statusText)}</span>
              </div>
              <div class="settings-backend-meta mono">
                <span>${pkg.kind === 'binary' ? 'CLI' : 'import'} ${escapeHtml(pkgImport)}</span>
                <span class="settings-backend-sep" aria-hidden="true">/</span>
                <span>${escapeHtml(pkgPip)}</span>
              </div>
            </div>
            <div class="settings-backend-actions">
              <div class="segmented settings-seg settings-backend-mode-seg" role="group" aria-label="Execution mode for ${escapeHtml(pkgName)}">
                <button
                  type="button"
                  class="segmented-btn${activeMode === 'auto' ? ' active' : ''}"
                  data-backend-mode-btn
                  data-backend-id="${escapeHtml(pkgId)}"
                  data-backend-mode="auto"
                  aria-pressed="${activeMode === 'auto' ? 'true' : 'false'}"
                  data-tooltip="Use native upstream when installed, otherwise built-in preview"
                >Auto</button>
                <button
                  type="button"
                  class="segmented-btn${activeMode === 'upstream' ? ' active' : ''}"
                  data-backend-mode-btn
                  data-backend-id="${escapeHtml(pkgId)}"
                  data-backend-mode="upstream"
                  aria-pressed="${activeMode === 'upstream' ? 'true' : 'false'}"
                  ${upstreamState.disabled ? 'aria-disabled="true"' : ''}
                  data-tooltip="${escapeHtml(upstreamState.disabled ? upstreamState.reason : 'Prefer real upstream Python or CLI backend')}"
                >Real Upstream</button>
                <button
                  type="button"
                  class="segmented-btn${activeMode === 'preview' ? ' active' : ''}"
                  data-backend-mode-btn
                  data-backend-id="${escapeHtml(pkgId)}"
                  data-backend-mode="preview"
                  aria-pressed="${activeMode === 'preview' ? 'true' : 'false'}"
                  data-tooltip="Force fast built-in Rust preview solver"
                >Fast Preview</button>
              </div>
              <button
                type="button"
                class="mini-pill-btn settings-backend-copy-btn"
                data-action="copy-backend-cmd"
                data-cmd="${escapeHtml(cmd)}"
                data-tooltip="${escapeHtml(cmd)}"
              >${cmdBtnLabel}</button>
              ${installBtn}
            </div>
            ${progress}
          </div>
        `;
      })
      .join('');

    if (focusSelector) {
      const target = listEl.querySelector<HTMLElement>(focusSelector);
      if (target && typeof target.focus === 'function') {
        try {
          target.focus({ preventScroll: true });
        } catch {
          // Ignore focus errors in non-interactive environments
        }
      }
    }
  }

  /** Disable (with a reason) every control that cannot take effect in the current state. */
  private applyControlRules(settings: StudioSettings): void {
    const rules = settingsControlRules({
      tooltipsEnabled: settings.tooltipsEnabled,
      powerSaveMode: settings.powerSaveMode,
      hasWebGpu: typeof navigator !== 'undefined' && 'gpu' in navigator,
    });
    this.el
      .querySelectorAll<HTMLButtonElement>('[data-setting], [data-setting-seg]')
      .forEach((btn) => {
        const key = btn.dataset.setting ?? btn.dataset.settingSeg ?? '';
        const st = controlState(rules, key, btn.dataset.value);
        if (st.disabled) {
          btn.setAttribute('aria-disabled', 'true');
          btn.dataset.tooltip = st.reason;
        } else if (btn.getAttribute('aria-disabled') === 'true') {
          btn.removeAttribute('aria-disabled');
          delete btn.dataset.tooltip;
        }
      });
    this.el.querySelectorAll<HTMLElement>('.settings-row').forEach((row) => {
      const ctrls = row.querySelectorAll('[data-setting], [data-setting-seg]');
      const allOff =
        ctrls.length > 0 &&
        Array.from(ctrls).every((c) => c.getAttribute('aria-disabled') === 'true');
      row.classList.toggle('is-dependent-off', allOff);
      // Inline reason: a data-tooltip cannot show when the row is off because tooltips are off.
      const title = row.querySelector<HTMLElement>('.settings-row-title');
      let note = row.querySelector<HTMLElement>('.settings-row-off-reason');
      if (allOff && title) {
        if (!note) {
          note = document.createElement('span');
          note.className = 'settings-row-off-reason';
          title.appendChild(note);
        }
        note.textContent = (ctrls[0] as HTMLElement).dataset.tooltip ?? '';
      } else {
        note?.remove();
      }
    });
  }

  private syncUI(settings: StudioSettings): void {
    if (this.destroyed) return;
    const boolKeys: Array<keyof StudioSettings> = [
      'tooltipsEnabled',
      'tooltipShowShortcuts',
      'tooltipShowPhysics',
      'tooltipShowDetails',
      'colorblindSafe',
      'reducedMotion',
      'showPerfFooter',
      'soundEnabled',
      'powerSaveMode',
      'rendererPreference',
      'terminalAutoSaveArtifacts',
    ];
    for (const key of boolKeys) {
      const btn = this.el.querySelector<HTMLButtonElement>(`[data-setting="${key}"]`);
      if (!btn) continue;
      const val = key === 'rendererPreference' ? webGpuOverlayAllowed(settings, settings.powerSaveMode) : Boolean(settings[key]);
      btn.setAttribute('aria-checked', String(val));
      btn.classList.toggle('is-checked', val);
    }

    const badge = this.el.querySelector<HTMLElement>('[data-slot="tooltips-live-badge"]');
    if (badge) {
      badge.textContent = settings.tooltipsEnabled ? 'Active' : 'Disabled';
      badge.classList.toggle('is-on', settings.tooltipsEnabled);
      badge.classList.toggle('is-off', !settings.tooltipsEnabled);
    }

    const syncSeg = (key: string, activeVal: string) => {
      this.el
        .querySelectorAll<HTMLButtonElement>(`[data-setting-seg="${key}"]`)
        .forEach((btn) => {
          const isActive = btn.dataset.value === activeVal;
          btn.classList.toggle('active', isActive);
          btn.setAttribute('aria-pressed', String(isActive));
        });
    };

    syncSeg('experienceMode', settings.experienceMode);
    syncSeg('tooltipDelayMs', String(settings.tooltipDelayMs));
    syncSeg('gpuTier', settings.gpuTier);
    syncSeg('themePreference', settings.themePreference);
    syncSeg('accentTheme', settings.accentTheme);
    syncSeg('workspaceLayoutPreset', activeLayoutPresetId(WORKSPACE_LAYOUT_PRESETS, settings));
    syncSeg('brandLogo', settings.brandLogo);
    syncSeg('iconStyle', settings.iconStyle);
    syncSeg('mathTypography', settings.mathTypography);
    syncSeg('uiDensity', settings.uiDensity);
    syncSeg('fontScale', String(settings.fontScale));
    syncSeg('defaultScale', settings.defaultScale);
    syncSeg('svoBrickBudgetMb', String(settings.svoBrickBudgetMb));
    syncSeg('fpsCap', String(effectiveFpsCap(settings.fpsCap, settings.powerSaveMode)));
    syncSeg('defaultCameraProjection', settings.defaultCameraProjection);
    syncSeg('lsfMode', settings.lsfMode);
    syncSeg('velocityFrame', settings.velocityFrame);
    syncSeg('ionizationTable', settings.ionizationTable);
    syncSeg('continuumOrder', String(settings.continuumOrder));
    syncSeg('cosmologyPreset', settings.cosmologyPreset);
    syncSeg('cacheQuotaMb', String(settings.cacheQuotaMb));
    syncSeg('aiProvider', settings.aiProvider);
    syncSeg('aiToolPolicy', settings.aiToolPolicy);
    this.applyControlRules(settings);
    this.syncModified(settings);

    // Range sliders
    const splitRange = this.el.querySelector<HTMLInputElement>(
      '[data-setting-range="defaultSpectraSplitPct"]',
    );
    if (splitRange) splitRange.value = String(settings.defaultSpectraSplitPct);
    const splitVal = this.el.querySelector<HTMLElement>('[data-slot="spectra-split-val"]');
    if (splitVal) splitVal.textContent = `${settings.defaultSpectraSplitPct}%`;

    const expNum = Number.isFinite(settings.viewportExposure) ? settings.viewportExposure : 1;
    const expRange = this.el.querySelector<HTMLInputElement>(
      '[data-setting-range="viewportExposure"]',
    );
    if (expRange) expRange.value = String(expNum);
    const expVal = this.el.querySelector<HTMLElement>('[data-slot="viewport-exposure-val"]');
    if (expVal) {
      expVal.textContent = `${expNum.toFixed(2)}x`;
    }

    const uiBrightPct = Number.isFinite(settings.uiBrightness)
      ? Math.round(settings.uiBrightness * 100)
      : 100;
    const uiBrightRange = this.el.querySelector<HTMLInputElement>(
      '[data-setting-range="uiBrightness"]',
    );
    if (uiBrightRange) uiBrightRange.value = String(uiBrightPct);
    const uiBrightVal = this.el.querySelector<HTMLElement>('[data-slot="ui-brightness-val"]');
    if (uiBrightVal) uiBrightVal.textContent = `${uiBrightPct}%`;

    const termFontRange = this.el.querySelector<HTMLInputElement>(
      '[data-setting-range="terminalFontSize"]',
    );
    if (termFontRange) termFontRange.value = String(settings.terminalFontSize);
    const termFontVal = this.el.querySelector<HTMLElement>('[data-slot="terminal-font-size-val"]');
    if (termFontVal) termFontVal.textContent = `${settings.terminalFontSize} px`;

    const termHeightRange = this.el.querySelector<HTMLInputElement>(
      '[data-setting-range="terminalHeightPx"]',
    );
    if (termHeightRange) termHeightRange.value = String(settings.terminalHeightPx);
    const termHeightVal = this.el.querySelector<HTMLElement>('[data-slot="terminal-height-val"]');
    if (termHeightVal) termHeightVal.textContent = `${settings.terminalHeightPx} px`;

    // Select dropdown
    const instSel = this.el.querySelector<HTMLSelectElement>(
      '[data-setting-select="defaultInstrument"]',
    );
    if (instSel) instSel.value = settings.defaultInstrument;

    // Text & number inputs
    const syncInput = (key: string, val: string) => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-setting-input="${key}"]`);
      if (el && document.activeElement !== el) el.value = val;
    };
    syncInput('slurmPartition', settings.slurmPartition);
    syncInput('aiBaseUrl', settings.aiBaseUrl);
    syncInput('aiModelId', settings.aiModelId);

    const coresInput = this.el.querySelector<HTMLInputElement>('[data-setting-number="slurmCores"]');
    if (coresInput && document.activeElement !== coresInput) {
      coresInput.value = String(settings.slurmCores);
    }

    this.syncAiProvidersUI(settings);
    this.syncKeyBadges();
    this.syncOfflineDataPacksUI();
    if (this.backendsPayload) {
      this.renderBackendsList();
    }
  }

  private syncOfflineDataPacksUI(status?: OfflinePacksStatusSummary | null): void {
    const preferLocal = getPreferLocalOfflinePacks();
    const switchBtn = this.el.querySelector<HTMLButtonElement>(
      '[data-offline-setting="preferLocalPacks"]',
    );
    if (switchBtn) {
      switchBtn.setAttribute('aria-checked', String(preferLocal));
      switchBtn.classList.toggle('is-checked', preferLocal);
    }

    const browserCacheEl = this.el.querySelector<HTMLElement>('[data-diag="offline-browser-cache"]');
    if (browserCacheEl) {
      const cacheBytes = status ? status.browserMemoryCacheBytes : getClientCacheBytes();
      browserCacheEl.textContent = `In-memory catalog and sightline metadata cache: ${formatByteCount(cacheBytes)}`;
    }

    if (status) {
      const badgeEl = this.el.querySelector<HTMLElement>('[data-diag="offline-connectivity-badge"]');
      if (badgeEl) {
        badgeEl.textContent = status.connectivityLabel;
        badgeEl.classList.toggle('is-ready', status.connectivity === 'online-local-server');
        badgeEl.classList.toggle('is-offline', status.connectivity !== 'online-local-server');
      }
      const summaryEl = this.el.querySelector<HTMLElement>('[data-diag="offline-cache-summary"]');
      if (summaryEl) {
        summaryEl.textContent = status.summaryLine;
      }
      const tiersEl = this.el.querySelector<HTMLElement>('[data-slot="offline-pack-tiers"]');
      if (tiersEl) {
        tiersEl.innerHTML = renderOfflinePackTiersHtml(status);
      }
    }
  }

  private syncWorkspaceSwitches(swapPanes: boolean): void {
    if (this.destroyed) return;
    const swapBtn = this.el.querySelector<HTMLButtonElement>('[data-workspace-setting="swapPanes"]');
    if (swapBtn) {
      swapBtn.setAttribute('aria-checked', String(swapPanes));
      swapBtn.classList.toggle('is-checked', swapPanes);
    }
  }

  private async refreshDiagnostics(): Promise<void> {
    if (this.destroyed) return;
    this.diagAbort?.abort();
    const controller = new AbortController();
    this.diagAbort = controller;
    const { signal } = controller;

    const setText = (slot: string, text: string) => {
      const node = this.el.querySelector<HTMLElement>(`[data-diag="${slot}"]`);
      if (node) node.textContent = text;
    };
    const setPill = (slot: string, text: string, state: 'on' | 'warn' | 'off') => {
      const node = this.el.querySelector<HTMLElement>(`[data-diag="${slot}"]`);
      if (!node) return;
      node.textContent = text;
      node.classList.toggle('is-on', state === 'on');
      node.classList.toggle('is-warn', state === 'warn');
      node.classList.toggle('is-off', state === 'off');
    };

    const fetchJson = async <T>(path: string): Promise<T | null> => {
      try {
        const res = await fetch(`${API_BASE}${path}`, { signal });
        if (!res.ok) return null;
        const json = await res.json();
        return json && typeof json === 'object' && !Array.isArray(json) ? (json as T) : null;
      } catch {
        return null;
      }
    };

    const [chat, tng, tel] = await Promise.all([
      fetchJson<ChatStatusPayload>('/api/chat/status'),
      fetchJson<TngSimulationsPayload>('/api/tng/simulations'),
      fetchJson<TelemetryPayload>('/api/telemetry'),
    ]);
    if (signal.aborted || this.destroyed) return;

    // 1. Ask Endpoint Status
    if (chat) {
      const modeLabel = formatChatModeLabel(chat.mode, chat.enabled);
      setPill('chat-mode', modeLabel, chat.enabled ? 'on' : 'warn');
      setText(
        'chat-model',
        `Model: ${chat.model || 'local-physics'}, Burst: ${finiteNonNegative(chat.burst_remaining, 0)}/${finiteNonNegative(chat.burst_limit, 0)}`,
      );
      const used = finiteNonNegative(chat.client_daily_used, 0);
      const limitRaw = finiteNonNegative(chat.client_daily_limit, 50);
      const limit = limitRaw > 0 ? limitRaw : 50;
      const pct = Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
      setText('chat-quota-text', `${used} / ${limit} today`);
      const fill = this.el.querySelector<HTMLElement>('[data-diag="chat-quota-fill"]');
      if (fill) fill.style.width = `${pct}%`;
      const barWrap = this.el.querySelector<HTMLElement>('[data-diag="chat-quota-bar-wrap"]');
      if (barWrap) barWrap.setAttribute('aria-valuenow', String(pct));
      setText(
        'chat-global-text',
        `Global today: ${finiteNonNegative(chat.global_daily_used, 0)} / ${finiteNonNegative(chat.global_daily_limit, 500)}, Rate limit: ${finiteNonNegative(chat.per_hour_limit, 60)}/hr`,
      );
    } else {
      setPill('chat-mode', 'Local Physics', 'warn');
      setText('chat-model', 'Offline or chat endpoint unreachable');
      setText('chat-quota-text', '0 / 0 today');
      setText('chat-global-text', 'Local physics guide available offline');
    }

    // 2. IllustrisTNG Web API
    const hasSessionKey = Boolean(getTngSessionApiKey());
    this.syncKeyBadges();
    if (tng) {
      const hasKey = Boolean(tng.has_server_key);
      const simCount = Array.isArray(tng.simulations) ? tng.simulations.length : 0;
      const cutoutCount = Array.isArray(tng.cached_cutouts) ? tng.cached_cutouts.length : 0;
      const keyLabel = hasKey
        ? hasSessionKey
          ? 'Server + Session Key'
          : 'Server Key Active'
        : hasSessionKey
          ? 'Session Key Saved'
          : 'User Key Ready';
      setPill('tng-key-badge', keyLabel, hasKey || hasSessionKey ? 'on' : 'warn');
      setText(
        'tng-meta',
        `${simCount} TNG simulations, ${cutoutCount} cached cutout${cutoutCount === 1 ? '' : 's'}`,
      );
    } else {
      const rememberLocally = isTngRememberSessionEnabled();
      setPill(
        'tng-key-badge',
        hasSessionKey ? (rememberLocally ? 'Local Key Saved' : 'Session Key Saved') : 'Offline',
        hasSessionKey ? 'warn' : 'off',
      );
      setText(
        'tng-meta',
        rememberLocally
          ? 'TNG server offline. Key is stored locally in browser localStorage across sessions (never logged or exported).'
          : 'TNG server offline. Session-only credential in tab sessionStorage, never saved to localStorage.',
      );
    }

    // 3. SSD & Memory Cache
    if (tel) {
      const hits =
        (tel.object_cache_hits ?? 0) + (tel.disk_cache_hits ?? 0) + (tel.local_viz_hits ?? 0);
      const misses =
        (tel.object_cache_misses ?? 0) +
        (tel.disk_cache_misses ?? 0) +
        (tel.local_viz_misses ?? 0);
      const total = hits + misses;
      const hitRate =
        total > 0 ? `${Math.round((hits / total) * 100)}% (${hits}/${total})` : 'Warm standby';
      const diskMb =
        typeof tel.cache_mb === 'number' && Number.isFinite(tel.cache_mb)
          ? tel.cache_mb.toFixed(1)
          : '0.0';
      const files = finiteNonNegative(tel.cache_files, 0);
      const rss =
        typeof tel.rss_mb === 'number' && Number.isFinite(tel.rss_mb)
          ? `${Math.round(tel.rss_mb)} MB`
          : '—';
      const cores =
        tel.cpu_cores ?? (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined) ?? 8;
      const uptime = formatDuration(tel.uptime_sec);
      const modeLabel = typeof tel.engine_mode === 'string' && tel.engine_mode ? tel.engine_mode : 'rust-engine';

      setPill('engine-mode-badge', modeLabel, 'on');
      setText('cache-hit-rate', hitRate);
      setText('cache-disk', `${diskMb} MB / ${settingsStore.get().cacheQuotaMb} MB (${files} files)`);
      setText('cache-rss', rss);
      setText('cache-uptime', `${cores} cores, ${uptime}`);
    } else {
      setPill('engine-mode-badge', 'Offline', 'off');
      setText('cache-hit-rate', '—');
      setText('cache-disk', '—');
      setText('cache-rss', '—');
      setText('cache-uptime', '—');
    }

    // 4. Offline Data Packs & Local Cache Summary
    try {
      const offlineStatus = await probeOfflinePacksStatus(API_BASE, fetch, signal, tel);
      if (signal.aborted || this.destroyed) return;
      this.syncOfflineDataPacksUI(offlineStatus);
    } catch {
      // Offline probe failures stay non-fatal
    }
  }

  private async runLocalProviderDetection(): Promise<void> {
    if (this.destroyed) return;
    this.detectAbort?.abort();
    const controller = new AbortController();
    this.detectAbort = controller;

    const statusEl = this.el.querySelector<HTMLElement>('[data-slot="ai-detect-status"]');
    const detectBtn = this.el.querySelector<HTMLButtonElement>('[data-action="detect-local-ai"]');
    this.detectError = null;
    if (statusEl) statusEl.textContent = 'Probing server environment flags, local CLIs, and Ollama...';
    if (detectBtn) detectBtn.disabled = true;
    this.renderAuthDiscoverySummary?.(true);

    try {
      const detected = await detectLocalAiProviders(API_BASE, fetch, controller.signal);
      if (controller.signal.aborted || this.destroyed) return;
      if (this.detectAbort === controller) {
        this.detectAbort = null;
        if (detectBtn) detectBtn.disabled = false;
      }
      this.lastDetected = detected;
      this.detectError = null;
      this.renderDetectedBadges(detected);
      this.syncKeyBadges();
    } catch {
      if (controller.signal.aborted || this.destroyed) return;
      if (this.detectAbort === controller) {
        this.detectAbort = null;
        if (detectBtn) detectBtn.disabled = false;
      }
      this.lastDetected = null;
      this.detectError = 'Local provider detection unavailable (server offline).';
      this.resetDetectedBadgesOffline();
      if (statusEl) statusEl.textContent = this.detectError;
      this.syncKeyBadges();
    } finally {
      if (this.detectAbort === controller) {
        this.detectAbort = null;
        if (detectBtn && !this.destroyed) detectBtn.disabled = false;
      }
    }
  }

  private resetDetectedBadgesOffline(): void {
    const resetBadge = (key: string, label: string) => {
      const pill = this.el?.querySelector?.<HTMLElement>(`[data-detect-badge="${key}"]`);
      if (!pill) return;
      pill.textContent = label;
      pill.classList.remove('is-on');
      pill.classList.add('is-off');
    };
    resetBadge('env', 'Env (Offline)');
    resetBadge('ollama', 'Ollama (Offline)');
    resetBadge('claude', 'Claude CLI');
    resetBadge('codex', 'Codex CLI');
    resetBadge('gemini', 'Gemini CLI');
    resetBadge('vllm', 'vLLM CLI');
    const useOllamaBtn = this.el?.querySelector?.<HTMLButtonElement>('[data-action="use-detected-ollama"]');
    if (useOllamaBtn) useOllamaBtn.hidden = true;
  }

  private renderAuthDiscoverySummary(probing = false): void {
    const slot = this.el?.querySelector?.<HTMLElement>('[data-slot="ai-auth-discovery-summary"]');
    if (!slot) return;
    const settings = settingsStore.get();
    const openRouterKey = getAiProviderApiKey('openrouter');
    const openRouterStorageMode = openRouterKey
      ? getEffectiveAiKeyStorageMode('openrouter')
      : 'none';
    const summary = buildAiAuthDiscoverySummary(this.lastDetected, {
      activeProvider: settings.aiProvider,
      hasOpenRouterSessionKey: Boolean(openRouterKey),
      openRouterStorageMode,
      sessionStorageOptIn:
        openRouterStorageMode === 'session' || isAiSessionStorageOptIn(),
      hasActiveProviderKey: Boolean(getAiProviderApiKey(settings.aiProvider)),
      useServerEnv: Boolean(settings.aiUseServerEnv),
      probing,
      probeError: this.detectError,
    });
    this.lastDiscoverySummary = summary;
    slot.innerHTML = renderDetectedAuthSummaryHtml(summary);
  }

  private renderDetectedBadges(detected: DetectedAiProviders): void {
    const updateBadge = (key: string, label: string, active: boolean) => {
      const pill = this.el.querySelector<HTMLElement>(`[data-detect-badge="${key}"]`);
      if (!pill) return;
      pill.textContent = label;
      pill.classList.toggle('is-on', active);
      pill.classList.toggle('is-off', !active);
    };

    const serverEnvAllowed = detected.server_env_allowed !== false;
    const envKeys = detected.env_keys ?? {
      anthropic: false,
      openai: false,
      gemini: false,
      openrouter: false,
      tng: false,
    };
    const envActiveNames: string[] = [];
    if (envKeys.anthropic) envActiveNames.push('Anthropic');
    if (envKeys.openai) envActiveNames.push('OpenAI');
    if (envKeys.gemini) envActiveNames.push('Gemini');
    if (envKeys.openrouter) envActiveNames.push('OpenRouter');
    if (envKeys.tng) envActiveNames.push('TNG');

    updateBadge(
      'env',
      envActiveNames.length > 0
        ? serverEnvAllowed
          ? `Env (${envActiveNames.join(', ')})`
          : `Env Locked (${envActiveNames.join(', ')})`
        : 'Env (None)',
      envActiveNames.length > 0 && serverEnvAllowed,
    );

    const ollamaModels = Array.isArray(detected.ollama?.models) ? detected.ollama.models : [];
    const ollamaReachable = Boolean(detected.ollama?.reachable);
    const ollamaCount = ollamaModels.length;
    updateBadge(
      'ollama',
      ollamaReachable
        ? `Ollama (${ollamaCount} ${ollamaCount === 1 ? 'model' : 'models'})`
        : 'Ollama (Offline)',
      ollamaReachable,
    );

    const useOllamaBtn = this.el.querySelector<HTMLButtonElement>('[data-action="use-detected-ollama"]');
    if (useOllamaBtn) {
      useOllamaBtn.hidden = !ollamaReachable;
    }

    const localClis = Array.isArray(detected.local_clis) ? detected.local_clis : [];
    const cliLabelMap: Array<[string, string]> = [
      ['claude', 'Claude CLI'],
      ['codex', 'Codex CLI'],
      ['gemini', 'Gemini CLI'],
      ['vllm', 'vLLM CLI'],
    ];
    for (const [id, label] of cliLabelMap) {
      const avail = localClis.some((c) => c && c.id === id && c.available);
      updateBadge(id, avail ? `${label} Ready` : label, avail);
    }

    const statusEl = this.el.querySelector<HTMLElement>('[data-slot="ai-detect-status"]');
    if (statusEl) {
      const summaryParts: string[] = [];
      if (envActiveNames.length > 0) {
        summaryParts.push(
          serverEnvAllowed
            ? `Env keys: ${envActiveNames.join(', ')}`
            : `Env keys locked (${envActiveNames.join(', ')}; set CGS_AI_ALLOW_SERVER_ENV=1 or CGS_AUTH_TOKEN)`,
        );
      }
      if (ollamaReachable) {
        summaryParts.push(
          ollamaCount > 0
            ? `Ollama models: ${ollamaModels.slice(0, 3).join(', ')}`
            : 'Ollama reachable (no models pulled)',
        );
      }
      const cliReady = cliLabelMap
        .filter(([id]) => localClis.some((c) => c && c.id === id && c.available))
        .map(([, lbl]) => lbl);
      if (cliReady.length > 0) summaryParts.push(`CLIs: ${cliReady.join(', ')}`);
      statusEl.textContent =
        summaryParts.length > 0
          ? summaryParts.join(', ')
          : 'No local env keys, Ollama server, or CLI agents detected.';
    }

    this.renderAuthDiscoverySummary(false);
  }

  private async startOpenRouterOAuth(): Promise<void> {
    if (this.destroyed) return;
    const statusEl = this.el.querySelector<HTMLElement>('[data-slot="ai-detect-status"]');
    try {
      if (isTauriRuntime()) {
        const result = await runDesktopOpenRouterOAuth({
          apiBase: API_BASE,
          onNotify: this.opts.onNotify,
          onStatus: (msg) => {
            if (!this.destroyed && statusEl) statusEl.textContent = msg;
          },
          onListenerStarted: (id) => {
            if (this.destroyed) {
              void cancelDesktopOpenRouterOAuthListener(id);
              return;
            }
            this.desktopOAuthListenerId = id;
          },
        });
        this.desktopOAuthListenerId = null;
        if (this.destroyed) return;
        if (result.status === 'completed') {
          if (statusEl) statusEl.textContent = 'Signed in with OpenRouter.';
          this.syncKeyBadges();
        } else if (result.status === 'failed' && statusEl) {
          statusEl.textContent = result.error;
        }
        return;
      }

      if (typeof window === 'undefined' || !window.location) {
        throw new Error('Browser location unavailable for OpenRouter OAuth redirect.');
      }
      const { verifier, challenge } = await createPkcePair(64);
      if (this.destroyed) return;
      const state = generateOAuthState();
      const callbackUrl = `${window.location.origin}${window.location.pathname}`;
      const authUrl = buildOpenRouterAuthUrl(callbackUrl, challenge, state);
      storePkceVerifier(verifier);
      storeOAuthState(state);
      if (statusEl) statusEl.textContent = 'Redirecting to OpenRouter OAuth PKCE sign-in...';
      window.location.assign(authUrl);
    } catch (err) {
      this.desktopOAuthListenerId = null;
      if (this.destroyed) return;
      const detail =
        err instanceof Error && err.message
          ? err.message
          : 'Could not initialize OpenRouter OAuth PKCE flow.';
      if (statusEl) statusEl.textContent = detail;
      this.opts.onNotify?.('OpenRouter OAuth unavailable', detail);
    }
  }

  dispose(): void {
    this.destroy();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this._unbindRovingTablists();
    this.clearBackdropClickGuard();
    this.clearDocEscapeListener();
    this.close({ silent: true });
    this.blurFocusedDescendant();
    this.el?.setAttribute?.('aria-hidden', 'true');
    this.diagAbort?.abort();
    this.diagAbort = null;
    this.abortBackendsProbe();
    this.abortAiTestProbe();
    this.abortDetectProbe();
    this.abortDesktopOAuth();
    this.syncModesAbort?.abort();
    this.syncModesAbort = null;
    this.resetAiKeyInputState();
    this.resetTngKeyInputState();
    if (Array.isArray(this.listenerCleanups)) {
      for (const cleanup of this.listenerCleanups) {
        cleanup();
      }
      this.listenerCleanups.length = 0;
    }
    if (this.backendModeAborts) {
      for (const ctrl of this.backendModeAborts.values()) {
        ctrl.abort();
      }
      this.backendModeAborts.clear();
    }
    this.pendingBackendModeKeys?.clear();
    this.clearAllCopyButtonTimers();
    this.disarmResetButtons();
    this.managedEnvs?.destroy();
    this.updates?.destroy();
    this.managedEnvs = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.unsubSettings?.();
    this.unsubSettings = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el?.remove?.();
  }
}
