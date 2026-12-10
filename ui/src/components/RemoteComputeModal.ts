import '../styles/remote-compute-modal.css';
import { API_BASE } from '../api/client';
import {
  parseSlurmGpuTypeFromGres,
  queuedJobLabel,
  validateRemoteResources,
} from '../lib/remoteQueue';
import { settingsStore } from '../state/settingsStore';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { escapeHtml as escHtml } from '../utils/mathFormat';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
export type SchedulerKind = 'auto' | 'direct' | 'slurm' | 'pbs' | 'lsf';
export type ConnectionStateKind = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface GpuInfo {
  name: string;
  memory_mb?: number | null;
}

export interface LocalHardwareSummary {
  hostname: string;
  os: string;
  arch: string;
  cpus: number;
  ram_gb: number;
  gpus: GpuInfo[];
}

export interface RemoteClusterProfile {
  id: string;
  name: string;
  ssh_host: string;
  user?: string | null;
  port?: number | null;
  scheduler: SchedulerKind;
  cpus: number;
  ram_gb: number;
  gpus: number;
  gpu_type?: string | null;
  partition?: string | null;
  account?: string | null;
  walltime: string;
  remote_binary: string;
  remote_cache_dir?: string | null;
  remote_snapshot?: string | null;
}

export interface SshConfigHost {
  alias: string;
  hostname?: string | null;
  user?: string | null;
  port?: number | null;
  identity_file?: string | null;
  proxy_jump?: string | null;
}

export interface ProfilesListResponse {
  profiles: RemoteClusterProfile[];
  discovered_hosts: SshConfigHost[];
  local_hardware: LocalHardwareSummary;
  ssh_config_path?: string | null;
}

export interface PartitionInfo {
  name: string;
  is_default: boolean;
  cpus: number;
  mem_mb: number;
  gres: string;
  max_time: string;
}

export interface ProbeResponse {
  reachable: boolean;
  hostname: string;
  os: string;
  cpus: number;
  ram_gb: number;
  gpus: GpuInfo[];
  scheduler: SchedulerKind;
  detected_schedulers: SchedulerKind[];
  partitions: PartitionInfo[];
  remote_cgs_found: boolean;
  remote_cgs_path?: string | null;
  probe_ms: number;
  error?: string | null;
}

export interface ScriptPreviewResponse {
  resolved_scheduler: SchedulerKind;
  submit_command: string;
  script: string;
  tunnel_command: string;
  cancel_command?: string | null;
  rayon_num_threads: number;
  cache_max_mb: number;
  enforcement_summary: string;
}

export interface RemoteStatusResponse {
  mode: 'local' | 'remote';
  state: ConnectionStateKind;
  scheduler?: SchedulerKind | null;
  profile?: RemoteClusterProfile | null;
  local_endpoint?: string | null;
  remote_node?: string | null;
  remote_port?: number | null;
  local_port?: number | null;
  job_id?: string | null;
  tunnel_pid?: number | null;
  allocated_cpus?: number | null;
  allocated_ram_gb?: number | null;
  allocated_gpus?: number | null;
  connected_since?: number | null;
  error?: string | null;
  /** Scheduler state while a batch job waits in the queue (for example PENDING). */
  job_state?: string | null;
  /** Whether the connected remote worker requires a server-side per-session bearer token. */
  has_auth_token?: boolean;
  local_hardware: LocalHardwareSummary;
}

export interface RemoteComputeModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onStatusChange?: (status: RemoteStatusResponse) => void;
  onClose?: () => void;
}

interface DraftClusterForm {
  id: string;
  name: string;
  ssh_host: string;
  user: string;
  port: string;
  scheduler: SchedulerKind;
  cpus: number;
  ram_gb: number;
  gpus: number;
  gpu_type: string;
  partition: string;
  account: string;
  walltime: string;
  remote_binary: string;
  remote_cache_dir: string;
  remote_snapshot: string;
}

const DEFAULT_DRAFT: DraftClusterForm = {
  id: '',
  name: 'Institute Slurm Cluster',
  ssh_host: 'sol',
  user: '',
  port: '',
  scheduler: 'slurm',
  cpus: 16,
  ram_gb: 64,
  gpus: 1,
  gpu_type: 'a100',
  partition: 'general',
  account: '',
  walltime: '02:00:00',
  remote_binary: 'cgs-server',
  remote_cache_dir: '',
  remote_snapshot: '',
};

const SCHEDULER_LABELS: Record<SchedulerKind, string> = {
  auto: 'Auto',
  direct: 'Direct SSH',
  slurm: 'Slurm',
  pbs: 'PBS',
  lsf: 'LSF',
};

function clampInt(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, Math.round(val)));
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function createDefaultDraft(overrides: Partial<DraftClusterForm> = {}): DraftClusterForm {
  const s = settingsStore.get();
  return {
    ...DEFAULT_DRAFT,
    cpus: s.slurmCores,
    partition: s.slurmPartition,
    ...overrides,
  };
}

