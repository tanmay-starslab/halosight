import { escapeHtml } from '../utils/mathFormat';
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
  private destroyed = false;
  private readonly onClickBound: (ev: Event) => void;

  constructor(
    private readonly host: HTMLElement,
    private readonly notify?: (title: string, detail?: string) => void,
  ) {
    this.onClickBound = (ev: Event) => {
      if (this.destroyed) return;
      const btn = ev.target instanceof HTMLElement ? ev.target.closest<HTMLButtonElement>('[data-env-action]') : null;
      if (!btn || btn.disabled) return;
      const group = btn.dataset.envGroup ?? '';
      const action = btn.dataset.envAction ?? '';
      void this.onAction(group, action);
    };
    host.addEventListener('click', this.onClickBound);
  }

  destroy(): void {
    this.destroyed = true;
    this.host.removeEventListener('click', this.onClickBound);
    if (this.confirmTimer) {
      clearTimeout(this.confirmTimer);
      this.confirmTimer = null;
    }
    this.refreshAbort?.abort();
    this.refreshAbort = null;
    for (const ctrl of this.followAborts.values()) {
      ctrl.abort();
    }
    this.followAborts.clear();
    this.runs.clear();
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
        this.status = await fetchEnvs(true, { signal: ctrl.signal, refresh: force });
        if (this.destroyed || ctrl.signal.aborted) return;
        this.loadError = null;
        for (const g of this.status.groups) {
          if (g.op && !this.runs.has(g.id)) void this.follow(g.id, g.op.id);
        }
      } catch (err) {
        if (this.destroyed || ctrl.signal.aborted) return;
        this.loadError = err instanceof Error ? err.message : String(err);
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
    if (action === 'cancel') {
      const run = this.runs.get(group);
      if (!run) return;
      run.cancelling = true;
      this.render();
      const err = await cancelEnvOp(run.opId);
      if (err) this.notify?.('Cancel failed', err);
      return;
    }
    if (action === 'clear-cache') {
      const err = await clearEnvCache();
      this.notify?.(err ? 'Could not clear the download cache' : 'Download cache cleared', err ?? undefined);
      await this.refresh(true);
      return;
    }
    if (action === 'remove' && this.confirmRemove !== group) {
      this.confirmRemove = group;
      if (this.confirmTimer) clearTimeout(this.confirmTimer);
      this.confirmTimer = setTimeout(() => {
        this.confirmRemove = null;
        this.render();
      }, 4000);
      this.render();
      return;
    }
    this.confirmRemove = null;
    if (action !== 'install' && action !== 'update' && action !== 'repair' && action !== 'remove') return;
    this.lastLog.delete(group);
    const res = await startEnvAction(group, action);
    if (res.error) {
      this.lastLog.set(group, { error: res.error, log: [] });
      this.notify?.(`${ACTION_LABEL[action as keyof typeof ACTION_LABEL] ?? 'Remove'} failed: ${group}`, res.error);
      this.render();
      return;
    }
    if (action === 'remove') {
      this.notify?.(`Removed ${group}`, res.freedBytes ? `${formatBytes(res.freedBytes)} freed` : undefined);
      await this.refresh(true);
      return;
    }
    if (res.opId) await this.follow(group, res.opId);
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
    ).catch((err: unknown) => ({ ok: false, cancelled: false, error: err instanceof Error ? err.message : String(err) }));
    if (this.followAborts.get(group) === ctrl) {
      this.followAborts.delete(group);
    }
    this.runs.delete(group);
    if (this.destroyed || ctrl.signal.aborted) return;
    if (result.ok) {
      this.notify?.(`Environment ${group} ready`);
    } else if (result.cancelled) {
      this.notify?.(`Cancelled ${group}`, 'The previous environment, if any, is unchanged.');
    } else {
      this.lastLog.set(group, { error: result.error ?? 'Failed', log: run.log });
      this.notify?.(`Install failed: ${group}`, result.error ?? undefined);
    }
    await this.refresh(true);
  }

  private progressText(run: RunState): string {
    const { phase, step, of, line } = run.progress;
    if (run.cancelling) return 'Cancelling';
    const head = phase ? `Step ${step} of ${of}, ${phase}` : 'Starting';
    return line ? `${head}: ${line}` : head;
  }

  private patchProgress(group: string, run: RunState): void {
    const row = this.host.querySelector<HTMLElement>(`[data-env-row="${CSS.escape(group)}"]`);
    const text = row?.querySelector<HTMLElement>('[data-env-progress-text]');
    if (text) text.textContent = this.progressText(run);
    const pre = row?.querySelector<HTMLElement>('[data-env-log]');
    if (pre) pre.textContent = run.log.join('\n');
  }

  private renderRow(g: EnvGroup, uvMissing: boolean): string {
    const run = this.runs.get(g.id);
    const state = run ? 'installing' : g.state;
    const badge = state === 'ready' ? 'is-native' : state === 'absent' ? 'is-preview' : 'is-warn';
    const id = escapeHtml(g.id);
    const primary = run ? null : primaryEnvAction(g);
    const busy = Boolean(run) || this.loading !== null;
    const buttons: string[] = [];
    if (primary) {
      const tip =
        primary === 'update'
          ? 'Build the environment from this release’s lock; the current one stays until it passes its self-test'
          : primary === 'repair'
            ? 'Rebuild the environment from the bundled lock'
            : `Install ${g.locked_packages} pinned packages with uv into an isolated environment. Its toolkits run in it once installed`;
      buttons.push(
        `<button type="button" class="mini-pill-btn settings-env-btn" data-env-action="${primary}" data-env-group="${id}" data-tooltip="${escapeHtml(uvMissing ? 'uv was not found on the server' : tip)}" ${uvMissing || busy ? 'disabled' : ''}>${ACTION_LABEL[primary]}</button>`,
      );
    }
    if (run) {
      buttons.push(
        `<button type="button" class="mini-pill-btn settings-env-btn" data-env-action="cancel" data-env-group="${id}" data-tooltip="Stop and delete the partial build; the current environment is untouched" ${run.cancelling ? 'disabled' : ''}>Cancel</button>`,
      );
    } else if (g.state !== 'absent') {
      const confirming = this.confirmRemove === g.id;
      buttons.push(
        `<button type="button" class="mini-pill-btn settings-env-btn${confirming ? ' is-danger' : ''}" data-env-action="remove" data-env-group="${id}" data-tooltip="Delete this environment from disk" ${busy ? 'disabled' : ''}>${confirming ? 'Confirm' : 'Remove'}</button>`,
      );
    }
    const sizes =
      g.size_bytes != null
        ? `${formatBytes(g.size_bytes)} on disk`
        : `up to ${formatBytes(g.download_estimate_bytes)} download`;
    const progress = run
      ? `<div class="settings-env-progress" role="status" aria-live="polite">
           <div class="settings-env-bar" aria-hidden="true"><span style="width:${run.progress.of ? Math.round(((run.progress.step - 1) / run.progress.of) * 100) : 0}%"></span></div>
           <div class="settings-backend-progress mono" data-env-progress-text>${escapeHtml(this.progressText(run))}</div>
         </div>`
      : '';
    const failed = !run ? envFailure(g, this.lastLog.get(g.id)) : undefined;
    const errorLine = failed ? `<div class="settings-env-error" role="alert">${escapeHtml(failed.error)}</div>` : '';
    const log = run?.log ?? failed?.log ?? [];
    const pkgRows = g.packages
      .map(
        (p) =>
          `<li><span>${escapeHtml(p.name)}</span><span class="mono">${escapeHtml(p.installed_version ?? p.version ?? '')}${p.git ? ' (git)' : ''}</span></li>`,
      )
      .join('');
    const changes = g.changes.length
      ? `<div class="settings-env-sub">Changes in this release</div><ul class="settings-env-pkgs">${g.changes
          .map(
            (c) =>
              `<li><span>${escapeHtml(c.name)}</span><span class="mono">${escapeHtml(c.from ?? 'new')} → ${escapeHtml(c.to ?? 'removed')}</span></li>`,
          )
          .join('')}</ul>`
      : '';
    const selftest = g.selftest?.imports
      ? `<div class="settings-env-sub">Self-test, Python ${escapeHtml(g.selftest.python ?? '')}</div><div class="settings-env-selftest mono">${Object.entries(
          g.selftest.imports,
        )
          .map(([m, r]) => `${escapeHtml(m)} ${r === 'ok' ? 'ok' : escapeHtml(r)}`)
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
            <span class="settings-backend-badge ${badge}">${STATE_LABEL[state]}</span>
          </div>
          <div class="settings-backend-meta">
            <span>${escapeHtml(g.description)}</span>
          </div>
        </div>
        <div class="settings-backend-actions">
          <span class="settings-env-size mono">${escapeHtml(sizes)}</span>
          ${buttons.join('')}
        </div>
        ${progress}
        ${errorLine}
        <details class="settings-env-details"${run || failed ? ' open' : ''}>
          <summary>${g.packages.length} packages, ${g.locked_packages} locked</summary>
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
    const ready = s.groups.filter((g) => g.state === 'ready' || g.state === 'update-available').length;
    const notes: string[] = [];
    if (!s.root) notes.push('No app data directory on the server. Set CGS_ENVS_DIR.');
    else if (uvMissing) notes.push('uv was not found on the server. Install uv or set CGS_UV.');
    if (this.loadError) notes.push(this.loadError);
    const foot = [
      s.free_bytes != null ? `${formatBytes(s.free_bytes)} free` : '',
      s.python_bytes ? `Python ${formatBytes(s.python_bytes)}` : '',
      s.cache_bytes ? `Download cache ${formatBytes(s.cache_bytes)}` : '',
    ].filter(Boolean);
    this.host.innerHTML = `
      <div class="settings-backends-env-head">
        <div class="settings-backends-env-title">
          <span class="settings-row-title">Managed Environments</span>
          <span class="settings-backends-env-pill" data-tooltip="${escapeHtml(s.root ? `Installed under ${s.root}${!s.uv && s.uv_bootstrap ? `. The first install fetches uv ${s.uv_bootstrap} (sha256-checked)` : ''}` : 'Not available')}">uv, Python ${escapeHtml(s.python)}</span>
        </div>
        <div class="settings-backends-summary-pill" role="status">${ready} of ${s.groups.length} installed</div>
      </div>
      ${notes.length ? `<div class="settings-backends-error" role="alert">${notes.map(escapeHtml).join('<br>')}</div>` : ''}
      <div class="settings-envs-list" role="list" aria-label="Managed toolkit environments">
        ${s.groups.map((g) => this.renderRow(g, uvMissing)).join('')}
      </div>
      <div class="settings-envs-foot">
        <span class="mono">${escapeHtml(foot.join(' / '))}</span>
        ${s.cache_bytes ? `<button type="button" class="mini-pill-btn" data-env-action="clear-cache" data-env-group="" data-tooltip="Delete downloaded packages; installed environments keep working" ${this.runs.size ? 'disabled' : ''}>Clear cache</button>` : ''}
      </div>`;
  }
}
