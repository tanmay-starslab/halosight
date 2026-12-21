import { consumeEscapeEvent, hasOpenModalOverlay } from '../lib/modalOverlayGuard';
import {
  BACKGROUND_ACTIVITY_DRAWER_ID,
  activityStore,
  formatBytes,
  formatDurationMs,
  formatTimestamp,
  type ActivitySnapshot,
  type ActivityStore,
} from '../state/activityStore';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';

export { BACKGROUND_ACTIVITY_DRAWER_ID };

const COLLAPSED_JOB_LIMIT = 5;
const TIMINGS_LIMIT = 8;

function clampPct(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
}

function buildOverflowBar(
  shownCount: number,
  totalCount: number,
  hiddenItems: ReadonlyArray<{ status: string }>,
  expanded: boolean,
  action: string,
  sectionLabel: string,
): string {
  if (totalCount <= COLLAPSED_JOB_LIMIT) return '';
  const failedHidden = expanded
    ? 0
    : hiddenItems.filter((item) => item.status === 'failed').length;
  const cancelledHidden = expanded
    ? 0
    : hiddenItems.filter((item) => item.status === 'cancelled').length;
  const countParts = [`Showing ${shownCount} of ${totalCount}`];
  if (failedHidden > 0) countParts.push(`${failedHidden} failed`);
  if (cancelledHidden > 0) countParts.push(`${cancelledHidden} cancelled`);
  const summaryHtml = countParts.map((part) => `<span>${escapeHtml(part)}</span>`).join('');
  const btnLabel = expanded ? 'Show fewer' : `Show all (${totalCount})`;
  return `
    <div class="bg-act-overflow-bar">
      <div class="bg-act-overflow-note">${summaryHtml}</div>
      <button
        type="button"
        class="bg-act-link-btn"
        data-action="${action}"
        aria-expanded="${String(expanded)}"
        aria-label="${escapeHtml(expanded ? `Show fewer ${sectionLabel}` : `Show all ${totalCount} ${sectionLabel}`)}"
      >${escapeHtml(btnLabel)}</button>
    </div>
  `;
}

