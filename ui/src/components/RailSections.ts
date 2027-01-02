/**
 * Stacked, collapsible sections under Quick Shortcuts (Recent, Activity, Session). Open sections share the
 * leftover rail height and scroll inside; a collapsed one is a thin header. Open state persists.
 */
import { API_BASE } from '../api/coreClient';
import { findCatalogObjectAsync, queueOpenNote, resolveRetiredPreset } from '../data/catalog';
import { gpuTierText } from '../lib/gpuTierInfo';
import { shortSuiteLabel } from '../lib/objectFilter';
import { activityStore, type ActivitySnapshot } from '../state/activityStore';
import {
  pushRecent, readOpen, readRecent, writeOpen, writeRecent, SECTION_IDS,
  type SectionId,
} from '../state/railSections';
import { store } from '../state/store';
import { SPECTRA_CAST_EVENT, SPECTRA_SOURCE_LABEL, type SpectraCastDetail } from './explorerHudModel';
import { escapeHtml, formatCenterKpc } from '../utils/mathFormat';
import '../styles/rail-sections.css';

const TITLES: Record<SectionId, string> = { recent: 'Recent', activity: 'Activity', session: 'Session' };
const TIPS: Record<SectionId, string> = {
  recent: 'Objects you opened lately',
  activity: 'Downloads and tasks running now',
  session: 'Where this object comes from',
};

export class RailSections {
  readonly el: HTMLElement;
  private open = readOpen();
  private recent = readRecent();
  /** The last settled cast: a new ray on a hosted object comes from the server, not from the library. */
  private lastCast: SpectraCastDetail | null = null;
  private offStore: (() => void) | null = null;
  private offActivity: (() => void) | null = null;
  private lastHtml: Partial<Record<SectionId, string>> = {};
  private destroyed = false;
  private reopenSeq = 0;
  private readonly onClickBound = (e: Event) => this.onClick(e);
  private readonly onCastBound = (e: Event) => {
    this.lastCast = (e as CustomEvent<SpectraCastDetail>).detail ?? null;
    this.render('session');
  };
  private readonly onKeyBound = (e: KeyboardEvent) => this.onKey(e);

  constructor(host: HTMLElement) {
    this.el = host;
    this.el.classList.add('rail-sections');
    this.el.innerHTML = SECTION_IDS.map(
      (id) => `<section class="rail-sec" data-sec="${id}">
        <button type="button" class="rail-sec-head" id="rail-sec-h-${id}" aria-controls="rail-sec-b-${id}" data-tooltip="${TIPS[id]}" data-tip-placement="right">
          <svg class="rail-sec-chev" viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><path d="M3 2l4 3-4 3" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>
          <span class="rail-sec-title">${TITLES[id]}</span><span class="rail-sec-count" data-count></span>
        </button>
        <div class="rail-sec-body" id="rail-sec-b-${id}" tabindex="0" role="region" aria-labelledby="rail-sec-h-${id}"></div>
      </section>`,
    ).join('');
    this.el.addEventListener('click', this.onClickBound);
    this.el.addEventListener('keydown', this.onKeyBound);
    window.addEventListener(SPECTRA_CAST_EVENT, this.onCastBound);
    this.noteObject();
    this.offStore = store.subscribe(() => {
      if (this.destroyed) return;
      this.noteObject();
      this.render('recent');
      this.render('session');
    });
    this.offActivity = activityStore.subscribe(() => {
      if (this.destroyed) return;
      this.render('activity');
      this.render('session');
    });
    this.renderAll();
    void activityStore.pollNow(); // one probe so the section is real data, not a stale empty list
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.reopenSeq += 1;
    window.removeEventListener(SPECTRA_CAST_EVENT, this.onCastBound);
    this.el.removeEventListener('click', this.onClickBound);
    this.el.removeEventListener('keydown', this.onKeyBound);
    this.offStore?.();
    this.offStore = null;
    this.offActivity?.();
    this.offActivity = null;
  }

  private noteObject(): void {
    if (this.destroyed) return;
    const o = store.get()?.activeObject;
    if (!o?.id || typeof o.id !== 'string') return;
    if (!Array.isArray(this.recent)) this.recent = [];
    if (this.recent[0]?.id === o.id) return;
    this.recent = pushRecent(this.recent, {
      id: o.id,
      name: typeof o.name === 'string' ? o.name : o.id,
      suite: typeof o.suite === 'string' ? o.suite : '',
      scale: typeof o.scale === 'string' ? o.scale : '',
    });
    writeRecent(this.recent);
  }

