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

const JOB_URL = /\/api\/labs\/jobs\/([A-Za-z0-9_-]+)$/;
const RUN_URL = /\/api\/toolkits\/([a-z0-9][a-z0-9_-]*)\/run$/;
const INSTALL_GROUP_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function sanitizeInline(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? ' ' : raw[i];
  }
  return out.replace(/[\s\u00a0]+/g, ' ').trim();
}

function hasOptionalNullableString(r: Record<string, unknown>, key: string): boolean {
  if (!Object.hasOwn(r, key)) return true;
  const val = r[key];
  return val === null || val === undefined || typeof val === 'string';
}

function isSafeInstallGroup(v: unknown): v is string {
  return typeof v === 'string' && INSTALL_GROUP_RE.test(v);
}

/** Record for a finished lab-framework job (`GET /api/labs/jobs/<id>`): upstream only with an engine step. */
export function recordFromLabJob(view: unknown): EngineProvenanceRecord | null {
  if (!isRecord(view) || !Object.hasOwn(view, 'job') || !isRecord(view.job)) return null;
  const job = view.job;
  if (
    !Object.hasOwn(job, 'status') ||
    job.status !== 'succeeded' ||
    !Object.hasOwn(job, 'toolkit') ||
    typeof job.toolkit !== 'string'
  ) {
    return null;
  }
  const toolkit = sanitizeInline(job.toolkit);
  if (!toolkit) return null;
  const createdMs =
    Object.hasOwn(job, 'created_ms') && typeof job.created_ms === 'number' && Number.isFinite(job.created_ms)
      ? job.created_ms
      : null;
  const finishedMs =
    Object.hasOwn(job, 'finished_ms') && typeof job.finished_ms === 'number' && Number.isFinite(job.finished_ms)
      ? job.finished_ms
      : null;
  const run_ms = createdMs !== null && finishedMs !== null ? Math.max(0, finishedMs - createdMs) : 0;

  const engines = Object.hasOwn(view, 'engines') && Array.isArray(view.engines) ? view.engines : [];
  for (const item of engines) {
    if (!isRecord(item) || !Object.hasOwn(item, 'package') || typeof item.package !== 'string') continue;
    const pkg = sanitizeInline(item.package);
    if (!pkg) continue;
    const rawVersion = Object.hasOwn(item, 'version') && typeof item.version === 'string' ? sanitizeInline(item.version) : '';
    const version = rawVersion || null;
    return {
      kind: 'upstream',
      toolkit,
      package: pkg,
      version,
      call: `${pkg} ${version ?? ''}`.trim(),
      run_ms,
      reason: null,
      install_group: null,
    };
  }
  return {
    kind: 'preview',
    toolkit,
    package: null,
    version: null,
    call: 'built-in preview',
    run_ms,
    reason: 'the job recorded no upstream engine',
    install_group: null,
  };
}

export function isEngineProvenanceRecord(v: unknown): v is EngineProvenanceRecord {
  if (!isRecord(v)) return false;
  if (
    !Object.hasOwn(v, 'kind') ||
    !Object.hasOwn(v, 'toolkit') ||
    !Object.hasOwn(v, 'call') ||
    !Object.hasOwn(v, 'run_ms')
  ) {
    return false;
  }
  return (
    (v.kind === 'upstream' || v.kind === 'preview') &&
    typeof v.toolkit === 'string' &&
    v.toolkit.trim().length > 0 &&
    typeof v.call === 'string' &&
    typeof v.run_ms === 'number' &&
    Number.isFinite(v.run_ms) &&
    hasOptionalNullableString(v, 'package') &&
    hasOptionalNullableString(v, 'version') &&
    hasOptionalNullableString(v, 'reason') &&
    hasOptionalNullableString(v, 'install_group')
  );
}

function seconds(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
  return `${(safeMs / 1000).toFixed(safeMs < 9950 ? 1 : 0)} s`;
}

function sanitizeField(raw: string): string {
  return sanitizeInline(raw.replace(/[|\u00b7\u2022]+/g, ' '));
}

function plainReason(reason: string): string {
  if (typeof reason !== 'string') return '';
  return sanitizeField(reason)
    .replace(/[.\s]+$/, '')
    .trim();
}

