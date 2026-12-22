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
import { bindBackdropClickGuard, consumeEscapeEvent, hasOpenModalOverlay } from '../lib/modalOverlayGuard';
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

const PEM_BLOCK_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const PEM_HEADER_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g;
const OPENSSH_KEY_BLOB_RE = /\b(?:ssh-(?:rsa|ed25519|dss)|ecdsa-sha2-nistp(?:256|384|521))\s+[A-Za-z0-9+/=]{16,}(?:\s+[^\s'"]+)?/g;
const AUTH_HEADER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi;
const URL_USERINFO_RE = /([a-z][a-z0-9+.-]*:\/\/)([^/\s:@?#]+):([^/\s@?#]+)@/gi;
const SECRET_ASSIGN_RE =
  /\b(CGS_AUTH_TOKEN|AUTH_TOKEN|ACCESS_TOKEN|API_KEY|SECRET_KEY|CLIENT_SECRET|PASSWORD|PASSPHRASE|SSH_PASS|PRIVATE_KEY|GITHUB_TOKEN|GH_TOKEN|TOKEN)(\s*[:=]\s*)(["']?)([^"'\s&;,)]+)\3/gi;
const ENDPOINT_SHELL_META_RE = /[;|&$`<>(){}\\'"*?\r\n\0]/;

function isPlaceholderSecretValue(val: string): boolean {
  if (!val) return true;
  if (val.startsWith('$') || val.startsWith('${')) return true;
  if (val.startsWith('<') && val.endsWith('>')) return true;
  if (val === '[REDACTED]' || val === '***') return true;
  return false;
}

/** Redact SSH private/public key blobs, auth headers, literal token assignments, and URL credentials. */
export function redactRemoteSecrets(text: string): string {
  if (typeof text !== 'string' || !text) return '';
  return text
    .replace(PEM_BLOCK_RE, '[REDACTED PRIVATE KEY]')
    .replace(PEM_HEADER_RE, '[REDACTED PRIVATE KEY]')
    .replace(OPENSSH_KEY_BLOB_RE, '[REDACTED SSH KEY]')
    .replace(AUTH_HEADER_RE, '$1 [REDACTED]')
    .replace(URL_USERINFO_RE, '$1$2:[REDACTED]@')
    .replace(SECRET_ASSIGN_RE, (full, key: string, sep: string, quote: string, val: string) => {
      if (isPlaceholderSecretValue(val)) return full;
      return `${key}${sep}${quote}[REDACTED]${quote}`;
    });
}

function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (err instanceof DOMException && err.name === 'AbortError');
}

async function readJsonSafe(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function extractApiError(raw: unknown, fallback: string): string {
  if (isPlainObject(raw) && typeof raw.error === 'string' && raw.error.trim()) {
    return redactRemoteSecrets(raw.error.trim());
  }
  return redactRemoteSecrets(fallback);
}

function schedulerLabel(kind: string | null | undefined): string {
  if (!kind) return 'Auto';
  return SCHEDULER_LABELS[kind as SchedulerKind] ?? kind;
}

/** Validate an optional TCP port input string (empty or integer 1..65535). */
export function parseOptionalPort(raw: string): { value: number | null; error: string | null } {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return { value: null, error: null };
  if (!/^\d{1,5}$/.test(trimmed)) {
    return { value: null, error: 'Port must be an integer between 1 and 65535.' };
  }
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    return { value: null, error: 'Port must be an integer between 1 and 65535.' };
  }
  return { value: num, error: null };
}

/** Pre-flight SSH endpoint and path guard against option injection and shell metacharacters. */
export function validateRemoteEndpointFields(input: {
  ssh_host: string;
  user?: string;
  port?: string;
  remote_binary?: string;
  remote_cache_dir?: string;
}): string | null {
  const host = typeof input.ssh_host === 'string' ? input.ssh_host.trim() : '';
  if (!host) {
    return 'Enter an SSH host or alias.';
  }
  if (
    host.length > 255 ||
    host.startsWith('-') ||
    host.includes('/') ||
    host.includes('://') ||
    hasControlOrSpace(host) ||
    ENDPOINT_SHELL_META_RE.test(host) ||
    host.includes('~')
  ) {
    return 'SSH host or alias contains invalid characters.';
  }

  const user = typeof input.user === 'string' ? input.user.trim() : '';
  if (
    user &&
    (user.length > 128 ||
      user.startsWith('-') ||
      hasControlOrSpace(user) ||
      ENDPOINT_SHELL_META_RE.test(user) ||
      user.includes('~'))
  ) {
    return 'SSH username contains invalid characters.';
  }

  const portCheck = parseOptionalPort(input.port ?? '');
  if (portCheck.error) return portCheck.error;

  const binary = typeof input.remote_binary === 'string' ? input.remote_binary.trim() : '';
  if (
    binary &&
    (binary.length > 512 ||
      binary.startsWith('-') ||
      hasControlOrSpace(binary) ||
      ENDPOINT_SHELL_META_RE.test(binary) ||
      (binary.includes('~') && !binary.startsWith('~/')))
  ) {
    return 'Remote binary path contains invalid characters.';
  }

  const cacheDir = typeof input.remote_cache_dir === 'string' ? input.remote_cache_dir.trim() : '';
  if (
    cacheDir &&
    (cacheDir.length > 512 ||
      cacheDir.startsWith('-') ||
      cacheDir.includes('..') ||
      hasControlChar(cacheDir) ||
      ENDPOINT_SHELL_META_RE.test(cacheDir) ||
      (cacheDir.includes('~') && !cacheDir.startsWith('~/')))
  ) {
    return 'Remote cache directory contains invalid characters.';
  }

  return null;
}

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
  if (typeof document === 'undefined' || !document.body) return false;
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
  private readonly _eventsAc = new AbortController();
  private _unbindBackdropGuard: (() => void) | null = null;
  readonly el: HTMLElement;
  private openState = false;
  private readonly onWindowKeyDown = (e: KeyboardEvent): void => {
    if (
      this.destroyed ||
      !this.openState ||
      e.defaultPrevented ||
      e.isComposing ||
      e.keyCode === 229 ||
      e.key !== 'Escape' ||
      hasOpenModalOverlay(this.el)
    ) {
      return;
    }
    consumeEscapeEvent(e);
    this.close();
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
  private previewAbort: AbortController | null = null;
  private refreshSeq = 0;
  private refreshAbort: AbortController | null = null;
  private probeSeq = 0;
  private probeAbort: AbortController | null = null;
  private saveAbort: AbortController | null = null;
  private deleteAbort: AbortController | null = null;
  private disconnectAbort: AbortController | null = null;
  private statusSeq = 0;
  private statusAbort: AbortController | null = null;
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
      if (this.destroyed || this.selectedProfileId !== null) return;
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
    if (this.destroyed) return;
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    if (this.openState) return;
    this.openState = true;
    this.el.classList.add('open');
    uisfx.play('popover-open');
    void this.refreshAll();
  }

  private clearTimersAndAbort(abortGlobal = false): void {
    if (this.previewTimer !== null) {
      window.clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    if (this.connectPollTimer !== null) {
      window.clearInterval(this.connectPollTimer);
      this.connectPollTimer = null;
    }
    this.previewSeq += 1;
    this.previewAbort?.abort();
    this.previewAbort = null;
    this.refreshSeq += 1;
    this.refreshAbort?.abort();
    this.refreshAbort = null;
    this.probeSeq += 1;
    this.probeAbort?.abort();
    this.probeAbort = null;
    this.saveAbort?.abort();
    this.saveAbort = null;
    this.deleteAbort?.abort();
    this.deleteAbort = null;
    if (this.connectAbort) {
      this.connectAbort.abort();
      this.connectAbort = null;
    }
    if (abortGlobal) {
      this.disconnectAbort?.abort();
      this.disconnectAbort = null;
      this.disconnecting = false;
      this.statusSeq += 1;
      this.statusAbort?.abort();
      this.statusAbort = null;
    } else if (!this.disconnectAbort) {
      this.disconnecting = false;
    }
    this.probing = false;
    this.connecting = false;
    this.saving = false;
    this.syncHeaderAndFooter();
  }

  close(options: { silent?: boolean } = {}): void {
    this.clearTimersAndAbort(false);
    this.el.setAttribute('aria-hidden', 'true');
    this._focusTrap?.deactivate({ restoreFocus: !options?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    if (!options.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.openState = false;
    this.clearTimersAndAbort(true);
    this._eventsAc.abort();
    this._unbindBackdropGuard?.();
    this._unbindBackdropGuard = null;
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
        this.clearTimersAndAbort(false);
        return;
      }
      void this.syncStatusSilently({ skipIfInFlight: true });
    }, 3000);
  }

  private stopConnectPolling(): void {
    if (this.connectPollTimer !== null) {
      window.clearInterval(this.connectPollTimer);
      this.connectPollTimer = null;
    }
  }

  /** Background status sync for TopHeader pill on startup. */
  async syncStatusSilently(options: { skipIfInFlight?: boolean } = {}): Promise<RemoteStatusResponse | null> {
    if (this.destroyed) return null;
    if (options.skipIfInFlight && this.statusAbort) return null;
    this.statusAbort?.abort();
    const controller = new AbortController();
    this.statusAbort = controller;
    const seq = ++this.statusSeq;
    try {
      const res = await fetch(`${API_BASE}/api/remote/status`, { signal: controller.signal });
      if (this.destroyed || seq !== this.statusSeq || controller.signal.aborted || !res.ok) return null;
      const raw = await readJsonSafe(res);
      if (this.destroyed || seq !== this.statusSeq || controller.signal.aborted || !isPlainObject(raw)) {
        return null;
      }
      const st = raw as unknown as RemoteStatusResponse;
      this.status = st;
      if (st.local_hardware && isPlainObject(st.local_hardware)) {
        this.localHardware = st.local_hardware;
      }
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
    } finally {
      if (this.statusAbort === controller) {
        this.statusAbort = null;
      }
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
                  <button type="button" role="radio" class="rcm-seg-btn" data-scheduler="auto">Auto</button>
                  <button type="button" role="radio" class="rcm-seg-btn" data-scheduler="direct">Direct SSH</button>
                  <button type="button" role="radio" class="rcm-seg-btn" data-scheduler="slurm">Slurm</button>
                  <button type="button" role="radio" class="rcm-seg-btn" data-scheduler="pbs">PBS</button>
                  <button type="button" role="radio" class="rcm-seg-btn" data-scheduler="lsf">LSF</button>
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
    const { signal } = this._eventsAc;
    this._unbindBackdropGuard = bindBackdropClickGuard(this.el, () => this.close());

    window.addEventListener('keydown', this.onWindowKeyDown, { signal });

    this.el.querySelector('[data-action="close"]')?.addEventListener(
      'click',
      () => {
        this.close();
      },
      { signal },
    );

    this.el.querySelector('[data-action="new-profile"]')?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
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
      },
      { signal },
    );

    const schedButtons = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-scheduler]'));
    for (const btn of schedButtons) {
      btn.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          const sched = btn.dataset.scheduler as SchedulerKind;
          uisfx.play('select');
          this.draft.scheduler = sched;
          this.syncSchedulerButtons();
          this.renderEnforcementBox();
          void this.fetchPreview();
        },
        { signal },
      );
      btn.addEventListener(
        'keydown',
        (e) => {
          if (this.destroyed || schedButtons.length === 0) return;
          const idx = schedButtons.indexOf(btn);
          if (idx === -1) return;
          let nextIdx = -1;
          if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
            nextIdx = (idx + 1) % schedButtons.length;
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
            nextIdx = (idx - 1 + schedButtons.length) % schedButtons.length;
          } else if (e.key === 'Home') {
            nextIdx = 0;
          } else if (e.key === 'End') {
            nextIdx = schedButtons.length - 1;
          }
          if (nextIdx === -1) return;
          e.preventDefault();
          const target = schedButtons[nextIdx];
          this.draft.scheduler = target.dataset.scheduler as SchedulerKind;
          this.syncSchedulerButtons();
          this.renderEnforcementBox();
          target.focus();
          uisfx.play('select');
          void this.fetchPreview();
        },
        { signal },
      );
    }

    this.el.querySelectorAll<HTMLButtonElement>('[data-walltime]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          uisfx.play('click');
          this.draft.walltime = btn.dataset.walltime || '02:00:00';
          this.walltimeInput.value = this.draft.walltime;
          this.schedulePreview();
        },
        { signal },
      );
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
      input.addEventListener(
        'input',
        () => {
          if (this.destroyed) return;
          this.draft[key] = input.value;
          this.formError = null;
          this.renderErrorBanner();
          this.schedulePreview();
        },
        { signal },
      );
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
      range.addEventListener(
        'input',
        () => {
          if (this.destroyed) return;
          const val = clampInt(Number(range.value), min, max);
          this.draft[key] = val;
          num.value = String(val);
          this.renderEnforcementBox();
          this.schedulePreview();
        },
        { signal },
      );
      num.addEventListener(
        'input',
        () => {
          if (this.destroyed) return;
          const raw = num.value.trim();
          if (raw === '') return;
          const parsed = Number(raw);
          if (!Number.isFinite(parsed) || parsed < min || parsed > max) return;
          const val = clampInt(parsed, min, max);
          this.draft[key] = val;
          range.value = String(val);
          this.renderEnforcementBox();
          this.schedulePreview();
        },
        { signal },
      );
      const commitNumeric = () => {
        if (this.destroyed) return;
        const raw = num.value.trim();
        const parsed = raw === '' ? this.draft[key] : Number(raw);
        const val = clampInt(Number.isFinite(parsed) ? parsed : this.draft[key], min, max);
        this.draft[key] = val;
        num.value = String(val);
        range.value = String(val);
        this.renderEnforcementBox();
        this.schedulePreview();
      };
      num.addEventListener('change', commitNumeric, { signal });
      num.addEventListener('blur', commitNumeric, { signal });
    };

    bindSliderPair(this.cpusRange, this.cpusNum, 1, 1024, 'cpus');
    bindSliderPair(this.ramRange, this.ramNum, 1, 8192, 'ram_gb');
    bindSliderPair(this.gpusRange, this.gpusNum, 0, 16, 'gpus');

    this.profilesListEl.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        const target = e.target as Element | null;
        const delBtn = target?.closest<HTMLButtonElement>('[data-delete-profile]');
        if (delBtn?.dataset.deleteProfile) {
          e.stopPropagation();
          void this.deleteProfile(delBtn.dataset.deleteProfile);
          return;
        }
        const rowBtn = target?.closest<HTMLButtonElement>('[data-profile-id]');
        const id = rowBtn?.dataset.profileId;
        if (!id) return;
        const found = this.profiles.find((p) => p.id === id);
        if (found) {
          uisfx.play('select');
          this.applyProfileToDraft(found);
        }
      },
      { signal },
    );

    this.sshHostsListEl.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        const btn = (e.target as Element | null)?.closest<HTMLButtonElement>('[data-ssh-alias]');
        const alias = btn?.dataset.sshAlias;
        if (!alias) return;
        const found = this.discoveredHosts.find((h) => h.alias === alias);
        if (found) {
          uisfx.play('select');
          this.applySshHostToDraft(found);
        }
      },
      { signal },
    );

    this.probeStripEl.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        const btn = (e.target as Element | null)?.closest<HTMLButtonElement>('[data-apply-partition]');
        if (!btn) return;
        uisfx.play('select');
        const partName = btn.dataset.applyPartition || '';
        const partCpus = Number(btn.dataset.partCpus || 0);
        const partMemGb = Number(btn.dataset.partMemGb || 0);
        const gres = (btn.dataset.partGres || '').toLowerCase();
        this.draft.partition = partName;
        if (Number.isFinite(partCpus) && partCpus > 0 && this.draft.cpus > partCpus) {
          this.draft.cpus = clampInt(partCpus, 1, 1024);
        }
        if (Number.isFinite(partMemGb) && partMemGb > 0 && this.draft.ram_gb > partMemGb) {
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
      },
      { signal },
    );

    this.probeBtn.addEventListener('click', () => void this.runProbe(), { signal });
    this.saveBtn.addEventListener('click', () => void this.saveCurrentProfile(), { signal });
    this.connectBtn.addEventListener('click', () => void this.runConnect(), { signal });
    this.disconnectBtn.addEventListener('click', () => void this.runDisconnect(), { signal });

    this.el.querySelector('[data-action="copy-script"]')?.addEventListener(
      'click',
      async () => {
        if (this.destroyed) return;
        const txt = redactRemoteSecrets(this.lastPreview?.script || this.scriptCodeEl.textContent || '');
        const ok = await copyToClipboard(txt);
        if (this.destroyed) return;
        uisfx.play('select');
        this.opts.onNotify?.(
          ok ? 'Copied launch script' : 'Copy unavailable',
          this.lastPreview?.resolved_scheduler
            ? schedulerLabel(this.lastPreview.resolved_scheduler).toUpperCase()
            : undefined,
        );
      },
      { signal },
    );

    this.el.querySelector('[data-action="copy-tunnel"]')?.addEventListener(
      'click',
      async () => {
        if (this.destroyed) return;
        const txt = redactRemoteSecrets(this.lastPreview?.tunnel_command || this.tunnelCodeEl.textContent || '');
        const ok = await copyToClipboard(txt);
        if (this.destroyed) return;
        uisfx.play('select');
        this.opts.onNotify?.(ok ? 'Copied SSH tunnel command' : 'Copy unavailable');
      },
      { signal },
    );
  }

  private async refreshAll(): Promise<void> {
    if (this.destroyed) return;
    this.refreshAbort?.abort();
    const controller = new AbortController();
    this.refreshAbort = controller;
    const seq = ++this.refreshSeq;
    this.statusAbort?.abort();
    this.statusAbort = null;
    const statusSeqAtStart = ++this.statusSeq;
    const isCurrent = () =>
      !this.destroyed && seq === this.refreshSeq && !controller.signal.aborted;

    try {
      const [profRes, statusRes] = await Promise.all([
        fetch(`${API_BASE}/api/remote/profiles`, { signal: controller.signal }),
        fetch(`${API_BASE}/api/remote/status`, { signal: controller.signal }),
      ]);
      if (!isCurrent()) return;
      if (profRes.ok) {
        const rawData = await readJsonSafe(profRes);
        if (!isCurrent()) return;
        if (isPlainObject(rawData)) {
          const data = rawData as unknown as ProfilesListResponse;
          this.profiles = Array.isArray(data.profiles) ? data.profiles : [];
          this.discoveredHosts = Array.isArray(data.discovered_hosts) ? data.discovered_hosts : [];
          if (data.local_hardware && isPlainObject(data.local_hardware)) {
            this.localHardware = data.local_hardware;
          }
          this.sshConfigPath = typeof data.ssh_config_path === 'string' ? data.ssh_config_path : null;

          // If first open and no profile selected yet, load first saved profile or first discovered host
          if (!this.selectedProfileId && !this.selectedSshAlias) {
            if (this.profiles.length > 0) {
              this.applyProfileToDraft(this.profiles[0]);
            } else if (this.discoveredHosts.length > 0) {
              this.applySshHostToDraft(this.discoveredHosts[0]);
            }
          }
        }
      }
      if (statusRes.ok && statusSeqAtStart === this.statusSeq) {
        const rawStatus = await readJsonSafe(statusRes);
        if (!isCurrent()) return;
        if (isPlainObject(rawStatus) && statusSeqAtStart === this.statusSeq) {
          const st = rawStatus as unknown as RemoteStatusResponse;
          this.status = st;
          if (st.local_hardware && isPlainObject(st.local_hardware)) {
            this.localHardware = st.local_hardware;
          }
          this.opts.onStatusChange?.(st);
          if (st.state === 'connecting' && this.openState) {
            this.ensureConnectPolling();
          } else if (!this.connecting) {
            this.stopConnectPolling();
          }
        }
      }
    } catch (err) {
      if (isAbortError(err, controller.signal) || !isCurrent()) return;
      this.formError = 'Unable to reach local cgs-server remote connector API';
    } finally {
      if (seq === this.refreshSeq && this.refreshAbort === controller) {
        this.refreshAbort = null;
      }
    }
    if (!isCurrent() || !this.openState) return;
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
      btn.setAttribute('tabindex', active ? '0' : '-1');
    });
  }

  private renderLocalHardware(): void {
    const hw = this.localHardware;
    if (!hw) {
      this.localHwCardEl.innerHTML = `<div class="rcm-muted-note">Local workstation telemetry unavailable</div>`;
      return;
    }
    const gpus = Array.isArray(hw.gpus) ? hw.gpus : [];
    const gpuSummary =
      gpus.length > 0
        ? gpus
            .map((g) => {
              const name = redactRemoteSecrets(typeof g?.name === 'string' ? g.name : 'GPU');
              const memMb = Number(g?.memory_mb);
              return Number.isFinite(memMb) && memMb > 0
                ? `${escHtml(name)} (${Math.round(memMb / 1024)} GB)`
                : escHtml(name);
            })
            .join(', ')
        : 'No NVIDIA GPU detected';
    const cpus = Number.isFinite(Number(hw.cpus)) ? Number(hw.cpus) : 0;
    const ramGb = Number.isFinite(Number(hw.ram_gb)) ? Number(hw.ram_gb) : 0;
    this.localHwCardEl.innerHTML = `
      <div class="rcm-hw-host">${escHtml(redactRemoteSecrets(hw.hostname || 'local'))}</div>
      <div class="rcm-hw-os">${escHtml(redactRemoteSecrets(hw.os || 'unknown'))} (${escHtml(redactRemoteSecrets(hw.arch || 'unknown'))})</div>
      <div class="rcm-hw-chips">
        <span class="rcm-stat-chip">${cpus} CPU cores</span>
        <span class="rcm-stat-chip">${ramGb} GB RAM</span>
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
          const gpus = Number.isFinite(Number(p.gpus)) ? Number(p.gpus) : 0;
          const cpus = Number.isFinite(Number(p.cpus)) ? Number(p.cpus) : 0;
          const ramGb = Number.isFinite(Number(p.ram_gb)) ? Number(p.ram_gb) : 0;
          const gpuBadge = gpus > 0 ? `<span class="rcm-stat-chip">${gpus} GPU</span>` : '';
          return `
            <div class="rcm-rail-item ${isSelected ? 'active' : ''}">
              <button type="button" class="rcm-rail-select" data-profile-id="${escHtml(p.id)}">
                <div class="rcm-rail-item-top">
                  <span class="rcm-rail-name">${escHtml(redactRemoteSecrets(p.name))}</span>
                  <span class="rcm-sched-tag">${escHtml(schedulerLabel(p.scheduler))}</span>
                </div>
                <div class="rcm-rail-sub">
                  <span class="rcm-rail-host">${escHtml(redactRemoteSecrets(p.ssh_host))}</span>
                </div>
                <div class="rcm-hw-chips">
                  <span class="rcm-stat-chip">${cpus}c</span>
                  <span class="rcm-stat-chip">${ramGb} GB</span>
                  ${gpuBadge}
                </div>
              </button>
              <button type="button" class="rcm-del-btn" data-delete-profile="${escHtml(p.id)}" data-tooltip="Delete profile" aria-label="Delete ${escHtml(redactRemoteSecrets(p.name))}">
                ${iconSvg('close', 11)}
              </button>
            </div>
          `;
        })
        .join('');
    }

    this.sshConfigHintEl.textContent = this.sshConfigPath
      ? `Source: ${redactRemoteSecrets(this.sshConfigPath)}`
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
          if (h.user) metaParts.push(`user: ${redactRemoteSecrets(h.user)}`);
          if (h.port) metaParts.push(`port: ${h.port}`);
          if (h.proxy_jump) metaParts.push(`jump: ${redactRemoteSecrets(h.proxy_jump)}`);
          return `
            <button type="button" class="rcm-ssh-item ${active ? 'active' : ''}" data-ssh-alias="${escHtml(h.alias)}">
              <div class="rcm-rail-item-top">
                <span class="rcm-rail-name rcm-mono-text">${escHtml(redactRemoteSecrets(h.alias))}</span>
                <span class="rcm-sched-tag">SSH</span>
              </div>
              ${
                h.hostname
                  ? `<div class="rcm-rail-host">${escHtml(redactRemoteSecrets(h.hostname))}</div>`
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
        <div class="rcm-probe-loading">Probing <code>${escHtml(redactRemoteSecrets(this.draft.ssh_host))}</code> via non-interactive SSH (<code>BatchMode=yes</code>)…</div>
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
    const probeMs = Number.isFinite(Number(p.probe_ms)) ? Number(p.probe_ms) : 0;
    if (!p.reachable) {
      this.probeStripEl.innerHTML = `
        <div class="rcm-probe-fail">
          <strong>Host unreachable (${probeMs} ms):</strong> ${escHtml(redactRemoteSecrets(p.error || 'SSH probe failed. Verify your SSH key, ssh-agent, or ~/.ssh/config entry.'))}
        </div>
      `;
      return;
    }

    const gpus = Array.isArray(p.gpus) ? p.gpus : [];
    const gpuChips =
      gpus.length > 0
        ? gpus
            .map((g) => {
              const name = redactRemoteSecrets(typeof g?.name === 'string' ? g.name : 'GPU');
              const memMb = Number(g?.memory_mb);
              return `<span class="rcm-stat-chip rcm-chip-gpu">${escHtml(name)}${Number.isFinite(memMb) && memMb > 0 ? ` (${Math.round(memMb / 1024)} GB)` : ''}</span>`;
            })
            .join('')
        : `<span class="rcm-stat-chip">No login-node GPUs</span>`;

    const partitions = Array.isArray(p.partitions) ? p.partitions : [];
    const partitionButtons =
      partitions.length > 0
        ? `
          <div class="rcm-partitions-row">
            <span class="rcm-partitions-label">Detected Partitions (click to apply):</span>
            <div class="rcm-partitions-list">
              ${partitions
                .map((part) => {
                  const rawMemMb = Number(part.mem_mb);
                  const memGb = Number.isFinite(rawMemMb) && rawMemMb > 0 ? Math.max(1, Math.round(rawMemMb / 1024)) : 0;
                  const rawPartCpus = Number(part.cpus);
                  const partCpus = Number.isFinite(rawPartCpus) && rawPartCpus > 0 ? rawPartCpus : 0;
                  const gresStr = typeof part.gres === 'string' ? part.gres : '';
                  const hasGpu = gresStr && gresStr !== '(null)' && gresStr.toLowerCase().includes('gpu');
                  const selected = this.draft.partition === part.name;
                  const safePartName = redactRemoteSecrets(typeof part.name === 'string' ? part.name : '');
                  const safeMaxTime = redactRemoteSecrets(
                    typeof part.max_time === 'string' && part.max_time ? part.max_time : 'unknown',
                  );
                  const safeGres = redactRemoteSecrets(gresStr || 'none');
                  const specLabel = [
                    partCpus > 0 ? `${partCpus}c` : '',
                    memGb > 0 ? `${memGb} GB` : '',
                    hasGpu ? safeGres : '',
                  ]
                    .filter(Boolean)
                    .join(' / ');
                  return `
                    <button
                      type="button"
                      class="rcm-partition-pill ${selected ? 'active' : ''}"
                      data-apply-partition="${escHtml(part.name)}"
                      data-part-cpus="${partCpus}"
                      data-part-mem-gb="${memGb}"
                      data-part-gres="${escHtml(gresStr)}"
                      data-tooltip="Max time: ${escHtml(safeMaxTime)}, GRES: ${escHtml(safeGres)}"
                    >
                      <span class="rcm-part-name">${escHtml(safePartName)}${part.is_default ? ' (default)' : ''}</span>
                      <span class="rcm-part-meta">${escHtml(specLabel || 'default limits')}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
          </div>
        `
        : '';

    const loginCpus = Number.isFinite(Number(p.cpus)) ? Number(p.cpus) : 0;
    const loginRamGb = Number.isFinite(Number(p.ram_gb)) ? Number(p.ram_gb) : 0;
    this.probeStripEl.innerHTML = `
      <div class="rcm-probe-ok">
        <div class="rcm-probe-head">
          <span class="rcm-probe-status" role="status" aria-live="polite">Reachable (${probeMs} ms)</span>
          <span class="rcm-probe-host">${escHtml(redactRemoteSecrets(p.hostname || ''))} (${escHtml(redactRemoteSecrets(p.os || ''))})</span>
          <span class="rcm-sched-tag">Detected: ${escHtml(schedulerLabel(p.scheduler))}</span>
        </div>
        <div class="rcm-hw-chips">
          <span class="rcm-stat-chip">${loginCpus} login CPUs</span>
          <span class="rcm-stat-chip">${loginRamGb} GB login RAM</span>
          <span class="rcm-stat-chip ${p.remote_cgs_found ? 'rcm-chip-ok' : 'rcm-chip-warn'}">
            ${p.remote_cgs_found ? `cgs-server: ${escHtml(redactRemoteSecrets(p.remote_cgs_path || 'found'))}` : 'cgs-server not in PATH'}
          </span>
          ${gpuChips}
        </div>
        ${partitionButtons}
      </div>
    `;
  }

  private renderErrorBanner(): void {
    const statusErr = this.status?.state === 'error' ? this.status.error || null : null;
    const rawMsg = this.formError || statusErr;
    const msg = rawMsg ? redactRemoteSecrets(rawMsg) : '';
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
      const host = redactRemoteSecrets(st.remote_node || st.profile?.ssh_host || 'cluster');
      this.headerBadgeEl.textContent = `Connected: ${host}`;
      this.headerBadgeEl.classList.add('is-remote');
      this.hudStripEl.hidden = false;
      const parts: string[] = ['Routing: Remote Tunnel'];
      if (st.local_endpoint) parts.push(`Tunnel: ${redactRemoteSecrets(st.local_endpoint)}`);
      if (st.remote_node) parts.push(`Node: ${redactRemoteSecrets(st.remote_node)}`);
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
    this.connectBtn.setAttribute('aria-busy', String(this.connecting || st?.state === 'connecting'));
    this.probeBtn.disabled = this.probing;
    this.probeBtn.setAttribute('aria-busy', String(this.probing));
    this.saveBtn.disabled = this.saving;
    this.saveBtn.setAttribute('aria-busy', String(this.saving));
    this.disconnectBtn.setAttribute('aria-busy', String(this.disconnecting));
  }

  private buildLaunchPayload(): Record<string, unknown> {
    const portParsed = parseOptionalPort(this.draft.port);
    return {
      profile_id: this.draft.id.trim() || null,
      profile_name: this.draft.name.trim() || this.draft.ssh_host.trim() || 'cluster',
      ssh_host: this.draft.ssh_host.trim(),
      user: this.draft.user.trim() || null,
      port: portParsed.value,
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
    if (this.destroyed || !this.openState) return;
    this.previewAbort?.abort();
    const controller = new AbortController();
    this.previewAbort = controller;
    const seq = ++this.previewSeq;
    const isCurrent = () =>
      !this.destroyed && this.openState && seq === this.previewSeq && !controller.signal.aborted;

    if (!this.draft.ssh_host.trim()) {
      this.lastPreview = null;
      this.scriptCodeEl.textContent = '';
      this.tunnelCodeEl.textContent = '';
      this.submitCodeEl.textContent = '';
      this.previewMetaEl.textContent = 'Enter an SSH host or alias to preview launch script';
      this.previewAbort = null;
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/remote/preview-script`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.buildLaunchPayload()),
        signal: controller.signal,
      });
      if (!isCurrent()) return;
      if (!res.ok) {
        const err = await readJsonSafe(res);
        if (!isCurrent()) return;
        this.previewMetaEl.textContent = extractApiError(err, 'Invalid configuration');
        return;
      }
      const raw = await readJsonSafe(res);
      if (!isCurrent()) return;
      if (!isPlainObject(raw)) {
        this.previewMetaEl.textContent = 'Preview returned an invalid response';
        return;
      }
      const preview = raw as unknown as ScriptPreviewResponse;
      this.lastPreview = preview;
      this.scriptCodeEl.textContent = redactRemoteSecrets(preview.script || '');
      this.tunnelCodeEl.textContent = redactRemoteSecrets(preview.tunnel_command || '');
      this.submitCodeEl.textContent = redactRemoteSecrets(preview.submit_command || '');
      this.previewMetaEl.textContent = `${schedulerLabel(preview.resolved_scheduler)}, RAYON_NUM_THREADS=${preview.rayon_num_threads}, Cache ${preview.cache_max_mb} MB`;
    } catch (err) {
      if (isAbortError(err, controller.signal) || !isCurrent()) return;
      this.previewMetaEl.textContent = 'Preview offline';
    } finally {
      if (seq === this.previewSeq && this.previewAbort === controller) {
        this.previewAbort = null;
      }
    }
  }

  private async runProbe(): Promise<void> {
    if (this.destroyed) return;
    const host = this.draft.ssh_host.trim();
    if (!host) {
      this.formError = 'Enter an SSH host or alias before probing.';
      this.renderErrorBanner();
      return;
    }
    const endpointErr = validateRemoteEndpointFields({
      ssh_host: host,
      user: this.draft.user,
      port: this.draft.port,
      remote_binary: this.draft.remote_binary,
    });
    if (endpointErr) {
      this.formError = endpointErr;
      this.renderErrorBanner();
      return;
    }
    this.probeAbort?.abort();
    const controller = new AbortController();
    this.probeAbort = controller;
    const seq = ++this.probeSeq;
    const isCurrent = () =>
      !this.destroyed && seq === this.probeSeq && !controller.signal.aborted;

    this.formError = null;
    this.probing = true;
    this.renderErrorBanner();
    this.renderProbeStrip();
    this.syncHeaderAndFooter();
    uisfx.play('click');

    try {
      const portParsed = parseOptionalPort(this.draft.port);
      const res = await fetch(`${API_BASE}/api/remote/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ssh_host: host,
          user: this.draft.user.trim() || null,
          port: portParsed.value,
          remote_binary: this.draft.remote_binary.trim() || null,
        }),
        signal: controller.signal,
      });
      if (!isCurrent()) return;
      const raw = await readJsonSafe(res);
      if (!isCurrent()) return;
      if (!res.ok) {
        this.formError = extractApiError(raw, `Probe rejected (${res.status})`);
        this.lastProbe = null;
      } else if (!isPlainObject(raw)) {
        this.formError = 'Probe returned an invalid response';
        this.lastProbe = null;
      } else {
        const json = raw as unknown as ProbeResponse;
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
          const cpus = Number.isFinite(Number(json.cpus)) ? Number(json.cpus) : 0;
          const ramGb = Number.isFinite(Number(json.ram_gb)) ? Number(json.ram_gb) : 0;
          this.opts.onNotify?.(
            `Probed ${redactRemoteSecrets(json.hostname || host)}`,
            `${cpus} CPUs, ${ramGb} GB RAM, ${schedulerLabel(json.scheduler)}`,
          );
        }
      }
    } catch (err) {
      if (isAbortError(err, controller.signal) || !isCurrent()) return;
      this.formError = 'Network error while probing remote host';
    } finally {
      if (seq === this.probeSeq) {
        if (this.probeAbort === controller) this.probeAbort = null;
        this.probing = false;
        if (!this.destroyed) {
          this.renderErrorBanner();
          this.renderProbeStrip();
          this.syncHeaderAndFooter();
        }
      }
    }
  }

  private async saveCurrentProfile(): Promise<void> {
    if (this.destroyed) return;
    const host = this.draft.ssh_host.trim();
    const name = this.draft.name.trim() || host;
    if (!host) {
      this.formError = 'SSH host or alias is required to save a profile.';
      this.renderErrorBanner();
      return;
    }
    const endpointErr = validateRemoteEndpointFields({
      ssh_host: host,
      user: this.draft.user,
      port: this.draft.port,
      remote_binary: this.draft.remote_binary,
      remote_cache_dir: this.draft.remote_cache_dir,
    });
    if (endpointErr) {
      this.formError = endpointErr;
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
    this.saveAbort?.abort();
    const controller = new AbortController();
    this.saveAbort = controller;
    this.saving = true;
    this.formError = null;
    this.renderErrorBanner();
    this.syncHeaderAndFooter();

    try {
      const portParsed = parseOptionalPort(this.draft.port);
      const res = await fetch(`${API_BASE}/api/remote/profiles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: this.draft.id.trim() || null,
          name,
          ssh_host: host,
          user: this.draft.user.trim() || null,
          port: portParsed.value,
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
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted) return;
      const raw = await readJsonSafe(res);
      if (this.destroyed || controller.signal.aborted) return;
      if (!res.ok) {
        this.formError = extractApiError(raw, 'Failed to save cluster profile');
      } else if (!isPlainObject(raw) || typeof raw.id !== 'string') {
        this.formError = 'Server returned an invalid cluster profile response';
      } else {
        const json = raw as unknown as RemoteClusterProfile;
        uisfx.play('select');
        this.selectedProfileId = json.id;
        this.draft.id = json.id;
        this.opts.onNotify?.(
          'Saved cluster profile',
          `${redactRemoteSecrets(json.name || name)} (${redactRemoteSecrets(json.ssh_host || host)})`,
        );
        await this.refreshAll();
      }
    } catch (err) {
      if (isAbortError(err, controller.signal) || this.destroyed) return;
      this.formError = 'Network error while saving profile';
    } finally {
      if (this.saveAbort === controller) {
        this.saveAbort = null;
        this.saving = false;
        if (!this.destroyed) {
          this.renderErrorBanner();
          this.syncHeaderAndFooter();
        }
      }
    }
  }

  private async deleteProfile(id: string): Promise<void> {
    if (this.destroyed || !id) return;
    this.deleteAbort?.abort();
    const controller = new AbortController();
    this.deleteAbort = controller;
    try {
      const res = await fetch(`${API_BASE}/api/remote/profiles/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted) return;
      if (res.ok) {
        uisfx.play('click');
        if (this.selectedProfileId === id) {
          this.selectedProfileId = null;
          this.draft.id = '';
        }
        this.opts.onNotify?.('Deleted cluster profile', redactRemoteSecrets(id));
        await this.refreshAll();
      } else {
        const raw = await readJsonSafe(res);
        if (this.destroyed || controller.signal.aborted) return;
        this.formError = extractApiError(raw, `Failed to delete profile (${res.status})`);
        this.renderErrorBanner();
      }
    } catch (err) {
      if (isAbortError(err, controller.signal) || this.destroyed) return;
      this.formError = 'Failed to delete profile';
      this.renderErrorBanner();
    } finally {
      if (this.deleteAbort === controller) {
        this.deleteAbort = null;
      }
    }
  }

  private async runConnect(): Promise<void> {
    if (this.destroyed) return;
    if (!this.draft.ssh_host.trim()) {
      this.formError = 'Enter an SSH host or alias before connecting.';
      this.renderErrorBanner();
      return;
    }
    const endpointErr = validateRemoteEndpointFields({
      ssh_host: this.draft.ssh_host,
      user: this.draft.user,
      port: this.draft.port,
      remote_binary: this.draft.remote_binary,
      remote_cache_dir: this.draft.remote_cache_dir,
    });
    if (endpointErr) {
      this.formError = endpointErr;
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
    this.stopConnectPolling();
    this.connectAbort?.abort();
    const controller = new AbortController();
    this.connectAbort = controller;
    this.ensureConnectPolling();
    const poll = this.connectPollTimer;

    try {
      const res = await fetch(`${API_BASE}/api/remote/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.buildLaunchPayload()),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted) return;
      const raw = await readJsonSafe(res);
      if (this.destroyed || controller.signal.aborted) return;
      if (!res.ok) {
        this.formError = extractApiError(raw, `Connection failed (${res.status})`);
      } else if (!isPlainObject(raw)) {
        this.formError = 'Server returned an invalid connection response';
      } else {
        const json = raw as unknown as RemoteStatusResponse;
        this.status = json;
        this.opts.onStatusChange?.(json);
        uisfx.play('select');
        this.opts.onNotify?.(
          `Connected to ${redactRemoteSecrets(json.remote_node || this.draft.ssh_host)}`,
          redactRemoteSecrets(json.local_endpoint || 'SSH tunnel active'),
        );
      }
    } catch (err) {
      if (isAbortError(err, controller.signal) || this.destroyed) {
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
        if (!shouldContinuePolling && poll !== null && this.connectPollTimer === poll) {
          this.stopConnectPolling();
        }
        if (!controller.signal.aborted && this.formError) {
          void this.syncStatusSilently();
        }
        this.renderErrorBanner();
        this.syncHeaderAndFooter();
      } else {
        this.stopConnectPolling();
      }
    }
  }

  private async runDisconnect(): Promise<void> {
    if (this.destroyed) return;
    this.disconnectAbort?.abort();
    const controller = new AbortController();
    this.disconnectAbort = controller;
    this.disconnecting = true;
    this.formError = null;
    this.renderErrorBanner();
    this.syncHeaderAndFooter();

    try {
      const res = await fetch(`${API_BASE}/api/remote/disconnect`, {
        method: 'POST',
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted) return;
      const raw = await readJsonSafe(res);
      if (this.destroyed || controller.signal.aborted) return;
      if (!res.ok) {
        this.formError = extractApiError(raw, 'Disconnect failed');
      } else {
        const msg =
          isPlainObject(raw) && typeof raw.message === 'string'
            ? redactRemoteSecrets(raw.message)
            : undefined;
        uisfx.play('click');
        this.opts.onNotify?.('Switched to Local Workstation', msg);
        await this.syncStatusSilently();
      }
    } catch (err) {
      if (isAbortError(err, controller.signal) || this.destroyed) return;
      this.formError = 'Network error while disconnecting tunnel';
    } finally {
      if (this.disconnectAbort === controller) {
        this.disconnectAbort = null;
        this.disconnecting = false;
        if (!this.destroyed) {
          this.renderErrorBanner();
          this.syncHeaderAndFooter();
        }
      }
    }
  }
}