export class RemoteComputeModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private openState = false;
  private readonly onWindowKeyDown = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && e.key === 'Escape' && this.openState) {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  };
  private opts: RemoteComputeModalOptions;

  private profiles: RemoteClusterProfile[] = [];
  private discoveredHosts: SshConfigHost[] = [];
  private localHardware: LocalHardwareSummary | null = null;
  private sshConfigPath: string | null = null;
  private status: RemoteStatusResponse | null = null;
  private lastProbe: ProbeResponse | null = null;
  private lastPreview: ScriptPreviewResponse | null = null;

  private draft: DraftClusterForm = createDefaultDraft();
  private unsubSettings: (() => void) | null = null;
  private selectedProfileId: string | null = null;
  private selectedSshAlias: string | null = null;

  private probing = false;
  private connecting = false;
  private disconnecting = false;
  private saving = false;
  private formError: string | null = null;
  private previewTimer: number | null = null;
  private previewSeq = 0;
  private connectPollTimer: number | null = null;
  private connectAbort: AbortController | null = null;
  private destroyed = false;

  // Cached DOM slots
  private headerBadgeEl!: HTMLElement;
  private localHwCardEl!: HTMLElement;
  private profilesListEl!: HTMLElement;
  private sshHostsListEl!: HTMLElement;
  private sshConfigHintEl!: HTMLElement;
  private probeStripEl!: HTMLElement;
  private enforcementEl!: HTMLElement;
  private scriptCodeEl!: HTMLElement;
  private tunnelCodeEl!: HTMLElement;
  private submitCodeEl!: HTMLElement;
  private previewMetaEl!: HTMLElement;
  private errorBannerEl!: HTMLElement;
  private hudStripEl!: HTMLElement;
  private probeBtn!: HTMLButtonElement;
  private saveBtn!: HTMLButtonElement;
  private connectBtn!: HTMLButtonElement;
  private disconnectBtn!: HTMLButtonElement;

  private nameInput!: HTMLInputElement;
  private hostInput!: HTMLInputElement;
  private userInput!: HTMLInputElement;
  private portInput!: HTMLInputElement;
  private cpusRange!: HTMLInputElement;
  private cpusNum!: HTMLInputElement;
  private ramRange!: HTMLInputElement;
  private ramNum!: HTMLInputElement;
  private gpusRange!: HTMLInputElement;
  private gpusNum!: HTMLInputElement;
  private gpuTypeInput!: HTMLInputElement;
  private walltimeInput!: HTMLInputElement;
  private partitionInput!: HTMLInputElement;
  private accountInput!: HTMLInputElement;
  private binaryInput!: HTMLInputElement;
  private cacheDirInput!: HTMLInputElement;
  private snapshotInput!: HTMLInputElement;

  constructor(opts: RemoteComputeModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.className = 'modal-backdrop rcm-backdrop';
    this.el.id = 'remote-compute-modal';
    this.render();
    this.bindEvents();
    this.syncFormToDom();
    this.syncHeaderAndFooter();
    this.unsubSettings = settingsStore.subscribe((settings, changed) => {
      if (this.selectedProfileId !== null) return;
      let dirty = false;
      if (changed.has('slurmPartition')) {
        this.draft.partition = settings.slurmPartition;
        dirty = true;
      }
      if (changed.has('slurmCores')) {
        this.draft.cpus = settings.slurmCores;
        dirty = true;
      }
      if (dirty) {
        this.syncFormToDom();
        this.schedulePreview();
      }
    });
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(): void {
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (this.openState) return;
    this.openState = true;
    this.el.classList.add('open');
    uisfx.play('popover-open');
    void this.refreshAll();
  }

  private clearTimersAndAbort(): void {
    if (this.previewTimer !== null) {
      window.clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    if (this.connectPollTimer !== null) {
      window.clearInterval(this.connectPollTimer);
      this.connectPollTimer = null;
    }
    if (this.connectAbort) {
      this.connectAbort.abort();
      this.connectAbort = null;
    }
  }

  close(options: { silent?: boolean } = {}): void {
    this.clearTimersAndAbort();
    this.el.setAttribute('aria-hidden', 'true');
    this._focusTrap?.deactivate({ restoreFocus: !options?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    if (!options.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  destroy(): void {
    this.destroyed = true;
    this.openState = false;
    this.clearTimersAndAbort();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.unsubSettings?.();
    this.unsubSettings = null;
    window.removeEventListener('keydown', this.onWindowKeyDown);
    this.el.remove();
  }

  private ensureConnectPolling(): void {
    if (this.destroyed || !this.openState || this.connectPollTimer !== null) return;
    this.connectPollTimer = window.setInterval(() => {
      if (this.destroyed || !this.openState) {
        this.clearTimersAndAbort();
        return;
      }
      void this.syncStatusSilently();
    }, 3000);
  }

  private stopConnectPolling(): void {
    if (this.connectPollTimer !== null) {
      window.clearInterval(this.connectPollTimer);
      this.connectPollTimer = null;
    }
  }

  /** Background status sync for TopHeader pill on startup. */
  async syncStatusSilently(): Promise<RemoteStatusResponse | null> {
    if (this.destroyed) return null;
    try {
      const res = await fetch(`${API_BASE}/api/remote/status`);
      if (this.destroyed || !res.ok) return null;
      const st = (await res.json()) as RemoteStatusResponse;
      if (this.destroyed) return null;
      this.status = st;
      this.localHardware = st.local_hardware;
      this.opts.onStatusChange?.(st);
      if (this.openState) {
        if (st.state === 'connecting') {
          this.ensureConnectPolling();
        } else if (!this.connecting) {
          this.stopConnectPolling();
        }
        this.renderLocalHardware();
        this.renderErrorBanner();
        this.syncHeaderAndFooter();
      }
      return st;
    } catch {
      return null;
    }
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="modal-card rcm-card" role="dialog" aria-modal="true" aria-labelledby="rcm-title">
        <div class="rcm-header">
          <div class="rcm-title-group">
            <span class="rcm-title-icon">${iconSvg('server-cluster', 17)}</span>
            <div class="rcm-title-stack">
              <div class="rcm-title-row">
                <h2 id="rcm-title" class="rcm-title">Remote SSH &amp; HPC Cluster Compute</h2>
                <span class="rcm-mode-badge" data-slot="header-badge">Local Workstation</span>
              </div>
              <p class="rcm-subtitle">
                Slurm / PBS / LSF job submission &amp; Direct SSH port forwarding via local SSH keys and agent
              </p>
            </div>
          </div>
          <button type="button" class="icon-btn" data-action="close" data-tooltip="Close (Esc)" aria-label="Close Remote Compute Dialog">
            ${iconSvg('close', 14)}
          </button>
        </div>

        <div class="rcm-body">
          <aside class="rcm-rail" aria-label="Cluster profiles and discovered SSH hosts">
            <section class="rcm-rail-section">
              <div class="rcm-section-head">
                <span class="rcm-section-title">Local Workstation</span>
                <span class="rcm-chip rcm-chip-local">Active Host</span>
              </div>
              <div class="rcm-local-card" data-slot="local-hw">
                <div class="rcm-muted-note">Reading local workstation telemetry…</div>
              </div>
            </section>

            <section class="rcm-rail-section">
              <div class="rcm-section-head">
                <span class="rcm-section-title">Saved Cluster Profiles</span>
                <button type="button" class="rcm-mini-btn" data-action="new-profile" data-tooltip="Create a new cluster profile">
                  + New
                </button>
              </div>
              <div class="rcm-list" data-slot="profiles-list"></div>
            </section>

            <section class="rcm-rail-section rcm-rail-grow">
              <div class="rcm-section-head">
                <span class="rcm-section-title">Discovered ~/.ssh/config</span>
              </div>
              <div class="rcm-ssh-hint" data-slot="ssh-config-hint"></div>
              <div class="rcm-list" data-slot="ssh-hosts-list"></div>
            </section>
          </aside>

          <main class="rcm-main">
            <div class="rcm-error-banner" data-slot="error-banner" role="alert" aria-live="polite" hidden></div>

            <section class="rcm-panel">
              <div class="rcm-panel-head">
                <span class="rcm-panel-title">Connection Target &amp; Workload Scheduler</span>
                <div class="rcm-panel-actions">
                  <button type="button" class="rcm-btn" data-action="probe">
                    ${iconSvg('refresh', 13)}
                    <span>Probe Host</span>
                  </button>
                  <button type="button" class="rcm-btn" data-action="save-profile">
                    <span>Save Profile</span>
                  </button>
                </div>
              </div>

              <div class="rcm-conn-grid">
                <label class="rcm-field">
                  <span class="rcm-label">Profile Name</span>
                  <input type="text" class="rcm-input" data-field="name" placeholder="e.g. ASU Sol GPU" autocomplete="off" />
                </label>
                <label class="rcm-field">
                  <span class="rcm-label">SSH Host or Alias</span>
                  <input type="text" class="rcm-input rcm-mono-input" data-field="ssh_host" placeholder="sol, bridges2, perlmutter, host.edu" autocomplete="off" spellcheck="false" />
                </label>
                <label class="rcm-field rcm-field-sm">
                  <span class="rcm-label">Username (optional)</span>
                  <input type="text" class="rcm-input rcm-mono-input" data-field="user" placeholder="from ~/.ssh/config" autocomplete="off" spellcheck="false" />
                </label>
                <label class="rcm-field rcm-field-xs">
                  <span class="rcm-label">Port</span>
                  <input type="number" class="rcm-input rcm-mono-input" data-field="port" min="1" max="65535" placeholder="22" />
                </label>
              </div>

              <div class="rcm-scheduler-row">
                <span class="rcm-label">Scheduler Mode</span>
                <div class="rcm-seg-group" role="radiogroup" aria-label="HPC Scheduler Mode">
                  <button type="button" class="rcm-seg-btn" data-scheduler="auto">Auto</button>
                  <button type="button" class="rcm-seg-btn" data-scheduler="direct">Direct SSH</button>
                  <button type="button" class="rcm-seg-btn" data-scheduler="slurm">Slurm</button>
                  <button type="button" class="rcm-seg-btn" data-scheduler="pbs">PBS</button>
                  <button type="button" class="rcm-seg-btn" data-scheduler="lsf">LSF</button>
                </div>
              </div>

              <div class="rcm-probe-strip" data-slot="probe-strip">
                <div class="rcm-probe-placeholder">
                  Click <strong>Probe Host</strong> to detect remote CPU cores, memory, GPUs, Slurm partitions, and installed <code>cgs-server</code> binary without submitting a job.
                </div>
              </div>
            </section>

            <section class="rcm-panel">
              <div class="rcm-panel-head">
                <span class="rcm-panel-title">Request Resources</span>
                <span class="rcm-panel-hint">Mapped to scheduler directives, <code>RAYON_NUM_THREADS</code>, and <code>CGS_CACHE_MAX_MB</code></span>
              </div>

              <div class="rcm-sliders-grid">
                <div class="rcm-slider-card">
                  <div class="rcm-slider-top">
                    <label class="rcm-label" for="rcm-cpus-num">CPU Cores</label>
                    <div class="rcm-num-wrap">
                      <input id="rcm-cpus-num" type="number" class="rcm-num-input" data-field="cpus_num" min="1" max="1024" step="1" aria-label="CPU Cores count" />
                      <span class="rcm-unit">cores</span>
                    </div>
                  </div>
                  <input type="range" class="rcm-range" data-field="cpus_range" min="1" max="1024" step="1" aria-label="CPU Cores" />
                  <div class="rcm-slider-foot">
                    <span>1</span>
                    <span class="rcm-slider-meta">RAYON_NUM_THREADS</span>
                    <span>1024</span>
                  </div>
                </div>

                <div class="rcm-slider-card">
                  <div class="rcm-slider-top">
                    <label class="rcm-label" for="rcm-ram-num">Memory</label>
                    <div class="rcm-num-wrap">
                      <input id="rcm-ram-num" type="number" class="rcm-num-input" data-field="ram_num" min="1" max="8192" step="1" aria-label="Memory in GB" />
                      <span class="rcm-unit">GB</span>
                    </div>
                  </div>
                  <input type="range" class="rcm-range" data-field="ram_range" min="1" max="8192" step="1" aria-label="Memory GB" />
                  <div class="rcm-slider-foot">
                    <span>1 GB</span>
                    <span class="rcm-slider-meta">CGS_CACHE_MAX_MB</span>
                    <span>8192 GB</span>
                  </div>
                </div>

                <div class="rcm-slider-card">
                  <div class="rcm-slider-top">
                    <label class="rcm-label" for="rcm-gpus-num">GPUs</label>
                    <div class="rcm-num-wrap">
                      <input id="rcm-gpus-num" type="number" class="rcm-num-input" data-field="gpus_num" min="0" max="16" step="1" aria-label="GPU count" />
                      <span class="rcm-unit">GPU</span>
                    </div>
                  </div>
                  <input type="range" class="rcm-range" data-field="gpus_range" min="0" max="16" step="1" aria-label="GPUs" />
                  <div class="rcm-slider-foot">
                    <span>0</span>
                    <input type="text" class="rcm-inline-input rcm-mono-input" data-field="gpu_type" placeholder="type: a100, h100" aria-label="GPU Type" />
                    <span>16</span>
                  </div>
                </div>
              </div>

              <div class="rcm-meta-grid">
                <label class="rcm-field">
                  <span class="rcm-label">Walltime (HH:MM:SS)</span>
                  <div class="rcm-walltime-row">
                    <input type="text" class="rcm-input rcm-mono-input" data-field="walltime" placeholder="02:00:00" spellcheck="false" />
                    <div class="rcm-presets">
                      <button type="button" class="rcm-preset-chip" data-walltime="01:00:00">1h</button>
                      <button type="button" class="rcm-preset-chip" data-walltime="02:00:00">2h</button>
                      <button type="button" class="rcm-preset-chip" data-walltime="08:00:00">8h</button>
                    </div>
                  </div>
                </label>

                <label class="rcm-field">
                  <span class="rcm-label">Partition / Queue</span>
                  <input type="text" class="rcm-input rcm-mono-input" data-field="partition" placeholder="general, publicgpu, regular" autocomplete="off" spellcheck="false" />
                </label>

                <label class="rcm-field">
                  <span class="rcm-label">Account / QoS</span>
                  <input type="text" class="rcm-input rcm-mono-input" data-field="account" placeholder="e.g. grp_astro or m1234" autocomplete="off" spellcheck="false" />
                </label>

                <label class="rcm-field">
                  <span class="rcm-label">Remote cgs-server Path</span>
                  <input type="text" class="rcm-input rcm-mono-input" data-field="remote_binary" placeholder="cgs-server" autocomplete="off" spellcheck="false" />
                </label>

                <label class="rcm-field">
                  <span class="rcm-label">Remote Scratch Cache (optional)</span>
                  <input type="text" class="rcm-input rcm-mono-input" data-field="remote_cache_dir" placeholder="/scratch/user/cgs-cache" autocomplete="off" spellcheck="false" />
                </label>

                <label class="rcm-field">
                  <span class="rcm-label">Remote Snapshot / Preset (optional)</span>
                  <input type="text" class="rcm-input rcm-mono-input" data-field="remote_snapshot" placeholder="/scratch/user/snap.hdf5" autocomplete="off" spellcheck="false" />
                </label>
              </div>

              <div class="rcm-enforcement-box" data-slot="enforcement-box"></div>
            </section>

            <details class="rcm-preview-details" open>
              <summary class="rcm-preview-summary">
                <span class="rcm-panel-title">Live Launch Script &amp; SSH Tunnel Preview</span>
                <span class="rcm-preview-meta" data-slot="preview-meta"></span>
              </summary>
              <div class="rcm-preview-body">
                <div class="rcm-code-block">
                  <div class="rcm-code-head">
                    <span class="rcm-code-label">Batch Script / Remote Command</span>
                    <button type="button" class="rcm-mini-btn" data-action="copy-script">Copy Script</button>
                  </div>
                  <pre class="rcm-pre"><code data-slot="script-code">Generating preview…</code></pre>
                </div>

                <div class="rcm-code-block">
                  <div class="rcm-code-head">
                    <span class="rcm-code-label">SSH Local Forward Tunnel</span>
                    <button type="button" class="rcm-mini-btn" data-action="copy-tunnel">Copy Tunnel</button>
                  </div>
                  <pre class="rcm-pre rcm-pre-compact"><code data-slot="tunnel-code"></code></pre>
                  <div class="rcm-submit-line">
                    <span class="rcm-code-label">Submit:</span>
                    <code data-slot="submit-code"></code>
                  </div>
                </div>
              </div>
            </details>
          </main>
        </div>

        <footer class="rcm-footer">
          <div class="rcm-footer-left">
            <div class="rcm-security-note">
              ${iconSvg('shield-check', 14)}
              <span>Zero-secret SSH auth: uses local <code>~/.ssh/config</code>, <code>IdentityFile</code>, and <code>ssh-agent</code> (<code>BatchMode=yes</code>)</span>
            </div>
            <div class="rcm-hud-strip" data-slot="hud-strip" hidden></div>
          </div>
          <div class="rcm-footer-actions">
            <button type="button" class="rcm-btn rcm-btn-danger" data-action="disconnect" hidden>
              Disconnect &amp; Cancel Job
            </button>
            <button type="button" class="primary-btn rcm-connect-btn" data-action="connect">
              Connect &amp; Forward
            </button>
          </div>
        </footer>
      </div>
    `;

    this.headerBadgeEl = this.el.querySelector('[data-slot="header-badge"]')!;
    this.localHwCardEl = this.el.querySelector('[data-slot="local-hw"]')!;
    this.profilesListEl = this.el.querySelector('[data-slot="profiles-list"]')!;
    this.sshHostsListEl = this.el.querySelector('[data-slot="ssh-hosts-list"]')!;
    this.sshConfigHintEl = this.el.querySelector('[data-slot="ssh-config-hint"]')!;
    this.probeStripEl = this.el.querySelector('[data-slot="probe-strip"]')!;
    this.enforcementEl = this.el.querySelector('[data-slot="enforcement-box"]')!;
    this.scriptCodeEl = this.el.querySelector('[data-slot="script-code"]')!;
    this.tunnelCodeEl = this.el.querySelector('[data-slot="tunnel-code"]')!;
    this.submitCodeEl = this.el.querySelector('[data-slot="submit-code"]')!;
    this.previewMetaEl = this.el.querySelector('[data-slot="preview-meta"]')!;
    this.errorBannerEl = this.el.querySelector('[data-slot="error-banner"]')!;
    this.hudStripEl = this.el.querySelector('[data-slot="hud-strip"]')!;

    this.probeBtn = this.el.querySelector('[data-action="probe"]')!;
    this.saveBtn = this.el.querySelector('[data-action="save-profile"]')!;
    this.connectBtn = this.el.querySelector('[data-action="connect"]')!;
    this.disconnectBtn = this.el.querySelector('[data-action="disconnect"]')!;

    this.nameInput = this.el.querySelector('[data-field="name"]')!;
    this.hostInput = this.el.querySelector('[data-field="ssh_host"]')!;
    this.userInput = this.el.querySelector('[data-field="user"]')!;
    this.portInput = this.el.querySelector('[data-field="port"]')!;
    this.cpusRange = this.el.querySelector('[data-field="cpus_range"]')!;
    this.cpusNum = this.el.querySelector('[data-field="cpus_num"]')!;
    this.ramRange = this.el.querySelector('[data-field="ram_range"]')!;
    this.ramNum = this.el.querySelector('[data-field="ram_num"]')!;
    this.gpusRange = this.el.querySelector('[data-field="gpus_range"]')!;
    this.gpusNum = this.el.querySelector('[data-field="gpus_num"]')!;
    this.gpuTypeInput = this.el.querySelector('[data-field="gpu_type"]')!;
    this.walltimeInput = this.el.querySelector('[data-field="walltime"]')!;
    this.partitionInput = this.el.querySelector('[data-field="partition"]')!;
    this.accountInput = this.el.querySelector('[data-field="account"]')!;
    this.binaryInput = this.el.querySelector('[data-field="remote_binary"]')!;
    this.cacheDirInput = this.el.querySelector('[data-field="remote_cache_dir"]')!;
    this.snapshotInput = this.el.querySelector('[data-field="remote_snapshot"]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });

    window.addEventListener('keydown', this.onWindowKeyDown);

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.close();
    });

    this.el.querySelector('[data-action="new-profile"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.selectedProfileId = null;
      this.selectedSshAlias = null;
      this.lastProbe = null;
      this.formError = null;
      this.draft = createDefaultDraft({
        id: '',
        name: 'New HPC Cluster',
        ssh_host: '',
      });
      this.syncFormToDom();
      this.renderRailLists();
      this.renderProbeStrip();
      this.schedulePreview();
      this.hostInput.focus();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-scheduler]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sched = btn.dataset.scheduler as SchedulerKind;
        uisfx.play('select');
        this.draft.scheduler = sched;
        this.syncSchedulerButtons();
        this.renderEnforcementBox();
        void this.fetchPreview();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-walltime]').forEach((btn) => {
      btn.addEventListener('click', () => {
        uisfx.play('click');
        this.draft.walltime = btn.dataset.walltime || '02:00:00';
        this.walltimeInput.value = this.draft.walltime;
        this.schedulePreview();
      });
    });

    const onTextField = (
      input: HTMLInputElement,
      key: keyof Pick<
        DraftClusterForm,
        | 'name'
        | 'ssh_host'
        | 'user'
        | 'port'
        | 'gpu_type'
        | 'walltime'
        | 'partition'
        | 'account'
        | 'remote_binary'
        | 'remote_cache_dir'
        | 'remote_snapshot'
      >,
    ) => {
      input.addEventListener('input', () => {
        this.draft[key] = input.value;
        this.formError = null;
        this.renderErrorBanner();
        this.schedulePreview();
      });
    };

    onTextField(this.nameInput, 'name');
    onTextField(this.hostInput, 'ssh_host');
    onTextField(this.userInput, 'user');
    onTextField(this.portInput, 'port');
    onTextField(this.gpuTypeInput, 'gpu_type');
    onTextField(this.walltimeInput, 'walltime');
    onTextField(this.partitionInput, 'partition');
    onTextField(this.accountInput, 'account');
    onTextField(this.binaryInput, 'remote_binary');
    onTextField(this.cacheDirInput, 'remote_cache_dir');
    onTextField(this.snapshotInput, 'remote_snapshot');

    const bindSliderPair = (
      range: HTMLInputElement,
      num: HTMLInputElement,
      min: number,
      max: number,
      key: 'cpus' | 'ram_gb' | 'gpus',
    ) => {
      range.addEventListener('input', () => {
        const val = clampInt(Number(range.value), min, max);
        this.draft[key] = val;
        num.value = String(val);
        this.renderEnforcementBox();
        this.schedulePreview();
      });
      num.addEventListener('input', () => {
        const raw = num.value.trim();
        if (raw === '') return;
        const parsed = Number(raw);
        if (!Number.isFinite(parsed) || parsed < min || parsed > max) return;
        const val = clampInt(parsed, min, max);
        this.draft[key] = val;
        range.value = String(val);
        this.renderEnforcementBox();
        this.schedulePreview();
      });
      const commitNumeric = () => {
        const raw = num.value.trim();
        const parsed = raw === '' ? this.draft[key] : Number(raw);
        const val = clampInt(Number.isFinite(parsed) ? parsed : this.draft[key], min, max);
        this.draft[key] = val;
        num.value = String(val);
        range.value = String(val);
        this.renderEnforcementBox();
        this.schedulePreview();
      };
      num.addEventListener('change', commitNumeric);
      num.addEventListener('blur', commitNumeric);
    };

    bindSliderPair(this.cpusRange, this.cpusNum, 1, 1024, 'cpus');
    bindSliderPair(this.ramRange, this.ramNum, 1, 8192, 'ram_gb');
    bindSliderPair(this.gpusRange, this.gpusNum, 0, 16, 'gpus');

    this.probeBtn.addEventListener('click', () => void this.runProbe());
    this.saveBtn.addEventListener('click', () => void this.saveCurrentProfile());
    this.connectBtn.addEventListener('click', () => void this.runConnect());
    this.disconnectBtn.addEventListener('click', () => void this.runDisconnect());

    this.el.querySelector('[data-action="copy-script"]')?.addEventListener('click', async () => {
      const txt = this.lastPreview?.script || this.scriptCodeEl.textContent || '';
      const ok = await copyToClipboard(txt);
      uisfx.play('select');
      this.opts.onNotify?.(
        ok ? 'Copied launch script' : 'Copy unavailable',
        this.lastPreview?.resolved_scheduler.toUpperCase(),
      );
    });

    this.el.querySelector('[data-action="copy-tunnel"]')?.addEventListener('click', async () => {
      const txt = this.lastPreview?.tunnel_command || this.tunnelCodeEl.textContent || '';
      const ok = await copyToClipboard(txt);
      uisfx.play('select');
      this.opts.onNotify?.(ok ? 'Copied SSH tunnel command' : 'Copy unavailable');
    });
  }

  private async refreshAll(): Promise<void> {
    try {
      const [profRes, statusRes] = await Promise.all([
        fetch(`${API_BASE}/api/remote/profiles`),
        fetch(`${API_BASE}/api/remote/status`),
      ]);
      if (profRes.ok) {
        const data = (await profRes.json()) as ProfilesListResponse;
        this.profiles = data.profiles ?? [];
        this.discoveredHosts = data.discovered_hosts ?? [];
        this.localHardware = data.local_hardware ?? this.localHardware;
        this.sshConfigPath = data.ssh_config_path ?? null;

        // If first open and no profile selected yet, load first saved profile or first discovered host
        if (!this.selectedProfileId && !this.selectedSshAlias) {
          if (this.profiles.length > 0) {
            this.applyProfileToDraft(this.profiles[0]);
          } else if (this.discoveredHosts.length > 0) {
            this.applySshHostToDraft(this.discoveredHosts[0]);
          }
        }
      }
      if (statusRes.ok) {
        const st = (await statusRes.json()) as RemoteStatusResponse;
        this.status = st;
        this.localHardware = st.local_hardware ?? this.localHardware;
        this.opts.onStatusChange?.(st);
        if (st.state === 'connecting' && this.openState) {
          this.ensureConnectPolling();
        } else if (!this.connecting) {
          this.stopConnectPolling();
        }
      }
    } catch {
      this.formError = 'Unable to reach local cgs-server remote connector API';
    }
    this.renderLocalHardware();
    this.renderRailLists();
    this.renderErrorBanner();
    this.syncHeaderAndFooter();
    await this.fetchPreview();
  }

  private applyProfileToDraft(profile: RemoteClusterProfile): void {
    this.selectedProfileId = profile.id;
    this.selectedSshAlias = null;
    this.formError = null;
    this.draft = {
      id: profile.id,
      name: profile.name,
      ssh_host: profile.ssh_host,
      user: profile.user ?? '',
      port: profile.port ? String(profile.port) : '',
      scheduler: profile.scheduler,
      cpus: profile.cpus,
      ram_gb: profile.ram_gb,
      gpus: profile.gpus,
      gpu_type: profile.gpu_type ?? '',
      partition: profile.partition ?? '',
      account: profile.account ?? '',
      walltime: profile.walltime || '02:00:00',
      remote_binary: profile.remote_binary || 'cgs-server',
      remote_cache_dir: profile.remote_cache_dir ?? '',
      remote_snapshot: profile.remote_snapshot ?? '',
    };
    this.syncFormToDom();
    this.renderRailLists();
    this.schedulePreview();
  }

  private applySshHostToDraft(host: SshConfigHost): void {
    this.selectedProfileId = null;
    this.selectedSshAlias = host.alias;
    this.formError = null;
    this.draft = createDefaultDraft({
      id: '',
      name: host.alias.toUpperCase() === host.alias ? host.alias : `${host.alias} (SSH)`,
      ssh_host: host.alias,
      user: host.user ?? '',
      port: host.port ? String(host.port) : '',
      scheduler: 'auto',
      gpu_type: '',
      partition: '',
      account: '',
      remote_binary: 'cgs-server',
      remote_cache_dir: '',
      remote_snapshot: '',
    });
    this.syncFormToDom();
    this.renderRailLists();
    this.schedulePreview();
  }

  private syncFormToDom(): void {
    this.nameInput.value = this.draft.name;
    this.hostInput.value = this.draft.ssh_host;
    this.userInput.value = this.draft.user;
    this.portInput.value = this.draft.port;
    this.cpusRange.value = String(this.draft.cpus);
    this.cpusNum.value = String(this.draft.cpus);
    this.ramRange.value = String(this.draft.ram_gb);
    this.ramNum.value = String(this.draft.ram_gb);
    this.gpusRange.value = String(this.draft.gpus);
    this.gpusNum.value = String(this.draft.gpus);
    this.gpuTypeInput.value = this.draft.gpu_type;
    this.walltimeInput.value = this.draft.walltime;
    this.partitionInput.value = this.draft.partition;
    this.accountInput.value = this.draft.account;
    this.binaryInput.value = this.draft.remote_binary;
    this.cacheDirInput.value = this.draft.remote_cache_dir;
    this.snapshotInput.value = this.draft.remote_snapshot;
    this.syncSchedulerButtons();
    this.renderEnforcementBox();
  }

  private syncSchedulerButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-scheduler]').forEach((btn) => {
      const active = btn.dataset.scheduler === this.draft.scheduler;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });
  }

  private renderLocalHardware(): void {
    const hw = this.localHardware;
    if (!hw) {
      this.localHwCardEl.innerHTML = `<div class="rcm-muted-note">Local workstation telemetry unavailable</div>`;
      return;
    }
    const gpuSummary =
      hw.gpus.length > 0
        ? hw.gpus
            .map((g) =>
              g.memory_mb
                ? `${escHtml(g.name)} (${Math.round(g.memory_mb / 1024)} GB)`
                : escHtml(g.name),
            )
            .join(', ')
        : 'No NVIDIA GPU detected';
    this.localHwCardEl.innerHTML = `
      <div class="rcm-hw-host">${escHtml(hw.hostname)}</div>
      <div class="rcm-hw-os">${escHtml(hw.os)} (${escHtml(hw.arch)})</div>
      <div class="rcm-hw-chips">
        <span class="rcm-stat-chip">${hw.cpus} CPU cores</span>
        <span class="rcm-stat-chip">${hw.ram_gb} GB RAM</span>
      </div>
      <div class="rcm-hw-gpu">${gpuSummary}</div>
    `;
  }

  private renderRailLists(): void {
    if (this.profiles.length === 0) {
      this.profilesListEl.innerHTML = `
        <div class="rcm-empty-rail">No saved cluster profiles yet. Configure a host and click <strong>Save Profile</strong>.</div>
      `;
    } else {
      this.profilesListEl.innerHTML = this.profiles
        .map((p) => {
          const isSelected = this.selectedProfileId === p.id;
          const gpuBadge = p.gpus > 0 ? `<span class="rcm-stat-chip">${p.gpus} GPU</span>` : '';
          return `
            <div class="rcm-rail-item ${isSelected ? 'active' : ''}">
              <button type="button" class="rcm-rail-select" data-profile-id="${escHtml(p.id)}">
                <div class="rcm-rail-item-top">
                  <span class="rcm-rail-name">${escHtml(p.name)}</span>
                  <span class="rcm-sched-tag">${escHtml(SCHEDULER_LABELS[p.scheduler])}</span>
                </div>
                <div class="rcm-rail-sub">
                  <span class="rcm-rail-host">${escHtml(p.ssh_host)}</span>
                </div>
                <div class="rcm-hw-chips">
                  <span class="rcm-stat-chip">${p.cpus}c</span>
                  <span class="rcm-stat-chip">${p.ram_gb} GB</span>
                  ${gpuBadge}
                </div>
              </button>
              <button type="button" class="rcm-del-btn" data-delete-profile="${escHtml(p.id)}" data-tooltip="Delete profile" aria-label="Delete ${escHtml(p.name)}">
                ${iconSvg('close', 11)}
              </button>
            </div>
          `;
        })
        .join('');

      this.profilesListEl.querySelectorAll<HTMLButtonElement>('[data-profile-id]').forEach((row) => {
        const id = row.dataset.profileId!;
        row.addEventListener('click', () => {
          const found = this.profiles.find((p) => p.id === id);
          if (found) {
            uisfx.play('select');
            this.applyProfileToDraft(found);
          }
        });
      });

      this.profilesListEl
        .querySelectorAll<HTMLButtonElement>('[data-delete-profile]')
        .forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const id = btn.dataset.deleteProfile!;
            void this.deleteProfile(id);
          });
        });
    }

    this.sshConfigHintEl.textContent = this.sshConfigPath
      ? `Source: ${this.sshConfigPath}`
      : 'No ~/.ssh/config path detected';

    if (this.discoveredHosts.length === 0) {
      this.sshHostsListEl.innerHTML = `
        <div class="rcm-empty-rail">
          No named <code>Host</code> aliases found in <code>~/.ssh/config</code>. Add aliases like <code>Host sol</code> with <code>IdentityFile</code> for one-click discovery.
        </div>
      `;
    } else {
      this.sshHostsListEl.innerHTML = this.discoveredHosts
        .map((h) => {
          const active = this.selectedSshAlias === h.alias;
          const metaParts: string[] = [];
          if (h.user) metaParts.push(`user: ${h.user}`);
          if (h.port) metaParts.push(`port: ${h.port}`);
          if (h.proxy_jump) metaParts.push(`jump: ${h.proxy_jump}`);
          return `
            <button type="button" class="rcm-ssh-item ${active ? 'active' : ''}" data-ssh-alias="${escHtml(h.alias)}">
              <div class="rcm-rail-item-top">
                <span class="rcm-rail-name rcm-mono-text">${escHtml(h.alias)}</span>
                <span class="rcm-sched-tag">SSH</span>
              </div>
              ${
                h.hostname
                  ? `<div class="rcm-rail-host">${escHtml(h.hostname)}</div>`
                  : ''
              }
              ${
                metaParts.length > 0
                  ? `<div class="rcm-hw-chips">${metaParts
                      .map((m) => `<span class="rcm-stat-chip">${escHtml(m)}</span>`)
                      .join('')}</div>`
                  : ''
              }
            </button>
          `;
        })
        .join('');

      this.sshHostsListEl.querySelectorAll<HTMLButtonElement>('[data-ssh-alias]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const alias = btn.dataset.sshAlias!;
          const found = this.discoveredHosts.find((h) => h.alias === alias);
          if (found) {
            uisfx.play('select');
            this.applySshHostToDraft(found);
          }
        });
      });
    }
  }

  private renderEnforcementBox(): void {
    const sched = this.draft.scheduler;
    const cacheMb = Math.max(512, Math.floor((this.draft.ram_gb * 1024 * 80) / 100));
    if (sched === 'direct') {
      this.enforcementEl.innerHTML = `
        <strong>Direct SSH Enforcement:</strong> Launches <code>cgs-server</code> bound to loopback <code>127.0.0.1</code> with process-level <code>RAYON_NUM_THREADS=${this.draft.cpus}</code> and <code>CGS_CACHE_MAX_MB=${cacheMb}</code>. Walltime, Partition, and GPU requests are only enforced when using Slurm, PBS, or LSF.
      `;
    } else if (sched === 'auto') {
      this.enforcementEl.innerHTML = `
        <strong>Auto Scheduler Mode:</strong> Probes the target host on connect and automatically selects Slurm (<code>sbatch</code>), PBS (<code>qsub</code>), LSF (<code>bsub</code>), or Direct SSH fallback while forwarding <code>RAYON_NUM_THREADS=${this.draft.cpus}</code> and <code>CGS_CACHE_MAX_MB=${cacheMb}</code>.
      `;
    } else {
      const tool = sched === 'slurm' ? 'Slurm (sbatch)' : sched === 'pbs' ? 'PBS (qsub)' : 'LSF (bsub)';
      this.enforcementEl.innerHTML = `
        <strong>${tool} Enforcement:</strong> Hard scheduler &amp; cgroup allocation for <strong>${this.draft.cpus} CPUs</strong>, <strong>${this.draft.ram_gb} GB RAM</strong>${this.draft.gpus > 0 ? `, <strong>${this.draft.gpus} GPU(s)</strong>` : ''}, and walltime <code>${escHtml(this.draft.walltime || '02:00:00')}</code> on a dedicated compute node, auto-tunneled via <code>ssh -N -L</code>.
      `;
    }
  }

  private renderProbeStrip(): void {
    if (this.probing) {
      this.probeStripEl.innerHTML = `
        <div class="rcm-probe-loading">Probing <code>${escHtml(this.draft.ssh_host)}</code> via non-interactive SSH (<code>BatchMode=yes</code>)…</div>
      `;
      return;
    }
    const p = this.lastProbe;
    if (!p) {
      this.probeStripEl.innerHTML = `
        <div class="rcm-probe-placeholder">
          Click <strong>Probe Host</strong> to detect remote CPU cores, memory, GPUs, Slurm partitions, and installed <code>cgs-server</code> binary without submitting a job.
        </div>
      `;
      return;
    }
    if (!p.reachable) {
      this.probeStripEl.innerHTML = `
        <div class="rcm-probe-fail">
          <strong>Host unreachable (${p.probe_ms} ms):</strong> ${escHtml(p.error || 'SSH probe failed. Verify your SSH key, ssh-agent, or ~/.ssh/config entry.')}
        </div>
      `;
      return;
    }

    const gpuChips =
      p.gpus.length > 0
        ? p.gpus
            .map(
              (g) =>
                `<span class="rcm-stat-chip rcm-chip-gpu">${escHtml(g.name)}${g.memory_mb ? ` (${Math.round(g.memory_mb / 1024)} GB)` : ''}</span>`,
            )
            .join('')
        : `<span class="rcm-stat-chip">No login-node GPUs</span>`;

    const partitionButtons =
      p.partitions.length > 0
        ? `
          <div class="rcm-partitions-row">
            <span class="rcm-partitions-label">Detected Partitions (click to apply):</span>
            <div class="rcm-partitions-list">
              ${p.partitions
                .map((part) => {
                  const memGb = Math.max(1, Math.round(part.mem_mb / 1024));
                  const hasGpu = part.gres && part.gres !== '(null)' && part.gres.toLowerCase().includes('gpu');
                  const selected = this.draft.partition === part.name;
                  return `
                    <button
                      type="button"
                      class="rcm-partition-pill ${selected ? 'active' : ''}"
                      data-apply-partition="${escHtml(part.name)}"
                      data-part-cpus="${part.cpus}"
                      data-part-mem-gb="${memGb}"
                      data-part-gres="${escHtml(part.gres)}"
                      data-tooltip="Max time: ${escHtml(part.max_time)} | GRES: ${escHtml(part.gres)}"
                    >
                      <span class="rcm-part-name">${escHtml(part.name)}${part.is_default ? ' (default)' : ''}</span>
                      <span class="rcm-part-meta">${part.cpus}c / ${memGb} GB${hasGpu ? ` / ${escHtml(part.gres)}` : ''}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
          </div>
        `
        : '';

    this.probeStripEl.innerHTML = `
      <div class="rcm-probe-ok">
        <div class="rcm-probe-head">
          <span class="rcm-probe-status" role="status" aria-live="polite">Reachable (${p.probe_ms} ms)</span>
          <span class="rcm-probe-host">${escHtml(p.hostname)} (${escHtml(p.os)})</span>
          <span class="rcm-sched-tag">Detected: ${escHtml(SCHEDULER_LABELS[p.scheduler])}</span>
        </div>
        <div class="rcm-hw-chips">
          <span class="rcm-stat-chip">${p.cpus} login CPUs</span>
          <span class="rcm-stat-chip">${p.ram_gb} GB login RAM</span>
          <span class="rcm-stat-chip ${p.remote_cgs_found ? 'rcm-chip-ok' : 'rcm-chip-warn'}">
            ${p.remote_cgs_found ? `cgs-server: ${escHtml(p.remote_cgs_path || 'found')}` : 'cgs-server not in PATH'}
          </span>
          ${gpuChips}
        </div>
        ${partitionButtons}
      </div>
    `;

    this.probeStripEl
      .querySelectorAll<HTMLButtonElement>('[data-apply-partition]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          uisfx.play('select');
          const partName = btn.dataset.applyPartition || '';
          const partCpus = Number(btn.dataset.partCpus || 0);
          const partMemGb = Number(btn.dataset.partMemGb || 0);
          const gres = (btn.dataset.partGres || '').toLowerCase();
          this.draft.partition = partName;
          if (partCpus > 0 && this.draft.cpus > partCpus) {
            this.draft.cpus = clampInt(partCpus, 1, 1024);
          }
          if (partMemGb > 0 && this.draft.ram_gb > partMemGb) {
            this.draft.ram_gb = clampInt(partMemGb, 1, 8192);
          }
          if (gres.includes('gpu')) {
            if (this.draft.gpus === 0) this.draft.gpus = 1;
            const parsedGpuType = parseSlurmGpuTypeFromGres(btn.dataset.partGres || '');
            this.draft.gpu_type = parsedGpuType ?? '';
          }
          this.syncFormToDom();
          this.renderProbeStrip();
          this.schedulePreview();
        });
      });
  }

  private renderErrorBanner(): void {
    const statusErr = this.status?.state === 'error' ? this.status.error || null : null;
    const msg = this.formError || statusErr;
    if (msg) {
      this.errorBannerEl.hidden = false;
      this.errorBannerEl.textContent = msg;
    } else {
      this.errorBannerEl.hidden = true;
      this.errorBannerEl.textContent = '';
    }
  }

  private syncHeaderAndFooter(): void {
    const st = this.status;
    const isRemote = st?.mode === 'remote' && st.state === 'connected';
    if (isRemote && st) {
      const host = st.remote_node || st.profile?.ssh_host || 'cluster';
      this.headerBadgeEl.textContent = `Connected: ${host}`;
      this.headerBadgeEl.classList.add('is-remote');
      this.hudStripEl.hidden = false;
      const parts: string[] = ['Routing: Remote Tunnel'];
      if (st.local_endpoint) parts.push(`Tunnel: ${st.local_endpoint}`);
      if (st.remote_node) parts.push(`Node: ${st.remote_node}`);
      if (st.job_id) parts.push(`Job: ${st.job_id}`);
      if (st.allocated_cpus && st.allocated_ram_gb) {
        parts.push(
          `Allocated: ${st.allocated_cpus}c / ${st.allocated_ram_gb} GB${st.allocated_gpus ? ` / ${st.allocated_gpus} GPU` : ''}`,
        );
      }
      this.hudStripEl.innerHTML = parts
        .map((item) => `<span class="rcm-hud-chip">${escHtml(item)}</span>`)
        .join('');
      this.disconnectBtn.hidden = false;
      this.disconnectBtn.disabled = this.disconnecting;
      this.disconnectBtn.textContent = this.disconnecting
        ? 'Disconnecting…'
        : st.job_id
          ? `Disconnect & Cancel Job ${st.job_id}`
          : 'Disconnect Tunnel';
      this.connectBtn.textContent = this.connecting ? 'Reconnecting…' : 'Reconnect & Forward';
    } else {
      this.headerBadgeEl.textContent =
        st?.state === 'error' ? 'Connection Error' : 'Local Workstation';
      this.headerBadgeEl.classList.remove('is-remote');
      this.hudStripEl.hidden = true;
      this.hudStripEl.innerHTML = '';
      // A queued batch job, orphaned session, or errored session can be cancelled/cleaned up.
      const queued = queuedJobLabel(st);
      const hasCleanupSession = Boolean(st?.job_id || st?.tunnel_pid || st?.state === 'error');
      this.disconnectBtn.hidden = !(queued || hasCleanupSession);
      if (!this.disconnectBtn.hidden) {
        this.disconnectBtn.disabled = this.disconnecting;
        if (this.disconnecting) {
          this.disconnectBtn.textContent = queued ? 'Cancelling…' : 'Disconnecting…';
        } else if (queued && st?.job_id) {
          this.disconnectBtn.textContent = `Cancel Job ${st.job_id}`;
        } else if (st?.job_id) {
          this.disconnectBtn.textContent = `Disconnect & Cancel Job ${st.job_id}`;
        } else {
          this.disconnectBtn.textContent = 'Disconnect & Clean Up';
        }
      }
      this.connectBtn.textContent =
        queued ? `${queued}…` : this.connecting ? 'Connecting & Forwarding…' : 'Connect & Forward';
    }
    // Also after a page reload, while the server still waits on a queued job.
    this.connectBtn.disabled = this.connecting || this.disconnecting || st?.state === 'connecting';
    this.probeBtn.disabled = this.probing;
    this.saveBtn.disabled = this.saving;
  }

  private buildLaunchPayload(): Record<string, unknown> {
    const portNum = this.draft.port.trim() ? Number(this.draft.port.trim()) : null;
    return {
      profile_id: this.draft.id.trim() || null,
      profile_name: this.draft.name.trim() || this.draft.ssh_host.trim() || 'cluster',
      ssh_host: this.draft.ssh_host.trim(),
      user: this.draft.user.trim() || null,
      port: portNum && Number.isFinite(portNum) ? portNum : null,
      scheduler: this.draft.scheduler,
      cpus: this.draft.cpus,
      ram_gb: this.draft.ram_gb,
      gpus: this.draft.gpus,
      gpu_type: this.draft.gpu_type.trim() || null,
      partition: this.draft.partition.trim() || null,
      account: this.draft.account.trim() || null,
      walltime: this.draft.walltime.trim() || '02:00:00',
      remote_binary: this.draft.remote_binary.trim() || 'cgs-server',
      remote_cache_dir: this.draft.remote_cache_dir.trim() || null,
      remote_snapshot: this.draft.remote_snapshot.trim() || null,
    };
  }

  private schedulePreview(): void {
    if (this.previewTimer !== null) {
      window.clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    if (this.destroyed || !this.openState) return;
    this.previewTimer = window.setTimeout(() => {
      this.previewTimer = null;
      if (this.destroyed || !this.openState) return;
      void this.fetchPreview();
    }, 120);
  }

  private async fetchPreview(): Promise<void> {
    const seq = ++this.previewSeq;
    if (!this.draft.ssh_host.trim()) {
      this.lastPreview = null;
      this.scriptCodeEl.textContent = '';
      this.tunnelCodeEl.textContent = '';
      this.submitCodeEl.textContent = '';
      this.previewMetaEl.textContent = 'Enter an SSH host or alias to preview launch script';
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/remote/preview-script`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.buildLaunchPayload()),
      });
      if (seq !== this.previewSeq) return;
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        this.previewMetaEl.textContent = err.error || 'Invalid configuration';
        return;
      }
      const preview = (await res.json()) as ScriptPreviewResponse;
      this.lastPreview = preview;
      this.scriptCodeEl.textContent = preview.script;
      this.tunnelCodeEl.textContent = preview.tunnel_command;
      this.submitCodeEl.textContent = preview.submit_command;
      this.previewMetaEl.textContent = `${SCHEDULER_LABELS[preview.resolved_scheduler]} | RAYON_NUM_THREADS=${preview.rayon_num_threads} | Cache ${preview.cache_max_mb} MB`;
    } catch {
      this.previewMetaEl.textContent = 'Preview offline';
    }
  }

  private async runProbe(): Promise<void> {
    const host = this.draft.ssh_host.trim();
    if (!host) {
      this.formError = 'Enter an SSH host or alias before probing.';
      this.renderErrorBanner();
      return;
    }
    this.formError = null;
    this.probing = true;
    this.renderErrorBanner();
    this.renderProbeStrip();
    this.syncHeaderAndFooter();
    uisfx.play('click');

    try {
      const portNum = this.draft.port.trim() ? Number(this.draft.port.trim()) : null;
      const res = await fetch(`${API_BASE}/api/remote/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ssh_host: host,
          user: this.draft.user.trim() || null,
          port: portNum && Number.isFinite(portNum) ? portNum : null,
          remote_binary: this.draft.remote_binary.trim() || null,
        }),
      });
      const json = (await res.json()) as ProbeResponse & { error?: string };
      if (!res.ok) {
        this.formError = json.error || `Probe rejected (${res.status})`;
        this.lastProbe = null;
      } else {
        this.lastProbe = json;
        if (json.reachable) {
          if (this.draft.scheduler === 'auto') {
            this.draft.scheduler = json.scheduler;
          }
          if (json.remote_cgs_found && json.remote_cgs_path) {
            this.draft.remote_binary = json.remote_cgs_path;
          }
          this.syncFormToDom();
          this.schedulePreview();
          this.opts.onNotify?.(
            `Probed ${json.hostname}`,
            `${json.cpus} CPUs, ${json.ram_gb} GB RAM, ${SCHEDULER_LABELS[json.scheduler]}`,
          );
        }
      }
    } catch {
      this.formError = 'Network error while probing remote host';
    } finally {
      this.probing = false;
      this.renderErrorBanner();
      this.renderProbeStrip();
      this.syncHeaderAndFooter();
    }
  }

  private async saveCurrentProfile(): Promise<void> {
    const host = this.draft.ssh_host.trim();
    const name = this.draft.name.trim() || host;
    if (!host) {
      this.formError = 'SSH host or alias is required to save a profile.';
      this.renderErrorBanner();
      return;
    }
    const resourceErr = validateRemoteResources({
      cpus: this.draft.cpus,
      ram_gb: this.draft.ram_gb,
      gpus: this.draft.gpus,
      partition: this.draft.partition,
      walltime: this.draft.walltime,
      remote_snapshot: this.draft.remote_snapshot,
    });
    if (resourceErr) {
      this.formError = resourceErr;
      this.renderErrorBanner();
      return;
    }
    this.saving = true;
    this.formError = null;
    this.renderErrorBanner();
    this.syncHeaderAndFooter();

    try {
      const portNum = this.draft.port.trim() ? Number(this.draft.port.trim()) : null;
      const res = await fetch(`${API_BASE}/api/remote/profiles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: this.draft.id.trim() || null,
          name,
          ssh_host: host,
          user: this.draft.user.trim() || null,
          port: portNum && Number.isFinite(portNum) ? portNum : null,
          scheduler: this.draft.scheduler,
          cpus: this.draft.cpus,
          ram_gb: this.draft.ram_gb,
          gpus: this.draft.gpus,
          gpu_type: this.draft.gpu_type.trim() || null,
          partition: this.draft.partition.trim() || null,
          account: this.draft.account.trim() || null,
          walltime: this.draft.walltime.trim() || '02:00:00',
          remote_binary: this.draft.remote_binary.trim() || 'cgs-server',
          remote_cache_dir: this.draft.remote_cache_dir.trim() || null,
          remote_snapshot: this.draft.remote_snapshot.trim() || null,
        }),
      });
      const json = (await res.json()) as RemoteClusterProfile & { error?: string };
      if (!res.ok) {
        this.formError = json.error || 'Failed to save cluster profile';
      } else {
        uisfx.play('select');
        this.selectedProfileId = json.id;
        this.draft.id = json.id;
        this.opts.onNotify?.('Saved cluster profile', `${json.name} (${json.ssh_host})`);
        await this.refreshAll();
      }
    } catch {
      this.formError = 'Network error while saving profile';
    } finally {
      this.saving = false;
      this.renderErrorBanner();
      this.syncHeaderAndFooter();
    }
  }

  private async deleteProfile(id: string): Promise<void> {
    try {
      const res = await fetch(`${API_BASE}/api/remote/profiles/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        uisfx.play('click');
        if (this.selectedProfileId === id) {
          this.selectedProfileId = null;
          this.draft.id = '';
        }
        this.opts.onNotify?.('Deleted cluster profile', id);
        await this.refreshAll();
      }
    } catch {
      this.formError = 'Failed to delete profile';
      this.renderErrorBanner();
    }
  }

  private async runConnect(): Promise<void> {
    if (!this.draft.ssh_host.trim()) {
      this.formError = 'Enter an SSH host or alias before connecting.';
      this.renderErrorBanner();
      return;
    }
    const resourceErr = validateRemoteResources({
      cpus: this.draft.cpus,
      ram_gb: this.draft.ram_gb,
      gpus: this.draft.gpus,
      partition: this.draft.partition,
      walltime: this.draft.walltime,
      remote_snapshot: this.draft.remote_snapshot,
    });
    if (resourceErr) {
      this.formError = resourceErr;
      this.renderErrorBanner();
      return;
    }
    this.connecting = true;
    this.formError = null;
    this.renderErrorBanner();
    this.syncHeaderAndFooter();
    uisfx.play('click');
    // Batch jobs can queue for minutes; poll status so queued is distinguishable from hung.
    if (this.connectPollTimer !== null) {
      window.clearInterval(this.connectPollTimer);
      this.connectPollTimer = null;
    }
    this.connectAbort?.abort();
    const controller = new AbortController();
    this.connectAbort = controller;
    const poll = window.setInterval(() => {
      if (this.destroyed || !this.openState) {
        this.clearTimersAndAbort();
        return;
      }
      void this.syncStatusSilently();
    }, 3000);
    this.connectPollTimer = poll;

    try {
      const res = await fetch(`${API_BASE}/api/remote/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.buildLaunchPayload()),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted) return;
      const json = (await res.json()) as RemoteStatusResponse & { error?: string };
      if (this.destroyed || controller.signal.aborted) return;
      if (!res.ok) {
        this.formError = json.error || `Connection failed (${res.status})`;
      } else {
        this.status = json;
        this.opts.onStatusChange?.(json);
        uisfx.play('select');
        this.opts.onNotify?.(
          `Connected to ${json.remote_node || this.draft.ssh_host}`,
          json.local_endpoint || 'SSH tunnel active',
        );
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      this.formError = 'Network error while launching remote compute tunnel';
    } finally {
      if (this.connectAbort === controller) {
        this.connectAbort = null;
      }
      this.connecting = false;
      if (!this.destroyed) {
        const shouldContinuePolling =
          !controller.signal.aborted &&
          this.openState &&
          (this.status?.state === 'connecting' || Boolean(this.formError));
        if (!shouldContinuePolling) {
          window.clearInterval(poll);
          if (this.connectPollTimer === poll) {
            this.connectPollTimer = null;
          }
        }
        if (!controller.signal.aborted && this.formError) {
          void this.syncStatusSilently();
        }
        this.renderErrorBanner();
        this.syncHeaderAndFooter();
      } else {
        window.clearInterval(poll);
        if (this.connectPollTimer === poll) {
          this.connectPollTimer = null;
        }
      }
    }
  }

  private async runDisconnect(): Promise<void> {
    this.disconnecting = true;
    this.formError = null;
    this.renderErrorBanner();
    this.syncHeaderAndFooter();

    try {
      const res = await fetch(`${API_BASE}/api/remote/disconnect`, { method: 'POST' });
      const json = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok) {
        this.formError = json.error || 'Disconnect failed';
      } else {
        uisfx.play('click');
        this.opts.onNotify?.('Switched to Local Workstation', json.message);
        await this.syncStatusSilently();
      }
    } catch {
      this.formError = 'Network error while disconnecting tunnel';
    } finally {
      this.disconnecting = false;
      this.renderErrorBanner();
      this.syncHeaderAndFooter();
    }
  }
}