/** The sentence for a record. Never says upstream for a preview. */
export function buildProvenanceLine(rec: EngineProvenanceRecord): string {
  if (!isRecord(rec)) {
    return 'Preview: built-in approximation, not the upstream package. Reason: no reason given';
  }
  const safeToolkit = typeof rec.toolkit === 'string' ? sanitizeField(rec.toolkit) : '';
  if (rec.kind === 'upstream') {
    const pkg = typeof rec.package === 'string' ? sanitizeField(rec.package) : '';
    const fallbackPkg = safeToolkit ? sanitizeField(getToolkitById(safeToolkit)?.upstreamPackage ?? '') : '';
    const name = pkg || fallbackPkg || safeToolkit || 'unknown package';
    const verText = typeof rec.version === 'string' ? sanitizeField(rec.version) : '';
    const ver = verText ? ` ${verText}` : '';
    return `Ran ${name}${ver}, upstream code, ${seconds(rec.run_ms)}`;
  }
  const why = typeof rec.reason === 'string' ? plainReason(rec.reason) : '';
  return `Preview: built-in approximation, not the upstream package. Reason: ${why || 'no reason given'}`;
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
  const safeToolkit = typeof rec.toolkit === 'string' ? sanitizeInline(rec.toolkit) : '';
  const safeCall = typeof rec.call === 'string' ? sanitizeInline(rec.call) : '';
  line.textContent = buildProvenanceLine(rec);
  line.dataset.kind = rec.kind;
  line.dataset.toolkit = safeToolkit;
  line.dataset.tooltip =
    rec.kind === 'upstream'
      ? `Upstream call: ${safeCall || safeToolkit || 'unknown'}`
      : 'Built-in preview';
  if (rec.kind === 'preview' && isSafeInstallGroup(rec.install_group)) {
    const envGroup = rec.install_group;
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'hs-prov-install';
    btn.dataset.action = 'install-env';
    btn.dataset.cursor = 'pointer';
    btn.style.cssText = 'margin-left:10px;font-size:12px;';
    btn.textContent = `Install ${envGroup} env`;
    btn.addEventListener('click', () => {
      btn.disabled = true;
      void triggerToolkitEnvInstall({
        envGroup,
        onProgress: (t) => {
          btn.textContent = typeof t === 'string' ? sanitizeInline(t).slice(0, 60) : '';
        },
      })
        .then((res) => {
          const errText =
            typeof res.error === 'string' ? sanitizeInline(res.error) || 'unknown' : 'unknown';
          btn.textContent = res.ok ? 'Installed, run again' : `Install failed: ${errText}`.slice(0, 80);
          btn.disabled = res.ok;
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? sanitizeInline(err.message) : 'unknown';
          btn.textContent = `Install failed: ${msg || 'unknown'}`.slice(0, 80);
          btn.disabled = false;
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
  if (!win || typeof win.fetch !== 'function') return;
  const w = win as Window & { __hsProvHook?: boolean };
  if (w.__hsProvHook) return;
  w.__hsProvHook = true;
  const inner = win.fetch.bind(win);
  win.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input && typeof (input as Request).url === 'string'
            ? (input as Request).url
            : '';
    const pathname = url.split(/[?#]/, 1)[0];
    const runMatch = RUN_URL.exec(pathname);
    const jobMatch = runMatch ? null : JOB_URL.exec(pathname);
    const m = runMatch ?? jobMatch;
    const isJob = jobMatch !== null;
    const host = m && win.document ? findHost(win.document) : null;
    const resp = await inner(input, init);
    if (m && host && resp?.ok) {
      try {
        const body: unknown = await resp.clone().json();
        const rec = isJob
          ? recordFromLabJob(body)
          : isRecord(body) && Object.hasOwn(body, 'engine_provenance')
            ? body.engine_provenance
            : null;
        if (isEngineProvenanceRecord(rec) && host.isConnected) mountProvenanceLine(host, rec);
      } catch {
        // Not JSON: the modal shows its own error.
      }
    }
    return resp;
  }) as typeof fetch;
}
