import '../styles/notebook-console-drawer.css';
import { API_BASE } from '../api/client';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

export interface NotebookStudioContext {
  object_id: string;
  object_name: string;
  scale: string;
  suite: string;
  redshift: number;
  b_kpc: number;
  sightline_id?: string | null;
  active_field?: string;
}

export interface NotebookConsoleDrawerOptions {
  getContext: () => NotebookStudioContext;
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
  apiBase?: string;
}

interface NotebookStatusPayload {
  execution_enabled: boolean;
  execution_policy: string;
  loopback_only: boolean;
  timeout_secs: number;
  max_output_bytes: number;
  redacted_env_vars: string[];
  python_available: boolean;
  python_binary: string;
  python_version: string | null;
  jupyter_available: boolean;
  jupyter_version: string | null;
  numpy_available: boolean;
  astropy_available: boolean;
  matplotlib_available: boolean;
  sdk_available: boolean;
  sdk_version: string;
  sdk_path: string;
  server_url: string;
  connect_snippet: string;
  security_badge: string;
}

interface NotebookSnippetItem {
  id: string;
  title: string;
  category: string;
  description: string;
  produces_plot: boolean;
  code: string;
}

interface CapturedPlotImage {
  mime: string;
  data_base64: string;
  filename: string;
  bytes: number;
}

interface NotebookExecuteResponse {
  ok: boolean;
  exit_code: number | null;
  timed_out: boolean;
  stdout: string;
  stderr: string;
  truncated: boolean;
  images_dropped?: boolean;
  images: CapturedPlotImage[];
  elapsed_ms: number;
  python_version: string | null;
  security_mode: string;
  error?: string;
}

interface CellHistoryEntry {
  index: number;
  code: string;
  summary: string;
  result: NotebookExecuteResponse;
  ranAt: string;
}

const FALLBACK_SNIPPETS: NotebookSnippetItem[] = [
  {
    id: 'ovi_column_profile',
    title: 'Extract O VI Column Profile',
    category: 'CGM Radial Physics',
    description:
      'Query radial thermodynamic shells via CgsClient and plot log nₕ(r) and log T(r) across the O VI ionization window.',
    produces_plot: true,
    code: [
      '# Extract Radial CGM Profiles & O VI Ionization Window',
      'prof = cgs.radial_profiles(n_bins=20)',
      'shells = prof.get("shells") or prof.get("bins") or []',
      'print(f"Loaded {len(shells)} radial shells from CGS Rust engine")',
    ].join('\n'),
  },
  {
    id: 'voigt_multiplet_plot',
    title: 'Plot Multi-Ion Voigt Components',
    category: 'Spectroscopy',
    description:
      'Fit the HST/COS O VI 1032 A doublet with the damped Levenberg-Marquardt Voigt solver and plot flux + model.',
    produces_plot: true,
    code: [
      '# Multi-Component Joint Voigt Fit (HST/COS O VI 1032 A)',
      'spec = cgs.voigt_parse_spectrum(preset="demo_cos_ovi")',
      'print("Parsed points:", len(spec.get("vel_kms", [])))',
    ].join('\n'),
  },
  {
    id: 'multisim_entropy_compare',
    title: 'Compare TNG50 vs SIMBA-100 Radial Entropy',
    category: 'Cross-Suite Comparison',
    description:
      'Compare TNG50-1 and SIMBA-100 radial gas entropy profiles K(r/R₂₀₀c) with KS and Wasserstein-1 discrepancy metrics.',
    produces_plot: true,
    code: [
      '# Synchronized TNG50-1 vs SIMBA-100 Multi-Simulation Entropy Comparison',
      'cmp_res = cgs.multisim_compare(field="K", grid_size=48, n_radial_bins=16)',
      'print("Metrics:", cmp_res.get("metrics", {}))',
    ].join('\n'),
  },
  {
    id: 'tng50_mw_analogs',
    title: 'Query TNG50 Milky Way Analogs',
    category: 'Catalogs & Disk/ISM',
    description:
      'Inspect TNG50 multi-category search fields, CGS atlas coverage, and Milky Way-like disk kinematics + HI/H2 fractions.',
    produces_plot: false,
    code: [
      '# Inspect TNG50 Search Schema, CGS Atlas & Disk/ISM Kinematics',
      'cat = cgs.catalogs()',
      'print("Atlases:", len(cat.get("atlases", [])))',
    ].join('\n'),
  },
  {
    id: 'vo_votable_bibtex',
    title: 'Export IVOA VOTable & BibTeX',
    category: 'Virtual Observatory',
    description:
      'Generate an IVOA VOTable 1.4 component table and context-aware ADS BibTeX entries for the active session.',
    produces_plot: false,
    code: [
      '# Export IVOA VOTable 1.4 & Context-Aware AAS BibTeX',
      'vot = cgs.vo_votable(kind="components", response_format="json", suite="TNG50-1")',
      'print("VOTable XML bytes:", len(vot.get("xml", "")))',
    ].join('\n'),
  },
];

async function copyToClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fallback below
    }
  }
  if (typeof document === 'undefined') return false;
  const ta = document.createElement('textarea');
  try {
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

const MAX_RENDERED_STREAM_CHARS = 256 * 1024;
const MAX_IMAGES_PER_RESULT = 16;
const MAX_IMAGE_BASE64_CHARS = 4 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BASE64_CHARS = 4 * 1024 * 1024;
const MAX_HISTORY_ENTRIES = 20;
const MAX_HISTORY_BUFFER_CHARS = 2 * 1024 * 1024;
const SAFE_IMAGE_MIME_RE = /^image\/(png|jpeg|jpg|webp|gif)$/i;
const SAFE_BASE64_RE = /^[A-Za-z0-9+/=]+$/;
const normalizedResults = new WeakSet<NotebookExecuteResponse>();

function capStreamText(raw: string): { text: string; truncated: boolean } {
  const str = typeof raw === 'string' ? raw : String(raw ?? '');
  if (str.length <= MAX_RENDERED_STREAM_CHARS) {
    return { text: str, truncated: false };
  }
  return {
    text: `${str.slice(0, MAX_RENDERED_STREAM_CHARS)}\n... [truncated at 256 KB in console]`,
    truncated: true,
  };
}

function sanitizePlotFilename(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      cleaned += raw[i];
    }
  }
  const base = cleaned.split(/[\\/]/).pop()?.trim() ?? '';
  const safe = base.replace(/^\.+/, '').slice(0, 128).trim();
  return safe || fallback;
}