  private renderAll(): void {
    if (this.destroyed) return;
    for (const id of SECTION_IDS) {
      const sec = this.el.querySelector<HTMLElement>(`[data-sec="${id}"]`);
      if (!sec) continue;
      const isOpen = Boolean(this.open?.[id]);
      sec.dataset.open = isOpen ? '1' : '0';
      sec.querySelector('.rail-sec-head')?.setAttribute('aria-expanded', String(isOpen));
      const bodyEl = sec.querySelector<HTMLElement>('.rail-sec-body');
      if (bodyEl) bodyEl.hidden = !isOpen;
      this.render(id);
    }
  }

  private render(id: SectionId): void {
    if (this.destroyed) return;
    const sec = this.el.querySelector<HTMLElement>(`[data-sec="${id}"]`);
    if (!sec) return;
    const countEl = sec.querySelector('[data-count]');
    const body = sec.querySelector<HTMLElement>('.rail-sec-body');
    if (!countEl || !body) return;
    const { html, count } = id === 'recent' ? this.recentHtml() : id === 'activity' ? this.activityHtml() : this.sessionHtml();
    countEl.textContent = count;
    if (this.lastHtml[id] === html) return; // unchanged: keep focus and scroll position
    this.lastHtml[id] = html;
    const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    const focused = active && body.contains(active) ? active.dataset?.recent : undefined;
    body.innerHTML = html;
    if (focused) {
      Array.from(body.querySelectorAll<HTMLElement>('[data-recent]'))
        .find((n) => n.dataset.recent === focused)
        ?.focus({ preventScroll: true });
    }
  }

  private recentHtml(): { html: string; count: string } {
    const items = (Array.isArray(this.recent) ? this.recent : []).filter(
      (e) => e && typeof e.id === 'string' && e.id.length > 0,
    );
    if (!items.length) return { html: '<p class="rail-sec-empty">Objects you open appear here</p>', count: '' };
    const html = items
      .map(
        (e) => `<button type="button" class="rail-row rail-recent" data-recent="${escapeHtml(e.id)}" data-tooltip="${escapeHtml(`${e.name ?? e.id}, ${e.suite ?? ''}, ${e.scale ?? ''}`)}">
          <span class="rail-row-main">${escapeHtml(e.name ?? e.id)}</span><span class="rail-row-sub">${escapeHtml(`${shortSuiteLabel(e.suite ?? '')} ${e.scale ?? ''}`.trim())}</span></button>`,
      )
      .join('');
    return { html, count: String(items.length) };
  }

  private activityHtml(): { html: string; count: string } {
    const s: ActivitySnapshot | null | undefined = activityStore.get();
    const downloads = Array.isArray(s?.archiveDownloads) ? s.archiveDownloads : [];
    const tasks = Array.isArray(s?.agentTasks) ? s.agentTasks : [];
    const live = (st: string) => st === 'running' || st === 'queued' || st === 'pending' || st === 'downloading';
    const jobs = [
      ...downloads
        .filter((d) => d && typeof d === 'object')
        .map((d) => ({
          key: `d${String(d.jobId ?? '')}`,
          title: String(d.filename || d.sim || d.jobId || 'Download'),
          status: typeof d.status === 'string' && d.status ? d.status : 'pending',
          pct: typeof d.progressPct === 'number' && Number.isFinite(d.progressPct)
            ? Math.max(0, Math.min(100, Math.round(d.progressPct)))
            : null,
          cancel: '',
          err: typeof d.error === 'string' && d.error ? d.error : null,
        })),
      ...tasks
        .filter((t) => t && typeof t === 'object')
        .map((t) => ({
          key: `t${String(t.id ?? '')}`,
          title: String(t.title || t.id || 'Task'),
          status: typeof t.status === 'string' && t.status ? t.status : 'queued',
          pct: typeof t.progress === 'number' && Number.isFinite(t.progress)
            ? Math.max(0, Math.min(100, Math.round(t.progress)))
            : null,
          cancel: typeof t.id === 'string' ? t.id : '',
          err: null as string | null,
        })),
    ];
    const running = jobs.filter((j) => live(j.status));
    const done = jobs.filter((j) => !live(j.status)).slice(0, 3);
    if (!running.length && !done.length) {
      return { html: `<p class="rail-sec-empty">${s?.lastUpdatedMs === null && !s?.online ? 'Server not reached' : 'Nothing running'}</p>`, count: '' };
    }
    const row = (j: (typeof jobs)[number], isLive: boolean) => `<div class="rail-row rail-job" data-job="${escapeHtml(j.key)}">
      <span class="rail-row-main">${escapeHtml(j.title)}</span>
      <span class="rail-row-sub">${isLive ? (j.pct === null ? escapeHtml(j.status) : `${j.pct}%`) : escapeHtml(j.err ? 'failed' : j.status)}</span>
      ${isLive && j.cancel ? `<button type="button" class="rail-text-btn" data-cancel="${escapeHtml(j.cancel)}" aria-label="Cancel ${escapeHtml(j.title)}">Cancel</button>` : ''}
      ${isLive ? `<span class="rail-bar"><span style="width:${j.pct ?? 35}%"></span></span>` : ''}</div>`;
    return {
      html: running.map((j) => row(j, true)).join('') + done.map((j) => row(j, false)).join(''),
      count: running.length ? String(running.length) : '',
    };
  }