let drawerStylesInjected = false;
function ensureDrawerStyles(): void {
  if (drawerStylesInjected || typeof document === 'undefined') return;
  drawerStylesInjected = true;
  if (document.getElementById('cgs-bg-activity-drawer-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-bg-activity-drawer-styles';
  style.textContent = `
    .bg-activity-drawer {
      position: fixed;
      right: 12px;
      bottom: 34px;
      width: min(448px, calc(100vw - 24px));
      max-height: min(70vh, 580px);
      display: flex;
      flex-direction: column;
      background: var(--bg-glass-strong);
      backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur);
      color: var(--text-primary);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: var(--shadow-float), var(--glass-specular);
      z-index: calc(var(--z-drawer) - 1);
      font-family: var(--font-sans);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      overflow: hidden;
    }

    .bg-activity-drawer[hidden] {
      display: none;
    }

    .bg-act-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 12px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      flex-shrink: 0;
    }

    .bg-act-title-wrap {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    .bg-act-title {
      margin: 0;
      font-size: 12.5px;
      font-weight: 600;
      color: var(--text-primary);
      letter-spacing: 0.01em;
    }

    .bg-act-live-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 500;
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      background: var(--bg-surface-solid);
    }

    .bg-act-live-pill.online {
      border-color: var(--accent-border);
      color: var(--accent-text);
      background: var(--accent-soft);
    }

    .bg-act-header-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .bg-act-btn {
      min-width: 28px;
      min-height: 28px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    .bg-act-btn:hover {
      background: var(--bg-hover);
      border-color: var(--border-strong);
    }

    .bg-act-btn:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 2px;
    }

    .bg-act-body {
      overflow-y: auto;
      padding: 10px 12px 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .bg-act-section {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--border-hairline);
    }

    .bg-act-section:last-child {
      padding-bottom: 0;
      border-bottom: none;
    }

    .bg-act-section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .bg-act-section-title {
      margin: 0;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-secondary);
    }

    .bg-act-meta {
      font-size: 11px;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }

    .bg-act-kpi-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 6px;
    }

    .bg-act-kpi {
      padding: 7px 8px;
      border-radius: 7px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }

    .bg-act-kpi-label {
      font-size: 11px;
      color: var(--text-muted);
    }

    .bg-act-kpi-val {
      font-size: 12.5px;
      font-weight: 600;
      font-family: var(--font-mono);
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .bg-act-bar-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .bg-act-bar-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 11.5px;
      color: var(--text-secondary);
    }

    .bg-act-bar-track {
      width: 100%;
      height: 6px;
      border-radius: 999px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      overflow: hidden;
    }

    .bg-act-bar-fill {
      height: 100%;
      border-radius: 999px;
      background: var(--gold);
      transition: width 180ms ease;
    }

    .bg-act-bar-fill.ok {
      background: var(--emerald);
    }

    .bg-act-bar-fill.err {
      background: var(--accent-crimson);
    }

    .bg-act-bar-fill.cancelled {
      background: var(--text-muted);
    }

    .bg-act-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .bg-act-row {
      padding: 7px 8px;
      border-radius: 7px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .bg-act-row-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-width: 0;
    }

    .bg-act-row-name {
      font-size: 12px;
      font-weight: 500;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }

    .bg-act-row-sub {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 11px;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }

    .bg-act-status {
      font-size: 10.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      padding: 2px 6px;
      border-radius: 4px;
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      background: var(--bg-surface-solid);
      flex-shrink: 0;
    }

    .bg-act-status.active {
      border-color: var(--accent-border);
      color: var(--accent-text);
      background: var(--accent-soft);
    }

    .bg-act-status.ok {
      color: var(--emerald);
    }

    .bg-act-status.err {
      border-color: color-mix(in srgb, var(--accent-crimson) 48%, transparent);
      color: var(--accent-crimson);
      background: color-mix(in srgb, var(--accent-crimson) 12%, transparent);
    }

    .bg-act-status.cancelled {
      border-color: var(--border-strong);
      color: var(--text-muted);
      background: var(--bg-surface-solid);
      text-decoration: line-through;
    }

    .bg-act-row-diag {
      font-size: 11px;
      line-height: 1.35;
      color: var(--text-secondary);
      overflow-wrap: anywhere;
    }

    .bg-act-row-diag.err {
      color: var(--accent-crimson);
    }

    .bg-act-overflow-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-top: 2px;
    }

    .bg-act-overflow-note {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      font-size: 11px;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }

    .bg-act-link-btn {
      min-height: 24px;
      padding: 0 6px;
      border-radius: 5px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--accent-text);
      font-family: inherit;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .bg-act-link-btn:hover {
      background: var(--bg-hover);
      border-color: var(--border-hairline);
    }

    .bg-act-link-btn:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 1px;
    }

    .bg-act-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    .bg-act-sr-live {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    .bg-act-empty {
      font-size: 11.5px;
      color: var(--text-muted);
      padding: 4px 0;
    }

    .bg-act-timing-table {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .bg-act-timing-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 40px 58px 62px;
      align-items: center;
      gap: 6px;
      padding: 4px 6px;
      border-radius: 5px;
      background: var(--bg-surface-2);
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--text-secondary);
    }

    .bg-act-timing-ep {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--text-primary);
    }

    .bg-act-timing-right {
      text-align: right;
    }

    .bg-act-timing-err {
      color: var(--accent-text);
      font-weight: 600;
    }
  
    @media (prefers-reduced-motion: reduce) {
      .bg-act-bar-fill {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export class BackgroundActivityDrawer {
  readonly el: HTMLElement;
  private readonly store: ActivityStore;
  private readonly unsubscribe: () => void;
  private bodyEl!: HTMLElement;
  private statusPillEl!: HTMLElement;
  private updatedEl!: HTMLElement;
  private liveAnnounceEl!: HTMLElement;
  private triggerEls = new Set<HTMLElement>();
  private lastTriggerEl: HTMLElement | null = null;
  private lastBodyHtml = '';
  private archivesExpanded = false;
  private tasksExpanded = false;
  private disposed = false;
  private hasLiveBaseline = false;
  private lastOnline = false;
  private lastArchiveStatuses = new Map<string, string>();
  private lastTaskStatuses = new Map<string, string>();

  constructor(storeInstance: ActivityStore = activityStore) {
    ensureDrawerStyles();
    this.store = storeInstance;
    this.el = document.createElement('section');
    this.el.id = BACKGROUND_ACTIVITY_DRAWER_ID;
    this.el.className = 'bg-activity-drawer';
    this.el.setAttribute('role', 'region');
    this.el.setAttribute('aria-label', 'Background Activity');
    this.el.hidden = true;

    this.renderShell();
    this.sync(this.store.get());
    this.unsubscribe = this.store.subscribe((snapshot) => this.sync(snapshot));

    document.addEventListener('keydown', this.handleKeydown);
    document.addEventListener('pointerdown', this.handleOutsidePointer);
  }

  attachTrigger(el: HTMLElement | null): void {
    if (!el) return;
    this.triggerEls.add(el);
    if (!this.lastTriggerEl) {
      this.lastTriggerEl = el;
    }
  }

  addTrigger(el: HTMLElement | null): void {
    if (!el) return;
    this.triggerEls.add(el);
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <header class="bg-act-header">
        <div class="bg-act-title-wrap">
          <h2 class="bg-act-title">Background Activity</h2>
          <span class="bg-act-live-pill" data-slot="live-pill">Idle</span>
        </div>
        <div class="bg-act-header-actions">
          <span class="bg-act-meta" data-slot="updated">--:--:--</span>
          <button type="button" class="bg-act-btn" data-action="refresh" data-tooltip="Refresh now">Refresh</button>
          <button type="button" class="bg-act-btn" data-action="close" aria-label="Close Background Activity">Close</button>
        </div>
      </header>
      <div class="bg-act-sr-live" data-slot="live-announce" role="status" aria-live="polite" aria-atomic="true"></div>
      <div class="bg-act-body" data-slot="body"></div>
    `;

    this.statusPillEl = this.el.querySelector('[data-slot="live-pill"]')!;
    this.updatedEl = this.el.querySelector('[data-slot="updated"]')!;
    this.liveAnnounceEl = this.el.querySelector('[data-slot="live-announce"]')!;
    this.bodyEl = this.el.querySelector('[data-slot="body"]')!;

    this.el.querySelector('[data-action="refresh"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.store.pollNow();
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.store.close();
      this.focusVisibleTrigger();
    });

    this.bodyEl.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-action="clear-timings"]')) {
        uisfx.play('click');
        this.store.clearApiTimings();
        return;
      }
      if (target?.closest('[data-action="toggle-archives-expanded"]')) {
        uisfx.play('click');
        this.archivesExpanded = !this.archivesExpanded;
        this.sync(this.store.get());
        return;
      }
      if (target?.closest('[data-action="toggle-tasks-expanded"]')) {
        uisfx.play('click');
        this.tasksExpanded = !this.tasksExpanded;
        this.sync(this.store.get());
      }
    });
  }

  private isTriggerVisible(el: HTMLElement): boolean {
    if (!el.isConnected || el.hidden || el.closest('[hidden]')) return false;
    if (
      typeof document !== 'undefined' &&
      document.documentElement?.getAttribute('data-ui-mode') === 'explorer' &&
      el.closest('.status-bar')
    ) {
      return false;
    }
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      let cur: HTMLElement | null = el;
      while (cur) {
        if (cur.hidden) return false;
        const style = window.getComputedStyle(cur);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        cur = cur.parentElement;
      }
    }
    return true;
  }

  private focusVisibleTrigger(): void {
    const candidates: HTMLElement[] = [];
    const seen = new Set<HTMLElement>();
    const addCandidate = (el: HTMLElement | null | undefined) => {
      if (!el || seen.has(el)) return;
      seen.add(el);
      candidates.push(el);
    };

    addCandidate(this.lastTriggerEl);
    for (const el of this.triggerEls) addCandidate(el);
    if (typeof document !== 'undefined') {
      for (const el of document.querySelectorAll<HTMLElement>(
        `[aria-controls="${BACKGROUND_ACTIVITY_DRAWER_ID}"]`,
      )) {
        addCandidate(el);
      }
    }

    const visible = candidates.find((el) => this.isTriggerVisible(el));
    const target = visible ?? candidates.find((el) => el.isConnected) ?? null;
    target?.focus();
  }

  private isTriggerTarget(target: Node): boolean {
    for (const el of this.triggerEls) {
      if (el.contains(target)) {
        this.lastTriggerEl = el;
        return true;
      }
    }
    const elem = target instanceof Element ? target : target.parentElement;
    const matched = elem?.closest<HTMLElement>(
      `[aria-controls="${BACKGROUND_ACTIVITY_DRAWER_ID}"], [data-action="toggle-bg-activity"], [data-action="toggle-activity"]`,
    );
    if (matched) {
      this.lastTriggerEl = matched;
      return true;
    }
    return false;
  }

  private handleKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (!this.store.get().isOpen) return;
    if (hasOpenModalOverlay(this.el)) return;
    consumeEscapeEvent(event);
    this.store.close();
    this.focusVisibleTrigger();
  };

  private handleOutsidePointer = (event: PointerEvent): void => {
    if (!this.store.get().isOpen) return;
    const target = event.target as Node | null;
    if (!target) return;
    if (this.el.contains(target)) return;
    if (this.isTriggerTarget(target)) return;
    this.store.close();
  };

  private resetLiveBaseline(): void {
    this.hasLiveBaseline = false;
    this.lastOnline = false;
    this.lastArchiveStatuses.clear();
    this.lastTaskStatuses.clear();
    if (this.liveAnnounceEl) {
      this.liveAnnounceEl.textContent = '';
    }
  }

  private updateLiveAnnouncements(snap: ActivitySnapshot): void {
    // Wait until the first completed poll populates the baseline so pre-existing
    // failed/cancelled history is not announced when opening the drawer.
    if (snap.lastUpdatedMs === null && !this.hasLiveBaseline) return;

    const nextArchives = new Map<string, string>();
    const nextTasks = new Map<string, string>();
    const events: string[] = [];

    for (const job of snap.archiveDownloads) {
      nextArchives.set(job.jobId, job.status);
      if (!this.hasLiveBaseline) continue;
      const prev = this.lastArchiveStatuses.get(job.jobId);
      if (prev !== job.status && (job.status === 'failed' || job.status === 'cancelled')) {
        events.push(`Download ${job.status}: ${job.filename}`);
      }
    }

    for (const task of snap.agentTasks) {
      nextTasks.set(task.id, task.status);
      if (!this.hasLiveBaseline) continue;
      const prev = this.lastTaskStatuses.get(task.id);
      if (prev !== task.status && (task.status === 'failed' || task.status === 'cancelled')) {
        events.push(`Task ${task.status}: ${task.title}`);
      }
    }

    if (this.hasLiveBaseline && this.lastOnline && !snap.online) {
      events.push('Background activity offline');
    }

    this.hasLiveBaseline = true;
    this.lastOnline = snap.online;
    this.lastArchiveStatuses = nextArchives;
    this.lastTaskStatuses = nextTasks;

    if (events.length > 0) {
      this.liveAnnounceEl.textContent = events.slice(0, 3).join('. ');
    }
  }

  private sync(snap: ActivitySnapshot): void {
    if (this.disposed) return;
    this.el.hidden = !snap.isOpen;
    if (!snap.isOpen) {
      this.resetLiveBaseline();
      return;
    }

    this.updateLiveAnnouncements(snap);

    this.statusPillEl.classList.toggle('online', snap.online);
    this.statusPillEl.textContent = snap.online
      ? snap.totalActiveCount > 0
        ? `${snap.totalActiveCount} Active`
        : 'Live'
      : 'Offline';

    this.updatedEl.textContent =
      snap.lastUpdatedMs !== null ? formatTimestamp(snap.lastUpdatedMs) : '--:--:--';

    const t = snap.telemetry;
    const ramPct =
      t.ramTotalMb > 0
        ? Math.max(0, Math.min(100, Math.round((t.ramUsedMb / t.ramTotalMb) * 100)))
        : 0;
    const rssDisplay = t.rssMb > 0 ? `${Math.round(t.rssMb)} MB` : `${t.ramUsedMb} MB`;
    const ramLabel =
      t.ramTotalMb > 0
        ? `${t.ramUsedMb} / ${t.ramTotalMb} MB (${ramPct}%)`
        : rssDisplay;

    const lodRate = t.lodHitRatePct;
    const lodRateLabel = lodRate !== null ? `${lodRate.toFixed(1)}%` : '--';
    const lodBarPct = lodRate !== null ? Math.max(0, Math.min(100, Math.round(lodRate))) : 0;

    const objRateLabel = t.objectHitRatePct !== null ? `${t.objectHitRatePct.toFixed(1)}%` : '--';
    const diskRateLabel = t.diskHitRatePct !== null ? `${t.diskHitRatePct.toFixed(1)}%` : '--';

    const orderedArchives = [...snap.archiveDownloads].sort(
      (a, b) =>
        Number(b.status === 'pending' || b.status === 'downloading') -
        Number(a.status === 'pending' || a.status === 'downloading'),
    );
    const visibleArchives = this.archivesExpanded
      ? orderedArchives
      : orderedArchives.slice(0, COLLAPSED_JOB_LIMIT);
    const archivesOverflowHtml = buildOverflowBar(
      visibleArchives.length,
      orderedArchives.length,
      orderedArchives.slice(COLLAPSED_JOB_LIMIT),
      this.archivesExpanded,
      'toggle-archives-expanded',
      'archive downloads',
    );

    const archivesHtml =
      orderedArchives.length === 0
        ? '<div class="bg-act-empty">No active SALSA archive downloads</div>'
        : `<div class="bg-act-list">${visibleArchives
            .map((job) => {
              const isActive = job.status === 'pending' || job.status === 'downloading';
              const isFailed = job.status === 'failed';
              const isCancelled = job.status === 'cancelled';
              const isIndeterminate = isActive && job.progressPct === null;
              const pct =
                job.progressPct !== null ? clampPct(job.progressPct) : isActive ? 15 : 0;
              const bytesText =
                job.totalBytes !== null
                  ? `${formatBytes(job.bytesDownloaded)} / ${formatBytes(job.totalBytes)}`
                  : formatBytes(job.bytesDownloaded);
              const statusCls = isActive
                ? 'bg-act-status active'
                : job.status === 'completed'
                  ? 'bg-act-status ok'
                  : isFailed
                    ? 'bg-act-status err'
                    : isCancelled
                      ? 'bg-act-status cancelled'
                      : 'bg-act-status';
              const barCls =
                job.status === 'completed'
                  ? 'ok'
                  : isFailed
                    ? 'err'
                    : isCancelled
                      ? 'cancelled'
                      : '';
              const epochLabel =
                job.snapshot !== null
                  ? `${job.sim} snap ${job.snapshot}`
                  : job.zTag
                    ? `${job.sim} ${job.zTag}`
                    : job.sim;
              const errorHtml = job.error
                ? `<div class="bg-act-row-diag${isFailed ? ' err' : ''}">${escapeHtml(job.error)}</div>`
                : '';
              const valueAttrs = isIndeterminate
                ? 'aria-valuetext="In progress"'
                : `aria-valuenow="${pct}"`;
              return `
                <div class="bg-act-row">
                  <div class="bg-act-row-top">
                    <span class="bg-act-row-name" data-tooltip="${escapeHtml(job.filename)}">${escapeHtml(job.filename)}</span>
                    <span class="${statusCls}">${escapeHtml(job.status)}</span>
                  </div>
                  <div class="bg-act-bar-track" role="progressbar" aria-label="Download progress for ${escapeHtml(job.filename)}" aria-valuemin="0" aria-valuemax="100" ${valueAttrs}>
                    <div class="bg-act-bar-fill ${barCls}" style="width:${pct}%"></div>
                  </div>
                  <div class="bg-act-row-sub">
                    <span>${escapeHtml(epochLabel)}</span>
                    <span>${escapeHtml(bytesText)}</span>
                    <span>${formatTimestamp(job.updatedAtMs)}</span>
                  </div>
                  ${errorHtml}
                </div>
              `;
            })
            .join('')}${archivesOverflowHtml}</div>`;

    const orderedTasks = [...snap.agentTasks].sort((a, b) => {
      const activeDiff =
        Number(b.status === 'running' || b.status === 'queued' || b.status === 'pending') -
        Number(a.status === 'running' || a.status === 'queued' || a.status === 'pending');
      if (activeDiff !== 0) return activeDiff;
      return b.updatedAtMs - a.updatedAtMs;
    });
    const visibleTasks = this.tasksExpanded
      ? orderedTasks
      : orderedTasks.slice(0, COLLAPSED_JOB_LIMIT);
    const tasksOverflowHtml = buildOverflowBar(
      visibleTasks.length,
      orderedTasks.length,
      orderedTasks.slice(COLLAPSED_JOB_LIMIT),
      this.tasksExpanded,
      'toggle-tasks-expanded',
      'tasks',
    );

    const tasksHtml =
      orderedTasks.length === 0
        ? '<div class="bg-act-empty">No active tasks or automations</div>'
        : `<div class="bg-act-list">${visibleTasks
            .map((task) => {
              const isActive =
                task.status === 'running' || task.status === 'queued' || task.status === 'pending';
              const isFailed = task.status === 'failed';
              const isCancelled = task.status === 'cancelled';
              const pct = clampPct(task.progress);
              const statusCls = isActive
                ? 'bg-act-status active'
                : task.status === 'completed'
                  ? 'bg-act-status ok'
                  : isFailed
                    ? 'bg-act-status err'
                    : isCancelled
                      ? 'bg-act-status cancelled'
                      : 'bg-act-status';
              const barCls =
                task.status === 'completed'
                  ? 'ok'
                  : isFailed
                    ? 'err'
                    : isCancelled
                      ? 'cancelled'
                      : '';
              const tag = task.automationId
                ? `Automation`
                : task.skillId
                  ? `Skill: ${task.skillId}`
                  : 'Task';
              const summaryHtml = task.summary
                ? `<div class="bg-act-row-diag${isFailed ? ' err' : ''}">${escapeHtml(task.summary)}</div>`
                : '';
              return `
                <div class="bg-act-row">
                  <div class="bg-act-row-top">
                    <span class="bg-act-row-name" data-tooltip="${escapeHtml(task.title)}">${escapeHtml(task.title)}</span>
                    <span class="${statusCls}">${escapeHtml(task.status)}</span>
                  </div>
                  <div class="bg-act-bar-track" role="progressbar" aria-label="Task progress for ${escapeHtml(task.title)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
                    <div class="bg-act-bar-fill ${barCls}" style="width:${pct}%"></div>
                  </div>
                  <div class="bg-act-row-sub">
                    <span>${escapeHtml(tag)}</span>
                    <span>${pct}%</span>
                    <span>${formatTimestamp(task.updatedAtMs)}</span>
                  </div>
                  ${summaryHtml}
                </div>
              `;
            })
            .join('')}${tasksOverflowHtml}</div>`;

    const visibleTimings = snap.apiTimings.slice(0, TIMINGS_LIMIT);
    const timingsOverflowHtml =
      snap.apiTimings.length > TIMINGS_LIMIT
        ? `<div class="bg-act-overflow-note"><span>Showing ${visibleTimings.length} of ${snap.apiTimings.length}</span></div>`
        : '';
    const timingsHtml =
      snap.apiTimings.length === 0
        ? '<div class="bg-act-empty">No API timings recorded yet</div>'
        : `<div class="bg-act-timing-table">${visibleTimings
            .map((entry) => {
              const statusText = entry.status !== null ? String(entry.status) : 'ERR';
              const statusCls = entry.ok ? 'bg-act-timing-right' : 'bg-act-timing-right bg-act-timing-err';
              return `
                <div class="bg-act-timing-row">
                  <span class="bg-act-timing-ep" data-tooltip="${escapeHtml(entry.endpoint)}">${escapeHtml(entry.endpoint)}</span>
                  <span class="${statusCls}">${escapeHtml(statusText)}</span>
                  <span class="bg-act-timing-right">${escapeHtml(formatDurationMs(entry.durationMs))}</span>
                  <span class="bg-act-timing-right">${formatTimestamp(entry.timestampMs)}</span>
                </div>
              `;
            })
            .join('')}${timingsOverflowHtml}</div>`;

    const archivesCountMeta = snap.online ? `${snap.activeArchiveCount} active` : 'offline';
    const tasksCountMeta = snap.online ? `${snap.activeTaskCount} active` : 'offline';

    const nextBodyHtml = `
      <section class="bg-act-section">
        <div class="bg-act-section-head">
          <h3 class="bg-act-section-title">Server Resources</h3>
          <span class="bg-act-meta">${escapeHtml(t.engineMode)}</span>
        </div>
        <div class="bg-act-kpi-grid">
          <div class="bg-act-kpi">
            <span class="bg-act-kpi-label">Process RSS</span>
            <span class="bg-act-kpi-val">${escapeHtml(rssDisplay)}</span>
          </div>
          <div class="bg-act-kpi">
            <span class="bg-act-kpi-label">CPU Cores</span>
            <span class="bg-act-kpi-val">${t.cpuCores > 0 ? String(t.cpuCores) : '--'}</span>
          </div>
          <div class="bg-act-kpi">
            <span class="bg-act-kpi-label">Disk Cache</span>
            <span class="bg-act-kpi-val">${t.cacheMb.toFixed(1)} MB</span>
          </div>
        </div>
        <div class="bg-act-bar-row">
          <div class="bg-act-bar-head">
            <span>Server RAM</span>
            <span class="bg-act-meta">${escapeHtml(ramLabel)}</span>
          </div>
          <div class="bg-act-bar-track" role="progressbar" aria-label="Server RAM usage" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${ramPct}">
            <div class="bg-act-bar-fill" style="width:${ramPct}%"></div>
          </div>
        </div>
        <div class="bg-act-kpi-grid">
          <div class="bg-act-kpi">
            <span class="bg-act-kpi-label">Raycast</span>
            <span class="bg-act-kpi-val">${escapeHtml(formatDurationMs(t.lastRaycastMs))}</span>
          </div>
          <div class="bg-act-kpi">
            <span class="bg-act-kpi-label">Voigt Fit</span>
            <span class="bg-act-kpi-val">${escapeHtml(formatDurationMs(t.lastVoigtMs))}</span>
          </div>
          <div class="bg-act-kpi">
            <span class="bg-act-kpi-label">Voxelize</span>
            <span class="bg-act-kpi-val">${escapeHtml(formatDurationMs(t.lastVoxelizeMs))}</span>
          </div>
        </div>
      </section>

      <section class="bg-act-section">
        <div class="bg-act-section-head">
          <h3 class="bg-act-section-title">Volume LOD Streaming (L0-L4)</h3>
          <span class="bg-act-meta">${t.localVizEntries} tiles (${escapeHtml(formatBytes(t.localVizBytes))})</span>
        </div>
        <div class="bg-act-bar-row">
          <div class="bg-act-bar-head">
            <span>LOD Cache Hit Rate</span>
            <span class="bg-act-meta">${escapeHtml(lodRateLabel)} (${t.localVizHits} hit / ${t.localVizMisses} miss)</span>
          </div>
          <div class="bg-act-bar-track" role="progressbar" aria-label="Volume LOD cache hit rate" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${lodBarPct}">
            <div class="bg-act-bar-fill ok" style="width:${lodBarPct}%"></div>
          </div>
        </div>
        <div class="bg-act-kpi-grid">
          <div class="bg-act-kpi">
            <span class="bg-act-kpi-label">Object Hit</span>
            <span class="bg-act-kpi-val">${escapeHtml(objRateLabel)}</span>
          </div>
          <div class="bg-act-kpi">
            <span class="bg-act-kpi-label">Disk Hit</span>
            <span class="bg-act-kpi-val">${escapeHtml(diskRateLabel)}</span>
          </div>
          <div class="bg-act-kpi">
            <span class="bg-act-kpi-label">Evictions</span>
            <span class="bg-act-kpi-val">${t.localVizEvictions + t.objectCacheEvictions}</span>
          </div>
        </div>
      </section>

      <section class="bg-act-section">
        <div class="bg-act-section-head">
          <h3 class="bg-act-section-title">SALSA Archive Downloads</h3>
          <span class="bg-act-meta">${archivesCountMeta}</span>
        </div>
        ${archivesHtml}
      </section>

      <section class="bg-act-section">
        <div class="bg-act-section-head">
          <h3 class="bg-act-section-title">Tasks &amp; Automations</h3>
          <span class="bg-act-meta">${tasksCountMeta}</span>
        </div>
        ${tasksHtml}
      </section>

      <section class="bg-act-section">
        <div class="bg-act-section-head">
          <h3 class="bg-act-section-title">Recent API Timings</h3>
          <button type="button" class="bg-act-btn" data-action="clear-timings"${snap.apiTimings.length === 0 ? ' disabled' : ''}>Clear</button>
        </div>
        ${timingsHtml}
      </section>
    `;

    if (nextBodyHtml === this.lastBodyHtml) return;
    const activeEl =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    const activeAction =
      activeEl && this.bodyEl.contains(activeEl)
        ? (activeEl.closest<HTMLElement>('[data-action]')?.dataset.action ?? null)
        : null;
    this.lastBodyHtml = nextBodyHtml;
    this.bodyEl.innerHTML = nextBodyHtml;
    if (activeAction) {
      const nextBtn = Array.from(this.bodyEl.querySelectorAll<HTMLElement>('[data-action]')).find(
        (el) => el.dataset.action === activeAction,
      );
      nextBtn?.focus({ preventScroll: true });
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    document.removeEventListener('keydown', this.handleKeydown);
    document.removeEventListener('pointerdown', this.handleOutsidePointer);
    this.resetLiveBaseline();
    this.triggerEls.clear();
    this.lastTriggerEl = null;
    this.lastBodyHtml = '';
    this.archivesExpanded = false;
    this.tasksExpanded = false;
    this.el.remove();
  }
}
