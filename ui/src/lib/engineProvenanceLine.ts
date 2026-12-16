/**
 * One plain provenance line for every toolkit run. The server (`provenance.rs`) attaches
 * `engine_provenance` to every `POST /api/toolkits/<id>/run` answer; this module turns that record
 * into a sentence and mounts it in the modal the run came from. The sentence says upstream only when
 * the server says the upstream package ran.
 */
import { getToolkitById } from './toolkitRegistry';
import { triggerToolkitEnvInstall } from './toolkitRealTools';

export interface EngineProvenanceRecord {
  readonly kind: 'upstream' | 'preview';
  readonly toolkit: string;
  readonly package: string | null;
  readonly version: string | null;
  readonly call: string;
  readonly run_ms: number;
  readonly reason: string | null;
  readonly install_group: string | null;
}

export const PROVENANCE_LINE_CLASS = 'hs-prov-line';

const JOB_URL = /\/api\/labs\/jobs\/([A-Za-z0-9_-]+)(?:[?#]|$)/;
const RUN_URL = /\/api\/toolkits\/([a-z0-9][a-z0-9_-]*)\/run(?:[?#]|$)/;

/** Record for a finished lab-framework job (`GET /api/labs/jobs/<id>`): upstream only with an engine step. */
export function recordFromLabJob(view: unknown): EngineProvenanceRecord | null {
  const v = view as {
    job?: { toolkit?: string; status?: string; created_ms?: number; finished_ms?: number | null };
    engines?: { step?: string; package?: string; version?: string }[];
  } | null;
  if (!v?.job || v.job.status !== 'succeeded' || typeof v.job.toolkit !== 'string') return null;
  const toolkit = v.job.toolkit;
  const run_ms = Math.max(0, (v.job.finished_ms ?? 0) - (v.job.created_ms ?? 0));
  const e = v.engines?.[0];
  if (e?.package) {
    return {
      kind: 'upstream', toolkit, package: e.package, version: e.version || null,
      call: `${e.package} ${e.version ?? ''}`.trim(), run_ms, reason: null, install_group: null,
    };
  }
  return {
    kind: 'preview', toolkit, package: null, version: null, call: 'built-in preview', run_ms,
    reason: 'the job recorded no upstream engine', install_group: null,
  };
}

export function isEngineProvenanceRecord(v: unknown): v is EngineProvenanceRecord {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return (
    (r.kind === 'upstream' || r.kind === 'preview') &&
    typeof r.toolkit === 'string' &&
    typeof r.call === 'string' &&
    typeof r.run_ms === 'number'
  );
}

function seconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(ms < 9950 ? 1 : 0)} s`;
}

function plainReason(reason: string): string {
  return reason.replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim();
}

/** The sentence for a record. Never says upstream for a preview. */
export function buildProvenanceLine(rec: EngineProvenanceRecord): string {
  if (rec.kind === 'upstream') {
    const name = rec.package || getToolkitById(rec.toolkit)?.upstreamPackage || rec.toolkit;
    const ver = rec.version ? ` ${rec.version}` : '';
    return `Ran ${name}${ver}, upstream code, ${seconds(rec.run_ms)}`;
  }
  const why = rec.reason ? plainReason(rec.reason) : 'no reason given';
  return `Preview: built-in approximation, not the upstream package. Reason: ${why}`;
}

const HOST_SELECTOR = '[role="dialog"], .modal-overlay, .modal-backdrop, [class*="-backdrop"], [data-toolkit-id]';
const PANEL_SELECTOR =
  '[role="dialog"], [class*="-dialog"], .modal-card, .modal-content, .studio-modal, [class*="-card"]';

function findHost(doc: Document): HTMLElement | null {
  const active = doc.activeElement as HTMLElement | null;
  const near = active?.closest?.(HOST_SELECTOR) as HTMLElement | null;
  if (near) return near;
  const all = doc.querySelectorAll<HTMLElement>('[role="dialog"]');
  return all.length ? all[all.length - 1] : null;
}

function panelOf(host: HTMLElement): HTMLElement {
  if (host.matches?.('[role="dialog"]')) return host;
  return host.querySelector<HTMLElement>(PANEL_SELECTOR) ?? host;
}

/** Show the line in `host` (replacing an earlier one). Preview with a missing env gets an install button. */
export function mountProvenanceLine(host: HTMLElement, rec: EngineProvenanceRecord): HTMLElement {
  const doc = host.ownerDocument;
  const panel = panelOf(host);
  let line = panel.querySelector<HTMLElement>(`:scope > .${PROVENANCE_LINE_CLASS}`);
  if (!line) {
    line = doc.createElement('div');
    line.className = PROVENANCE_LINE_CLASS;
    line.setAttribute('role', 'status');
    line.style.cssText =
      'position:sticky;bottom:0;flex:0 0 auto;padding:6px 14px;font-size:12px;line-height:1.3;' +
      'background:var(--bg-elevated, #111827);color:var(--text-muted, #94a3b8);' +
      'border-top:1px solid var(--border, rgba(148,163,184,.25));overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    panel.appendChild(line);
  }
  line.textContent = buildProvenanceLine(rec);
  line.dataset.kind = rec.kind;
  line.dataset.toolkit = rec.toolkit;
  line.dataset.tooltip = rec.kind === 'upstream' ? `Upstream call: ${rec.call}` : 'Built-in preview';
  if (rec.kind === 'preview' && rec.install_group) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'hs-prov-install';
    btn.dataset.action = 'install-env';
    btn.dataset.cursor = 'pointer';
    btn.style.cssText = 'margin-left:10px;font-size:12px;';
    btn.textContent = `Install ${rec.install_group} env`;
    btn.addEventListener('click', () => {
      btn.disabled = true;
      void triggerToolkitEnvInstall({
        envGroup: rec.install_group,
        onProgress: (t) => {
          btn.textContent = t.slice(0, 60);
        },
      }).then((res) => {
        btn.textContent = res.ok ? 'Installed, run again' : `Install failed: ${res.error ?? 'unknown'}`.slice(0, 80);
        btn.disabled = res.ok;
      });
    });
    line.appendChild(btn);
  }
  return line;
}

/**
 * Wrap `window.fetch` once: after every toolkit `/run` answer carrying `engine_provenance`, mount the line
 * in the modal that was focused when the request started. Wrapping is transparent to callers.
 */
export function installProvenanceLineHook(win: Window & typeof globalThis = window): void {
  const w = win as Window & { __hsProvHook?: boolean };
  if (w.__hsProvHook) return;
  w.__hsProvHook = true;
  const inner = win.fetch.bind(win);
  win.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const m = RUN_URL.exec(url) ?? JOB_URL.exec(url);
    const isJob = !!m && url.includes('/api/labs/jobs/');
    const host = m ? findHost(win.document) : null;
    const resp = await inner(input, init);
    if (m && host && resp.ok) {
      try {
        const body: unknown = await resp.clone().json();
        const rec = isJob
          ? recordFromLabJob(body)
          : (body as { engine_provenance?: unknown } | null)?.engine_provenance;
        if (isEngineProvenanceRecord(rec) && host.isConnected) mountProvenanceLine(host, rec);
      } catch {
        // Not JSON: the modal shows its own error.
      }
    }
    return resp;
  }) as typeof fetch;
}
