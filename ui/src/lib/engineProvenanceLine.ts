/**
 * One plain provenance line for every toolkit run. The server (`provenance.rs`) attaches
 * `engine_provenance` to every `POST /api/toolkits/<id>/run` and "Run Upstream" answer; this module turns that record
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
  /** What the named package did not compute, when it did not compute everything. */
  readonly note?: string | null;
}

export const PROVENANCE_LINE_CLASS = 'hs-prov-line';

const JOB_URL = /\/api\/labs\/jobs\/([A-Za-z0-9_-]+)$/;
const RUN_URL = /\/api\/toolkits\/([a-z0-9][a-z0-9_-]*)\/run$/;
/** The routes behind the "Run Upstream" buttons (`is_action_path` in provenance.rs). */
const ACTION_URL =
  /\/api\/(?:toolkits\/[a-z0-9][a-z0-9_-]*\/upstream|(?:wave3d|mcmc-sim)\/upstream-run|upstream-(?:sed|dynamics)\/run|upstream-spec\/run-step)$/;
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

/** SED labs whose model data is not installed run part of the package and return no SED. */
function labJobNote(summary: unknown): string | null {
  if (!isRecord(summary)) return null;
  if (summary.upstream_scope === 'cosmology_dust') return 'Cosmology and dust curve only, no SED';
  if (summary.upstream_scope === 'cosmology_sfh') return 'Cosmology and star formation history only, no SED';
  if (summary.fsps_sps_executed === false) return 'Model and priors only, no SED';
  return null;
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
      note: labJobNote(view.summary),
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
    hasOptionalNullableString(v, 'install_group') &&
    hasOptionalNullableString(v, 'note')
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

/** "sep 1.4.1"; for two packages the version text already names both ("yt 4.4.4, trident 1.4.2"). */
function packageText(name: string, version: string | null): string {
  const ver = typeof version === 'string' ? sanitizeField(version) : '';
  return name.includes('+') && ver.includes(' ') ? ver : `${name} ${ver}`.trim();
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
    const named = packageText(pkg || fallbackPkg || safeToolkit || 'unknown package', rec.version);
    const note = typeof rec.note === 'string' ? plainReason(rec.note) : '';
    return `Ran ${named}, upstream code, ${seconds(rec.run_ms)}${note ? `. ${note}` : ''}`;
  }
  const why = typeof rec.reason === 'string' ? plainReason(rec.reason) : '';
  return `Preview: built-in approximation, not the upstream package. Reason: ${why || 'no reason given'}`;
}

const HOST_SELECTOR = '[role="dialog"], .modal-overlay, .modal-backdrop, [class*="-backdrop"], [data-toolkit-id]';
const BACKDROP_SELECTOR = '[role="dialog"], .modal-overlay, .modal-backdrop, [class*="-backdrop"]';
const PANEL_SELECTOR =
  '[role="dialog"], [class*="-dialog"], .modal-card, .modal-content, .studio-modal, [class*="-card"]';

function findHost(doc: Document): HTMLElement | null {
  const active = doc.activeElement as HTMLElement | null;
  // Closed labs stay in the page: without focus to go by, only a dialog on screen can have started the run.
  const all = Array.from(doc.querySelectorAll<HTMLElement>('[role="dialog"]')).filter(
    (d) => d.checkVisibility?.({ visibilityProperty: true }) ?? true,
  );
  const near = (active?.closest?.(HOST_SELECTOR) as HTMLElement | null) ?? (all.length ? all[all.length - 1] : null);
  // Some labs rebuild their dialog on every render; the backdrop around it stays.
  return (near?.parentElement?.closest?.(BACKDROP_SELECTOR) as HTMLElement | null) ?? near;
}

