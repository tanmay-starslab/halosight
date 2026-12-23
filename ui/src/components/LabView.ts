/**
 * Shared lab view, driven by a toolkit manifest (`toolkits/<id>/toolkit.toml`).
 *
 * Mounts into any container (a toolkit window tab, a pop-out). Left: inputs and the options
 * form (beginner/advanced). Centre: typed results (tables, figures). Bottom: the job with
 * progress, cancel, messages, the full log and exports. The header badge names the package and
 * version that actually ran, taken from the job's engine record.
 */
import { buildCsvContent, downloadTextFile, triggerBlobDownload } from '../lib/exportUtils';
import { installBackendPackage, installFailureLine } from '../lib/backendInstall';
import {
  TERMINAL_STATUSES,
  checkOption,
  defaultOptions,
  engineBadgeText,
  formatCell,
  isOptionVisible,
  labApi,
  newSessionId,
  type LabEngineStatus,
  type LabInputSpec,
  type LabJobView,
  type LabManifest,
  type LabSession,
  type LabTable,
  type LabValue,
} from '../lib/labClient';
import { escapeHtml, formatInlineLatexHtml, formatMathHtml } from '../utils/mathFormat';
import { settingsStore } from '../state/settingsStore';
import { store } from '../state/store';
import type { CosmicObject } from '../types';

export interface LabViewOptions {
  onNotify?: (msg: string, sub?: string) => void;
  /** Opens the built-in (Rust) kernel view of the same toolkit. */
  onOpenBuiltin?: () => void;
  /** Optional override for the active object (defaults to `store.get().activeObject`). */
  getSelectedObject?: () => CosmicObject | null | undefined;
}

export interface SelectedObjectResolution {
  supported: boolean;
  ref: string | null;
  name: string | null;
  reason: string;
}

const KNOWN_FILE_EXT_RE =
  /\.(?:hdf5|h5|hf5|cgs-snap|cgs1|fits|fit|fts|csv|tsv|dat|data|txt|asc|ascii|in|ini|cfg|toml|yaml|yml|param|feedme|json|npz|npy|std|tipsy|athdf|athinput|db|sqlite|sqlite3|f26|xcm|pha|ski|xml|list|enzo|ecsv|tab|ipac|tbl|nml|inp|gz|tar|zip)$/i;

const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const URI_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]+:/;

function validateLocalSnapshotPath(
  raw: unknown,
  label: string,
): { ok: true; stripped: string; baseName: string; hasTrailingSlash: boolean } | { ok: false; reason: string } {
  if (typeof raw !== 'string') {
    return { ok: false, reason: `${label} is remote-only without a local snapshot path` };
  }
  if (raw.includes('\0')) {
    return { ok: false, reason: 'Selected object path is invalid' };
  }
  const rawPath = raw.trim();
  if (!rawPath) {
    return { ok: false, reason: `${label} is remote-only without a local snapshot path` };
  }
  if (URI_SCHEME_RE.test(rawPath) || URI_PREFIX_RE.test(rawPath)) {
    return {
      ok: false,
      reason: `${label} is an uploaded, demo, or remote source without a local filesystem path`,
    };
  }
  if (rawPath.startsWith('-') || /^(?:\/\/|\\\\)/.test(rawPath)) {
    return { ok: false, reason: 'Selected object path is invalid' };
  }
  if (rawPath.startsWith('~') && !rawPath.startsWith('~/')) {
    return { ok: false, reason: `${label} does not have a valid local filesystem path` };
  }
  const hasTrailingSlash = /[\\/]$/.test(rawPath);
  const stripped = rawPath.replace(/[\\/]+$/, '');
  const isAbsoluteLocal =
    /^\/[^/]/.test(stripped) || /^~\/.+/.test(stripped) || /^[A-Za-z]:[\\/].+/.test(stripped);
  if (!isAbsoluteLocal) {
    return { ok: false, reason: `${label} does not have an absolute local filesystem path` };
  }
  const segments = stripped.split(/[\\/]/);
  if (segments.some((seg) => seg === '..')) {
    return { ok: false, reason: "Selected object path cannot contain '..'" };
  }
  const baseName = segments[segments.length - 1] ?? '';
  if (!baseName || baseName === '.' || baseName.startsWith('-')) {
    return { ok: false, reason: 'Selected object path is invalid' };
  }
  return { ok: true, stripped, baseName, hasTrailingSlash };
}

export function inputAcceptsDirectory(
  manifest: Pick<LabManifest, 'input_kind' | 'accepts_directory' | 'inputs'>,
  spec: LabInputSpec,
): boolean {
  if (spec.input_kind === 'file') return false;
  if (spec.accepts_directory || spec.input_kind === 'directory' || spec.kind === 'directory') {
    return true;
  }
  return Boolean(
    (manifest.accepts_directory || manifest.input_kind === 'directory') &&
      manifest.inputs.length === 1 &&
      spec.extensions.length === 0,
  );
}

/**
 * Determine whether the currently selected object exposes a local snapshot path compatible
 * with a lab input slot. Never fabricates paths for remote-only catalog entries or accepts
 * virtual URIs / bare labels.
 */
