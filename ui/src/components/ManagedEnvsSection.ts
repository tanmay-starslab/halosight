import { escapeHtml } from '../utils/mathFormat';
import { redactInstallLogLine, sanitizeInstallError } from '../lib/backendInstall';
import {
  cancelEnvOp,
  clearEnvCache,
  envsUvAvailable,
  fetchEnvs,
  envFailure,
  followEnvOp,
  formatBytes,
  primaryEnvAction,
  startEnvAction,
  type EnvGroup,
  type EnvOpProgress,
  type EnvsStatus,
} from '../lib/managedEnvs';

const LOG_LINES = 200;

const STATE_LABEL: Record<EnvGroup['state'], string> = {
  absent: 'Not installed',
  installing: 'Installing',
  ready: 'Ready',
  'update-available': 'Update available',
  broken: 'Broken',
};

const ACTION_LABEL = { install: 'Install', update: 'Update', repair: 'Repair' } as const;

interface RunState {
  opId: string;
  progress: EnvOpProgress;
  log: string[];
  cancelling: boolean;
}

/**
 * "Managed Environments" card in Settings, Scientific Backends: one row per bundled environment
 * group with one-button install, update, repair and remove, live phase progress, cancel and log.
 */
export class ManagedEnvsSection {
  private status: EnvsStatus | null = null;
  private loadError: string | null = null;
  private readonly runs = new Map<string, RunState>();
  private readonly lastLog = new Map<string, { error: string; log: string[] }>();
  private confirmRemove: string | null = null;
  private confirmTimer: ReturnType<typeof setTimeout> | null = null;
  private loading: Promise<void> | null = null;
  private refreshAbort: AbortController | null = null;
  private readonly followAborts = new Map<string, AbortController>();
  private readonly pendingActions = new Set<string>();
  private clearingCache = false;
  private destroyed = false;
  private readonly onClickBound: (ev: Event) => void;
  private readonly onKeyDownBound: (ev: KeyboardEvent) => void;

  constructor(
    private readonly host: HTMLElement,
    private readonly notify?: (title: string, detail?: string) => void,
  ) {
    this.onClickBound = (ev: Event) => {
      if (this.destroyed) return;
      const target = ev.target as { closest?: (sel: string) => Element | null } | null;
      const rawBtn = target && typeof target.closest === 'function' ? target.closest('[data-env-action]') : null;
      const btn = rawBtn as HTMLButtonElement | null;
      if (!btn || btn.disabled) return;
      const group = btn.dataset?.envGroup ?? '';
      const action = btn.dataset?.envAction ?? '';
      void this.onAction(group, action);
    };
    this.onKeyDownBound = (ev: KeyboardEvent) => {
      if (this.destroyed || ev.key !== 'Escape' || ev.defaultPrevented || !this.confirmRemove) return;
      ev.preventDefault();
      ev.stopPropagation();
      const prevGroup = this.confirmRemove;
      this.clearConfirmRemove();
      this.render();
      const row = this.findRowEl(prevGroup);
      row?.querySelector<HTMLButtonElement>('[data-env-action="remove"]')?.focus();
    };
    host.addEventListener('click', this.onClickBound);
    host.addEventListener('keydown', this.onKeyDownBound);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.host.removeEventListener('click', this.onClickBound);
    this.host.removeEventListener('keydown', this.onKeyDownBound);
    this.clearConfirmRemove();
    this.refreshAbort?.abort();
    this.refreshAbort = null;
    for (const ctrl of this.followAborts.values()) {
      ctrl.abort();
    }
    this.followAborts.clear();
    this.pendingActions.clear();
    this.clearingCache = false;
    this.runs.clear();
  }

  private clearConfirmRemove(): void {
    this.confirmRemove = null;
    if (this.confirmTimer !== null) {
      clearTimeout(this.confirmTimer);
      this.confirmTimer = null;
    }
  }