/** The card. In half the labs the full-screen backdrop is the dialog and the card its only child. */
function panelOf(host: HTMLElement): HTMLElement {
  const dialog = host.matches?.('[role="dialog"]')
    ? host
    : (host.querySelector<HTMLElement>('[role="dialog"]') ?? host.querySelector<HTMLElement>(PANEL_SELECTOR) ?? host);
  const content = Array.from(dialog.children ?? []).filter(
    (c) => c.tagName !== 'STYLE' && !c.classList?.contains(PROVENANCE_LINE_CLASS),
  );
  return content.length === 1 && /^(DIV|SECTION|FORM|MAIN|ARTICLE)$/.test(content[0].tagName)
    ? (content[0] as HTMLElement)
    : dialog;
}

const FAILED_CLASS = 'hs-last-run-failed';
const FAILED_TEXT = 'The last run failed. What is still shown is from an earlier run, so it cannot be saved.';
/** Buttons that save or copy a result: "Export CSV", "JSON", "Copy", "run_galax.py", "inlist & Scripts". */
const SAVES_RESULT = /export|download|copy|csv|json|latex|scripts?\b|\.[a-z]\w{1,6}\b/i;
/** Newest run per lab: a slow, replaced run must not mark the result that came after it. */
const latestRun = new WeakMap<HTMLElement, symbol>();

/** A lab keeps its last good result when a run fails. Say so, and dim it (studio.css). */
function markRunFailed(host: HTMLElement): void {
  const line = host.querySelector<HTMLElement>(`.${PROVENANCE_LINE_CLASS}`);
  if (!line) return; // no result yet: the lab shows its own error
  host.classList.add(FAILED_CLASS);
  line.textContent = FAILED_TEXT;
  line.dataset.tooltip = FAILED_TEXT;
  // After the lab has drawn its own error. Files are named after the new settings but hold the old numbers.
  setTimeout(() => {
    if (!host.classList.contains(FAILED_CLASS)) return;
    host.querySelectorAll<HTMLButtonElement>('button:not([role="tab"]):not(:disabled)').forEach((btn) => {
      const text = btn.textContent ?? '';
      if (!SAVES_RESULT.test(text) || /upload/i.test(text)) return;
      btn.disabled = true;
      btn.dataset.heldByFailedRun = '';
    });
  }, 0);
}

function clearRunFailed(host: HTMLElement): void {
  host.classList.remove(FAILED_CLASS);
  host.querySelectorAll<HTMLButtonElement>('button[data-held-by-failed-run]').forEach((btn) => {
    btn.disabled = false;
    delete btn.dataset.heldByFailedRun;
  });
}

const watched = new WeakMap<HTMLElement, MutationObserver>();

/** Labs that rebuild their markup drop the line with it: put it back while the lab is open. */
function keepLine(host: HTMLElement, rec: EngineProvenanceRecord): void {
  watched.get(host)?.disconnect();
  if (typeof MutationObserver === 'undefined') return;
  const obs = new MutationObserver(() => {
    if (!host.isConnected) {
      obs.disconnect();
    } else if (!host.querySelector(`.${PROVENANCE_LINE_CLASS}`)) {
      mountProvenanceLine(host, rec);
      if (host.classList.contains(FAILED_CLASS)) markRunFailed(host);
      keepLine(host, rec);
    }
  });
  obs.observe(host, { childList: true });
  const panel = panelOf(host);
  if (panel !== host) obs.observe(panel, { childList: true });
  if (panel.parentElement && panel.parentElement !== host) obs.observe(panel.parentElement, { childList: true });
  watched.set(host, obs);
}

/** Engine of the numbers a `/run` answer puts on screen, for a lab's header badge and exports. */
export function engineModeOf(answer: unknown): 'upstream' | 'analytical_preview' {
  const rec = isRecord(answer) ? answer.engine_provenance : null;
  return isRecord(rec) && rec.kind === 'upstream' ? 'upstream' : 'analytical_preview';
}

const RUN_EVENT = 'hs:engine-run';

