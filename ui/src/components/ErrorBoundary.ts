/**
 * Global and panel-scoped ErrorBoundary for HaloSight UI.
 *
 * Sanitizes runtime errors (stripping JS stack frames, Python tracebacks,
 * Rust backtraces, and HTML error pages) and presents an accessible,
 * WCAG AA compliant recovery banner with actionable buttons.
 */

export interface ErrorBoundaryRecoveryActions {
  onRetry?: () => void;
  onOpenLocalFile?: () => void;
  onInstallManagedEnv?: () => void;
  retryLabel?: string;
  openLocalLabel?: string;
  installEnvLabel?: string;
}

export interface GlobalErrorBoundaryOptions extends ErrorBoundaryRecoveryActions {
  container?: HTMLElement | null;
  signal?: AbortSignal;
}

const BENIGN_RUNTIME_PATTERNS = [
  /ResizeObserver loop/i,
  /^AbortError\b/i,
  /The user aborted a request/i,
  /The operation was aborted/i,
];

/**
 * Strip raw stack traces, Python tracebacks, Rust panic backtraces, and HTML
 * error bodies from an unknown thrown value, returning a concise, user-safe
 * single-line message.
 */
export function sanitizeErrorMessage(
  err: unknown,
  fallback = 'An unexpected error occurred.',
): string {
  let raw = '';
  if (err instanceof Error) {
    raw = err.message || err.name || '';
  } else if (typeof err === 'string') {
    raw = err;
  } else if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if (typeof rec.error === 'string' && rec.error.trim()) {
      raw = rec.error;
    } else if (typeof rec.message === 'string' && rec.message.trim()) {
      raw = rec.message;
    } else if (typeof rec.reason === 'string' && rec.reason.trim()) {
      raw = rec.reason;
    }
  }

  raw = raw.trim();
  if (!raw) return fallback;

  // Strip HTML error pages (e.g. 502 Bad Gateway from reverse proxy)
  if (/^\s*<(?:!doctype|html|head|body)\b/i.test(raw)) {
    const titleMatch = raw.match(/<title[^>]*>([^<]+)<\/title>/i);
    if (titleMatch?.[1]?.trim()) {
      raw = titleMatch[1].trim();
    } else {
      return fallback;
    }
  }

  // Python traceback: keep only the final exception summary line
  if (/Traceback \(most recent call last\):/i.test(raw)) {
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !/^File\s+"/.test(l) && !/^Traceback \(most recent call last\):/i.test(l));
    raw = lines[lines.length - 1] ?? '';
  }

  // Rust panic / backtrace: strip `stack backtrace:` and location noise
  raw = raw.replace(/\bstack backtrace:[\s\S]*$/i, '').trim();
  raw = raw.replace(/\bnote: run with `RUST_BACKTRACE=[\s\S]*$/i, '').trim();

  // JS / V8 / Firefox stack frames
  const cleanedLines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      if (/^at\s+\S+/.test(line)) return false;
      if (/^\S*@https?:\/\//.test(line)) return false;
      if (/^File\s+"[^"]+",\s+line\s+\d+/i.test(line)) return false;
      if (/^\d+:\s+0x[0-9a-f]+/i.test(line)) return false;
      return true;
    });

  let summary = cleanedLines[0] ?? '';
  // Also strip inline ` at fn (file.ts:12:34)` appended on the same line
  summary = summary.replace(/\s+at\s+[\w.$<>]+\s+\([^)]+:\d+:\d+\).*$/, '').trim();
  summary = summary.replace(/\s+at\s+(?:https?:\/\/|file:\/\/|\/)[^\s)]+:\d+:\d+.*$/, '').trim();
  summary = summary.replace(/\s+/g, ' ').trim();

  if (!summary) return fallback;
  if (summary.length > 180) {
    return `${summary.slice(0, 177).trimEnd()}...`;
  }
  return summary;
}

export function isBenignRuntimeError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? `${err.name}: ${err.message}`
      : typeof err === 'string'
        ? err
        : '';
  if (!msg) return false;
  return BENIGN_RUNTIME_PATTERNS.some((re) => re.test(msg));
}

let errorBoundaryStylesInjected = false;
function ensureErrorBoundaryStyles(): void {
  if (errorBoundaryStylesInjected || typeof document === 'undefined') return;
  errorBoundaryStylesInjected = true;
  if (document.getElementById('cgs-error-boundary-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-error-boundary-styles';
  style.textContent = `
    .cgs-error-boundary {
      position: fixed;
      top: 12px;
      left: 50%;
      transform: translateX(-50%);
      z-index: var(--z-modal-top, 1200);
      width: min(740px, calc(100vw - 24px));
      padding: 10px 14px;
      border-radius: 8px;
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px 12px;
      background: #7f1d1d;
      border: 1px solid #f87171;
      color: #ffffff;
      font-family: inherit;
      font-size: 13px;
      line-height: 1.4;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
    }
    .cgs-error-boundary[hidden] {
      display: none !important;
    }
    .cgs-error-boundary-copy {
      flex: 1 1 260px;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .cgs-error-boundary-title {
      font-weight: 600;
      color: #ffffff;
    }
    .cgs-error-boundary-msg {
      font-size: 12px;
      color: #fee2e2;
      word-break: break-word;
    }
    .cgs-error-boundary-actions {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      margin-left: auto;
    }
    .cgs-error-boundary-btn {
      min-height: 28px;
      padding: 0 10px;
      border-radius: 6px;
      border: 1px solid #fca5a5;
      background: #450a0a;
      color: #ffffff;
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .cgs-error-boundary-btn:hover {
      background: #2b0707;
    }
    .cgs-error-boundary-btn.is-primary {
      background: #ffffff;
      border-color: #ffffff;
      color: #7f1d1d;
      font-weight: 600;
    }
    .cgs-error-boundary-btn.is-primary:hover {
      background: #fee2e2;
    }
    .cgs-error-boundary-btn:focus-visible {
      outline: 2px solid #ffffff;
      outline-offset: 2px;
    }
  `;
  document.head.appendChild(style);
}

export class ErrorBoundary {
  readonly el: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly msgEl: HTMLElement;
  private readonly actionsEl: HTMLElement;
  private actions: ErrorBoundaryRecoveryActions;
  private destroyed = false;

  constructor(actions: ErrorBoundaryRecoveryActions = {}) {
    ensureErrorBoundaryStyles();
    this.actions = actions;
    this.el = document.createElement('div');
    this.el.className = 'cgs-error-boundary';
    this.el.setAttribute('role', 'alert');
    this.el.setAttribute('aria-live', 'assertive');
    this.el.setAttribute('data-slot', 'error-boundary');
    this.el.hidden = true;

    const copy = document.createElement('div');
    copy.className = 'cgs-error-boundary-copy';

    this.titleEl = document.createElement('span');
    this.titleEl.className = 'cgs-error-boundary-title';
    this.titleEl.setAttribute('data-slot', 'error-boundary-title');
    this.titleEl.textContent = 'Something went wrong';

    this.msgEl = document.createElement('span');
    this.msgEl.className = 'cgs-error-boundary-msg';
    this.msgEl.setAttribute('data-slot', 'error-boundary-msg');

    copy.append(this.titleEl, this.msgEl);

    this.actionsEl = document.createElement('div');
    this.actionsEl.className = 'cgs-error-boundary-actions';

    this.el.append(copy, this.actionsEl);
    this.renderActions();
  }

  private renderActions(): void {
    this.actionsEl.textContent = '';

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'cgs-error-boundary-btn is-primary';
    retryBtn.dataset.action = 'error-retry';
    retryBtn.textContent = this.actions.retryLabel ?? 'Retry';
    retryBtn.addEventListener('click', () => {
      this.clear();
      if (this.actions.onRetry) {
        this.actions.onRetry();
      } else if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
        window.location.reload();
      }
    });
    this.actionsEl.appendChild(retryBtn);

    if (this.actions.onOpenLocalFile) {
      const localBtn = document.createElement('button');
      localBtn.type = 'button';
      localBtn.className = 'cgs-error-boundary-btn';
      localBtn.dataset.action = 'error-open-local';
      localBtn.textContent = this.actions.openLocalLabel ?? 'Open Local File';
      localBtn.addEventListener('click', () => {
        this.clear();
        this.actions.onOpenLocalFile?.();
      });
      this.actionsEl.appendChild(localBtn);
    }

    if (this.actions.onInstallManagedEnv) {
      const envBtn = document.createElement('button');
      envBtn.type = 'button';
      envBtn.className = 'cgs-error-boundary-btn';
      envBtn.dataset.action = 'error-install-env';
      envBtn.textContent = this.actions.installEnvLabel ?? 'Install Managed Env';
      envBtn.addEventListener('click', () => {
        this.clear();
        this.actions.onInstallManagedEnv?.();
      });
      this.actionsEl.appendChild(envBtn);
    }

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'cgs-error-boundary-btn';
    dismissBtn.dataset.action = 'error-dismiss';
    dismissBtn.textContent = 'Dismiss';
    dismissBtn.addEventListener('click', () => {
      this.clear();
    });
    this.actionsEl.appendChild(dismissBtn);
  }

  capture(err: unknown, contextTitle = 'Workspace error'): void {
    if (this.destroyed || isBenignRuntimeError(err)) return;
    this.titleEl.textContent = contextTitle;
    this.msgEl.textContent = sanitizeErrorMessage(err);
    this.el.hidden = false;
  }

  clear(): void {
    this.el.hidden = true;
    this.msgEl.textContent = '';
  }

  isVisible(): boolean {
    return !this.el.hidden;
  }

  runGuarded<T>(contextTitle: string, fn: () => T): T | undefined {
    try {
      const res = fn();
      if (res && typeof (res as unknown as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(res).catch((err: unknown) => {
          this.capture(err, contextTitle);
        });
      }
      return res;
    } catch (err) {
      this.capture(err, contextTitle);
      return undefined;
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.el.remove();
  }
}

export function installGlobalErrorBoundary(
  opts: GlobalErrorBoundaryOptions = {},
): { boundary: ErrorBoundary; dispose: () => void } {
  const boundary = new ErrorBoundary(opts);
  const host = opts.container ?? (typeof document !== 'undefined' ? document.body : null);
  if (host) {
    host.appendChild(boundary.el);
  }

  const onWindowError = (event: ErrorEvent): void => {
    const err = event.error ?? event.message;
    if (isBenignRuntimeError(err)) return;
    boundary.capture(err, 'Unexpected workspace error');
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    if (isBenignRuntimeError(event.reason)) return;
    boundary.capture(event.reason, 'Background operation failed');
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('error', onWindowError, { signal: opts.signal });
    window.addEventListener('unhandledrejection', onUnhandledRejection, { signal: opts.signal });
  }

  const dispose = (): void => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('error', onWindowError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    }
    boundary.destroy();
  };

  opts.signal?.addEventListener('abort', dispose, { once: true });

  return { boundary, dispose };
}