function sanitizeImages(rawImages: unknown): { images: CapturedPlotImage[]; dropped: boolean } {
  if (!Array.isArray(rawImages)) return { images: [], dropped: false };
  const out: CapturedPlotImage[] = [];
  let dropped = false;
  let totalB64Chars = 0;
  for (const img of rawImages) {
    if (out.length >= MAX_IMAGES_PER_RESULT) {
      dropped = true;
      break;
    }
    if (!img || typeof img !== 'object') {
      dropped = true;
      continue;
    }
    const rec = img as Partial<CapturedPlotImage>;
    const mime = typeof rec.mime === 'string' ? rec.mime.trim().toLowerCase() : '';
    const b64 = typeof rec.data_base64 === 'string' ? rec.data_base64.replace(/\s+/g, '') : '';
    if (
      !SAFE_IMAGE_MIME_RE.test(mime) ||
      !b64 ||
      b64.length > MAX_IMAGE_BASE64_CHARS ||
      totalB64Chars + b64.length > MAX_TOTAL_IMAGE_BASE64_CHARS ||
      !SAFE_BASE64_RE.test(b64)
    ) {
      dropped = true;
      continue;
    }
    totalB64Chars += b64.length;
    const fallbackName = `plot_${out.length + 1}.png`;
    out.push({
      mime,
      data_base64: b64,
      filename: sanitizePlotFilename(rec.filename, fallbackName),
      bytes:
        typeof rec.bytes === 'number' && Number.isFinite(rec.bytes) && rec.bytes >= 0
          ? rec.bytes
          : 0,
    });
  }
  return { images: out, dropped };
}

function normalizeExecuteResult(raw: NotebookExecuteResponse): NotebookExecuteResponse {
  if (normalizedResults.has(raw)) return raw;
  const stdoutCap = capStreamText(typeof raw.stdout === 'string' ? raw.stdout : '');
  const stderrCap = capStreamText(typeof raw.stderr === 'string' ? raw.stderr : '');
  const errorCap =
    typeof raw.error === 'string' && raw.error.length > 0
      ? capStreamText(raw.error)
      : { text: '', truncated: false };
  const { images, dropped } = sanitizeImages(raw.images);
  const normalized: NotebookExecuteResponse = {
    ok: Boolean(raw.ok),
    exit_code:
      typeof raw.exit_code === 'number' && Number.isFinite(raw.exit_code)
        ? raw.exit_code
        : null,
    timed_out: Boolean(raw.timed_out),
    stdout: stdoutCap.text,
    stderr: stderrCap.text,
    truncated: Boolean(
      raw.truncated || stdoutCap.truncated || stderrCap.truncated || errorCap.truncated,
    ),
    images_dropped: Boolean(raw.images_dropped || dropped),
    images,
    elapsed_ms:
      typeof raw.elapsed_ms === 'number' && Number.isFinite(raw.elapsed_ms) && raw.elapsed_ms >= 0
        ? raw.elapsed_ms
        : 0,
    python_version: typeof raw.python_version === 'string' ? raw.python_version : null,
    security_mode: typeof raw.security_mode === 'string' ? raw.security_mode : 'loopback-local-redacted',
    error: errorCap.text.length > 0 ? errorCap.text : undefined,
  };
  normalizedResults.add(normalized);
  return normalized;
}

function estimateResultChars(res: NotebookExecuteResponse): number {
  let total = res.stdout.length + res.stderr.length + (res.error?.length ?? 0);
  for (const img of res.images) {
    total += img.data_base64.length + img.filename.length + img.mime.length;
  }
  return total;
}

function summarizeCodeLine(code: string): string {
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));
  const first = lines[0] ?? code.trim().split(/\r?\n/)[0] ?? 'cell';
  return first.length > 52 ? `${first.slice(0, 49)}...` : first;
}

export class NotebookConsoleDrawer {
  readonly el: HTMLElement;
  private openState = false;
  private destroyed = false;
  private readonly listenerAc = new AbortController();
  private openRafId: number | null = null;
  private dockMode: 'side' | 'bottom' = 'side';
  private running = false;
  private statusAbortController: AbortController | null = null;
  private execAbortController: AbortController | null = null;
  private statusSeq = 0;
  private execSeq = 0;
  private cellCounter = 1;
  private status: NotebookStatusPayload | null = null;
  private snippets: NotebookSnippetItem[] = [...FALLBACK_SNIPPETS];
  private activeSnippetId: string | null = null;
  private history: CellHistoryEntry[] = [];
  private activeResult: NotebookExecuteResponse | null = null;
  private activeResultIndex = 0;

  private editorEl!: HTMLTextAreaElement;
  private promptLabelEl!: HTMLElement;
  private sdkPillEl!: HTMLElement;
  private ctxBadgeEl!: HTMLElement;
  private envPillsEl!: HTMLElement;
  private securityBadgeEl!: HTMLElement;
  private snippetStripEl!: HTMLElement;
  private snippetDescEl!: HTMLElement;
  private runBtn!: HTMLButtonElement;
  private cancelBtn!: HTMLButtonElement;
  private dockBtn!: HTMLButtonElement;
  private outputStatusEl!: HTMLElement;
  private outputBodyEl!: HTMLElement;
  private historyListEl!: HTMLElement;
  private returnFocusEl: HTMLElement | null = null;