/** Call `fn` with the record of every `/run` answer of `toolkit` (bar ids "galpy", "pynbody" are short forms). */
export function onEngineRun(toolkit: string, fn: (rec: EngineProvenanceRecord) => void): () => void {
  const listener = (e: Event): void => {
    const rec = (e as CustomEvent<EngineProvenanceRecord>).detail;
    if (rec.toolkit === toolkit || rec.toolkit.startsWith(`${toolkit}-`)) fn(rec);
  };
  document.addEventListener(RUN_EVENT, listener);
  return () => document.removeEventListener(RUN_EVENT, listener);
}

/** "Upstream (sep 1.4.1)" when the package made the numbers on screen, null otherwise. */
export function ranLabel(rec: EngineProvenanceRecord): string | null {
  return rec.kind === 'upstream' ? `Upstream (${packageText(rec.package || rec.toolkit, rec.version)})` : null;
}

/**
 * " (built-in)" for an answer field the package did not compute, " (<definition>)" where the package defines it
 * differently, else "". `show_package_values` in api_helpers.rs fills both lists; a preview has neither.
 */
export function quantityNote(answer: unknown, field: string): string {
  if (!isRecord(answer)) return '';
  const { builtin_quantities: builtin, conventions } = answer;
  if (isRecord(builtin) && Object.hasOwn(builtin, field)) return ' (built-in)';
  const definition = isRecord(conventions) && Object.hasOwn(conventions, field) ? conventions[field] : null;
  return typeof definition === 'string' ? ` (${sanitizeInline(definition)})` : '';
}

/** Put that note behind every label that names its answer field in `data-quantity`. */
export function markQuantities(root: ParentNode | null | undefined, answer: unknown): void {
  root?.querySelectorAll<HTMLElement>('[data-quantity]').forEach((label) => {
    label.querySelector('.hs-quantity-note')?.remove();
    const text = quantityNote(answer, label.dataset.quantity ?? '');
    if (!text) return;
    const note = label.ownerDocument.createElement('span');
    note.className = 'hs-quantity-note';
    note.textContent = text;
    label.appendChild(note);
  });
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
  // The line is one row, so a long reason is cut: the tooltip has all of it.
  line.dataset.tooltip =
    rec.kind === 'upstream'
      ? `Upstream call: ${safeCall || safeToolkit || 'unknown'}`
      : buildProvenanceLine(rec);
  if (rec.kind === 'preview' && isSafeInstallGroup(rec.install_group)) {
    const envGroup = rec.install_group;
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'hs-prov-install';
    btn.dataset.action = 'install-env';
    btn.dataset.cursor = 'pointer';
    btn.style.cssText = 'margin-left:10px;min-height:24px;padding:0 8px;font-size:12px;';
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
 * Wrap `window.fetch` once: after every toolkit `/run` or "Run Upstream" answer carrying `engine_provenance`, mount the line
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
    const m = runMatch ?? jobMatch ?? ACTION_URL.exec(pathname);
    const isJob = jobMatch !== null;
    const host = m && win.document ? findHost(win.document) : null;
    const run = Symbol('run');
    if (runMatch && host) latestRun.set(host, run);
    const failed = (): void => {
      if (runMatch && host && latestRun.get(host) === run) markRunFailed(host);
    };
    let resp: Response;
    try {
      resp = await inner(input, init);
    } catch (err) {
      if ((err as Error | null)?.name !== 'AbortError') failed();
      throw err;
    }
    if (resp && !resp.ok) failed();
    if (m && resp?.ok) {
      try {
        const body: unknown = await resp.clone().json();
        const rec = isJob
          ? recordFromLabJob(body)
          : isRecord(body) && Object.hasOwn(body, 'engine_provenance')
            ? body.engine_provenance
            : null;
        if (host?.isConnected && isEngineProvenanceRecord(rec)) {
          if (latestRun.get(host) === run || !runMatch) clearRunFailed(host);
          mountProvenanceLine(host, rec);
          keepLine(host, rec);
        }
        if (runMatch && isEngineProvenanceRecord(rec)) {
          win.document.dispatchEvent(new CustomEvent(RUN_EVENT, { detail: rec }));
        }
      } catch {
        // Not JSON: the modal shows its own error.
      }
    }
    return resp;
  }) as typeof fetch;
}