  private sessionHtml(): { html: string; count: string } {
    const st = store.get();
    const a = serverOnline();
    const objName = typeof st?.activeObject?.name === 'string' && st.activeObject.name ? st.activeObject.name : 'None';
    const cast = this.lastCast?.objectId === st?.activeObject?.id ? this.lastCast?.source : null;
    const src = cast ?? st?.engineMode;
    const srcLabel = (src && SPECTRA_SOURCE_LABEL[src]) || 'Unknown';
    const rows: Array<[string, string]> = [
      ['Object', objName],
      ['Source', srcLabel],
      ['3D tier', gpuTierText() ?? 'Not reported yet'],
      ['Server', a === null ? 'Checking' : a ? 'Online' : 'Offline'],
    ];
    const c = st?.activeObject?.hdf5Path ? st.activeObject.centerKpc : undefined;
    const center = c
      ? `<button type="button" class="rail-kv rail-kv-btn" data-change-center data-tooltip="Choose another centre"><span>Centre</span><span class="rail-kv-v">${escapeHtml(formatCenterKpc(c))}</span><span class="rail-kv-v rail-kv-note">${escapeHtml(st?.activeObject?.centerSource ?? '')}</span></button>`
      : '';
    return {
      html: rows
        .map(([k, v]) => `<div class="rail-kv" data-tooltip="${escapeHtml(v)}"><span>${escapeHtml(k)}</span><span class="rail-kv-v">${escapeHtml(v)}</span></div>`)
        .join('') + center,
      count: '',
    };
  }

  private onClick(e: Event): void {
    if (this.destroyed) return;
    const raw = e.target as { closest?: (sel: string) => HTMLElement | null } | null;
    if (!raw || typeof raw.closest !== 'function') return;
    const head = raw.closest('.rail-sec-head');
    if (head) {
      const secEl = head.closest<HTMLElement>('[data-sec]');
      const id = secEl?.dataset?.sec as SectionId | undefined;
      if (!id || !SECTION_IDS.includes(id)) return;
      if (!this.open || typeof this.open !== 'object') {
        this.open = readOpen();
      }
      this.open[id] = !this.open[id];
      writeOpen(this.open);
      this.renderAll();
      if (this.open[id] && id === 'activity') void activityStore.pollNow();
      return;
    }
    if (raw.closest('[data-change-center]')) {
      store.patch({ hdf5ModalOpen: true, hdf5ModalTab: 'local' });
      return;
    }
    const cancel = raw.closest('[data-cancel]');
    if (cancel) {
      const cancelId = cancel.dataset?.cancel;
      if (!cancelId) return;
      void fetch(`${API_BASE}/api/ai/tasks/${encodeURIComponent(cancelId)}/cancel`, { method: 'POST' })
        .then(() => {
          if (!this.destroyed) return activityStore.pollNow();
          return undefined;
        })
        .catch(() => undefined);
      return;
    }
    const row = raw.closest('[data-recent]');
    if (row) {
      const recentId = row.dataset?.recent;
      if (recentId) void this.reopen(recentId);
    }
  }

  private async reopen(id: string): Promise<void> {
    if (this.destroyed || !id) return;
    const seq = ++this.reopenSeq;
    const s = store.get();
    const native = Array.isArray(s?.nativeSnapshots) ? s.nativeSnapshots : [];
    const obj = native.find((o) => o && o.id === id)
      ?? resolveRetiredPreset(id)
      ?? (await findCatalogObjectAsync((o) => o.id === id).catch(() => null));
    if (this.destroyed || seq !== this.reopenSeq) return;
    if (obj) store.selectObject(obj);
    else if (id.startsWith('native-')) {
      queueOpenNote(`${this.recent.find((e) => e.id === id)?.name ?? 'This file'} is no longer open. Open it with File, Open Snapshot`);
    } else queueOpenNote('This object is not in the catalogue, or the server cannot be reached');
  }

  private onKey(e: KeyboardEvent): void {
    if (this.destroyed) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const t = e.target as HTMLElement | null;
    if (!t) return;
    const items = Array.from(this.el.querySelectorAll<HTMLElement>('.rail-sec-head, .rail-recent'))
      .filter((item) => typeof item.closest !== 'function' || !item.closest('[hidden]'));
    const i = items.indexOf(t);
    if (i < 0 || items.length === 0) return;
    e.preventDefault();
    items[Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus();
  }
}

/** null until the first probe has answered. */
function serverOnline(): boolean | null {
  const s = activityStore.get();
  return !s || s.lastUpdatedMs === null ? null : Boolean(s.online);
}