  constructor(private readonly options: NotebookConsoleDrawerOptions) {
    this.el = document.createElement('aside');
    this.el.className = 'nb-drawer nb-dock-side';
    this.el.dataset.slot = 'notebook-console-drawer';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'false');
    this.el.setAttribute('aria-label', 'Live Python and Jupyter Console');
    this.el.hidden = true;
    this.render();
    this.bindEvents();
  }

  private apiBase(): string {
    return this.options.apiBase ?? API_BASE;
  }

  isOpen(): boolean {
    return this.openState;
  }

  private focusTrap: ModalFocusTrap | null = null;

  open(snippetId?: string): void {
    if (this.destroyed) return;
    const wasOpen = this.openState;
    if (!wasOpen) {
      const active = document.activeElement;
      this.returnFocusEl =
        active instanceof HTMLElement && !this.el.contains(active) ? active : null;
    }
    this.openState = true;
    this.el.hidden = false;
    this.el.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate({
      focusFirst: false,
    });
    this.syncContextBadge();
    if (!wasOpen) {
      uisfx.play('popover-open');
    }
    void this.refreshStatusAndSnippets(snippetId);
    if (this.openRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    if (typeof requestAnimationFrame === 'function') {
      this.openRafId = requestAnimationFrame(() => {
        this.openRafId = null;
        if (this.destroyed || !this.openState) return;
        this.editorEl?.focus({ preventScroll: true });
      });
    } else {
      this.editorEl?.focus({ preventScroll: true });
    }
  }

  private abortPendingRequests(): void {
    this.statusSeq += 1;
    this.execSeq += 1;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    this.execAbortController?.abort();
    this.execAbortController = null;
    if (this.running) {
      this.running = false;
      this.syncExecutionButtons(false);
      if (!this.destroyed && this.outputStatusEl) {
        this.outputStatusEl.textContent = 'Cancelled, Shift+Enter to run, 15s cap, 256 KB max';
        this.outputStatusEl.className = 'nb-output-status mono';
      }
    }
  }

  close(opts?: { silent?: boolean }): void {
    if (this.openRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    this.abortPendingRequests();
    if (!this.openState) {
      this.returnFocusEl = null;
      return;
    }
    this.focusTrap?.deactivate({ restoreFocus: false });
    this.openState = false;
    this.el.classList.remove('open');
    this.el.hidden = true;
    if (!opts?.silent && !this.destroyed) {
      uisfx.play('popover-close');
    }
    const target = this.returnFocusEl;
    this.returnFocusEl = null;
    if (
      !this.destroyed &&
      target &&
      target.isConnected &&
      typeof target.focus === 'function' &&
      target !== document.body &&
      target !== document.documentElement
    ) {
      target.focus({ preventScroll: true });
    }
    if (!this.destroyed) {
      this.options.onClose?.();
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.close({ silent: true });
    this.abortPendingRequests();
    this.listenerAc.abort();
    this.focusTrap?.destroy();
    this.focusTrap = null;
    this.returnFocusEl = null;
    this.history = [];
    this.activeResult = null;
    this.status = null;
    this.el.innerHTML = '';
    this.el.remove();
  }

  toggle(): void {
    if (this.destroyed) return;
    if (this.openState) {
      this.close();
    } else {
      this.open();
    }
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="nb-header">
        <div class="nb-title-row">
          <div class="nb-title-group">
            <span class="nb-title-icon">${iconSvg('terminal', 15)}</span>
            <h2 class="nb-title">Live Python &amp; Jupyter Console</h2>
            <span class="nb-sdk-pill mono" data-slot="sdk-pill">cgs_client</span>
          </div>
          <div class="nb-header-actions">
            <button
              type="button"
              class="nb-btn nb-btn-subtle"
              data-action="toggle-dock"
              data-tooltip="Toggle Side or Bottom Console Dock"
            >Dock: Bottom</button>
            <button
              type="button"
              class="nb-icon-close"
              data-action="close"
              aria-label="Close Python Console"
              data-tooltip="Close (Esc)"
            >${iconSvg('close', 14)}</button>
          </div>
        </div>
        <div class="nb-meta-row">
          <span class="nb-security-badge mono" data-slot="security-badge">
            ${iconSvg('shield-check', 12)}
            <span>Loopback Local Python, Env Secrets Redacted</span>
          </span>
          <div class="nb-env-pills mono" data-slot="env-pills">
            <span class="nb-env-pill">Probing Python...</span>
          </div>
        </div>
      </div>

      <div class="nb-snippets-section">
        <div class="nb-snippets-head">
          <span class="nb-section-label">Astrophysics Starter Cells</span>
          <button
            type="button"
            class="nb-btn nb-btn-ghost"
            data-action="copy-connect"
            data-tooltip="Copy ready-to-paste JupyterLab CgsClient connection snippet"
          >Copy Jupyter Connect Snippet</button>
        </div>
        <div class="nb-snippet-strip" data-slot="snippet-strip"></div>
        <div class="nb-snippet-desc" data-slot="snippet-desc"></div>
      </div>

      <div class="nb-editor-section">
        <div class="nb-editor-bar">
          <div class="nb-editor-left">
            <span class="nb-prompt-tag mono" data-slot="prompt-label">In [1]:</span>
            <span class="nb-ctx-pill mono" data-slot="ctx-badge"></span>
          </div>
          <div class="nb-editor-right">
            <button
              type="button"
              class="nb-btn nb-btn-subtle"
              data-action="insert-ctx"
              data-tooltip="Insert active galaxy and sightline context variables into editor"
            >Insert Context</button>
            <button
              type="button"
              class="nb-btn nb-btn-subtle"
              data-action="clear-output"
              data-tooltip="Clear console output"
            >Clear</button>
            <button
              type="button"
              class="nb-btn nb-btn-primary"
              data-action="run-cell"
              data-tooltip="Execute Python cell (Shift+Enter)"
            >Run Cell (Shift+Enter)</button>
            <button
              type="button"
              class="nb-btn nb-btn-danger"
              data-action="cancel-cell"
              hidden
              data-tooltip="Cancel running Python cell"
            >Cancel</button>
          </div>
        </div>
        <textarea
          class="nb-editor mono"
          data-slot="editor"
          spellcheck="false"
          autocomplete="off"
          autocapitalize="off"
          aria-label="Python notebook cell editor"
          placeholder="# Pre-injected: cgs (CgsClient v2) and ctx (active studio object &amp; sightline)&#10;print(cgs.health())"
        ></textarea>
      </div>

      <div class="nb-output-section">
        <div class="nb-output-head">
          <span class="nb-section-label">Execution Output</span>
          <span class="nb-output-status mono" data-slot="output-status" role="status" aria-live="polite">Ready, Shift+Enter to run, 15s cap, 256 KB max</span>
        </div>
        <div class="nb-output-body" data-slot="output-body">
          <div class="nb-empty-state">
            Select an astrophysics snippet above or write Python using pre-injected <code>cgs</code> (<code>CgsClient</code>) and <code>ctx</code>, then press <kbd>Shift+Enter</kbd>.
          </div>
        </div>
      </div>

      <div class="nb-history-section">
        <div class="nb-history-head">
          <span class="nb-section-label">Cell History</span>
          <span class="nb-history-hint mono">Click any cell to reload</span>
        </div>
        <div class="nb-history-list" data-slot="history-list">
          <div class="nb-history-empty">No cells executed yet in this session.</div>
        </div>
      </div>
    `;

    this.editorEl = this.el.querySelector('[data-slot="editor"]')!;
    this.promptLabelEl = this.el.querySelector('[data-slot="prompt-label"]')!;
    this.sdkPillEl = this.el.querySelector('[data-slot="sdk-pill"]')!;
    this.ctxBadgeEl = this.el.querySelector('[data-slot="ctx-badge"]')!;
    this.envPillsEl = this.el.querySelector('[data-slot="env-pills"]')!;
    this.securityBadgeEl = this.el.querySelector('[data-slot="security-badge"]')!;
    this.snippetStripEl = this.el.querySelector('[data-slot="snippet-strip"]')!;
    this.snippetDescEl = this.el.querySelector('[data-slot="snippet-desc"]')!;
    this.runBtn = this.el.querySelector('[data-action="run-cell"]')!;
    this.cancelBtn = this.el.querySelector('[data-action="cancel-cell"]')!;
    this.dockBtn = this.el.querySelector('[data-action="toggle-dock"]')!;
    this.outputStatusEl = this.el.querySelector('[data-slot="output-status"]')!;
    this.outputBodyEl = this.el.querySelector('[data-slot="output-body"]')!;
    this.historyListEl = this.el.querySelector('[data-slot="history-list"]')!;

    this.renderSnippets();
    this.selectSnippet(this.snippets[0]?.id ?? null, false);
  }

  private bindEvents(): void {
    const sig = this.listenerAc.signal;
    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.close();
    }, { signal: sig });

    this.dockBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.dockMode = this.dockMode === 'side' ? 'bottom' : 'side';
      this.el.classList.toggle('nb-dock-side', this.dockMode === 'side');
      this.el.classList.toggle('nb-dock-bottom', this.dockMode === 'bottom');
      this.dockBtn.textContent = this.dockMode === 'side' ? 'Dock: Bottom' : 'Dock: Side';
    }, { signal: sig });

    this.runBtn.addEventListener('click', () => {
      void this.executeCurrentCell();
    }, { signal: sig });

    this.cancelBtn.addEventListener('click', () => {
      this.cancelCurrentCell();
    }, { signal: sig });

    this.el.querySelector('[data-action="clear-output"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.activeResult = null;
      this.outputStatusEl.textContent = 'Cleared, Shift+Enter to run, 15s cap, 256 KB max';
      this.outputStatusEl.className = 'nb-output-status mono';
      this.outputBodyEl.innerHTML = `
        <div class="nb-empty-state">
          Output cleared. Press <kbd>Shift+Enter</kbd> to execute the active Python cell.
        </div>
      `;
    }, { signal: sig });

    this.el.querySelector('[data-action="copy-connect"]')?.addEventListener('click', () => {
      const origin =
        typeof this.status?.server_url === 'string' && this.status.server_url.trim().length > 0
          ? this.status.server_url
          : typeof window !== 'undefined' && window.location.origin.startsWith('http')
            ? window.location.origin
            : 'http://127.0.0.1:8790';
      const snippet =
        typeof this.status?.connect_snippet === 'string' && this.status.connect_snippet.trim().length > 0
          ? this.status.connect_snippet
          : `from cgs_live_client import CgsClient\ncgs = CgsClient("${origin}")\nprint(cgs.health())`;
      void copyToClipboard(snippet).then((ok) => {
        if (this.destroyed) return;
        uisfx.play(ok ? 'select' : 'click');
        this.options.onNotify?.(
          ok ? 'Copied Jupyter Connect Snippet' : 'Failed to copy Jupyter Connect Snippet',
          ok ? origin : 'Clipboard access was denied by the browser',
        );
      });
    }, { signal: sig });

    this.el.querySelector('[data-action="insert-ctx"]')?.addEventListener('click', () => {
      uisfx.play('click');
      const ctx = this.options.getContext() ?? ({} as Partial<NotebookStudioContext>);
      const objectId = typeof ctx.object_id === 'string' ? ctx.object_id : '';
      const scale = typeof ctx.scale === 'string' ? ctx.scale : '';
      const suite = typeof ctx.suite === 'string' ? ctx.suite : '';
      const bVal = typeof ctx.b_kpc === 'number' && Number.isFinite(ctx.b_kpc) ? ctx.b_kpc.toFixed(2) : '50.00';
      const zVal = typeof ctx.redshift === 'number' && Number.isFinite(ctx.redshift) ? ctx.redshift.toFixed(4) : '0.0000';
      const block = [
        `# Active CGS Studio Context`,
        `object_id = ${JSON.stringify(objectId)}`,
        `scale = ${JSON.stringify(scale)}`,
        `suite = ${JSON.stringify(suite)}`,
        `b_kpc = ${bVal}`,
        `z_target = ${zVal}`,
        `print(f"Active Target: {object_id} ({scale}, {suite}) at b = {b_kpc} kpc, z = {z_target}")`,
        '',
      ].join('\n');
      const existing = this.editorEl.value;
      this.editorEl.value = existing.trim().length > 0 ? `${block}\n${existing}` : block;
      this.editorEl.focus();
    }, { signal: sig });

    this.snippetStripEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-snippet-id]');
      const id = btn?.dataset.snippetId;
      if (!id) return;
      uisfx.play('select');
      this.selectSnippet(id, true);
    }, { signal: sig });

    this.historyListEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-history-pos]');
      if (!btn) return;
      const pos = Number(btn.dataset.historyPos);
      if (!Number.isInteger(pos) || pos < 0 || pos >= this.history.length) return;
      const entry = this.history[pos];
      if (!entry) return;
      uisfx.play('click');
      this.editorEl.value = entry.code;
      this.activeResult = entry.result;
      this.activeResultIndex = entry.index;
      this.renderOutput(entry.index, entry.result);
      this.renderHistory();
    }, { signal: sig });

    this.editorEl.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.shiftKey || e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        void this.executeCurrentCell();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = this.editorEl.selectionStart;
        const end = this.editorEl.selectionEnd;
        const val = this.editorEl.value;
        this.editorEl.value = `${val.slice(0, start)}    ${val.slice(end)}`;
        this.editorEl.selectionStart = start + 4;
        this.editorEl.selectionEnd = start + 4;
      }
    }, { signal: sig });
  }

  private syncContextBadge(providedCtx?: Partial<NotebookStudioContext>): void {
    const ctx = providedCtx ?? this.options.getContext() ?? ({} as Partial<NotebookStudioContext>);
    const scale = typeof ctx.scale === 'string' ? ctx.scale : '';
    const objectName = typeof ctx.object_name === 'string' ? ctx.object_name : '';
    const bLabel =
      typeof ctx.b_kpc === 'number' && Number.isFinite(ctx.b_kpc) ? `${ctx.b_kpc.toFixed(1)} kpc` : '0 kpc';
    this.ctxBadgeEl.textContent = `${scale}, ${objectName}, b = ${bLabel}`;
  }

  private async refreshStatusAndSnippets(preferredSnippetId?: string): Promise<void> {
    if (this.destroyed) return;
    this.statusAbortController?.abort();
    const controller = new AbortController();
    this.statusAbortController = controller;
    const seq = ++this.statusSeq;
    const base = this.apiBase();

    const loadSnippets = fetch(`${base}/api/notebook/snippets`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (this.destroyed || controller.signal.aborted || seq !== this.statusSeq) return;
        if (!res.ok) return;
        const parsed = (await res.json()) as { snippets?: NotebookSnippetItem[] };
        if (this.destroyed || controller.signal.aborted || seq !== this.statusSeq) return;
        if (Array.isArray(parsed.snippets) && parsed.snippets.length > 0) {
          const validSnippets: NotebookSnippetItem[] = parsed.snippets
            .filter(
              (s): s is NotebookSnippetItem =>
                Boolean(s) &&
                typeof s === 'object' &&
                typeof s.id === 'string' &&
                s.id.length > 0 &&
                typeof s.title === 'string' &&
                typeof s.code === 'string',
            )
            .map((s) => ({
              id: s.id,
              title: s.title,
              category: typeof s.category === 'string' ? s.category : '',
              description: typeof s.description === 'string' ? s.description : '',
              produces_plot: Boolean(s.produces_plot),
              code: s.code,
            }));
          if (validSnippets.length > 0) {
            this.snippets = validSnippets;
            this.renderSnippets();
            if (preferredSnippetId) {
              this.selectSnippet(preferredSnippetId, true);
            } else if (
              !this.activeSnippetId ||
              this.editorEl.value.trim() === '' ||
              FALLBACK_SNIPPETS.some((f) => f.code === this.editorEl.value.trim())
            ) {
              this.selectSnippet(this.activeSnippetId ?? this.snippets[0].id, false);
            }
          }
        }
      })
      .catch(() => {
        if (this.destroyed || controller.signal.aborted || seq !== this.statusSeq) return;
        if (preferredSnippetId) {
          this.selectSnippet(preferredSnippetId, true);
        }
      });

    const renderOfflineStatus = (label: string) => {
      this.status = null;
      this.sdkPillEl.textContent = 'cgs_client';
      this.securityBadgeEl.innerHTML = `${iconSvg('shield-check', 12)} <span>${escapeHtml(label)}</span>`;
      this.securityBadgeEl.classList.add('is-blocked');
      this.envPillsEl.innerHTML = `<span class="nb-env-pill is-warn">${escapeHtml(label)}</span>`;
    };

    const loadStatus = fetch(`${base}/api/notebook/status`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (this.destroyed || controller.signal.aborted || seq !== this.statusSeq) return;
        if (!res.ok) {
          renderOfflineStatus(`Local Server Offline (HTTP ${res.status})`);
          return;
        }
        const statusData = (await res.json()) as NotebookStatusPayload;
        if (this.destroyed || controller.signal.aborted || seq !== this.statusSeq) return;
        this.status = statusData;
        this.renderStatus();
      })
      .catch(() => {
        if (this.destroyed || controller.signal.aborted || seq !== this.statusSeq) return;
        renderOfflineStatus('Local Server Offline');
      });

    await Promise.all([loadSnippets, loadStatus]);
    if (this.statusAbortController === controller) {
      this.statusAbortController = null;
    }
  }

  private renderStatus(): void {
    const st = this.status;
    if (!st) return;

    if (typeof st.sdk_version === 'string' && st.sdk_version.trim()) {
      this.sdkPillEl.textContent = `cgs_client v${st.sdk_version.trim()}`;
    }

    const badgeText =
      typeof st.security_badge === 'string' && st.security_badge.trim().length > 0
        ? st.security_badge
        : 'Loopback Local Python, Env Secrets Redacted';
    this.securityBadgeEl.innerHTML = `${iconSvg('shield-check', 12)} <span>${escapeHtml(badgeText)}</span>`;
    this.securityBadgeEl.classList.toggle('is-blocked', !st.execution_enabled || !st.python_available);

    const pills: string[] = [];
    if (!st.execution_enabled) {
      pills.push('<span class="nb-env-pill is-warn">Execution Disabled</span>');
    }
    pills.push(
      st.python_available
        ? `<span class="nb-env-pill is-ok">Python ${escapeHtml(st.python_version ?? '3')}</span>`
        : `<span class="nb-env-pill is-warn">Python Unavailable</span>`,
    );
    pills.push(
      `<span class="nb-env-pill ${st.numpy_available ? 'is-ok' : ''}">NumPy${st.numpy_available ? ' OK' : ''}</span>`,
    );
    pills.push(
      `<span class="nb-env-pill ${st.astropy_available ? 'is-ok' : ''}">Astropy${st.astropy_available ? ' OK' : ''}</span>`,
    );
    pills.push(
      `<span class="nb-env-pill ${st.matplotlib_available ? 'is-ok' : ''}">Matplotlib${st.matplotlib_available ? ' OK' : ''}</span>`,
    );
    if (st.jupyter_available) {
      pills.push(`<span class="nb-env-pill is-ok">Jupyter</span>`);
    }
    this.envPillsEl.innerHTML = pills.join('');
  }

  private renderSnippets(): void {
    if (this.destroyed) return;
    this.snippetStripEl.innerHTML = '';
    for (const snip of this.snippets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'nb-snippet-chip';
      btn.dataset.snippetId = snip.id;
      btn.classList.toggle('active', snip.id === this.activeSnippetId);
      btn.innerHTML = `
        <span class="nb-chip-title">${formatMathHtml(snip.title)}</span>
        ${snip.produces_plot ? '<span class="nb-chip-plot mono">PNG</span>' : ''}
      `;
      this.snippetStripEl.appendChild(btn);
    }
  }

  private selectSnippet(id: string | null, focusEditor: boolean): void {
    const found = this.snippets.find((s) => s.id === id) ?? this.snippets[0] ?? null;
    if (!found) return;
    this.activeSnippetId = found.id;
    this.editorEl.value = found.code;
    this.snippetDescEl.innerHTML = `<span class="nb-desc-cat mono">${escapeHtml(found.category)}</span> ${formatMathHtml(found.description)}`;
    this.snippetStripEl.querySelectorAll<HTMLButtonElement>('.nb-snippet-chip').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.snippetId === found.id);
    });
    if (focusEditor) {
      this.editorEl.focus({ preventScroll: true });
    }
  }

  private syncExecutionButtons(running: boolean): void {
    if (this.destroyed) return;
    this.runBtn.disabled = running;
    this.runBtn.textContent = running ? 'Running...' : 'Run Cell (Shift+Enter)';
    this.cancelBtn.hidden = !running;
    this.cancelBtn.disabled = !running;
  }

  cancelCurrentCell(): void {
    if (!this.running) return;
    this.execSeq += 1;
    this.execAbortController?.abort();
    this.execAbortController = null;
    this.running = false;
    this.syncExecutionButtons(false);
    this.outputStatusEl.textContent = 'Cancelled, Shift+Enter to run, 15s cap, 256 KB max';
    this.outputStatusEl.className = 'nb-output-status mono';
    uisfx.play('click');
  }

  async executeCurrentCell(): Promise<void> {
    if (this.destroyed || this.running) return;
    const code = this.editorEl.value;
    if (!code.trim()) {
      this.options.onNotify?.('Code cell is empty', 'Select a snippet or type Python code');
      return;
    }

    const ctx = this.options.getContext() ?? ({} as NotebookStudioContext);
    const timeoutSecs =
      typeof this.status?.timeout_secs === 'number' &&
      Number.isFinite(this.status.timeout_secs) &&
      this.status.timeout_secs > 0
        ? this.status.timeout_secs
        : 15;

    this.running = true;
    const runIdx = this.cellCounter;
    this.promptLabelEl.textContent = `In [${runIdx}]:`;
    this.syncExecutionButtons(true);
    this.outputStatusEl.textContent = `Running In [${runIdx}], Loopback Local Python...`;
    this.outputStatusEl.className = 'nb-output-status mono is-running';
    this.syncContextBadge(ctx);
    uisfx.play('click');

    this.execAbortController?.abort();
    const controller = new AbortController();
    this.execAbortController = controller;
    const seq = ++this.execSeq;
    try {
      const resp = await fetch(`${this.apiBase()}/api/notebook/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          timeout_secs: timeoutSecs,
          context: ctx,
        }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.execSeq) return;

      const rawText = await resp.text();
      if (this.destroyed || controller.signal.aborted || seq !== this.execSeq) return;

      let parsed: Partial<NotebookExecuteResponse> | null = null;
      if (rawText.trim().length > 0) {
        try {
          parsed = JSON.parse(rawText) as Partial<NotebookExecuteResponse>;
        } catch {
          parsed = null;
        }
      }

      if (!resp.ok) {
        const statusLabel = `HTTP ${resp.status}${resp.statusText ? ` ${resp.statusText}` : ''}`;
        const rawSnippet = rawText.trim().replace(/\s+/g, ' ').slice(0, 300);
        const errMsg =
          typeof parsed?.error === 'string' && parsed.error.trim().length > 0
            ? parsed.error.trim()
            : rawSnippet.length > 0
              ? `${statusLabel}: ${rawSnippet}`
              : `${statusLabel} executing Python cell`;
        const errPayload: NotebookExecuteResponse = {
          ok: false,
          exit_code: typeof parsed?.exit_code === 'number' ? parsed.exit_code : null,
          timed_out: Boolean(parsed?.timed_out),
          stdout: typeof parsed?.stdout === 'string' ? parsed.stdout : '',
          stderr: typeof parsed?.stderr === 'string' && parsed.stderr.trim().length > 0 ? parsed.stderr : errMsg,
          truncated: Boolean(parsed?.truncated),
          images: Array.isArray(parsed?.images) ? parsed.images : [],
          elapsed_ms: typeof parsed?.elapsed_ms === 'number' && Number.isFinite(parsed.elapsed_ms) ? parsed.elapsed_ms : 0,
          python_version: parsed?.python_version ?? this.status?.python_version ?? null,
          security_mode:
            typeof parsed?.security_mode === 'string'
              ? parsed.security_mode
              : resp.status === 401 || resp.status === 403
                ? 'blocked'
                : 'http-error',
          error:
            typeof parsed?.stderr === 'string' && parsed.stderr.trim().length > 0 && parsed.stderr.trim() !== errMsg
              ? errMsg
              : undefined,
        };
        this.recordAndRenderResult(runIdx, code, errPayload);
      } else if (!parsed || typeof parsed.ok !== 'boolean') {
        const badPayload: NotebookExecuteResponse = {
          ok: false,
          exit_code: null,
          timed_out: false,
          stdout: '',
          stderr: rawText.trim()
            ? `Invalid JSON response from local CGS Python bridge: ${rawText.trim().slice(0, 300)}`
            : 'Invalid empty response from local CGS Python bridge',
          truncated: false,
          images: [],
          elapsed_ms: 0,
          python_version: this.status?.python_version ?? null,
          security_mode: 'invalid-response',
        };
        this.recordAndRenderResult(runIdx, code, badPayload);
      } else {
        const normalized: NotebookExecuteResponse = {
          ok: parsed.ok,
          exit_code:
            typeof parsed.exit_code === 'number' && Number.isFinite(parsed.exit_code)
              ? parsed.exit_code
              : null,
          timed_out: Boolean(parsed.timed_out),
          stdout: typeof parsed.stdout === 'string' ? parsed.stdout : '',
          stderr: typeof parsed.stderr === 'string' ? parsed.stderr : '',
          truncated: Boolean(parsed.truncated),
          images: Array.isArray(parsed.images) ? parsed.images : [],
          elapsed_ms:
            typeof parsed.elapsed_ms === 'number' &&
            Number.isFinite(parsed.elapsed_ms) &&
            parsed.elapsed_ms >= 0
              ? parsed.elapsed_ms
              : 0,
          python_version: typeof parsed.python_version === 'string' ? parsed.python_version : null,
          security_mode: typeof parsed.security_mode === 'string' ? parsed.security_mode : 'loopback-local-redacted',
          error: typeof parsed.error === 'string' ? parsed.error : undefined,
        };
        this.recordAndRenderResult(runIdx, code, normalized);
      }
      this.cellCounter += 1;
      this.promptLabelEl.textContent = `In [${this.cellCounter}]:`;
    } catch (err) {
      if (
        this.destroyed ||
        controller.signal.aborted ||
        seq !== this.execSeq ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      const failPayload: NotebookExecuteResponse = {
        ok: false,
        exit_code: null,
        timed_out: false,
        stdout: '',
        stderr: `NetworkError: Unable to reach local CGS Python bridge (${msg})`,
        truncated: false,
        images: [],
        elapsed_ms: 0,
        python_version: null,
        security_mode: 'offline',
      };
      this.recordAndRenderResult(runIdx, code, failPayload);
      this.cellCounter += 1;
      this.promptLabelEl.textContent = `In [${this.cellCounter}]:`;
    } finally {
      if (this.execAbortController === controller) {
        this.execAbortController = null;
      }
      if (seq === this.execSeq) {
        this.running = false;
        this.syncExecutionButtons(false);
      }
    }
  }

  private recordAndRenderResult(
    index: number,
    code: string,
    result: NotebookExecuteResponse,
  ): void {
    const bounded = normalizeExecuteResult(result);
    this.activeResult = bounded;
    this.activeResultIndex = index;
    const now = new Date();
    const ranAt = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    this.history.unshift({
      index,
      code,
      summary: summarizeCodeLine(code),
      result: bounded,
      ranAt,
    });
    if (this.history.length > MAX_HISTORY_ENTRIES) {
      this.history.length = MAX_HISTORY_ENTRIES;
    }
    let totalChars = 0;
    for (let i = 0; i < this.history.length; i += 1) {
      totalChars += estimateResultChars(this.history[i].result);
      if (i > 0 && totalChars > MAX_HISTORY_BUFFER_CHARS) {
        this.history.length = i;
        break;
      }
    }
    this.renderOutput(index, bounded);
    this.renderHistory();
    uisfx.play(bounded.ok ? 'select' : 'click');
  }

  private renderOutput(index: number, rawRes: NotebookExecuteResponse): void {
    const res = normalizeExecuteResult(rawRes);
    const elapsedMs =
      typeof res.elapsed_ms === 'number' && Number.isFinite(res.elapsed_ms) && res.elapsed_ms >= 0
        ? Math.round(res.elapsed_ms)
        : 0;
    const msStr = `${elapsedMs} ms`;
    const exitStr = res.timed_out
      ? 'Timed Out'
      : typeof res.exit_code === 'number' && Number.isFinite(res.exit_code)
        ? `Exit ${res.exit_code}`
        : 'Error';
    const stdoutText = res.stdout;
    const stderrText = res.stderr;
    const errorText = res.error ?? '';
    const safeImages = res.images;

    const imgStr = safeImages.length > 0 ? `, ${safeImages.length} PNG` : '';
    const truncStr = res.truncated ? ', Truncated 256 KB' : '';
    const droppedStr = res.images_dropped ? ', Plots filtered' : '';
    this.outputStatusEl.textContent = `Out [${index}], ${exitStr}, ${msStr}${imgStr}${truncStr}${droppedStr}`;
    this.outputStatusEl.className = `nb-output-status mono ${res.ok ? 'is-ok' : 'is-err'}`;

    const parts: string[] = [];

    if (stdoutText.length > 0) {
      parts.push(`
        <div class="nb-stream-block nb-stdout-block">
          <div class="nb-stream-label mono">stdout</div>
          <pre class="nb-stream-pre mono">${escapeHtml(stdoutText)}</pre>
        </div>
      `);
    }

    if (stderrText.length > 0) {
      parts.push(`
        <div class="nb-stream-block nb-stderr-block">
          <div class="nb-stream-label mono">stderr</div>
          <pre class="nb-stream-pre mono">${escapeHtml(stderrText)}</pre>
        </div>
      `);
    }

    if (errorText.trim().length > 0 && errorText.trim() !== stderrText.trim()) {
      parts.push(`
        <div class="nb-stream-block nb-stderr-block">
          <div class="nb-stream-label mono">error</div>
          <pre class="nb-stream-pre mono">${escapeHtml(errorText)}</pre>
        </div>
      `);
    }

    if (safeImages.length > 0) {
      const cards = safeImages
        .map(
          (img, idx) => {
            const safeName = sanitizePlotFilename(img.filename, `plot_${idx + 1}.png`);
            const safeKb = (
              (typeof img.bytes === 'number' && Number.isFinite(img.bytes) && img.bytes >= 0
                ? img.bytes
                : 0) / 1024
            ).toFixed(1);
            return `
          <figure class="nb-plot-card">
            <div class="nb-plot-bar">
              <span class="mono">Figure ${idx + 1}, ${escapeHtml(safeName)} (${safeKb} KB)</span>
              <a
                class="nb-btn nb-btn-subtle"
                href="data:${escapeHtml(img.mime)};base64,${img.data_base64}"
                download="${escapeHtml(safeName)}"
              >Download PNG</a>
            </div>
            <div class="nb-plot-frame">
              <img
                class="nb-plot-img"
                src="data:${escapeHtml(img.mime)};base64,${img.data_base64}"
                alt="Matplotlib Figure ${idx + 1}"
              />
            </div>
          </figure>
        `;
          },
        )
        .join('');
      parts.push(`<div class="nb-plots-grid">${cards}</div>`);
    }

    if (parts.length === 0) {
      const emptyMsg = res.timed_out
        ? `Cell timed out after ${msStr} with no stdout or stderr output.`
        : !res.ok
          ? `Cell failed (${exitStr} in ${msStr}) with no stdout or stderr output.`
          : `Cell completed cleanly (${exitStr} in ${msStr}) with no stdout or plot output.`;
      parts.push(`
        <div class="nb-empty-state">
          ${escapeHtml(emptyMsg)}
        </div>
      `);
    }

    this.outputBodyEl.innerHTML = parts.join('');
  }

  private renderHistory(): void {
    if (this.destroyed) return;
    if (this.history.length === 0) {
      this.historyListEl.innerHTML = `<div class="nb-history-empty">No cells executed yet in this session.</div>`;
      return;
    }
    this.historyListEl.innerHTML = '';
    for (let pos = 0; pos < this.history.length; pos += 1) {
      const entry = this.history[pos];
      const elapsedMs =
        typeof entry.result.elapsed_ms === 'number' &&
        Number.isFinite(entry.result.elapsed_ms) &&
        entry.result.elapsed_ms >= 0
          ? Math.round(entry.result.elapsed_ms)
          : 0;
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'nb-history-item';
      item.dataset.historyPos = String(pos);
      item.classList.toggle('active', entry.index === this.activeResultIndex && this.activeResult === entry.result);
      item.innerHTML = `
        <span class="nb-hist-idx mono">In [${entry.index}]</span>
        <span class="nb-hist-code mono">${escapeHtml(entry.summary)}</span>
        <span class="nb-hist-meta mono">
          <span class="nb-hist-badge ${entry.result.ok ? 'is-ok' : 'is-err'}">${entry.result.ok ? 'OK' : 'ERR'}</span>
          ${entry.result.images.length > 0 ? '<span class="nb-hist-png">PNG</span>' : ''}
          <span>${elapsedMs} ms</span>
          <span>${escapeHtml(entry.ranAt)}</span>
        </span>
      `;
      this.historyListEl.appendChild(item);
    }
  }
}
