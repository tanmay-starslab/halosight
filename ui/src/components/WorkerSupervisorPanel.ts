/**
 * Phase C2: Astro-Orca Multi-Agent Worker Runtime & Supervision Panel.
 *
 * Mounted inside the `Workers` tab of `AgentDashboardModal` alongside
 * `AstroOrcaPanel` and `ClusterWorkbenchPanel`. Provides:
 * - Live worker roster cards with status pills, kind badges, and heartbeat age.
 * - Watchdog health banner backed by `GET /api/workers/health`.
 * - Selected worker live stdout log tail viewer, artifact list, and inter-agent
 *   message feed with composer (`POST /api/workers/{id}/message`).
 * - Spawn Worker dialog (`POST /api/workers/spawn`) with allowlisted launchers.
 * - Kill / Cancel controls (`POST /api/workers/{id}/kill`).
 *
 * UI invariants enforced:
 * - Zero middle-dot or bullet separators, zero emojis.
 * - Single unified `data-tooltip` only (never native `title` or `data-tip`).
 * - WCAG 2.2 AA contrast using HaloSight Tactile Elevated CSS tokens.
 */

export type WorkerKind = 'python_science' | 'slurm_job' | 'cli_agent';

export type WorkerSlotStatus =
  | 'idle'
  | 'running'
  | 'stalled'
  | 'completed'
  | 'failed'
  | 'killed';

export interface WorkerArtifact {
  name: string;
  path: string;
  size_bytes: number;
  modified_at_ms: number;
}

export interface WorkerMessage {
  id: string;
  sender: string;
  recipient: string;
  body: string;
  timestamp_ms: number;
  delivered: boolean;
}

export interface WorkerRecord {
  id: string;
  name: string;
  role: string;
  kind: WorkerKind;
  workdir: string;
  status: WorkerSlotStatus;
  heartbeat_ms: number;
  heartbeat_age_ms: number;
  created_at_ms: number;
  finished_at_ms?: number | null;
  exit_code?: number | null;
  error?: string | null;
  pid?: number | null;
  command_preview: string;
  stdout_tail: string[];
  artifacts: WorkerArtifact[];
  messages: WorkerMessage[];
}

export interface WorkerListResponse {
  workers: WorkerRecord[];
  total: number;
  running: number;
  stalled: number;
  idle: number;
  completed: number;
  failed: number;
  killed: number;
  stall_threshold_ms: number;
}

export interface StalledWorkerSummary {
  id: string;
  name: string;
  role: string;
  kind: WorkerKind;
  heartbeat_ms: number;
  heartbeat_age_ms: number;
}

export interface WorkerHealthResponse {
  ok: boolean;
  total: number;
  running: number;
  stalled: number;
  idle: number;
  completed: number;
  failed: number;
  killed: number;
  stall_threshold_ms: number;
  stalled_workers: StalledWorkerSummary[];
  checked_at_ms: number;
}

export interface SpawnWorkerFormInput {
  name: string;
  role: string;
  kind: WorkerKind;
  launcher: string;
  workdir: string;
  argsText: string;
  startIdle: boolean;
}

export interface SpawnWorkerPayload {
  name: string;
  role: string;
  kind: WorkerKind;
  workdir?: string;
  launcher?: string;
  module?: string;
  script_path?: string;
  args: string[];
  start_idle: boolean;
}

export const WORKER_KIND_LABELS: Record<WorkerKind, string> = {
  python_science: 'Python Science',
  slurm_job: 'Slurm Job',
  cli_agent: 'CLI Agent',
};

export const WORKER_STATUS_LABELS: Record<WorkerSlotStatus, string> = {
  idle: 'Idle',
  running: 'Running',
  stalled: 'Stalled',
  completed: 'Completed',
  failed: 'Failed',
  killed: 'Killed',
};

export const WORKER_LAUNCHER_PLACEHOLDERS: Record<WorkerKind, string> = {
  python_science: 'Allowlisted module (e.g. yt, astropy, platform) or confined .py script',
  slurm_job: 'squeue, sinfo, sacct, sbatch, scancel, or scontrol',
  cli_agent: 'cgs, cgs-cli, claude, codex, gemini, orca, or git',
};

export const DEFAULT_LAUNCHER_BY_KIND: Record<WorkerKind, string> = {
  python_science: 'platform',
  slurm_job: 'squeue',
  cli_agent: 'cgs',
};

