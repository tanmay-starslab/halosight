/**
 * Stacked, collapsible sections under Quick Shortcuts (Recent, Activity, Session). Open sections share the
 * leftover rail height and scroll inside; a collapsed one is a thin header. Open state persists.
 */
import { API_BASE } from '../api/coreClient';
import { findCatalogObjectAsync } from '../data/catalog';
import { gpuTierText } from '../lib/gpuTierInfo';
import { activityStore, type ActivitySnapshot } from '../state/activityStore';
import {
  pushRecent, readOpen, readRecent, writeOpen, writeRecent, SECTION_IDS,
  type SectionId,
} from '../state/railSections';
import { store } from '../state/store';
import { SPECTRA_SOURCE_LABEL } from './explorerHudModel';
import { escapeHtml } from '../utils/mathFormat';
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
  private offStore: () => void;
  private offActivity: () => void;
  private lastHtml: Partial<Record<SectionId, string>> = {};

  constructor(host: HTMLElement) {
    this.el = host;
    this.el.classList.add('rail-sections');
    this.el.innerHTML = SECTION_IDS.map(
      (id) => `<section class="rail-sec" data-sec="${id}">
        <button type="button" class="rail-sec-head" id="rail-sec-h-${id}" aria-controls="rail-sec-b-${id}" data-tooltip="${TIPS[id]}" data-tooltip-placement="right">
          <svg class="rail-sec-chev" viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><path d="M3 2l4 3-4 3" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>
          <span class="rail-sec-title">${TITLES[id]}</span><span class="rail-sec-count" data-count></span>
        </button>
        <div class="rail-sec-body" id="rail-sec-b-${id}" tabindex="0" role="region" aria-labelledby="rail-sec-h-${id}"></div>
      </section>`,
    ).join('');
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('keydown', (e) => this.onKey(e));
    this.noteObject();
    this.offStore = store.subscribe(() => {
      this.noteObject();
      this.render('recent');
      this.render('session');
    });
    this.offActivity = activityStore.subscribe(() => {
      this.render('activity');
      this.render('session');
    });
    this.renderAll();
    void activityStore.pollNow(); // one probe so the section is real data, not a stale empty list
  }

  destroy(): void {
    this.offStore();
    this.offActivity();
  }

  private noteObject(): void {
    const o = store.get().activeObject;
    if (!o?.id || this.recent[0]?.id === o.id) return;
    this.recent = pushRecent(this.recent, { id: o.id, name: o.name, suite: o.suite, scale: o.scale });
    writeRecent(this.recent);
  }

  private renderAll(): void {
    for (const id of SECTION_IDS) {
      const sec = this.el.querySelector<HTMLElement>(`[data-sec="${id}"]`)!;
      sec.dataset.open = this.open[id] ? '1' : '0';
      sec.querySelector('.rail-sec-head')!.setAttribute('aria-expanded', String(this.open[id]));
      sec.querySelector<HTMLElement>('.rail-sec-body')!.hidden = !this.open[id];
      this.render(id);
    }
  }

  private render(id: SectionId): void {
    const sec = this.el.querySelector<HTMLElement>(`[data-sec="${id}"]`);
    if (!sec) return;
    const { html, count } = id === 'recent' ? this.recentHtml() : id === 'activity' ? this.activityHtml() : this.sessionHtml();
    sec.querySelector('[data-count]')!.textContent = count;
    if (this.lastHtml[id] === html) return; // unchanged: keep focus and scroll position
    this.lastHtml[id] = html;
    const body = sec.querySelector<HTMLElement>('.rail-sec-body')!;
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.recent;
    body.innerHTML = html;
    if (focused) Array.from(body.querySelectorAll<HTMLElement>('[data-recent]')).find((n) => n.dataset.recent === focused)?.focus({ preventScroll: true });
  }

  private recentHtml(): { html: string; count: string } {
    if (!this.recent.length) return { html: '<p class="rail-sec-empty">Objects you open appear here</p>', count: '' };
    const html = this.recent
      .map(
        (e) => `<button type="button" class="rail-row rail-recent" data-recent="${escapeHtml(e.id)}" data-tooltip="${escapeHtml(`${e.name}, ${e.suite}, ${e.scale}`)}">
          <span class="rail-row-main">${escapeHtml(e.name)}</span><span class="rail-row-sub">${escapeHtml(`${e.suite} ${e.scale}`)}</span></button>`,
      )
      .join('');
    return { html, count: String(this.recent.length) };
  }

  private activityHtml(): { html: string; count: string } {
    const s: ActivitySnapshot = activityStore.get();
    const live = (st: string) => st === 'running' || st === 'queued' || st === 'pending' || st === 'downloading';
    const jobs = [
      ...s.archiveDownloads.map((d) => ({
        key: `d${d.jobId}`, title: d.filename || d.sim, status: d.status, pct: d.progressPct, cancel: '', err: d.error,
      })),
      ...s.agentTasks.map((t) => ({
        key: `t${t.id}`, title: t.title, status: t.status, pct: Number.isFinite(t.progress) ? Math.round(t.progress) : null, cancel: t.id, err: null as string | null,
      })),
    ];
    const running = jobs.filter((j) => live(j.status));
    const done = jobs.filter((j) => !live(j.status)).slice(0, 3);
    if (!running.length && !done.length) {
      return { html: `<p class="rail-sec-empty">${s.lastUpdatedMs === null && !s.online ? 'Server not reached' : 'Nothing running'}</p>`, count: '' };
    }
    const row = (j: (typeof jobs)[number], isLive: boolean) => `<div class="rail-row rail-job" data-job="${escapeHtml(j.key)}">
      <span class="rail-row-main">${escapeHtml(j.title)}</span>
      <span class="rail-row-sub">${isLive ? (j.pct === null ? j.status : `${j.pct}%`) : escapeHtml(j.err ? 'failed' : j.status)}</span>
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
    const rows: Array<[string, string]> = [
      ['Object', st.activeObject.name],
      ['Source', SPECTRA_SOURCE_LABEL[st.engineMode]],
      ['3D tier', gpuTierText() ?? 'Not reported yet'],
      ['Server', a === null ? 'Checking' : a ? 'Online' : 'Offline'],
    ];
    return {
      html: rows
        .map(([k, v]) => `<div class="rail-kv" data-tooltip="${escapeHtml(v)}"><span>${k}</span><span class="rail-kv-v">${escapeHtml(v)}</span></div>`)
        .join(''),
      count: '',
    };
  }

  private onClick(e: Event): void {
    const t = e.target as HTMLElement;
    const head = t.closest<HTMLElement>('.rail-sec-head');
    if (head) {
      const id = head.closest<HTMLElement>('[data-sec]')!.dataset.sec as SectionId;
      this.open[id] = !this.open[id];
      writeOpen(this.open);
      this.renderAll();
      if (this.open[id] && id === 'activity') void activityStore.pollNow();
      return;
    }
    const cancel = t.closest<HTMLElement>('[data-cancel]');
    if (cancel) {
      void fetch(`${API_BASE}/api/ai/tasks/${encodeURIComponent(cancel.dataset.cancel!)}/cancel`, { method: 'POST' })
        .then(() => activityStore.pollNow())
        .catch(() => undefined);
      return;
    }
    const row = t.closest<HTMLElement>('[data-recent]');
    if (row) void this.reopen(row.dataset.recent!);
  }

  private async reopen(id: string): Promise<void> {
    const s = store.get();
    const obj = s.nativeSnapshots.find((o) => o.id === id) ?? (await findCatalogObjectAsync((o) => o.id === id));
    if (obj) store.selectObject(obj);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const t = e.target as HTMLElement;
    const items = Array.from(this.el.querySelectorAll<HTMLElement>('.rail-sec-head, .rail-recent'));
    const i = items.indexOf(t);
    if (i < 0) return;
    e.preventDefault();
    items[Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus();
  }
}

/** null until the first probe has answered. */
function serverOnline(): boolean | null {
  const s = activityStore.get();
  return s.lastUpdatedMs === null ? null : s.online;
}