export function resolveSelectedObjectForSlot(
  manifest: Pick<LabManifest, 'input_kind' | 'accepts_directory' | 'inputs'>,
  spec: LabInputSpec,
  obj: CosmicObject | null | undefined,
): SelectedObjectResolution {
  if (!obj) {
    return { supported: false, ref: null, name: null, reason: 'No object is currently selected' };
  }
  const label = obj.name?.trim() || 'Selected object';
  const validated = validateLocalSnapshotPath(obj.hdf5Path, label);
  if (!validated.ok) {
    return { supported: false, ref: null, name: null, reason: validated.reason };
  }
  const { stripped, baseName, hasTrailingSlash } = validated;

  const acceptsDir = inputAcceptsDirectory(manifest, spec);
  const looksLikeFile = KNOWN_FILE_EXT_RE.test(baseName);
  const lower = baseName.toLowerCase();
  const extMatch =
    spec.extensions.length === 0 || spec.extensions.some((ext) => lower.endsWith(ext.toLowerCase()));

  if (acceptsDir && spec.extensions.length === 0) {
    if (looksLikeFile) {
      return {
        supported: false,
        ref: null,
        name: null,
        reason: `${baseName} is a file, not a directory`,
      };
    }
    return {
      supported: true,
      ref: `path:${stripped}`,
      name: baseName,
      reason: `Use local directory ${baseName}`,
    };
  }

  if (acceptsDir) {
    if (hasTrailingSlash && looksLikeFile) {
      return {
        supported: false,
        ref: null,
        name: null,
        reason: `${baseName} is a file, not a directory`,
      };
    }
    if (!looksLikeFile || extMatch) {
      return {
        supported: true,
        ref: `path:${stripped}`,
        name: baseName,
        reason: `Use selected object ${baseName}`,
      };
    }
    return {
      supported: false,
      ref: null,
      name: null,
      reason: `${baseName} does not match ${spec.extensions.join(', ')}`,
    };
  }

  if (hasTrailingSlash) {
    return {
      supported: false,
      ref: null,
      name: null,
      reason: `${baseName} is a directory, not a file`,
    };
  }
  if (!extMatch) {
    return {
      supported: false,
      ref: null,
      name: null,
      reason: `${baseName} does not match ${spec.extensions.join(', ')}`,
    };
  }
  return {
    supported: true,
    ref: `path:${stripped}`,
    name: baseName,
    reason: `Use local file ${baseName}`,
  };
}

let nextLabViewId = 1;

const POLL_MS = 1000;

function injectLabStyles(): void {
  if (typeof document === 'undefined' || document.querySelector('style[data-lab-view-style]')) return;
  const style = document.createElement('style');
  style.setAttribute('data-lab-view-style', '1');
  style.textContent = `
    .lab-view { display: flex; flex-direction: column; gap: 12px; min-width: 0; color: var(--text-primary, #f1f5f9); font-size: 12px; }
    .lab-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .lab-head .lab-spacer { flex: 1; }
    .lab-badge { display: inline-flex; align-items: center; min-height: 24px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--border-subtle, rgba(148,163,184,0.3)); font-weight: 600; }
    .lab-badge[data-state="upstream"] { border-color: #15803d; color: var(--text-primary, #f1f5f9); }
    .lab-badge[data-state="missing"] { border-color: #b45309; }
    .lab-body { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 14px; }
    @media (max-width: 860px) { .lab-body { grid-template-columns: 1fr; } }
    .lab-side { display: flex; flex-direction: column; gap: 10px; padding: 12px; border-radius: 8px; background: var(--bg-surface, rgba(15,23,42,0.5)); border: 1px solid var(--border-subtle, rgba(148,163,184,0.2)); }
    .lab-section { font-size: 11px; font-weight: 700; color: var(--text-secondary, #94a3b8); margin: 4px 0 0; }
    .lab-field { display: flex; flex-direction: column; gap: 4px; color: var(--text-secondary, #cbd5e1); }
    .lab-field.lab-check { flex-direction: row; align-items: center; gap: 8px; min-height: 24px; }
    .lab-field input[type="number"], .lab-field input[type="text"], .lab-field select { width: 100%; min-height: 28px; padding: 4px 8px; border-radius: 6px; border: 1px solid var(--border-subtle, rgba(148,163,184,0.28)); background: var(--bg-panel, #0f172a); color: var(--text-primary, #f8fafc); font-size: 12px; }
    .lab-field input[type="checkbox"] { width: 16px; height: 16px; margin: 0; }
    .lab-field[data-invalid="1"] input { border-color: #dc2626; }
    .lab-field .lab-err { color: #f87171; font-size: 11px; }
    .lab-file { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
    .lab-file-name { font-family: var(--font-mono, monospace); color: var(--text-primary, #f8fafc); word-break: break-all; }
    .lab-obj-note { font-size: 11px; color: var(--text-secondary, #94a3b8); line-height: 1.35; }
    [data-theme='light'] .lab-obj-note { color: var(--text-secondary, #4b4b4b); }
    .lab-btn { min-height: 28px; min-width: 24px; padding: 4px 12px; border-radius: 6px; border: 1px solid var(--border-subtle, rgba(148,163,184,0.3)); background: var(--bg-elevated, #1e293b); color: var(--text-primary, #f8fafc); font-size: 12px; font-weight: 600; cursor: pointer; }
    [data-theme='light'] .lab-btn:not(.lab-btn-primary) { background: var(--bg-elevated, #f4f4f4); color: var(--text-primary, #171717); }
    .lab-btn:disabled { opacity: 0.55; cursor: default; }
    .lab-btn-primary { background: #0369a1; border-color: #0369a1; color: #ffffff; }
    .lab-btn:focus-visible, .lab-field input:focus-visible, .lab-field select:focus-visible { outline: 2px solid var(--accent-primary-text, #38bdf8); outline-offset: 2px; }
    .lab-actions { display: flex; gap: 8px; flex-wrap: wrap; }
    .lab-results { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
    .lab-card { padding: 10px 12px; border-radius: 8px; background: var(--bg-surface, rgba(15,23,42,0.5)); border: 1px solid var(--border-subtle, rgba(148,163,184,0.2)); min-width: 0; }
    .lab-card-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; font-weight: 600; }
    .lab-card-head .lab-spacer { flex: 1; }
    .lab-table-wrap { overflow: auto; max-height: 280px; }
    .lab-table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
    .lab-table th, .lab-table td { padding: 4px 8px; border-bottom: 1px solid var(--border-subtle, rgba(148,163,184,0.18)); text-align: left; white-space: nowrap; }
    .lab-table th { color: var(--text-secondary, #94a3b8); font-weight: 600; position: sticky; top: 0; background: var(--bg-surface, #111827); }
    .lab-figure img { max-width: min(100%, 620px); height: auto; display: block; background: #ffffff; border-radius: 4px; }
    .lab-empty { color: var(--text-secondary, #94a3b8); padding: 24px 8px; text-align: center; }
    .lab-drawer { padding: 10px 12px; border-radius: 8px; background: var(--bg-surface, rgba(15,23,42,0.5)); border: 1px solid var(--border-subtle, rgba(148,163,184,0.2)); display: flex; flex-direction: column; gap: 8px; }
    .lab-progress { height: 6px; border-radius: 3px; background: var(--border-subtle, rgba(148,163,184,0.2)); overflow: hidden; }
    .lab-progress > div { height: 100%; background: var(--accent-primary-text, #38bdf8); transition: width 0.3s; }
    .lab-progress[data-indeterminate="1"] > div { width: 30%; animation: lab-indet 1.2s linear infinite; }
    @keyframes lab-indet { from { margin-left: -30%; } to { margin-left: 100%; } }
    @media (prefers-reduced-motion: reduce) { .lab-progress[data-indeterminate="1"] > div { animation: none; width: 100%; opacity: 0.5; } }
    .lab-log { max-height: 160px; overflow: auto; margin: 0; padding: 8px; border-radius: 6px; background: var(--bg-panel, #0b1220); font-family: var(--font-mono, monospace); font-size: 11px; white-space: pre-wrap; }
    .lab-error { color: #f87171; }
    [data-theme='light'] .lab-error, [data-theme='light'] .lab-field .lab-err { color: #b91c1c; }
    .lab-error .lab-btn { margin-left: 8px; }
    .lab-pre { max-height: 140px; overflow: auto; margin: 4px 0 0; padding: 6px; border-radius: 6px; background: var(--bg-panel, #0b1220); font-family: var(--font-mono, monospace); font-size: 11px; white-space: pre; }
  `;
  document.head.appendChild(style);
}

