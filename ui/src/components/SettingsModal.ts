import { API_BASE } from '../api/client';
import {
  settingsStore,
  type MathTypographyMode,
  type StudioSettings,
  type TooltipDelayMs,
  type UiDensityMode,
} from '../state/settings';
import { store } from '../state/store';
import type { ScaleId, ThemeMode } from '../types';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

export type SettingsTabId = 'tooltips' | 'appearance' | 'audio' | 'diagnostics';

const TNG_SESSION_KEY_STORAGE = 'cgs_tng_session_api_key';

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

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

export class SettingsModal {
  readonly el: HTMLDivElement;
  private openState = false;
  private activeTab: SettingsTabId = 'tooltips';
  private readonly opts: SettingsModalOptions;
  private diagAbort: AbortController | null = null;
  private unsubSettings: (() => void) | null = null;

  constructor(opts: SettingsModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop settings-modal-backdrop';
    this.el.setAttribute('data-settings-modal', '');
    this.render();
    this.bindEvents();
    this.syncUI(settingsStore.get());

    this.unsubSettings = settingsStore.subscribe((settings) => {
      this.syncUI(settings);
    });
    store.subscribe((st, changed) => {
      if (changed.has('swapPanes')) {
        this.syncWorkspaceSwitches(st.swapPanes);
      }
    });
    this.syncWorkspaceSwitches(store.get().swapPanes);
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(tab?: SettingsTabId): void {
    if (tab) this.setTab(tab);
    if (!this.openState) {
      this.openState = true;
      this.el.classList.add('open');
      uisfx.play('popover-open');
    }
    this.syncUI(settingsStore.get());
    if (this.activeTab === 'diagnostics') {
      void this.refreshDiagnostics();
    }
  }

  close(opts: { silent?: boolean } = {}): void {
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.diagAbort?.abort();
    this.diagAbort = null;
    if (!opts.silent) {
      uisfx.play('popover-close');
    }
  }

  toggle(tab?: SettingsTabId): void {
    if (this.openState) {
      this.close();
    } else {
      this.open(tab);
    }
  }

  setTab(tab: SettingsTabId): void {
    this.activeTab = tab;
    this.el.querySelectorAll<HTMLButtonElement>('[data-settings-nav]').forEach((btn) => {
      const isActive = btn.dataset.settingsNav === tab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });
    this.el.querySelectorAll<HTMLElement>('[data-settings-pane]').forEach((pane) => {
      const show = pane.dataset.settingsPane === tab;
      pane.hidden = !show;
    });
    if (tab === 'diagnostics' && this.openState) {
      void this.refreshDiagnostics();
    }
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="settings-card" role="dialog" aria-modal="true" aria-labelledby="cgs-settings-title" tabindex="-1">
        <header class="settings-header">
          <div class="settings-header-left">
            <span class="settings-header-icon" aria-hidden="true">${iconSvg('settings', 16)}</span>
            <h2 id="cgs-settings-title" class="settings-title">Studio Settings</h2>
            <kbd class="kbd settings-shortcut-badge">⌘,</kbd>
          </div>
          <button
            type="button"
            class="icon-btn-flat settings-close-btn"
            data-action="close-settings"
            data-tip-title="Close Settings"
            data-tip-shortcut="Esc"
            aria-label="Close Settings"
          >${iconSvg('close', 14)}</button>
        </header>

        <div class="settings-body">
          <nav class="settings-sidebar" role="tablist" aria-label="Settings categories">
            <button
              type="button"
              class="settings-nav-btn active"
              role="tab"
              aria-selected="true"
              data-settings-nav="tooltips"
            >
              <span class="settings-nav-icon" aria-hidden="true">${iconSvg('help', 14)}</span>
              <span class="settings-nav-label">Tooltips &amp; Guidance</span>
            </button>
            <button
              type="button"
              class="settings-nav-btn"
              role="tab"
              aria-selected="false"
              data-settings-nav="appearance"
            >
              <span class="settings-nav-icon" aria-hidden="true">${iconSvg('sun', 14)}</span>
              <span class="settings-nav-label">Appearance &amp; Type</span>
            </button>
            <button
              type="button"
              class="settings-nav-btn"
              role="tab"
              aria-selected="false"
              data-settings-nav="audio"
            >
              <span class="settings-nav-icon" aria-hidden="true">${iconSvg('sound-on', 14)}</span>
              <span class="settings-nav-label">Audio &amp; Controls</span>
            </button>
            <button
              type="button"
              class="settings-nav-btn"
              role="tab"
              aria-selected="false"
              data-settings-nav="diagnostics"
            >
              <span class="settings-nav-icon" aria-hidden="true">${iconSvg('sliders', 14)}</span>
              <span class="settings-nav-label">APIs, Cache &amp; Status</span>
            </button>
          </nav>

          <div class="settings-content">
            <!-- 1. Tooltips & Guidance -->
            <section class="settings-pane" data-settings-pane="tooltips" role="tabpanel" aria-label="Tooltips and Guidance">
              <div class="settings-pane-head">
                <h3 class="settings-pane-title">Tooltips &amp; Guidance</h3>
                <p class="settings-pane-desc">Control floating scientific tooltips across the workspace, analysis panels, and 3D stage.</p>
              </div>

              <div class="settings-group settings-hero-group">
                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">
                      <span>Enable Tooltips Across Studio</span>
                      <span class="settings-status-pill is-on" data-slot="tooltips-live-badge">Active</span>
                    </div>
                    <div class="settings-row-sub">
                      Master switch for both custom floating cards and native browser tooltips in the studio and 3D viewport.
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="true"
                    class="settings-switch"
                    data-setting="tooltipsEnabled"
                    aria-label="Enable Tooltips Across Studio"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>
              </div>

              <div class="settings-group" data-slot="tooltip-sub-options">
                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Hover Delay</div>
                    <div class="settings-row-sub">Wait duration before floating tooltips appear on pointer hover.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Tooltip delay">
                    <button type="button" class="segmented-btn" data-setting-seg="tooltipDelayMs" data-value="120">Instant 120 ms</button>
                    <button type="button" class="segmented-btn active" data-setting-seg="tooltipDelayMs" data-value="350">Standard 350 ms</button>
                    <button type="button" class="segmented-btn" data-setting-seg="tooltipDelayMs" data-value="650">Relaxed 650 ms</button>
                  </div>
                </div>

                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Show Keyboard Shortcuts</div>
                    <div class="settings-row-sub">Display compact keycap pills (⌘K, ⌘J, ⌘,, F) in tooltip headers.</div>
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

                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Detailed Tooltips</div>
                    <div class="settings-row-sub">Show the full explanation on hover, not only the name.</div>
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

                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Show Physics Equations &amp; Units</div>
                    <div class="settings-row-sub">Include astrophysical definitions, ionization regimes, and physical units in tooltip footers.</div>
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

              <div class="settings-preview-card">
                <div class="settings-preview-copy">
                  <div class="settings-row-title">Live Tooltip Preview</div>
                  <div class="settings-row-sub" data-slot="tooltip-preview-hint">
                    Hover the pill to feel your current delay, shortcut badge, and physics footer live.
                  </div>
                </div>
                <button
                  type="button"
                  class="settings-preview-pill"
                  data-slot="tooltip-test-pill"
                  data-tip-title="O VI 1032 Å Warm-Hot CGM Tracer"
                  data-tip="Tests your live master switch, hover delay, keyboard shortcut badge, and physics equation line."
                  data-tip-shortcut="⌘,"
                  data-tip-physics="log(T / K) ≈ 5.45  |  λ₀ = 1031.93 Å  |  f = 0.1325"
                >Hover me to test tooltip</button>
              </div>
            </section>

            <!-- 2. Appearance & Typography -->
            <section class="settings-pane" data-settings-pane="appearance" role="tabpanel" aria-label="Appearance and Typography" hidden>
              <div class="settings-pane-head">
                <h3 class="settings-pane-title">Appearance &amp; Typography</h3>
                <p class="settings-pane-desc">Customize surface theme, color-vision safety, publication math styling, and layout density.</p>
              </div>

              <div class="settings-group">
                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Surface Theme</div>
                    <div class="settings-row-sub">Synced live with the header theme switcher and 3D stage.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Workspace theme">
                    <button type="button" class="segmented-btn active" data-setting-seg="theme" data-value="dark">Dark</button>
                    <button type="button" class="segmented-btn" data-setting-seg="theme" data-value="light">Light</button>
                  </div>
                </div>

                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Colorblind-Safe Palette</div>
                    <div class="settings-row-sub">Locks 3D colormaps to Cividis and 2D series to Okabe-Ito with hollow saturated markers.</div>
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

                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Math Typography</div>
                    <div class="settings-row-sub">Choose publication-style serif math symbols or crisp plain monospace labels.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Math typography mode">
                    <button type="button" class="segmented-btn active" data-setting-seg="mathTypography" data-value="latex">Publication Math (LaTeX)</button>
                    <button type="button" class="segmented-btn" data-setting-seg="mathTypography" data-value="plain">Plain Monospace</button>
                  </div>
                </div>

                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">UI Density</div>
                    <div class="settings-row-sub">Tighter vertical spacing for dense multi-panel inspection on smaller laptop displays.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="UI density">
                    <button type="button" class="segmented-btn active" data-setting-seg="uiDensity" data-value="standard">Standard</button>
                    <button type="button" class="segmented-btn" data-setting-seg="uiDensity" data-value="compact">Compact</button>
                  </div>
                </div>

                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Reduced Motion</div>
                    <div class="settings-row-sub">Minimizes modal transitions, tooltip fades, and subtle UI motion across the studio.</div>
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

                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Swap 3D / Spectra Sides</div>
                    <div class="settings-row-sub">Place the spectra pane on the left and the 3D viewport on the right (Alt+S).</div>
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

                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Show Status Bar</div>
                    <div class="settings-row-sub">Display the bottom status bar with connection state and data credits (Alt+B).</div>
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
            </section>

            <!-- 3. Audio & Controls -->
            <section class="settings-pane" data-settings-pane="audio" role="tabpanel" aria-label="Audio and Controls" hidden>
              <div class="settings-pane-head">
                <h3 class="settings-pane-title">Audio &amp; Controls</h3>
                <p class="settings-pane-desc">Configure tactile Web Audio feedback, default cosmic scale, and keyboard navigation.</p>
              </div>

              <div class="settings-group">
                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">UI Sound Effects</div>
                    <div class="settings-row-sub">Subtle Web Audio micro-clicks for sightlines, scale switches, and modal transitions.</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked="true"
                    class="settings-switch"
                    data-setting="soundEnabled"
                    aria-label="UI Sound Effects"
                  ><span class="settings-switch-thumb" aria-hidden="true"></span></button>
                </div>

                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Default Cosmic Scale</div>
                    <div class="settings-row-sub">Preferred starting regime when opening a new workspace without a deep-link hash.</div>
                  </div>
                  <div class="segmented settings-seg" role="group" aria-label="Default cosmic scale">
                    <button type="button" class="segmented-btn" data-setting-seg="defaultScale" data-value="ISM">ISM</button>
                    <button type="button" class="segmented-btn active" data-setting-seg="defaultScale" data-value="CGM">CGM</button>
                    <button type="button" class="segmented-btn" data-setting-seg="defaultScale" data-value="ICM">ICM</button>
                    <button type="button" class="segmented-btn" data-setting-seg="defaultScale" data-value="IGM">IGM</button>
                  </div>
                </div>
              </div>

              <div class="settings-group">
                <div class="settings-row">
                  <div class="settings-row-text">
                    <div class="settings-row-title">Keyboard Shortcuts Reference</div>
                    <div class="settings-row-sub">View all navigation, 3D camera, spectra caliper, and studio hotkeys.</div>
                  </div>
                  <button
                    type="button"
                    class="mini-pill-btn"
                    data-action="open-shortcuts"
                  >Open Shortcuts <kbd class="kbd" style="margin-left:4px;">?</kbd></button>
                </div>

                <div class="settings-shortcuts-strip">
                  <span class="settings-kbd-chip"><kbd class="kbd">⌘,</kbd><span>Settings</span></span>
                  <span class="settings-kbd-chip"><kbd class="kbd">⌘K</kbd><span>Command Palette</span></span>
                  <span class="settings-kbd-chip"><kbd class="kbd">⌘J</kbd><span>Sightline Finder</span></span>
                  <span class="settings-kbd-chip"><kbd class="kbd">⌘O</kbd><span>Open Simulation</span></span>
                  <span class="settings-kbd-chip"><kbd class="kbd">Space</kbd><span>Cast Ray</span></span>
                  <span class="settings-kbd-chip"><kbd class="kbd">T</kbd><span>Theme</span></span>
                </div>
              </div>
            </section>

            <!-- 4. APIs, Cache & Diagnostics -->
            <section class="settings-pane" data-settings-pane="diagnostics" role="tabpanel" aria-label="APIs, Cache and Diagnostics" hidden>
              <div class="settings-pane-head settings-pane-head-row">
                <div>
                  <h3 class="settings-pane-title">APIs, Cache &amp; Diagnostics</h3>
                  <p class="settings-pane-desc">Live server status for Claude AI Ask, IllustrisTNG Web API, and local SSD/memory caches.</p>
                </div>
                <button type="button" class="mini-pill-btn" data-action="refresh-diag">
                  ${iconSvg('refresh', 12)}
                  <span>Refresh</span>
                </button>
              </div>

              <div class="settings-diag-grid">
                <div class="settings-diag-card" data-diag-card="chat">
                  <div class="settings-diag-head">
                    <span class="settings-diag-title">Claude AI Ask Status</span>
                    <span class="settings-status-pill" data-diag="chat-mode">Checking…</span>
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

                <div class="settings-diag-card" data-diag-card="tng">
                  <div class="settings-diag-head">
                    <span class="settings-diag-title">IllustrisTNG Web API</span>
                    <span class="settings-status-pill" data-diag="tng-key-badge">Checking…</span>
                  </div>
                  <div class="settings-diag-meta mono" data-diag="tng-meta">Supported runs: — | Cached cutouts: —</div>
                  <div class="settings-diag-actions">
                    <button type="button" class="mini-pill-btn" data-action="open-tng-tab">Open TNG API Tab ↗</button>
                    <button
                      type="button"
                      class="mini-pill-btn"
                      data-action="clear-tng-key"
                      data-tip-title="Clear TNG Session Key"
                      data-tip="Remove your browser session-stored IllustrisTNG API key from sessionStorage."
                      hidden
                    >Clear Session Key</button>
                  </div>
                </div>

                <div class="settings-diag-card settings-diag-card-wide" data-diag-card="cache">
                  <div class="settings-diag-head">
                    <span class="settings-diag-title">SSD &amp; Memory Cache</span>
                    <span class="settings-status-pill" data-diag="engine-mode-badge">Checking…</span>
                  </div>
                  <div class="settings-diag-stats mono">
                    <div class="settings-diag-stat">
                      <span class="settings-diag-stat-lbl">Cache Hit Rate</span>
                      <span class="settings-diag-stat-val" data-diag="cache-hit-rate">—</span>
                    </div>
                    <div class="settings-diag-stat">
                      <span class="settings-diag-stat-lbl">SSD Disk Cache</span>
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
              </div>

              <div class="settings-reset-bar">
                <div class="settings-row-text">
                  <div class="settings-row-title">Reset Workspace Preferences</div>
                  <div class="settings-row-sub">Restore tooltips, theme, math typography, audio, and layout defaults.</div>
                </div>
                <button type="button" class="settings-danger-btn" data-action="reset-settings">
                  Reset All Settings to Defaults
                </button>
              </div>
            </section>
          </div>
        </div>
      </div>
    `;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close-settings"]')?.addEventListener('click', () => {
      this.close();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-settings-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.settingsNav as SettingsTabId;
        if (tab && tab !== this.activeTab) {
          uisfx.play('select');
          this.setTab(tab);
        }
      });
    });

    // Boolean switches
    this.el.querySelectorAll<HTMLButtonElement>('[data-setting]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.setting as keyof StudioSettings;
        const cur = settingsStore.get();
        const prev = Boolean(cur[key]);
        const next = !prev;
        if (key !== 'soundEnabled') {
          uisfx.play(next ? 'toggle-on' : 'toggle-off');
        }
        settingsStore.update({ [key]: next } as Partial<StudioSettings>);
      });
    });

    // Workspace switches (StudioStore-backed)
    this.el.querySelectorAll<HTMLButtonElement>('[data-workspace-setting]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.workspaceSetting === 'swapPanes') {
          const next = store.toggleSwapPanes();
          uisfx.play(next ? 'toggle-on' : 'toggle-off');
        }
      });
    });

    // Segmented selectors
    this.el.querySelectorAll<HTMLButtonElement>('[data-setting-seg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.settingSeg;
        const val = btn.dataset.value;
        if (!key || !val) return;
        uisfx.play('select');
        if (key === 'tooltipDelayMs') {
          settingsStore.update({ tooltipDelayMs: Number(val) as TooltipDelayMs });
        } else if (key === 'theme') {
          settingsStore.update({ theme: val as ThemeMode });
        } else if (key === 'mathTypography') {
          settingsStore.update({ mathTypography: val as MathTypographyMode });
        } else if (key === 'uiDensity') {
          settingsStore.update({ uiDensity: val as UiDensityMode });
        } else if (key === 'defaultScale') {
          settingsStore.update({ defaultScale: val as ScaleId });
        }
      });
    });

    this.el.querySelector('[data-action="open-shortcuts"]')?.addEventListener('click', () => {
      this.close({ silent: true });
      this.opts.onOpenShortcuts?.();
    });

    this.el.querySelector('[data-action="open-tng-tab"]')?.addEventListener('click', () => {
      this.close({ silent: true });
      this.opts.onOpenTngApiTab?.();
    });

    this.el.querySelector('[data-action="clear-tng-key"]')?.addEventListener('click', () => {
      try {
        sessionStorage.removeItem(TNG_SESSION_KEY_STORAGE);
      } catch {
        // ignore storage errors
      }
      uisfx.play('select');
      this.opts.onNotify?.('IllustrisTNG session key cleared', 'Removed from browser sessionStorage');
      void this.refreshDiagnostics();
    });

    this.el.querySelector('[data-action="refresh-diag"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.refreshDiagnostics();
    });

    this.el.querySelector('[data-action="reset-settings"]')?.addEventListener('click', () => {
      uisfx.play('select');
      settingsStore.reset();
      this.opts.onNotify?.('Settings restored to defaults', 'Tooltips on, dark theme, LaTeX math');
    });
  }

  private syncUI(settings: StudioSettings): void {
    // Switches
    const boolKeys: Array<keyof StudioSettings> = [
      'tooltipsEnabled',
      'tooltipShowShortcuts',
      'tooltipShowPhysics',
      'tooltipShowDetails',
      'colorblindSafe',
      'reducedMotion',
      'showPerfFooter',
      'soundEnabled',
    ];
    for (const key of boolKeys) {
      const btn = this.el.querySelector<HTMLButtonElement>(`[data-setting="${key}"]`);
      if (!btn) continue;
      const val = Boolean(settings[key]);
      btn.setAttribute('aria-checked', String(val));
      btn.classList.toggle('is-checked', val);
    }

    // Live Tooltips badge + preview state
    const badge = this.el.querySelector<HTMLElement>('[data-slot="tooltips-live-badge"]');
    if (badge) {
      badge.textContent = settings.tooltipsEnabled ? 'Active' : 'Disabled';
      badge.classList.toggle('is-on', settings.tooltipsEnabled);
      badge.classList.toggle('is-off', !settings.tooltipsEnabled);
    }
    const subOptions = this.el.querySelector<HTMLElement>('[data-slot="tooltip-sub-options"]');
    if (subOptions) {
      subOptions.classList.toggle('is-dimmed', !settings.tooltipsEnabled);
    }
    const previewHint = this.el.querySelector<HTMLElement>('[data-slot="tooltip-preview-hint"]');
    if (previewHint) {
      previewHint.textContent = settings.tooltipsEnabled
        ? `Hover the pill to test (${settings.tooltipDelayMs} ms delay, shortcuts ${settings.tooltipShowShortcuts ? 'on' : 'off'}, physics ${settings.tooltipShowPhysics ? 'on' : 'off'}).`
        : 'Tooltips are currently disabled everywhere — enable the switch above to preview.';
    }

    // Segmented controls
    const syncSeg = (key: string, activeVal: string) => {
      this.el
        .querySelectorAll<HTMLButtonElement>(`[data-setting-seg="${key}"]`)
        .forEach((btn) => {
          const isActive = btn.dataset.value === activeVal;
          btn.classList.toggle('active', isActive);
          btn.setAttribute('aria-pressed', String(isActive));
        });
    };
    syncSeg('tooltipDelayMs', String(settings.tooltipDelayMs));
    syncSeg('theme', settings.theme);
    syncSeg('mathTypography', settings.mathTypography);
    syncSeg('uiDensity', settings.uiDensity);
    syncSeg('defaultScale', settings.defaultScale);
  }

  private syncWorkspaceSwitches(swapPanes: boolean): void {
    const swapBtn = this.el.querySelector<HTMLButtonElement>('[data-workspace-setting="swapPanes"]');
    if (swapBtn) {
      swapBtn.setAttribute('aria-checked', String(swapPanes));
      swapBtn.classList.toggle('is-checked', swapPanes);
    }
  }

  private async refreshDiagnostics(): Promise<void> {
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
        return (await res.json()) as T;
      } catch {
        return null;
      }
    };

    const [chat, tng, tel] = await Promise.all([
      fetchJson<ChatStatusPayload>('/api/chat/status'),
      fetchJson<TngSimulationsPayload>('/api/tng/simulations'),
      fetchJson<TelemetryPayload>('/api/telemetry'),
    ]);
    if (signal.aborted) return;

    // 1. Claude AI Ask Status
    if (chat) {
      const modeLabel = formatChatModeLabel(chat.mode, chat.enabled);
      setPill('chat-mode', modeLabel, chat.enabled ? 'on' : 'warn');
      setText('chat-model', `Model: ${chat.model || 'local-physics'}  |  Burst: ${chat.burst_remaining ?? 0}/${chat.burst_limit ?? 0}`);
      const used = Number(chat.client_daily_used ?? 0);
      const limit = Math.max(1, Number(chat.client_daily_limit ?? 50));
      const pct = Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
      setText('chat-quota-text', `${used} / ${limit} today`);
      const fill = this.el.querySelector<HTMLElement>('[data-diag="chat-quota-fill"]');
      if (fill) fill.style.width = `${pct}%`;
      const barWrap = this.el.querySelector<HTMLElement>('[data-diag="chat-quota-bar-wrap"]');
      if (barWrap) barWrap.setAttribute('aria-valuenow', String(pct));
      setText(
        'chat-global-text',
        `Global today: ${chat.global_daily_used ?? 0} / ${chat.global_daily_limit ?? 500}  |  Rate limit: ${chat.per_hour_limit ?? 60}/hr`,
      );
    } else {
      setPill('chat-mode', 'Local Physics', 'warn');
      setText('chat-model', 'Offline or chat endpoint unreachable');
      setText('chat-quota-text', '0 / 0 today');
      setText('chat-global-text', 'Local physics guide available offline');
    }

    // 2. IllustrisTNG Web API
    let hasSessionKey = false;
    try {
      hasSessionKey = Boolean(sessionStorage.getItem(TNG_SESSION_KEY_STORAGE)?.trim());
    } catch {
      hasSessionKey = false;
    }
    const clearKeyBtn = this.el.querySelector<HTMLButtonElement>('[data-action="clear-tng-key"]');
    if (clearKeyBtn) {
      clearKeyBtn.hidden = !hasSessionKey;
    }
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
        `${simCount} TNG simulations  |  ${cutoutCount} cached cutout${cutoutCount === 1 ? '' : 's'}`,
      );
    } else {
      setPill('tng-key-badge', hasSessionKey ? 'Session Key Saved' : 'Offline', hasSessionKey ? 'warn' : 'off');
      setText('tng-meta', 'TNG Web API metadata unavailable');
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
      const hitRate = total > 0 ? `${Math.round((hits / total) * 100)}% (${hits}/${total})` : 'Warm standby';
      const diskMb = typeof tel.cache_mb === 'number' ? tel.cache_mb.toFixed(1) : '0.0';
      const files = tel.cache_files ?? 0;
      const rss = typeof tel.rss_mb === 'number' ? `${Math.round(tel.rss_mb)} MB` : '—';
      const cores = tel.cpu_cores ?? navigator.hardwareConcurrency ?? 8;
      const uptime = formatDuration(tel.uptime_sec);
      const modeLabel = escapeHtml(tel.engine_mode || 'rust-engine');

      setPill('engine-mode-badge', modeLabel, 'on');
      setText('cache-hit-rate', hitRate);
      setText('cache-disk', `${diskMb} MB (${files} files)`);
      setText('cache-rss', rss);
      setText('cache-uptime', `${cores} cores  |  ${uptime}`);
    } else {
      setPill('engine-mode-badge', 'Offline', 'off');
      setText('cache-hit-rate', '—');
      setText('cache-disk', '—');
      setText('cache-rss', '—');
      setText('cache-uptime', '—');
    }
  }

  dispose(): void {
    this.close({ silent: true });
    this.unsubSettings?.();
    this.unsubSettings = null;
  }
}