/** Format a worker heartbeat age in milliseconds into a compact human-readable label. */
export function formatHeartbeatAge(ageMs: number): string {
  if (!Number.isFinite(ageMs) || ageMs < 0) {
    return '0s ago';
  }
  if (ageMs < 1000) {
    return `${Math.round(ageMs)}ms ago`;
  }
  const secs = Math.floor(ageMs / 1000);
  if (secs < 60) {
    return `${secs}s ago`;
  }
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  if (mins < 60) {
    return remSecs > 0 ? `${mins}m ${remSecs}s ago` : `${mins}m ago`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m ago` : `${hours}h ago`;
}

/** Parse argv tokens with quote & backslash-escape support (no shell expansion). */
export function parseArgvTokens(raw: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quote: '"' | "'" | null = null;
  let escapeNext = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (escapeNext) {
      current += ch;
      inToken = true;
      escapeNext = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escapeNext = true;
      inToken = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }

  if (escapeNext) {
    current += '\\';
    inToken = true;
  }
  if (inToken) {
    tokens.push(current);
  }
  return tokens;
}

/** Build a validated JSON payload for `POST /api/workers/spawn`. */
export function buildSpawnWorkerPayload(input: SpawnWorkerFormInput): SpawnWorkerPayload {
  const name = input.name.trim();
  const role = input.role.trim() || 'science_worker';
  const workdir = input.workdir.trim();
  const launcher = input.launcher.trim();
  const args = parseArgvTokens(input.argsText);

  const payload: SpawnWorkerPayload = {
    name,
    role,
    kind: input.kind,
    args,
    start_idle: Boolean(input.startIdle),
  };

  if (workdir) {
    payload.workdir = workdir;
  }

  if (!input.startIdle && launcher) {
    if (input.kind === 'python_science') {
      if (launcher.endsWith('.py')) {
        payload.script_path = launcher;
      } else {
        payload.module = launcher;
      }
    } else if (input.kind === 'slurm_job' && launcher.endsWith('.sh')) {
      payload.launcher = 'sbatch';
      payload.script_path = launcher;
    } else {
      payload.launcher = launcher;
    }
  }

  return payload;
}

/** Determine whether a worker status permits termination. */
export function canKillWorker(status: WorkerSlotStatus): boolean {
  return status === 'idle' || status === 'running' || status === 'stalled';
}

/** Determine whether a worker status permits receiving supervisor messages. */
export function canMessageWorker(status: WorkerSlotStatus): boolean {
  return status === 'idle' || status === 'running' || status === 'stalled';
}

export interface WorkerFocusHint {
  dagId?: string;
  dagName?: string;
  nodeId?: string;
  nodeLabel?: string;
  tool?: string;
  slurmJobId?: string | null;
  kind?: WorkerKind;
}

/**
 * Find the best matching worker in the roster for a DAG node handoff hint.
 */
export function matchWorkerForDagHint(
  workers: readonly WorkerRecord[],
  hint: WorkerFocusHint,
): WorkerRecord | null {
  if (workers.length === 0) return null;
  const slurmId = hint.slurmJobId?.trim().toLowerCase() ?? '';
  if (slurmId) {
    const byJob = workers.find(
      (w) =>
        w.name.toLowerCase().includes(slurmId) ||
        w.command_preview.toLowerCase().includes(slurmId) ||
        w.workdir.toLowerCase().includes(slurmId),
    );
    if (byJob) return byJob;
  }
  const nodeId = hint.nodeId?.trim().toLowerCase() ?? '';
  const nodeLabel = hint.nodeLabel?.trim().toLowerCase() ?? '';
  const tool = hint.tool?.trim().toLowerCase() ?? '';
  for (const needle of [nodeId, nodeLabel, tool]) {
    if (!needle) continue;
    const match = workers.find(
      (w) =>
        w.name.toLowerCase().includes(needle) ||
        w.role.toLowerCase().includes(needle) ||
        w.command_preview.toLowerCase().includes(needle),
    );
    if (match) return match;
  }
  if (hint.kind) {
    const byKind = workers.find((w) => w.kind === hint.kind);
    if (byKind) return byKind;
  }
  return null;
}

export interface WorkerSupervisorPanelOptions {
  apiBase?: string;
  fetchFn?: typeof fetch;
  pollIntervalMs?: number;
  onStatusToast?: (msg: string) => void;
  onWorkerCountChange?: (activeCount: number) => void;
  onAttachTerminal?: (worker: WorkerRecord) => void;
}

const DEFAULT_POLL_INTERVAL_MS = 4000;

export class WorkerSupervisorPanel {
  private readonly apiBase: string;
  private readonly fetchFn: typeof fetch;
  private readonly pollIntervalMs: number;
  private readonly onStatusToast?: (msg: string) => void;
  private readonly onWorkerCountChange?: (activeCount: number) => void;
  private readonly onAttachTerminal?: (worker: WorkerRecord) => void;

  private container: HTMLElement | null = null;
  private mounted = false;
  private destroyed = false;

  private workers: WorkerRecord[] = [];
  private health: WorkerHealthResponse | null = null;
  private selectedWorkerId: string | null = null;
  private selectedDetail: WorkerRecord | null = null;
  private focusHint: WorkerFocusHint | null = null;

  private loading = false;
  private spawning = false;
  private sendingMessage = false;
  private killingIds = new Set<string>();
  private spawnDialogOpen = false;
  private errorBanner: string | null = null;

  private formState: SpawnWorkerFormInput = {
    name: '',
    role: 'spectrum_analyst',
    kind: 'python_science',
    launcher: 'platform',
    workdir: '',
    argsText: '',
    startIdle: false,
  };
  private messageSender = 'supervisor';
  private messageBody = '';

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private activeAbort: AbortController | null = null;
  private mutationAborts = new Set<AbortController>();
  private mountEpoch = 0;

  constructor(options: WorkerSupervisorPanelOptions = {}) {
    this.apiBase = (options.apiBase ?? '').replace(/\/$/, '');
    this.fetchFn = options.fetchFn ?? ((...args) => window.fetch(...args));
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.onStatusToast = options.onStatusToast;
    this.onWorkerCountChange = options.onWorkerCountChange;
    this.onAttachTerminal = options.onAttachTerminal;
  }

  public mount(container: HTMLElement): void {
    if (this.destroyed) {
      return;
    }
    this.mountEpoch += 1;
    this.container = container;
    this.mounted = true;
    this.render();
    void this.refreshAll();
    this.startPolling();
  }

  public isMountedIn(container: HTMLElement): boolean {
    return (
      this.mounted &&
      !this.destroyed &&
      this.container === container &&
      container.querySelector('[data-worker-supervisor-panel]') !== null
    );
  }

  public unmount(): void {
    this.mountEpoch += 1;
    this.mounted = false;
    this.stopPolling();
    this.abortInFlight();
    this.container = null;
  }

  public destroy(): void {
    this.destroyed = true;
    this.unmount();
  }

  public getWorkers(): readonly WorkerRecord[] {
    return this.workers;
  }

  public getHealth(): WorkerHealthResponse | null {
    return this.health;
  }

  public getSelectedWorkerId(): string | null {
    return this.selectedWorkerId;
  }

  public getFocusHint(): WorkerFocusHint | null {
    return this.focusHint;
  }

  /**
   * Focus or pre-populate worker supervision state when jumping from an
   * Astro-Orca DAG node.
   */
  public focusForDagNode(hint: WorkerFocusHint): void {
    this.focusHint = { ...hint };
    const matched = matchWorkerForDagHint(this.workers, this.focusHint);
    if (matched) {
      this.selectedWorkerId = matched.id;
      this.selectedDetail = matched;
    }
    const slug = (hint.nodeId || hint.tool || 'dag-worker')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
    this.formState = {
      ...this.formState,
      name: slug ? `${slug}-worker` : this.formState.name,
      role: hint.tool?.trim() || this.formState.role,
      kind: hint.kind ?? (hint.slurmJobId ? 'slurm_job' : this.formState.kind),
      launcher:
        (hint.kind ?? (hint.slurmJobId ? 'slurm_job' : this.formState.kind)) === 'slurm_job'
          ? 'squeue'
          : this.formState.launcher,
    };
    if (this.mounted && !this.destroyed) {
      this.render();
    }
  }

  private startPolling(): void {
    this.stopPolling();
    if (this.pollIntervalMs <= 0) {
      return;
    }
    this.pollTimer = setInterval(() => {
      if (this.mounted && !this.destroyed) {
        void this.refreshAll(true);
      }
    }, this.pollIntervalMs);
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private abortInFlight(): void {
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    for (const ctrl of this.mutationAborts) {
      ctrl.abort();
    }
    this.mutationAborts.clear();
  }

  public async refreshAll(silent = false): Promise<void> {
    if (this.destroyed) {
      return;
    }
    this.abortInFlight();
    const ctrl = new AbortController();
    this.activeAbort = ctrl;

    if (!silent) {
      this.loading = true;
      this.render();
    }

    try {
      const [listRes, healthRes] = await Promise.all([
        this.fetchFn(`${this.apiBase}/api/workers`, { signal: ctrl.signal }),
        this.fetchFn(`${this.apiBase}/api/workers/health`, { signal: ctrl.signal }),
      ]);

      if (ctrl.signal.aborted || this.destroyed) {
        return;
      }

      if (!listRes.ok) {
        const errText = await readErrorText(listRes);
        this.errorBanner = `Failed to load workers (${listRes.status}): ${errText}`;
        return;
      }

      const listData = (await listRes.json()) as WorkerListResponse;
      this.workers = Array.isArray(listData.workers) ? listData.workers : [];
      this.errorBanner = null;

      if (healthRes.ok) {
        this.health = (await healthRes.json()) as WorkerHealthResponse;
      }

      const activeCount = this.workers.filter(
        (w) => w.status === 'running' || w.status === 'stalled',
      ).length;
      this.onWorkerCountChange?.(activeCount);

      if (this.focusHint) {
        const matched = matchWorkerForDagHint(this.workers, this.focusHint);
        if (matched) {
          this.selectedWorkerId = matched.id;
          this.selectedDetail = matched;
        }
      }

      if (this.selectedWorkerId) {
        const match = this.workers.find((w) => w.id === this.selectedWorkerId);
        if (match) {
          this.selectedDetail = match;
        } else {
          this.selectedWorkerId = this.workers[0]?.id ?? null;
          this.selectedDetail = this.workers[0] ?? null;
        }
      } else if (this.workers.length > 0) {
        this.selectedWorkerId = this.workers[0].id;
        this.selectedDetail = this.workers[0];
      } else {
        this.selectedDetail = null;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      this.errorBanner = `Worker runtime unreachable: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      if (this.activeAbort === ctrl) {
        this.activeAbort = null;
      }
      this.loading = false;
      if (this.mounted && !this.destroyed) {
        if (silent && this.isUserEditingInsidePanel()) {
          this.patchLiveRegionsWithoutLosingFocus();
        } else {
          this.render();
        }
      }
    }
  }

  public async spawnWorker(input: SpawnWorkerFormInput): Promise<WorkerRecord | null> {
    if (this.destroyed || this.spawning) {
      return null;
    }
    const payload = buildSpawnWorkerPayload(input);
    if (!payload.name) {
      this.errorBanner = 'Worker name is required before spawning.';
      this.render();
      return null;
    }

    const ctrl = new AbortController();
    this.mutationAborts.add(ctrl);
    const epoch = this.mountEpoch;
    this.spawning = true;
    this.errorBanner = null;
    this.render();

    try {
      const res = await this.fetchFn(`${this.apiBase}/api/workers/spawn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted || this.destroyed || epoch !== this.mountEpoch) {
        return null;
      }
      if (!res.ok) {
        const errText = await readErrorText(res);
        this.errorBanner = `Spawn failed (${res.status}): ${errText}`;
        return null;
      }
      const created = (await res.json()) as WorkerRecord;
      if (ctrl.signal.aborted || this.destroyed || epoch !== this.mountEpoch) {
        return null;
      }
      this.selectedWorkerId = created.id;
      this.selectedDetail = created;
      this.spawnDialogOpen = false;
      this.formState.name = '';
      this.onStatusToast?.(`Spawned worker ${created.name} (${created.id})`);
      await this.refreshAll(true);
      return created;
    } catch (err) {
      if (ctrl.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return null;
      }
      this.errorBanner = `Spawn error: ${err instanceof Error ? err.message : String(err)}`;
      return null;
    } finally {
      this.mutationAborts.delete(ctrl);
      this.spawning = false;
      if (this.mounted && !this.destroyed) {
        this.render();
      }
    }
  }

  public async killWorker(id: string): Promise<boolean> {
    if (this.destroyed || this.killingIds.has(id)) {
      return false;
    }
    const ctrl = new AbortController();
    this.mutationAborts.add(ctrl);
    const epoch = this.mountEpoch;
    this.killingIds.add(id);
    this.errorBanner = null;
    this.render();

    try {
      const res = await this.fetchFn(
        `${this.apiBase}/api/workers/${encodeURIComponent(id)}/kill`,
        { method: 'POST', signal: ctrl.signal },
      );
      if (ctrl.signal.aborted || this.destroyed || epoch !== this.mountEpoch) {
        return false;
      }
      if (!res.ok) {
        const errText = await readErrorText(res);
        this.errorBanner = `Kill failed (${res.status}): ${errText}`;
        return false;
      }
      const updated = (await res.json()) as WorkerRecord;
      if (ctrl.signal.aborted || this.destroyed || epoch !== this.mountEpoch) {
        return false;
      }
      if (this.selectedWorkerId === id) {
        this.selectedDetail = updated;
      }
      this.onStatusToast?.(`Terminated worker ${updated.name}`);
      await this.refreshAll(true);
      return true;
    } catch (err) {
      if (ctrl.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return false;
      }
      this.errorBanner = `Kill error: ${err instanceof Error ? err.message : String(err)}`;
      return false;
    } finally {
      this.mutationAborts.delete(ctrl);
      this.killingIds.delete(id);
      if (this.mounted && !this.destroyed) {
        this.render();
      }
    }
  }

  public async sendMessage(id: string, sender: string, body: string): Promise<boolean> {
    if (this.destroyed || this.sendingMessage) {
      return false;
    }
    const trimmedBody = body.trim();
    if (!trimmedBody) {
      this.errorBanner = 'Message body cannot be empty.';
      this.render();
      return false;
    }

    const ctrl = new AbortController();
    this.mutationAborts.add(ctrl);
    const epoch = this.mountEpoch;
    this.sendingMessage = true;
    this.errorBanner = null;
    this.render();

    try {
      const res = await this.fetchFn(
        `${this.apiBase}/api/workers/${encodeURIComponent(id)}/message`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sender: sender.trim() || 'supervisor',
            body: trimmedBody,
          }),
          signal: ctrl.signal,
        },
      );
      if (ctrl.signal.aborted || this.destroyed || epoch !== this.mountEpoch) {
        return false;
      }
      if (!res.ok) {
        const errText = await readErrorText(res);
        this.errorBanner = `Message delivery failed (${res.status}): ${errText}`;
        return false;
      }
      let delivered = false;
      try {
        const payload = (await res.json()) as { message?: { delivered?: boolean } };
        delivered = Boolean(payload?.message?.delivered);
      } catch {
        // Ignore parse failures and default to buffered wording
      }
      if (ctrl.signal.aborted || this.destroyed || epoch !== this.mountEpoch) {
        return false;
      }
      this.messageBody = '';
      this.onStatusToast?.(
        delivered ? `Message delivered to ${id}` : `Message buffered for ${id}`,
      );
      await this.refreshAll(true);
      return true;
    } catch (err) {
      if (ctrl.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return false;
      }
      this.errorBanner = `Message error: ${err instanceof Error ? err.message : String(err)}`;
      return false;
    } finally {
      this.mutationAborts.delete(ctrl);
      this.sendingMessage = false;
      if (this.mounted && !this.destroyed) {
        this.render();
      }
    }
  }

  private isUserEditingInsidePanel(): boolean {
    if (!this.container) {
      return false;
    }
    const active = document.activeElement;
    if (!active || !this.container.contains(active)) {
      return false;
    }
    const tag = active.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  /**
   * Incrementally patch alerts, health metrics, roster cards, and inspector live regions
   * during background polling without detaching focused form inputs or resetting scroll positions.
   */
  private patchLiveRegionsWithoutLosingFocus(): void {
    if (!this.container || !this.mounted || this.destroyed) {
      return;
    }
    const root = this.container.querySelector<HTMLElement>('[data-worker-supervisor-panel]');
    const existingAlert = root?.querySelector<HTMLElement>('[data-worker-banner-alert]') ?? null;
    if (this.errorBanner) {
      if (existingAlert) {
        existingAlert.textContent = this.errorBanner;
      } else if (root) {
        const alert = document.createElement('div');
        alert.className = 'worker-sup-alert';
        alert.setAttribute('role', 'alert');
        alert.setAttribute('data-worker-banner-alert', '');
        alert.textContent = this.errorBanner;
        const toolbar = root.querySelector('.worker-sup-toolbar');
        if (toolbar) {
          toolbar.insertAdjacentElement('afterend', alert);
        } else {
          root.prepend(alert);
        }
      }
    } else if (existingAlert) {
      existingAlert.remove();
    }

    const existingHealth = this.container.querySelector('.worker-sup-health-strip');
    if (existingHealth) {
      existingHealth.replaceWith(this.buildHealthStrip());
    }
    const existingRoster = this.container.querySelector('.worker-sup-roster');
    if (existingRoster) {
      existingRoster.replaceWith(this.buildRosterColumn());
    }

    const existingInspector = this.container.querySelector<HTMLElement>('.worker-sup-inspector');
    if (!existingInspector) {
      return;
    }
    const activeEl = document.activeElement;
    const editingInspector = Boolean(activeEl && existingInspector.contains(activeEl));
    const sameWorker =
      existingInspector.getAttribute('data-worker-inspector-id') === (this.selectedWorkerId ?? '');
    const canKeepComposer = Boolean(
      this.selectedDetail && canMessageWorker(this.selectedDetail.status),
    );

    if (!editingInspector || !sameWorker || !canKeepComposer) {
      existingInspector.replaceWith(this.buildInspectorColumn());
      return;
    }

    const w = this.selectedDetail;
    if (!w) return;

    const existingStatus = existingInspector.querySelector<HTMLElement>('[data-worker-detail-status]');
    if (existingStatus) {
      existingStatus.className = `worker-sup-pill is-${w.status}`;
      existingStatus.textContent = WORKER_STATUS_LABELS[w.status];
    }

    const existingActions = existingInspector.querySelector<HTMLElement>('[data-worker-detail-actions]');
    if (existingActions) {
      existingActions.replaceWith(this.buildInspectorHeaderActions(w));
    }

    const existingDetailErr = existingInspector.querySelector<HTMLElement>('[data-worker-detail-error]');
    if (w.error) {
      if (existingDetailErr) {
        existingDetailErr.textContent = w.error;
      } else {
        const errBox = document.createElement('div');
        errBox.className = 'worker-sup-alert';
        errBox.setAttribute('data-worker-detail-error', w.id);
        errBox.textContent = w.error;
        const header = existingInspector.querySelector('.worker-sup-detail-header');
        if (header) {
          header.insertAdjacentElement('afterend', errBox);
        }
      }
    } else if (existingDetailErr) {
      existingDetailErr.remove();
    }

    const logTitle = existingInspector.querySelector<HTMLElement>('[data-worker-log-title]');
    if (logTitle) {
      logTitle.textContent = `Live Log Tail (${w.stdout_tail.length} lines)`;
    }
    const existingLog = existingInspector.querySelector<HTMLElement>('[data-worker-log-tail]');
    if (existingLog) {
      const prevScrollTop = existingLog.scrollTop;
      const tailText =
        w.stdout_tail.length > 0
          ? w.stdout_tail.join('\n')
          : 'No stdout or stderr lines recorded yet.';
      if (existingLog.textContent !== tailText) {
        existingLog.textContent = tailText;
      }
      existingLog.scrollTop = prevScrollTop;
    }

    const msgTitle = existingInspector.querySelector<HTMLElement>('[data-worker-message-title]');
    if (msgTitle) {
      msgTitle.textContent = `Inter-Agent Message Feed (${w.messages.length})`;
    }
    const existingFeed = existingInspector.querySelector<HTMLElement>('[data-worker-message-feed]');
    if (existingFeed) {
      const prevFeedScrollTop = existingFeed.scrollTop;
      this.populateMessageFeed(existingFeed, w.messages);
      existingFeed.scrollTop = prevFeedScrollTop;
    }

    const existingArtifacts = existingInspector.querySelector<HTMLElement>(
      '[data-worker-artifacts-section]',
    );
    const nextArtifacts = this.buildArtifactsSection(w);
    if (existingArtifacts && nextArtifacts) {
      existingArtifacts.replaceWith(nextArtifacts);
    } else if (existingArtifacts && !nextArtifacts) {
      existingArtifacts.remove();
    } else if (!existingArtifacts && nextArtifacts) {
      existingInspector.append(nextArtifacts);
    }
  }

  private render(): void {
    if (!this.container || !this.mounted || this.destroyed) {
      return;
    }
    const prevLogEl = this.container.querySelector<HTMLElement>('[data-worker-log-tail]');
    const prevLogScrollTop = prevLogEl ? prevLogEl.scrollTop : null;
    const prevFeedEl = this.container.querySelector<HTMLElement>('[data-worker-message-feed]');
    const prevFeedScrollTop = prevFeedEl ? prevFeedEl.scrollTop : null;

    const root = document.createElement('div');
    root.className = 'worker-sup-panel';
    root.setAttribute('data-worker-supervisor-panel', '');

    root.append(this.buildToolbar());

    if (this.errorBanner) {
      const alert = document.createElement('div');
      alert.className = 'worker-sup-alert';
      alert.setAttribute('role', 'alert');
      alert.setAttribute('data-worker-banner-alert', '');
      alert.textContent = this.errorBanner;
      root.append(alert);
    }

    root.append(this.buildHealthStrip());

    if (this.focusHint) {
      root.append(this.buildHandoffBanner(this.focusHint));
    }

    if (this.spawnDialogOpen) {
      root.append(this.buildSpawnDialog());
    }

    const split = document.createElement('div');
    split.className = 'worker-sup-split';
    split.append(this.buildRosterColumn());
    split.append(this.buildInspectorColumn());
    root.append(split);

    this.container.innerHTML = '';
    this.container.append(root);

    if (prevLogScrollTop !== null) {
      const nextLogEl = this.container.querySelector<HTMLElement>('[data-worker-log-tail]');
      if (nextLogEl) {
        nextLogEl.scrollTop = prevLogScrollTop;
      }
    }
    if (prevFeedScrollTop !== null) {
      const nextFeedEl = this.container.querySelector<HTMLElement>('[data-worker-message-feed]');
      if (nextFeedEl) {
        nextFeedEl.scrollTop = prevFeedScrollTop;
      }
    }
  }

  private buildToolbar(): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'worker-sup-toolbar';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'worker-sup-title-wrap';

    const heading = document.createElement('h3');
    heading.className = 'worker-sup-heading';
    heading.textContent = 'Astro-Orca Worker Runtime';

    const subtitle = document.createElement('p');
    subtitle.className = 'worker-sup-muted';
    subtitle.textContent =
      'Isolated, allowlisted Python, Slurm, and CLI agent worker slots with watchdog supervision.';
    titleWrap.append(heading, subtitle);

    const actions = document.createElement('div');
    actions.className = 'worker-sup-actions';

    const spawnBtn = document.createElement('button');
    spawnBtn.type = 'button';
    spawnBtn.className = 'agent-ws-btn agent-ws-btn-primary';
    spawnBtn.setAttribute('data-worker-open-spawn', '');
    spawnBtn.setAttribute(
      'data-tooltip',
      'Open the Spawn Worker form to launch an isolated worker slot',
    );
    spawnBtn.textContent = this.spawnDialogOpen ? 'Close Spawn Form' : 'Spawn Worker';
    spawnBtn.addEventListener('click', () => {
      this.spawnDialogOpen = !this.spawnDialogOpen;
      this.render();
    });

    const healthBtn = document.createElement('button');
    healthBtn.type = 'button';
    healthBtn.className = 'agent-ws-btn';
    healthBtn.setAttribute('data-worker-refresh', '');
    healthBtn.setAttribute(
      'data-tooltip',
      'Refresh worker roster and run watchdog stall detection',
    );
    healthBtn.disabled = this.loading;
    healthBtn.textContent = this.loading ? 'Refreshing...' : 'Check Health';
    healthBtn.addEventListener('click', () => {
      void this.refreshAll(false);
    });

    actions.append(spawnBtn, healthBtn);
    bar.append(titleWrap, actions);
    return bar;
  }

  private buildHealthStrip(): HTMLElement {
    const strip = document.createElement('section');
    strip.className = 'worker-sup-health-strip';
    strip.setAttribute('aria-label', 'Worker Watchdog Health');

    const h = this.health;
    const statusPill = document.createElement('span');
    const isHealthy = !h || h.stalled === 0;
    statusPill.className = `worker-sup-pill ${isHealthy ? 'is-completed' : 'is-stalled'}`;
    statusPill.textContent = isHealthy
      ? 'Watchdog Healthy'
      : `Watchdog Alert: ${h.stalled} Stalled`;

    const metrics = document.createElement('div');
    metrics.className = 'worker-sup-metrics';

    const items: Array<[string, number]> = [
      ['Total', h?.total ?? this.workers.length],
      ['Running', h?.running ?? 0],
      ['Stalled', h?.stalled ?? 0],
      ['Idle', h?.idle ?? 0],
      ['Completed', h?.completed ?? 0],
      ['Failed', h?.failed ?? 0],
      ['Killed', h?.killed ?? 0],
    ];

    for (const [label, count] of items) {
      const chip = document.createElement('span');
      chip.className = 'worker-sup-metric-chip';
      chip.textContent = `${label}: ${count}`;
      metrics.append(chip);
    }

    strip.append(statusPill, metrics);
    return strip;
  }

  private buildHandoffBanner(hint: WorkerFocusHint): HTMLElement {
    const banner = document.createElement('section');
    banner.className = 'worker-sup-handoff-banner';
    banner.setAttribute('role', 'status');
    banner.setAttribute('data-worker-handoff-banner', hint.nodeId ?? hint.tool ?? 'dag');

    const textWrap = document.createElement('div');
    textWrap.className = 'worker-sup-handoff-text';
    const title = document.createElement('strong');
    const nodeDesc = hint.nodeLabel || hint.nodeId || 'DAG Node';
    title.textContent = `Orchestrator Context: ${nodeDesc}`;
    const sub = document.createElement('span');
    sub.className = 'worker-sup-muted';
    const parts: string[] = [];
    if (hint.dagName) parts.push(`DAG ${hint.dagName}`);
    if (hint.tool) parts.push(`tool ${hint.tool}`);
    if (hint.slurmJobId) parts.push(`Slurm Job ${hint.slurmJobId}`);
    const matched = matchWorkerForDagHint(this.workers, hint);
    parts.push(matched ? `Focused worker ${matched.name}` : 'No matching active worker yet');
    sub.textContent = parts.join(' | ');
    textWrap.append(title, sub);

    const actions = document.createElement('div');
    actions.className = 'worker-sup-actions';

    if (!matched) {
      const spawnForNodeBtn = document.createElement('button');
      spawnForNodeBtn.type = 'button';
      spawnForNodeBtn.className = 'agent-ws-btn agent-ws-btn-primary';
      spawnForNodeBtn.setAttribute('data-worker-handoff-spawn', '');
      spawnForNodeBtn.setAttribute(
        'data-tooltip',
        `Open Spawn Worker form pre-filled for ${nodeDesc}`,
      );
      spawnForNodeBtn.textContent = 'Spawn Worker for Node';
      spawnForNodeBtn.addEventListener('click', () => {
        this.spawnDialogOpen = true;
        this.render();
      });
      actions.append(spawnForNodeBtn);
    }

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'agent-ws-btn';
    dismissBtn.setAttribute('data-worker-handoff-dismiss', '');
    dismissBtn.setAttribute('data-tooltip', 'Dismiss DAG node handoff banner');
    dismissBtn.textContent = 'Dismiss';
    dismissBtn.addEventListener('click', () => {
      this.focusHint = null;
      this.render();
    });
    actions.append(dismissBtn);

    banner.append(textWrap, actions);
    return banner;
  }

  private buildSpawnDialog(): HTMLElement {
    const card = document.createElement('section');
    card.className = 'worker-sup-spawn-dialog';
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', 'Spawn Worker Dialog');
    card.setAttribute('data-worker-spawn-dialog', '');

    const title = document.createElement('h4');
    title.className = 'worker-sup-subhead';
    title.textContent = 'Spawn Isolated Worker Slot';

    const form = document.createElement('form');
    form.className = 'worker-sup-spawn-form';
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void this.spawnWorker({ ...this.formState });
    });

    const grid = document.createElement('div');
    grid.className = 'worker-sup-form-grid';

    // Name
    const nameField = createLabeledInput('Worker Name', 'worker-spawn-name', {
      value: this.formState.name,
      placeholder: 'e.g. voigt-fitter-01',
      required: true,
      onInput: (val) => {
        this.formState.name = val;
      },
    });

    // Role
    const roleField = createLabeledInput('Role', 'worker-spawn-role', {
      value: this.formState.role,
      placeholder: 'e.g. spectrum_analyst',
      required: true,
      onInput: (val) => {
        this.formState.role = val;
      },
    });

    // Kind
    const kindWrap = document.createElement('label');
    kindWrap.className = 'worker-sup-field';
    const kindLabel = document.createElement('span');
    kindLabel.textContent = 'Worker Kind';
    const kindSelect = document.createElement('select');
    kindSelect.id = 'worker-spawn-kind';
    kindSelect.className = 'worker-sup-input';
    kindSelect.setAttribute('data-worker-spawn-kind', '');
    (['python_science', 'slurm_job', 'cli_agent'] as WorkerKind[]).forEach((k) => {
      const opt = document.createElement('option');
      opt.value = k;
      opt.textContent = WORKER_KIND_LABELS[k];
      opt.selected = this.formState.kind === k;
      kindSelect.append(opt);
    });
    kindSelect.addEventListener('change', () => {
      const prevKind = this.formState.kind;
      const nextKind = kindSelect.value as WorkerKind;
      this.formState.kind = nextKind;
      const currentLauncher = this.formState.launcher.trim();
      const isDefaultLauncher =
        !currentLauncher ||
        currentLauncher === DEFAULT_LAUNCHER_BY_KIND[prevKind] ||
        (Object.values(DEFAULT_LAUNCHER_BY_KIND) as string[]).includes(currentLauncher);
      if (isDefaultLauncher) {
        this.formState.launcher = DEFAULT_LAUNCHER_BY_KIND[nextKind];
      }
      this.render();
    });
    kindWrap.append(kindLabel, kindSelect);

    // Launcher / Module / Script
    const launcherField = createLabeledInput(
      'Allowlisted Launcher / Module / Script',
      'worker-spawn-launcher',
      {
        value: this.formState.launcher,
        placeholder: WORKER_LAUNCHER_PLACEHOLDERS[this.formState.kind],
        disabled: this.formState.startIdle,
        onInput: (val) => {
          this.formState.launcher = val;
        },
      },
    );

    // Workdir (optional confined path)
    const workdirField = createLabeledInput(
      'Confined Workdir (optional)',
      'worker-spawn-workdir',
      {
        value: this.formState.workdir,
        placeholder: 'Leave blank for isolated slot directory',
        onInput: (val) => {
          this.formState.workdir = val;
        },
      },
    );

    // Argv tokens
    const argsField = createLabeledInput(
      'Arguments (argv tokens, space-separated)',
      'worker-spawn-args',
      {
        value: this.formState.argsText,
        placeholder: 'e.g. --version',
        disabled: this.formState.startIdle,
        onInput: (val) => {
          this.formState.argsText = val;
        },
      },
    );

    grid.append(nameField, roleField, kindWrap, launcherField, workdirField, argsField);

    const footer = document.createElement('div');
    footer.className = 'worker-sup-spawn-footer';

    const idleWrap = document.createElement('label');
    idleWrap.className = 'worker-sup-checkbox';
    const idleCb = document.createElement('input');
    idleCb.type = 'checkbox';
    idleCb.checked = this.formState.startIdle;
    idleCb.setAttribute('data-worker-spawn-idle', '');
    idleCb.addEventListener('change', () => {
      this.formState.startIdle = idleCb.checked;
      this.render();
    });
    const idleTxt = document.createElement('span');
    idleTxt.textContent = 'Allocate as idle slot (do not launch subprocess yet)';
    idleWrap.append(idleCb, idleTxt);

    const btnRow = document.createElement('div');
    btnRow.className = 'worker-sup-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'agent-ws-btn';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => {
      this.spawnDialogOpen = false;
      this.render();
    });

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'agent-ws-btn agent-ws-btn-primary';
    submitBtn.disabled = this.spawning;
    submitBtn.setAttribute('data-worker-spawn-submit', '');
    submitBtn.textContent = this.spawning ? 'Spawning...' : 'Launch Worker';

    btnRow.append(cancelBtn, submitBtn);
    footer.append(idleWrap, btnRow);
    form.append(grid, footer);
    card.append(title, form);
    return card;
  }

  private buildRosterColumn(): HTMLElement {
    const col = document.createElement('section');
    col.className = 'worker-sup-roster';
    col.setAttribute('aria-label', 'Worker Roster');

    const head = document.createElement('div');
    head.className = 'worker-sup-col-head';
    const label = document.createElement('span');
    label.textContent = `Active & Recent Workers (${this.workers.length})`;
    head.append(label);
    col.append(head);

    if (this.workers.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'worker-sup-empty';
      empty.textContent =
        'No workers registered yet. Select Spawn Worker to launch an isolated Python, Slurm, or CLI agent slot.';
      col.append(empty);
      return col;
    }

    const list = document.createElement('div');
    list.className = 'worker-sup-card-list';

    for (const worker of this.workers) {
      const card = document.createElement('article');
      const isSelected = worker.id === this.selectedWorkerId;
      card.className = `worker-sup-card${isSelected ? ' is-selected' : ''} is-${worker.status}`;
      card.setAttribute('data-worker-card', worker.id);

      const selectWorker = () => {
        this.selectedWorkerId = worker.id;
        this.selectedDetail = worker;
        this.render();
      };
      card.addEventListener('click', (ev) => {
        if (ev.target instanceof HTMLElement && ev.target.closest('button')) {
          return;
        }
        selectWorker();
      });

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'worker-sup-card-select';
      selectBtn.setAttribute('data-worker-select', worker.id);
      selectBtn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      selectBtn.setAttribute(
        'aria-label',
        `Select worker ${worker.name}, status ${WORKER_STATUS_LABELS[worker.status]}, role ${worker.role}`,
      );
      selectBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        selectWorker();
      });

      const topRow = document.createElement('div');
      topRow.className = 'worker-sup-card-top';

      const nameEl = document.createElement('strong');
      nameEl.className = 'worker-sup-card-name';
      nameEl.textContent = worker.name;

      const pill = document.createElement('span');
      pill.className = `worker-sup-pill is-${worker.status}`;
      pill.textContent = WORKER_STATUS_LABELS[worker.status];

      topRow.append(nameEl, pill);

      const metaRow = document.createElement('div');
      metaRow.className = 'worker-sup-card-meta';

      const kindTag = document.createElement('span');
      kindTag.className = 'worker-sup-kind-tag';
      kindTag.textContent = WORKER_KIND_LABELS[worker.kind];

      const roleTag = document.createElement('span');
      roleTag.className = 'worker-sup-role-tag';
      roleTag.textContent = worker.role;

      const hbTag = document.createElement('span');
      hbTag.className = 'worker-sup-hb-tag';
      hbTag.setAttribute('data-tooltip', `Last heartbeat timestamp: ${worker.heartbeat_ms}`);
      hbTag.textContent = `Heartbeat ${formatHeartbeatAge(worker.heartbeat_age_ms)}`;

      metaRow.append(kindTag, roleTag, hbTag);

      const cmdLine = document.createElement('div');
      cmdLine.className = 'worker-sup-card-cmd';
      cmdLine.textContent = worker.command_preview;

      selectBtn.append(topRow, metaRow, cmdLine);
      card.append(selectBtn);

      const cardActions = document.createElement('div');
      cardActions.className = 'worker-sup-card-actions';

      const attachBtn = document.createElement('button');
      attachBtn.type = 'button';
      attachBtn.className = 'agent-ws-btn worker-sup-attach-btn';
      attachBtn.setAttribute('data-worker-attach-terminal', worker.id);
      attachBtn.setAttribute(
        'data-tooltip',
        `Attach Terminal in ${worker.name} confined workdir (${worker.workdir})`,
      );
      attachBtn.textContent = 'Attach Terminal';
      attachBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.selectedWorkerId = worker.id;
        this.selectedDetail = worker;
        this.onAttachTerminal?.(worker);
      });
      cardActions.append(attachBtn);

      if (canKillWorker(worker.status)) {
        const killBtn = document.createElement('button');
        killBtn.type = 'button';
        killBtn.className = 'agent-ws-btn worker-sup-kill-btn';
        killBtn.setAttribute('data-worker-kill', worker.id);
        killBtn.setAttribute(
          'data-tooltip',
          `Terminate worker ${worker.name} and clean up its process group`,
        );
        killBtn.disabled = this.killingIds.has(worker.id);
        killBtn.textContent = this.killingIds.has(worker.id) ? 'Killing...' : 'Kill Worker';
        killBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void this.killWorker(worker.id);
        });
        cardActions.append(killBtn);
      }

      card.append(cardActions);

      list.append(card);
    }

    col.append(list);
    return col;
  }

  private buildInspectorHeaderActions(w: WorkerRecord): HTMLElement {
    const rightBox = document.createElement('div');
    rightBox.className = 'worker-sup-actions';
    rightBox.setAttribute('data-worker-detail-actions', w.id);
    const statusPill = document.createElement('span');
    statusPill.className = `worker-sup-pill is-${w.status}`;
    statusPill.setAttribute('data-worker-detail-status', w.id);
    statusPill.textContent = WORKER_STATUS_LABELS[w.status];
    rightBox.append(statusPill);

    const detailAttachBtn = document.createElement('button');
    detailAttachBtn.type = 'button';
    detailAttachBtn.className = 'agent-ws-btn worker-sup-attach-btn';
    detailAttachBtn.setAttribute('data-worker-detail-attach-terminal', w.id);
    detailAttachBtn.setAttribute(
      'data-tooltip',
      `Open or focus a terminal session in ${w.workdir}`,
    );
    detailAttachBtn.textContent = 'Attach Terminal';
    detailAttachBtn.addEventListener('click', () => {
      this.onAttachTerminal?.(w);
    });
    rightBox.append(detailAttachBtn);

    if (canKillWorker(w.status)) {
      const killBtn = document.createElement('button');
      killBtn.type = 'button';
      killBtn.className = 'agent-ws-btn worker-sup-kill-btn';
      killBtn.setAttribute('data-worker-detail-kill', w.id);
      killBtn.setAttribute('data-tooltip', 'Terminate this worker process group');
      killBtn.disabled = this.killingIds.has(w.id);
      killBtn.textContent = this.killingIds.has(w.id) ? 'Killing...' : 'Kill / Cancel';
      killBtn.addEventListener('click', () => {
        void this.killWorker(w.id);
      });
      rightBox.append(killBtn);
    }

    return rightBox;
  }

  private populateMessageFeed(feed: HTMLElement, messages: readonly WorkerMessage[]): void {
    feed.innerHTML = '';
    if (messages.length === 0) {
      const emptyMsg = document.createElement('div');
      emptyMsg.className = 'worker-sup-muted';
      emptyMsg.textContent = 'No messages exchanged with this worker yet.';
      feed.append(emptyMsg);
      return;
    }
    for (const m of messages) {
      const item = document.createElement('div');
      item.className = 'worker-sup-message-item';
      const mHead = document.createElement('div');
      mHead.className = 'worker-sup-message-head';
      const fromEl = document.createElement('strong');
      fromEl.textContent = m.sender;
      const deliveryEl = document.createElement('span');
      deliveryEl.className = 'worker-sup-muted';
      deliveryEl.textContent = m.delivered ? 'Delivered' : 'Buffered';
      mHead.append(fromEl, deliveryEl);

      const mBody = document.createElement('div');
      mBody.className = 'worker-sup-message-body';
      mBody.textContent = m.body;
      item.append(mHead, mBody);
      feed.append(item);
    }
  }

  private buildArtifactsSection(w: WorkerRecord): HTMLElement | null {
    if (w.artifacts.length === 0) {
      return null;
    }
    const artSection = document.createElement('div');
    artSection.className = 'worker-sup-section';
    artSection.setAttribute('data-worker-artifacts-section', w.id);
    const artTitle = document.createElement('h5');
    artTitle.className = 'worker-sup-section-title';
    artTitle.textContent = `Workdir Artifacts (${w.artifacts.length})`;
    const artList = document.createElement('ul');
    artList.className = 'worker-sup-artifact-list';
    for (const a of w.artifacts) {
      const li = document.createElement('li');
      li.textContent = `${a.name} (${a.size_bytes} B)`;
      artList.append(li);
    }
    artSection.append(artTitle, artList);
    return artSection;
  }

  private buildInspectorColumn(): HTMLElement {
    const col = document.createElement('section');
    col.className = 'worker-sup-inspector';
    col.setAttribute('aria-label', 'Selected Worker Inspector');

    const w = this.selectedDetail;
    col.setAttribute('data-worker-inspector-id', w?.id ?? '');
    if (!w) {
      const empty = document.createElement('div');
      empty.className = 'worker-sup-empty';
      empty.textContent = 'Select a worker from the roster to inspect live logs, artifacts, and inter-agent messages.';
      col.append(empty);
      return col;
    }

    // Detail Header
    const header = document.createElement('div');
    header.className = 'worker-sup-detail-header';

    const info = document.createElement('div');
    const h4 = document.createElement('h4');
    h4.className = 'worker-sup-subhead';
    h4.textContent = `${w.name} (${w.id})`;

    const meta = document.createElement('div');
    meta.className = 'worker-sup-muted';
    const pidLabel = w.pid != null ? `PID ${w.pid}` : 'No active PID';
    meta.textContent = `${WORKER_KIND_LABELS[w.kind]} | Role: ${w.role} | ${pidLabel} | Workdir: ${w.workdir}`;
    info.append(h4, meta);

    header.append(info, this.buildInspectorHeaderActions(w));
    col.append(header);

    if (w.error) {
      const errBox = document.createElement('div');
      errBox.className = 'worker-sup-alert';
      errBox.setAttribute('data-worker-detail-error', w.id);
      errBox.textContent = w.error;
      col.append(errBox);
    }

    // Live Stdout Log Tail Viewer
    const logSection = document.createElement('div');
    logSection.className = 'worker-sup-section';
    const logTitle = document.createElement('h5');
    logTitle.className = 'worker-sup-section-title';
    logTitle.setAttribute('data-worker-log-title', w.id);
    logTitle.textContent = `Live Log Tail (${w.stdout_tail.length} lines)`;
    const logPre = document.createElement('pre');
    logPre.className = 'worker-sup-log-tail';
    logPre.setAttribute('data-worker-log-tail', '');
    logPre.textContent =
      w.stdout_tail.length > 0
        ? w.stdout_tail.join('\n')
        : 'No stdout or stderr lines recorded yet.';
    logSection.append(logTitle, logPre);
    col.append(logSection);

    // Inter-Agent Message Feed + Composer
    const msgSection = document.createElement('div');
    msgSection.className = 'worker-sup-section';
    const msgTitle = document.createElement('h5');
    msgTitle.className = 'worker-sup-section-title';
    msgTitle.setAttribute('data-worker-message-title', w.id);
    msgTitle.textContent = `Inter-Agent Message Feed (${w.messages.length})`;
    msgSection.append(msgTitle);

    const feed = document.createElement('div');
    feed.className = 'worker-sup-message-feed';
    feed.setAttribute('data-worker-message-feed', '');
    this.populateMessageFeed(feed, w.messages);
    msgSection.append(feed);

    if (canMessageWorker(w.status)) {
      const composer = document.createElement('form');
      composer.className = 'worker-sup-msg-composer';
      composer.setAttribute('data-worker-message-form', '');
      composer.addEventListener('submit', (ev) => {
        ev.preventDefault();
        void this.sendMessage(w.id, this.messageSender, this.messageBody);
      });

      const senderInput = document.createElement('input');
      senderInput.type = 'text';
      senderInput.className = 'worker-sup-input worker-sup-sender-input';
      senderInput.value = this.messageSender;
      senderInput.placeholder = 'Sender';
      senderInput.setAttribute('aria-label', 'Message Sender');
      senderInput.addEventListener('input', () => {
        this.messageSender = senderInput.value;
      });

      const bodyInput = document.createElement('input');
      bodyInput.type = 'text';
      bodyInput.className = 'worker-sup-input worker-sup-body-input';
      bodyInput.value = this.messageBody;
      bodyInput.placeholder = 'Send directive or JSON handoff to worker stdin...';
      bodyInput.setAttribute('aria-label', 'Message Body');
      bodyInput.setAttribute('data-worker-message-input', '');
      bodyInput.addEventListener('input', () => {
        this.messageBody = bodyInput.value;
      });

      const sendBtn = document.createElement('button');
      sendBtn.type = 'submit';
      sendBtn.className = 'agent-ws-btn agent-ws-btn-primary';
      sendBtn.disabled = this.sendingMessage;
      sendBtn.setAttribute('data-worker-message-send', '');
      sendBtn.textContent = this.sendingMessage ? 'Sending...' : 'Send';

      composer.append(senderInput, bodyInput, sendBtn);
      msgSection.append(composer);
    }

    col.append(msgSection);

    // Artifacts
    const artSection = this.buildArtifactsSection(w);
    if (artSection) {
      col.append(artSection);
    }

    return col;
  }
}

function createLabeledInput(
  labelText: string,
  id: string,
  opts: {
    value: string;
    placeholder: string;
    required?: boolean;
    disabled?: boolean;
    onInput: (val: string) => void;
  },
): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'worker-sup-field';
  const span = document.createElement('span');
  span.textContent = labelText;

  const input = document.createElement('input');
  input.type = 'text';
  input.id = id;
  input.className = 'worker-sup-input';
  input.value = opts.value;
  input.placeholder = opts.placeholder;
  if (opts.required) {
    input.required = true;
  }
  if (opts.disabled) {
    input.disabled = true;
  }
  input.addEventListener('input', () => {
    opts.onInput(input.value);
  });

  wrap.append(span, input);
  return wrap;
}

async function readErrorText(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    if (data && typeof data.error === 'string' && data.error.trim()) {
      return data.error;
    }
  } catch {
    // Fallback to statusText
  }
  return res.statusText || 'Unknown error';
}