export class LabView {
  readonly el: HTMLElement;
  private manifest: LabManifest | null = null;
  private engine: LabEngineStatus | null = null;
  private session: LabSession;
  private sid: string;
  private jobView: LabJobView | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private recent: { id: string; title: string | null; updated_ms: number }[] = [];
  private busy = false;
  private installing = false;
  private installLog = '';
  private loadError: string | null = null;
  private renderedArtifactsFor: string | null = null;
  private resultsRenderSeq = 0;
  private loadSeq = 0;
  private pollSeq = 0;
  private recentLoadSeq = 0;
  private sessionSwitchSeq = 0;
  private objectUrls: string[] = [];
  private destroyed = false;
  private unsubscribeStore: (() => void) | null = null;
  private readonly viewId = nextLabViewId++;
  /** Kept across re-renders so figures and tables are not fetched again on every option change. */
  private readonly resultsEl: HTMLElement;

  constructor(
    private readonly toolkit: string,
    private readonly opts: LabViewOptions = {},
  ) {
    injectLabStyles();
    this.el = document.createElement('div');
    this.el.className = 'lab-view';
    this.el.dataset.labToolkit = toolkit;
    this.sid = this.storedSessionId() ?? newSessionId();
    // A new session starts in the app-wide Guided/Advanced mode; the lab's own switch then overrides it.
    this.session = { toolkit, inputs: {}, options: {}, jobs: [], advanced: settingsStore.get().experienceMode === 'advanced' };
    this.resultsEl = document.createElement('section');
    this.resultsEl.className = 'lab-results';
    this.resultsEl.setAttribute('aria-live', 'polite');
    if (!this.opts.getSelectedObject) {
      this.unsubscribeStore = store.subscribe((_state, changed) => {
        if (!this.destroyed && this.manifest && changed.has('activeObject')) {
          this.render();
        }
      });
    }
  }

  private storageKey(): string {
    return `halosight.lab.${this.toolkit}.session`;
  }

  private storedSessionId(): string | null {
    try {
      return localStorage.getItem(this.storageKey());
    } catch {
      return null;
    }
  }

  /** Load the manifest, the engine status and the last session, then render. */
  async load(): Promise<void> {
    if (this.destroyed) return;
    const seq = ++this.loadSeq;
    this.recentLoadSeq += 1;
    const sidAtLoad = this.sid;
    this.render();
    try {
      const res = await labApi.getLab(this.toolkit);
      if (this.destroyed || seq !== this.loadSeq) return;
      const manifest = res?.manifest;
      if (
        !manifest ||
        typeof manifest !== 'object' ||
        !manifest.upstream ||
        typeof manifest.upstream.package !== 'string' ||
        !Array.isArray(manifest.inputs) ||
        !Array.isArray(manifest.options) ||
        !Array.isArray(manifest.actions)
      ) {
        throw new Error('Invalid lab manifest');
      }
      this.manifest = manifest;
      this.engine = res?.engine ?? null;
      this.session.options = defaultOptions(manifest);
      // A new session exists only in this view until it is saved; asking for it logs a 404.
      const saved = this.storedSessionId() === sidAtLoad ? await labApi.getSession(sidAtLoad).catch(() => null) : null;
      if (this.destroyed || seq !== this.loadSeq) return;
      if (saved && saved.toolkit === this.toolkit && this.sid === sidAtLoad) this.applySession(saved);
      const recent = await labApi.sessions(this.toolkit).catch(() => []);
      if (this.destroyed || seq !== this.loadSeq) return;
      this.recent = Array.isArray(recent) ? recent.filter((r) => r && typeof r.id === 'string') : [];
      this.loadError = null;
    } catch (e) {
      if (this.destroyed || seq !== this.loadSeq) return;
      this.loadError = e instanceof Error ? e.message : String(e);
    }
    if (this.destroyed || seq !== this.loadSeq) return;
    this.render();
    const last = this.session.jobs[this.session.jobs.length - 1];
    if (typeof last === 'string' && last) void this.poll(last);
  }