  private safeError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    return sanitizeInstallError(raw) || 'Request failed';
  }

  private findRowEl(group: string): HTMLElement | null {
    const rows = this.host.querySelectorAll<HTMLElement>('[data-env-row]');
    for (const row of rows) {
      if (row.dataset.envRow === group) return row;
    }
    return null;
  }

  refresh(force = false): Promise<void> {
    if (this.destroyed) return Promise.resolve();
    if (force) {
      this.refreshAbort?.abort();
      this.refreshAbort = null;
      this.loading = null;
    }
    this.loading ??= (async () => {
      const ctrl = new AbortController();
      this.refreshAbort = ctrl;
      try {
        const nextStatus = await fetchEnvs(true, { signal: ctrl.signal, refresh: force });
        if (this.destroyed || ctrl.signal.aborted) return;
        this.status = nextStatus;
        this.loadError = null;
        for (const g of nextStatus.groups) {
          if (g.op && !this.runs.has(g.id)) void this.follow(g.id, g.op.id);
        }
      } catch (err) {
        if (this.destroyed || ctrl.signal.aborted) return;
        this.loadError = this.safeError(err);
      } finally {
        if (this.refreshAbort === ctrl) {
          this.refreshAbort = null;
          this.loading = null;
        }
        if (!this.destroyed && !ctrl.signal.aborted) this.render();
      }
    })();
    return this.loading;
  }

  private async onAction(group: string, action: string): Promise<void> {
    if (this.destroyed) return;
    if (action === 'cancel') {
      const run = this.runs.get(group);
      if (!run || run.cancelling) return;
      run.cancelling = true;
      this.render();
      const err = await cancelEnvOp(run.opId).catch((e: unknown) => this.safeError(e));
      if (this.destroyed) return;
      if (err) {
        const cleanErr = sanitizeInstallError(err) || 'Cancel failed';
        if (this.runs.get(group) === run) {
          run.cancelling = false;
          this.render();
        }
        this.notify?.('Cancel failed', cleanErr);
      }
      return;
    }
    if (action === 'clear-cache') {
      if (this.clearingCache || this.runs.size > 0 || this.pendingActions.size > 0 || this.loading !== null) return;
      this.clearConfirmRemove();
      this.clearingCache = true;
      this.render();
      try {
        const err = await clearEnvCache().catch((e: unknown) => this.safeError(e));
        if (this.destroyed) return;
        const cleanErr = err ? sanitizeInstallError(err) || 'Clear failed' : undefined;
        this.notify?.(cleanErr ? 'Could not clear the download cache' : 'Download cache cleared', cleanErr);
      } finally {
        this.clearingCache = false;
      }
      if (!this.destroyed) await this.refresh(true);
      return;
    }
    if (action === 'remove' && this.confirmRemove !== group) {
      if (!group) return;
      this.clearConfirmRemove();
      this.confirmRemove = group;
      this.confirmTimer = setTimeout(() => {
        this.confirmTimer = null;
        if (this.destroyed) return;
        this.confirmRemove = null;
        this.render();
      }, 4000);
      this.render();
      return;
    }
    this.clearConfirmRemove();
    if (!group || (action !== 'install' && action !== 'update' && action !== 'repair' && action !== 'remove')) return;
    if (this.pendingActions.has(group) || this.runs.has(group)) return;
    this.pendingActions.add(group);
    this.lastLog.delete(group);
    this.render();
    let res: { opId?: string; freedBytes?: number; error?: string };
    try {
      res = await startEnvAction(group, action);
    } catch (err) {
      res = { error: this.safeError(err) };
    } finally {
      this.pendingActions.delete(group);
    }
    if (this.destroyed) return;
    if (res.error) {
      const cleanErr = sanitizeInstallError(res.error) || 'Action failed';
      this.lastLog.set(group, { error: cleanErr, log: [] });
      this.notify?.(`${ACTION_LABEL[action as keyof typeof ACTION_LABEL] ?? 'Remove'} failed: ${group}`, cleanErr);
      this.render();
      return;
    }
    if (action === 'remove') {
      this.notify?.(`Removed ${group}`, res.freedBytes ? `${formatBytes(res.freedBytes)} freed` : undefined);
      await this.refresh(true);
      return;
    }
    if (res.opId) {
      await this.follow(group, res.opId);
    } else {
      this.render();
    }
  }

  private async follow(group: string, opId: string): Promise<void> {
    if (this.destroyed) return;
    this.followAborts.get(group)?.abort();
    const ctrl = new AbortController();
    this.followAborts.set(group, ctrl);
    const run: RunState = { opId, progress: { phase: null, step: 0, of: 0, line: null }, log: [], cancelling: false };
    this.runs.set(group, run);
    this.render();
    let lastPhase: string | null = null;
    const result = await followEnvOp(
      opId,
      (p) => {
        if (this.destroyed || ctrl.signal.aborted) return;
        run.progress = p;
        if (p.line && run.log[run.log.length - 1] !== p.line) {
          run.log.push(p.line);
          if (run.log.length > LOG_LINES) run.log.shift();
        }
        if (p.phase !== lastPhase) {
          lastPhase = p.phase;
          this.render();
        } else {
          this.patchProgress(group, run);
        }
      },
      { signal: ctrl.signal },
    ).catch((err: unknown) => ({ ok: false, cancelled: false, error: this.safeError(err) }));
    if (this.followAborts.get(group) === ctrl) {
      this.followAborts.delete(group);
    }
    if (this.runs.get(group) === run) {
      this.runs.delete(group);
    }
    if (this.destroyed || ctrl.signal.aborted) return;
    if (result.ok) {
      this.notify?.(`Environment ${group} ready`);
    } else if (result.cancelled) {
      this.notify?.(`Cancelled ${group}`, 'The previous environment, if any, is unchanged.');
    } else {
      const cleanErr = sanitizeInstallError(result.error ?? '') || 'Failed';
      this.lastLog.set(group, { error: cleanErr, log: run.log });
      this.notify?.(`Install failed: ${group}`, cleanErr);
    }
    await this.refresh(true);
  }

  private progressPercent(run: RunState): number {
    const { step, of } = run.progress;
    if (!Number.isFinite(of) || of <= 0 || !Number.isFinite(step)) return 0;
    return Math.max(0, Math.min(100, Math.round(((step - 1) / of) * 100)));
  }

  private progressText(run: RunState): string {
    const { phase, step, of, line } = run.progress;
    if (run.cancelling) return 'Cancelling';
    const safePhase = phase ? redactInstallLogLine(phase) : '';
    const safeLine = line ? redactInstallLogLine(line) : '';
    const head = safePhase ? `Step ${step} of ${of}, ${safePhase}` : 'Starting';
    return safeLine ? `${head}: ${safeLine}` : head;
  }

  private patchProgress(group: string, run: RunState): void {
    const row = this.findRowEl(group);
    const text = row?.querySelector<HTMLElement>('[data-env-progress-text]');
    if (text) text.textContent = this.progressText(run);
    const pct = this.progressPercent(run);
    const bar = row?.querySelector<HTMLElement>('[data-env-progress-bar]');
    if (bar) bar.setAttribute('aria-valuenow', String(pct));
    const fill = row?.querySelector<HTMLElement>('[data-env-progress-fill]');
    if (fill) fill.style.width = `${pct}%`;
    const pre = row?.querySelector<HTMLElement>('[data-env-log]');
    if (pre) pre.textContent = run.log.join('\n');
  }

  private renderRow(g: EnvGroup, uvMissing: boolean): string {
    const run = this.runs.get(g.id);
    const state = run ? 'installing' : g.state;
    const badge = state === 'ready' ? 'is-native' : state === 'absent' ? 'is-preview' : 'is-warn';
    const id = escapeHtml(g.id);
    const primary = run ? null : primaryEnvAction(g);
    const pending = this.pendingActions.has(g.id);
    const busy = Boolean(run) || pending || this.clearingCache || this.loading !== null;
    const buttons: string[] = [];
    if (primary) {
      const tip =
        primary === 'update'
          ? 'Build the environment from this release’s lock; the current one stays until it passes its self-test'
          : primary === 'repair'
            ? 'Rebuild the environment from the bundled lock'
            : `Install ${g.locked_packages} pinned packages with uv into an isolated environment. Its toolkits run in it once installed`;
      buttons.push(
        `<button type="button" class="mini-pill-btn settings-env-btn" data-env-action="${primary}" data-env-group="${id}" aria-label="${ACTION_LABEL[primary]} ${id}" data-tooltip="${escapeHtml(uvMissing ? 'uv was not found on the server' : tip)}" ${uvMissing || busy ? 'disabled' : ''}>${ACTION_LABEL[primary]}</button>`,
      );
    }
    if (run) {
      buttons.push(
        `<button type="button" class="mini-pill-btn settings-env-btn" data-env-action="cancel" data-env-group="${id}" aria-label="Cancel ${id}" data-tooltip="Stop and delete the partial build; the current environment is untouched" ${run.cancelling ? 'disabled' : ''}>Cancel</button>`,
      );
    } else if (g.state !== 'absent') {
      const confirming = this.confirmRemove === g.id;
      buttons.push(
        `<button type="button" class="mini-pill-btn settings-env-btn${confirming ? ' is-danger' : ''}" data-env-action="remove" data-env-group="${id}" aria-label="${confirming ? `Confirm remove ${id}` : `Remove ${id}`}" data-tooltip="Delete this environment from disk" ${busy ? 'disabled' : ''}>${confirming ? 'Confirm' : 'Remove'}</button>`,
      );
    }
    const sizes =
      g.size_bytes != null
        ? `${formatBytes(g.size_bytes)} on disk`
        : `up to ${formatBytes(g.download_estimate_bytes)} download`;
    const pct = run ? this.progressPercent(run) : 0;
    const progress = run
      ? `<div class="settings-env-progress" role="status" aria-live="polite">
           <div class="settings-env-bar" data-env-progress-bar role="progressbar" aria-label="Installing ${id}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span data-env-progress-fill style="width:${pct}%"></span></div>
           <div class="settings-backend-progress mono" data-env-progress-text>${escapeHtml(this.progressText(run))}</div>
         </div>`
      : '';
    const failed = !run ? envFailure(g, this.lastLog.get(g.id)) : undefined;
    const errorLine = failed ? `<div class="settings-env-error" role="alert">${escapeHtml(failed.error)}</div>` : '';
    const log = run?.log ?? failed?.log ?? [];
    const pkgs = (Array.isArray(g.packages) ? g.packages : []).filter((p) => p && typeof p.name === 'string');
    const pkgRows = pkgs
      .map(
        (p) =>
          `<li><span>${escapeHtml(p.name)}</span><span class="mono">${escapeHtml(p.installed_version ?? p.version ?? '')}${p.git ? ' (git)' : ''}</span></li>`,
      )
      .join('');
    const changeList = Array.isArray(g.changes) ? g.changes.filter((c) => c && typeof c.name === 'string') : [];
    const changes = changeList.length
      ? `<div class="settings-env-sub">Changes in this release</div><ul class="settings-env-pkgs">${changeList
          .map(
            (c) =>
              `<li><span>${escapeHtml(c.name)}</span><span class="mono">${escapeHtml(c.from ?? 'new')} → ${escapeHtml(c.to ?? 'removed')}</span></li>`,
          )
          .join('')}</ul>`
      : '';
    const selftestImports =
      g.selftest?.imports && typeof g.selftest.imports === 'object' && !Array.isArray(g.selftest.imports)
        ? g.selftest.imports
        : null;
    const selftest = selftestImports
      ? `<div class="settings-env-sub">Self-test, Python ${escapeHtml(g.selftest?.python ?? '')}</div><div class="settings-env-selftest mono">${Object.entries(
          selftestImports,
        )
          .map(([m, r]) => `${escapeHtml(m)} ${r === 'ok' ? 'ok' : escapeHtml(sanitizeInstallError(String(r)) || 'error')}`)
          .join('<br>')}</div>`
      : '';
    const logBlock = log.length
      ? `<div class="settings-env-sub">Log</div><pre class="settings-env-log mono" data-env-log>${escapeHtml(log.join('\n'))}</pre>`
      : '';
    return `
      <div class="settings-backend-item settings-env-item" role="listitem" data-env-row="${id}">
        <div class="settings-backend-main">
          <div class="settings-backend-head">
            <span class="settings-backend-name">${id}</span>
            <span class="settings-backend-badge ${badge}">${STATE_LABEL[state] ?? 'Broken'}</span>
          </div>
          <div class="settings-backend-meta">
            <span>${escapeHtml(g.description ?? '')}</span>
          </div>
        </div>
        <div class="settings-backend-actions">
          <span class="settings-env-size mono">${escapeHtml(sizes)}</span>
          ${buttons.join('')}
        </div>
        ${progress}
        ${errorLine}
        <details class="settings-env-details"${run || failed ? ' open' : ''}>
          <summary>${pkgs.length} packages, ${Number.isFinite(g.locked_packages) ? g.locked_packages : 0} locked</summary>
          <ul class="settings-env-pkgs">${pkgRows}</ul>
          ${changes}
          ${selftest}
          ${logBlock}
        </details>
      </div>`;
  }

  render(): void {
    if (this.destroyed) return;
    const s = this.status;
    if (!s) {
      if (this.loadError) {
        this.host.innerHTML = `<div class="settings-backends-empty">${escapeHtml(`Environments unavailable (${this.loadError})`)}</div>`;
      } else {
        this.host.innerHTML = `<div class="cgs-skeleton-stack" role="status" aria-busy="true" aria-label="Loading managed environments">
          <div class="cgs-skeleton-card">
            <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:42%"></div>
            <div class="cgs-skeleton-line" style="width:76%"></div>
          </div>
          <div class="cgs-skeleton-card">
            <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:36%"></div>
            <div class="cgs-skeleton-line" style="width:68%"></div>
          </div>
        </div>`;
      }
      return;
    }
    const uvMissing = !envsUvAvailable(s);
    const groups = Array.isArray(s.groups) ? s.groups : [];
    const ready = groups.filter((g) => g.state === 'ready' || g.state === 'update-available').length;
    const notes: string[] = [];
    if (!s.root) notes.push('No app data directory on the server. Set CGS_ENVS_DIR.');
    else if (uvMissing) notes.push('uv was not found on the server. Install uv or set CGS_UV.');
    if (this.loadError) notes.push(this.loadError);
    const foot = [
      s.free_bytes != null ? `${formatBytes(s.free_bytes)} free` : '',
      s.python_bytes ? `Python ${formatBytes(s.python_bytes)}` : '',
      s.cache_bytes ? `Download cache ${formatBytes(s.cache_bytes)}` : '',
    ].filter(Boolean);
    const cacheDisabled =
      this.runs.size > 0 || this.clearingCache || this.pendingActions.size > 0 || this.loading !== null;
    this.host.innerHTML = `
      <div class="settings-backends-env-head">
        <div class="settings-backends-env-title">
          <span class="settings-row-title">Managed Environments</span>
          <span class="settings-backends-env-pill" data-tooltip="${escapeHtml(s.root ? `Installed under ${s.root}${!s.uv && s.uv_bootstrap ? `. The first install fetches uv ${s.uv_bootstrap} (sha256-checked)` : ''}` : 'Not available')}">uv, Python ${escapeHtml(s.python ?? '')}</span>
        </div>
        <div class="settings-backends-summary-pill" role="status">${ready} of ${groups.length} installed</div>
      </div>
      ${notes.length ? `<div class="settings-backends-error" role="alert">${notes.map(escapeHtml).join('<br>')}</div>` : ''}
      <div class="settings-envs-list" role="list" aria-label="Managed toolkit environments">
        ${groups.map((g) => this.renderRow(g, uvMissing)).join('')}
      </div>
      <div class="settings-envs-foot">
        <span class="mono">${escapeHtml(foot.join(' / '))}</span>
        ${s.cache_bytes ? `<button type="button" class="mini-pill-btn" data-env-action="clear-cache" data-env-group="" data-tooltip="Delete downloaded packages; installed environments keep working" ${cacheDisabled ? 'disabled' : ''}>Clear cache</button>` : ''}
      </div>`;
  }
}