  private applySession(s: LabSession): void {
    const m = this.manifest;
    if (!m || !s || typeof s !== 'object') return;
    const opts = defaultOptions(m);
    const savedOpts = s.options && typeof s.options === 'object' && !Array.isArray(s.options) ? s.options : {};
    for (const o of m.options) {
      const v = savedOpts[o.id];
      if (v !== undefined && checkOption(o, v) === null) opts[o.id] = v;
    }
    const cleanInputs: LabSession['inputs'] = {};
    if (s.inputs && typeof s.inputs === 'object' && !Array.isArray(s.inputs)) {
      for (const [k, raw] of Object.entries(s.inputs)) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        if (typeof raw.ref !== 'string' || typeof raw.name !== 'string') continue;
        const entry: LabSession['inputs'][string] = { ref: raw.ref, name: raw.name };
        if (typeof raw.bytes === 'number' && Number.isFinite(raw.bytes) && raw.bytes >= 0) {
          entry.bytes = raw.bytes;
        }
        if (Array.isArray(raw.preview)) {
          entry.preview = raw.preview.filter((line): line is string => typeof line === 'string');
        }
        cleanInputs[k] = entry;
      }
    }
    this.session = {
      toolkit: this.toolkit,
      title: typeof s.title === 'string' ? s.title : undefined,
      inputs: cleanInputs,
      options: opts,
      jobs: Array.isArray(s.jobs) ? s.jobs.filter((j): j is string => typeof j === 'string' && j.length > 0).slice(-20) : [],
      advanced: s.advanced === true,
    };
  }

  private scheduleSave(): void {
    if (this.destroyed) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      if (this.destroyed) return;
      const first = Object.values(this.session.inputs)[0];
      Object.assign(this.session, {
        title: first && typeof first.name === 'string' ? first.name : this.session.title ?? 'Untitled',
      });
      void labApi.saveSession(this.sid, this.session).catch(() => undefined);
      try {
        localStorage.setItem(this.storageKey(), this.sid);
      } catch {
        // storage unavailable: the session still lives on the server
      }
    }, 400);
  }

  private revokeObjectUrls(): void {
    for (const url of this.objectUrls) {
      URL.revokeObjectURL(url);
    }
    this.objectUrls = [];
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;
    this.loadSeq += 1;
    this.pollSeq += 1;
    this.recentLoadSeq += 1;
    this.sessionSwitchSeq += 1;
    this.resultsRenderSeq += 1;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.revokeObjectUrls();
    this.el.remove();
  }

  // ------------------------------------------------------------ rendering

  private render(): void {
    if (this.destroyed) return;
    const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    const focused = active && this.el.contains(active) ? active.dataset?.labOpt : undefined;
    this.renderInner();
    if (focused) {
      Array.from(this.el.querySelectorAll<HTMLElement>('[data-lab-opt]'))
        .find((el) => el.dataset.labOpt === focused)
        ?.focus();
    }
  }

  private renderInner(): void {
    const m = this.manifest;
    if (!m) {
      // The built-in tabs need no toolkits/ folder, so offer them when the upstream lab cannot load.
      const builtin = this.opts.onOpenBuiltin
        ? '<button type="button" class="lab-btn" data-lab-builtin data-tooltip="Built-in HaloSight kernel">Built-in (HaloSight)</button>'
        : '';
      this.el.innerHTML = this.loadError
        ? `<div class="lab-card lab-error" role="alert">Lab unavailable: ${escapeHtml(this.loadError)}${builtin}</div>`
        : '<div class="lab-empty">Loading lab</div>';
      this.el.querySelector('[data-lab-builtin]')?.addEventListener('click', () => this.opts.onOpenBuiltin?.());
      return;
    }
    const steps = this.jobView?.engines ?? [];
    const badge = engineBadgeText(steps, this.engine, m.upstream.package);
    const badgeState = steps.length || this.engine?.available ? 'upstream' : 'missing';
    const recentOpts = this.recent
      .map((r) => `<option value="${escapeHtml(r.id)}" ${r.id === this.sid ? 'selected' : ''}>${escapeHtml(r.title || r.id)}</option>`)
      .join('');
    const canInstall = !this.engine?.available && !!m.upstream.backend_id;
    this.el.innerHTML = `
      <div class="lab-head">
        <span class="lab-badge" data-state="${badgeState}" data-lab-badge data-tooltip="${escapeHtml(
          steps.length ? steps.map((s) => `${s.step}: ${s.package} ${s.version}`).join('; ') : `Interpreter: ${this.engine?.python ?? 'unknown'}`,
        )}">${escapeHtml(badge)}</span>
        ${canInstall ? `<button type="button" class="lab-btn" data-lab-install ${this.installing ? 'disabled' : ''}>${this.installing ? 'Installing' : `Install ${escapeHtml(m.upstream.package)}`}</button>` : ''}
        ${this.opts.onOpenBuiltin ? `<button type="button" class="lab-btn" data-lab-builtin data-tooltip="${escapeHtml(`Built-in HaloSight kernel, not ${m.upstream.package}`)}">Built-in (HaloSight)</button>` : ''}
        <span class="lab-spacer"></span>
        <label class="lab-field lab-check"><input type="checkbox" data-lab-advanced ${this.session.advanced ? 'checked' : ''}/> Advanced</label>
        <select class="lab-btn" data-lab-recent aria-label="Recent sessions">${recentOpts || `<option value="${escapeHtml(this.sid)}">This session</option>`}</select>
        <button type="button" class="lab-btn" data-lab-new>New</button>
      </div>
      ${this.installLog ? `<pre class="lab-log" data-lab-install-log>${escapeHtml(this.installLog)}</pre>` : ''}
      <div class="lab-body">
        <aside class="lab-side">
          <div class="lab-section">Data</div>
          ${m.inputs.map((i) => this.inputHtml(i.id)).join('')}
          <div class="lab-section">Options</div>
          ${m.options.filter((o) => isOptionVisible(o, this.session.options, this.session.advanced)).map((o) => this.optionHtml(o.id)).join('')}
          <div class="lab-actions">
            ${m.actions.map((a) => `<button type="button" class="lab-btn lab-btn-primary" data-lab-run="${escapeHtml(a.id)}" ${this.canRun() ? '' : 'disabled'}>${escapeHtml(a.label)}</button>`).join('')}
            <button type="button" class="lab-btn" data-lab-cancel ${this.isRunning() ? '' : 'disabled'}>Cancel</button>
          </div>
        </aside>
        <section data-lab-results></section>
      </div>
      <div class="lab-drawer" data-lab-drawer></div>
    `;
    this.el.querySelector('[data-lab-results]')?.replaceWith(this.resultsEl);
    this.bind();
    this.renderDrawer();
    void this.renderResults();
  }

  private selectedObject(): CosmicObject | null | undefined {
    return this.opts.getSelectedObject ? this.opts.getSelectedObject() : store.get().activeObject;
  }

  private inputHtml(slot: string): string {
    const m = this.manifest;
    const spec = m?.inputs.find((i) => i.id === slot);
    if (!m || !spec) return '';
    const cur = this.session.inputs[slot];
    const folder = spec.input_kind === 'directory' && !spec.extensions?.length;
    const accept = (Array.isArray(spec.extensions) ? spec.extensions : []).join(',');
    const sel = resolveSelectedObjectForSlot(m, spec, this.selectedObject());
    const safeSlot = escapeHtml(slot);
    const noteId = `lab-${this.viewId}-${slot.replace(/[^a-zA-Z0-9_-]/g, '_')}-selected-note`;
    const noteHtml = sel.supported
      ? `<span class="lab-obj-note" id="${noteId}" data-lab-selected-ready="${safeSlot}">Selected: ${escapeHtml(sel.name ?? '')}</span>`
      : `<span class="lab-obj-note" id="${noteId}" data-lab-selected-note="${safeSlot}">${escapeHtml(sel.reason)}</span>`;
    const hasBytes = typeof cur?.bytes === 'number' && Number.isFinite(cur.bytes) && cur.bytes > 0;
    const previewLines = Array.isArray(cur?.preview) ? cur.preview.filter((l): l is string => typeof l === 'string') : [];
    return `
      <div class="lab-field" data-lab-input="${safeSlot}">
        <span data-tooltip="${escapeHtml(spec.help ?? '')}">${formatInlineLatexHtml(spec.label)}${spec.required || /\(optional\b/i.test(spec.label) ? '' : ' (optional)'}</span>
        <div class="lab-file">
          <button type="button" class="lab-btn" data-lab-pick ${folder ? 'disabled data-tooltip="Reads a folder, not a single file"' : ''}>Open file</button><input type="file" accept="${escapeHtml(accept)}" data-lab-file="${safeSlot}" hidden tabindex="-1" aria-hidden="true" />
          ${spec.example ? `<button type="button" class="lab-btn" data-lab-example="${safeSlot}" data-tooltip="Synthetic demo file shipped with the lab, not an observation">Demo file</button>` : ''}
          <button type="button" class="lab-btn" data-lab-use-selected="${safeSlot}" data-tooltip="${escapeHtml(sel.reason)}" aria-describedby="${noteId}" ${sel.supported ? '' : 'disabled'}>Use selected object</button>
        </div>
        ${noteHtml}
        ${cur ? `<span class="lab-file-name" data-lab-file-name>${escapeHtml(cur.name)}${hasBytes ? ` (${escapeHtml(cur.bytes!.toLocaleString())} bytes)` : ''}</span>` : '<span>No file</span>'}
        ${previewLines.length ? `<details><summary>Preview</summary><pre class="lab-pre">${escapeHtml(previewLines.join('\n'))}</pre></details>` : ''}
      </div>`;
  }

  private optionHtml(id: string): string {
    const o = this.manifest?.options.find((x) => x.id === id);
    if (!o) return '';
    const v = this.session.options[o.id];
    const bad = checkOption(o, v);
    const label = `<span data-tooltip="${escapeHtml(o.help ?? '')}">${formatInlineLatexHtml(o.label)}</span>`;
    const attrs = `data-lab-opt="${escapeHtml(o.id)}" id="lab-${escapeHtml(this.toolkit)}-${escapeHtml(o.id)}"`;
    if (o.type === 'bool') {
      return `<label class="lab-field lab-check"><input type="checkbox" ${attrs} ${v === true ? 'checked' : ''}/>${label}</label>`;
    }
    let control: string;
    if (o.type === 'enum') {
      const choices = Array.isArray(o.choices) ? o.choices : [];
      control = `<select ${attrs}>${choices
        .map((c) => `<option value="${escapeHtml(c)}" ${c === v ? 'selected' : ''}>${escapeHtml(c)}</option>`)
        .join('')}</select>`;
    } else if (o.type === 'string') {
      control = `<input type="text" ${attrs} value="${escapeHtml(String(v ?? ''))}" />`;
    } else {
      const step = o.type === 'int' ? '1' : 'any';
      const minAttr = typeof o.min === 'number' && Number.isFinite(o.min) ? `min="${o.min}"` : '';
      const maxAttr = typeof o.max === 'number' && Number.isFinite(o.max) ? `max="${o.max}"` : '';
      control = `<input type="number" step="${step}" ${minAttr} ${maxAttr} ${attrs} value="${escapeHtml(String(v ?? ''))}" />`;
    }
    return `<label class="lab-field" for="lab-${escapeHtml(this.toolkit)}-${escapeHtml(o.id)}" data-invalid="${bad ? '1' : '0'}">${label}${control}${bad ? `<span class="lab-err">Must be ${escapeHtml(bad)}</span>` : ''}</label>`;
  }

  private canRun(): boolean {
    const m = this.manifest;
    if (!m || this.busy || this.isRunning() || !this.engine?.available) return false;
    if (m.inputs.some((i) => i.required && !this.session.inputs[i.id])) return false;
    return m.options.every((o) => checkOption(o, this.session.options[o.id]) === null);
  }

  private isRunning(): boolean {
    const s = this.jobView?.job?.status;
    return s === 'queued' || s === 'running';
  }

  private renderDrawer(): void {
    const host = this.el.querySelector<HTMLElement>('[data-lab-drawer]');
    if (!host) return;
    const jv = this.jobView;
    if (!jv || !jv.job) {
      host.innerHTML = `<div class="lab-empty" style="padding:6px">${
        this.engine?.available ? 'Choose a file and run' : `${escapeHtml(this.manifest?.upstream.package ?? '')} is not installed in this interpreter. Install it, or use the built-in kernel.`
      }</div>`;
      return;
    }
    const st = typeof jv.job.status === 'string' && jv.job.status ? jv.job.status : 'unknown';
    const statusLabel = st.charAt(0).toUpperCase() + st.slice(1);
    const hasProgress = typeof jv.progress === 'number' && Number.isFinite(jv.progress);
    const indet = st === 'running' && !hasProgress;
    const pct = st === 'succeeded' ? 100 : indet ? 0 : Math.max(0, Math.min(100, Math.round((hasProgress ? jv.progress! : 0) * 100)));
    const artifacts = Array.isArray(jv.artifacts) ? jv.artifacts : [];
    const messages = Array.isArray(jv.messages) ? jv.messages : [];
    host.innerHTML = `
      <div class="lab-card-head">
        <span data-lab-status="${escapeHtml(st)}">${escapeHtml(statusLabel)}</span>
        <span style="color:var(--text-secondary,#94a3b8);font-weight:400">${escapeHtml(jv.stage ?? '')}</span>
        <span class="lab-spacer"></span>
        <button type="button" class="lab-btn" data-lab-log>Full log</button>
        <button type="button" class="lab-btn" data-lab-runpy ${artifacts.some((a) => a && a.path === 'run.py') ? '' : 'disabled'}>run.py</button>
        <button type="button" class="lab-btn" data-lab-export ${TERMINAL_STATUSES.includes(st as typeof TERMINAL_STATUSES[number]) ? '' : 'disabled'}>Export</button>
      </div>
      <div class="lab-progress" data-indeterminate="${indet ? '1' : '0'}" role="progressbar" aria-valuemin="0" aria-valuemax="100" ${indet ? '' : `aria-valuenow="${pct}"`}><div style="width:${indet ? 30 : pct}%"></div></div>
      ${jv.job.error ? `<div class="lab-error" role="alert">${escapeHtml(jv.job.error)}</div>` : ''}
      <details ${st === 'failed' ? 'open' : ''}><summary>Log</summary><pre class="lab-log">${escapeHtml(jv.log_tail || messages.join('\n'))}</pre></details>
    `;
    const id = jv.job.job_id;
    host.querySelector('[data-lab-log]')?.addEventListener('click', () => void this.download(id, 'log', `${id}-log.txt`));
    host.querySelector('[data-lab-export]')?.addEventListener('click', () => void this.download(id, 'export', `${this.toolkit}-${id}.hslab.zip`));
    host.querySelector('[data-lab-runpy]')?.addEventListener('click', () => void this.downloadFile(id, 'run.py', 'run.py'));
  }

  private async renderResults(): Promise<void> {
    if (this.destroyed) return;
    const host = this.resultsEl;
    const jv = this.jobView;
    const artifacts = Array.isArray(jv?.artifacts) ? jv.artifacts : [];
    const shown = artifacts.filter((a) => a && (a.type === 'table' || a.type === 'figure') && typeof a.path === 'string');
    if (!jv || !jv.job || shown.length === 0) {
      this.resultsRenderSeq += 1;
      this.renderedArtifactsFor = null;
      this.revokeObjectUrls();
      host.innerHTML = `<div class="lab-card lab-empty">${jv?.job && !TERMINAL_STATUSES.includes(jv.job.status) ? 'Running' : 'Results appear here'}</div>`;
      return;
    }
    const key = `${jv.job.job_id}:${shown.map((a) => `${a.type}:${a.path}`).join(',')}`;
    if (this.renderedArtifactsFor === key) return;
    this.renderedArtifactsFor = key;
    const seq = ++this.resultsRenderSeq;
    this.revokeObjectUrls();
    host.innerHTML = '';
    for (const a of shown) {
      if (this.destroyed || seq !== this.resultsRenderSeq) return;
      const safeLabel = typeof a.label === 'string' && a.label ? a.label : a.path;
      const card = document.createElement('div');
      card.className = `lab-card ${a.type === 'figure' ? 'lab-figure' : ''}`;
      card.dataset.labArtifact = a.type;
      card.innerHTML = `<div class="lab-card-head"><span>${formatInlineLatexHtml(safeLabel)}</span><span class="lab-spacer"></span></div><div class="lab-empty">Loading</div>`;
      host.appendChild(card);
      try {
        const blob = await labApi.fileBlob(jv.job.job_id, a.path);
        if (this.destroyed || seq !== this.resultsRenderSeq) return;
        const body = card.lastElementChild as HTMLElement | null;
        if (!body) continue;
        if (a.type === 'figure') {
          const url = URL.createObjectURL(blob);
          this.objectUrls.push(url);
          const img = document.createElement('img');
          img.src = url;
          img.alt = safeLabel.replace(/\$/g, '');
          body.replaceWith(img);
        } else {
          const text = await blob.text();
          if (this.destroyed || seq !== this.resultsRenderSeq) return;
          const parsed = JSON.parse(text) as LabTable | null;
          if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.columns) || !Array.isArray(parsed.rows)) {
            throw new Error('Invalid table payload');
          }
          const table: LabTable = {
            columns: parsed.columns,
            rows: parsed.rows.filter((r): r is LabValue[] => Array.isArray(r)),
          };
          const tmp = document.createElement('div');
          tmp.innerHTML = this.tableHtml(table);
          const wrap = tmp.firstElementChild;
          if (wrap) body.replaceWith(wrap);
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'lab-btn';
          btn.textContent = 'CSV';
          btn.addEventListener('click', () => {
            const head = table.columns.map((c) => (c?.unit ? `${String(c.id ?? '')} [${String(c.unit)}]` : String(c?.id ?? '')));
            const name = a.path.split('/').pop()?.replace(/\.json$/, '.csv') ?? 'table.csv';
            downloadTextFile(buildCsvContent(head, table.rows), name, 'text/csv;charset=utf-8');
          });
          card.querySelector('.lab-card-head')?.appendChild(btn);
        }
      } catch (e) {
        if (this.destroyed || seq !== this.resultsRenderSeq) return;
        const errEl = card.lastElementChild as HTMLElement | null;
        if (errEl) errEl.textContent = `Could not load: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
  }

  private tableHtml(t: LabTable): string {
    const cols = Array.isArray(t?.columns) ? t.columns : [];
    const rowsData = Array.isArray(t?.rows) ? t.rows : [];
    const head = cols
      .map((c) => {
        const label = typeof c?.label === 'string' ? c.label : String(c?.id ?? '');
        const unit = typeof c?.unit === 'string' ? c.unit : '';
        return `<th>${formatInlineLatexHtml(label)}${unit ? ` <span style="font-weight:400">[${formatInlineLatexHtml(unit.replace('^-3', '$^{-3}$'))}]</span>` : ''}</th>`;
      })
      .join('');
    const rows = rowsData
      .filter((r): r is LabValue[] => Array.isArray(r))
      .map(
        (r) =>
          `<tr>${r
            // Quantity names (first column) and units are written as plain math, "R_200m" or "M_sun/yr".
            .map((v, i) => (typeof v === 'string' && (i === 0 || /^units?$/i.test(String(cols[i]?.id ?? ''))) ? `<td>${formatMathHtml(v)}</td>` : `<td>${escapeHtml(formatCell(v))}</td>`))
            .join('')}</tr>`,
      )
      .join('');
    return `<div class="lab-table-wrap"><table class="lab-table"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  // ------------------------------------------------------------ events

  private bind(): void {
    const root = this.el;
    root.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-lab-opt]').forEach((el) => {
      el.addEventListener('change', () => {
        const o = this.manifest?.options.find((x) => x.id === el.dataset.labOpt);
        if (!o) return;
        let v: LabValue;
        if (o.type === 'bool') v = (el as HTMLInputElement).checked;
        else if (o.type === 'float' || o.type === 'int') v = el.value.trim() === '' ? NaN : Number(el.value);
        else v = el.value;
        this.session.options[o.id] = v;
        this.scheduleSave();
        this.render();
      });
    });
    root.querySelectorAll<HTMLInputElement>('[data-lab-file]').forEach((el) => {
      el.addEventListener('change', () => {
        const f = el.files?.[0];
        if (f) void this.uploadFile(el.dataset.labFile ?? '', f);
      });
    });
    // The file input is hidden; a real button keeps the picker reachable by keyboard.
    root.querySelectorAll<HTMLElement>('[data-lab-pick]').forEach((el) => {
      el.addEventListener('click', () => (el.nextElementSibling as HTMLInputElement | null)?.click());
    });
    root.querySelectorAll<HTMLElement>('[data-lab-example]').forEach((el) => {
      el.addEventListener('click', () => {
        if (this.destroyed) return;
        const slot = el.dataset.labExample ?? '';
        const rawEx = this.manifest?.inputs.find((i) => i.id === slot)?.example;
        const ex = typeof rawEx === 'string' && rawEx ? rawEx : 'example';
        this.session.inputs[slot] = { ref: 'example', name: ex.split('/').pop() ?? ex };
        this.scheduleSave();
        this.render();
      });
    });
    root.querySelectorAll<HTMLElement>('[data-lab-use-selected]').forEach((el) => {
      el.addEventListener('click', () => {
        const slot = el.dataset.labUseSelected ?? '';
        const m = this.manifest;
        const spec = m?.inputs.find((i) => i.id === slot);
        if (!m || !spec) return;
        const sel = resolveSelectedObjectForSlot(m, spec, this.selectedObject());
        if (!sel.supported || !sel.ref || !sel.name) return;
        this.session.inputs[slot] = { ref: sel.ref, name: sel.name };
        this.scheduleSave();
        this.render();
      });
    });
    root.querySelector('[data-lab-advanced]')?.addEventListener('change', (e) => {
      this.session.advanced = (e.target as HTMLInputElement).checked;
      this.scheduleSave();
      this.render();
    });
    root.querySelectorAll<HTMLElement>('[data-lab-run]').forEach((el) =>
      el.addEventListener('click', () => void this.run(el.dataset.labRun ?? '')),
    );
    root.querySelector('[data-lab-cancel]')?.addEventListener('click', () => {
      const id = this.jobView?.job?.job_id;
      if (id) void labApi.cancel(id).catch((e) => { if (!this.destroyed) this.notify('Cancel failed', String(e)); });
    });
    root.querySelector('[data-lab-install]')?.addEventListener('click', () => void this.install());
    root.querySelector('[data-lab-builtin]')?.addEventListener('click', () => this.opts.onOpenBuiltin?.());
    root.querySelector('[data-lab-new]')?.addEventListener('click', () => this.switchSession(newSessionId(), null));
    root.querySelector<HTMLSelectElement>('[data-lab-recent]')?.addEventListener('change', (e) => {
      if (this.destroyed) return;
      const select = e.target as HTMLSelectElement;
      const sid = select.value;
      if (!sid || sid === this.sid) return;
      const seq = ++this.recentLoadSeq;
      void labApi.getSession(sid)
        .then((s) => {
          if (this.destroyed || seq !== this.recentLoadSeq) return;
          this.switchSession(sid, s);
        })
        .catch((err) => {
          if (this.destroyed || seq !== this.recentLoadSeq) return;
          if (select.isConnected && Array.from(select.options).some((opt) => opt.value === this.sid)) {
            select.value = this.sid;
          }
          this.notify('Session load failed', err instanceof Error ? err.message : String(err));
        });
    });
  }

  private switchSession(sid: string, s: LabSession | null): void {
    if (this.destroyed) return;
    this.loadSeq += 1;
    this.pollSeq += 1;
    this.recentLoadSeq += 1;
    this.sessionSwitchSeq += 1;
    this.resultsRenderSeq += 1;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    this.revokeObjectUrls();
    this.sid = sid;
    this.busy = false;
    this.jobView = null;
    this.renderedArtifactsFor = null;
    this.session = { toolkit: this.toolkit, inputs: {}, options: this.manifest ? defaultOptions(this.manifest) : {}, jobs: [], advanced: this.session.advanced };
    if (s) this.applySession(s);
    try {
      localStorage.setItem(this.storageKey(), sid);
    } catch {
      // ignore
    }
    this.render();
    const last = this.session.jobs[this.session.jobs.length - 1];
    if (typeof last === 'string' && last) void this.poll(last);
  }

  private async uploadFile(slot: string, file: File): Promise<void> {
    if (this.destroyed || !slot) return;
    const sid = this.sid;
    const switchSeq = this.sessionSwitchSeq;
    try {
      const r = await labApi.upload(sid, this.toolkit, slot, file);
      if (this.destroyed || this.sid !== sid || this.sessionSwitchSeq !== switchSeq) return;
      this.session.inputs[slot] = { ref: r.ref, name: r.name, bytes: r.bytes, preview: r.preview };
      this.scheduleSave();
    } catch (e) {
      if (this.destroyed || this.sid !== sid || this.sessionSwitchSeq !== switchSeq) return;
      this.notify('Upload failed', e instanceof Error ? e.message : String(e));
    }
    if (!this.destroyed) this.render();
  }

  private async run(action: string): Promise<void> {
    if (this.destroyed || !this.canRun()) return;
    const sid = this.sid;
    const switchSeq = this.sessionSwitchSeq;
    this.busy = true;
    this.render();
    try {
      const inputs = Object.fromEntries(Object.entries(this.session.inputs).map(([k, v]) => [k, v.ref]));
      const { job_id } = await labApi.run({ toolkit: this.toolkit, action, session_id: sid, inputs, options: this.session.options });
      if (this.destroyed || this.sid !== sid || this.sessionSwitchSeq !== switchSeq) return;
      this.session.jobs = [...this.session.jobs, job_id].slice(-20);
      this.scheduleSave();
      this.renderedArtifactsFor = null;
      await this.poll(job_id);
    } catch (e) {
      if (this.destroyed || this.sid !== sid || this.sessionSwitchSeq !== switchSeq) return;
      this.notify('Run failed', e instanceof Error ? e.message : String(e));
    } finally {
      if (!this.destroyed && this.sid === sid && this.sessionSwitchSeq === switchSeq) {
        this.busy = false;
        this.render();
      }
    }
  }

  private async poll(jobId: string): Promise<void> {
    if (this.destroyed || !jobId) return;
    const seq = ++this.pollSeq;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    let nextView: LabJobView;
    try {
      nextView = await labApi.job(jobId);
    } catch {
      if (this.destroyed || seq !== this.pollSeq) return;
      this.jobView = null;
      this.render();
      return;
    }
    if (this.destroyed || seq !== this.pollSeq) return;
    if (!nextView || typeof nextView !== 'object' || !nextView.job) {
      this.jobView = null;
      this.render();
      return;
    }
    this.jobView = nextView;
    const done = TERMINAL_STATUSES.includes(this.jobView.job.status);
    if (done) {
      this.render();
      if (this.jobView.job.status === 'succeeded') this.notify(`${this.manifest?.upstream.package ?? 'Lab'} run finished`);
      return;
    }
    this.renderDrawer();
    void this.renderResults();
    this.el.querySelector<HTMLButtonElement>('[data-lab-cancel]')?.removeAttribute('disabled');
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (this.destroyed || seq !== this.pollSeq) return;
      void this.poll(jobId);
    }, POLL_MS);
  }

  private async install(): Promise<void> {
    const id = this.manifest?.upstream.backend_id;
    if (this.destroyed || !id || this.installing) return;
    this.installing = true;
    this.installLog = '';
    this.render();
    let last: string | null = null;
    const res = await installBackendPackage(id, (line) => {
      if (this.destroyed) return;
      last = line;
      this.installLog = `${this.installLog}${line}\n`.slice(-6000);
      const pre = this.el.querySelector('[data-lab-install-log]');
      if (pre) pre.textContent = this.installLog;
    }).catch((e) => ({ ok: false, code: null, error: String(e) }));
    if (this.destroyed) return;
    this.installing = false;
    if (res.ok) {
      this.installLog = '';
      const updated = await labApi.getLab(this.toolkit).catch(() => null);
      if (this.destroyed) return;
      this.engine = updated?.engine ?? this.engine;
      this.notify(`${this.manifest?.upstream.package ?? 'Package'} installed`);
    } else {
      this.notify('Install failed', installFailureLine(res, last));
    }
    this.render();
  }

  private async download(id: string, what: 'log' | 'export', name: string): Promise<void> {
    try {
      const blob = await labApi.blob(id, what);
      if (this.destroyed) return;
      triggerBlobDownload(blob, name);
    } catch (e) {
      if (!this.destroyed) this.notify('Download failed', String(e));
    }
  }

  private async downloadFile(id: string, path: string, name: string): Promise<void> {
    try {
      const blob = await labApi.fileBlob(id, path);
      if (this.destroyed) return;
      triggerBlobDownload(blob, name);
    } catch (e) {
      if (!this.destroyed) this.notify('Download failed', String(e));
    }
  }

  private notify(msg: string, sub?: string): void {
    this.opts.onNotify?.(msg, sub);
  }
}
