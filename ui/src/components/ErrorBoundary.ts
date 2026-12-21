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

const MAX_RAW_ERROR_CHARS = 16_384;
const MAX_SUMMARY_CHARS = 180;
const HTML_SCRIPT_STYLE_RE = /<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\b[^>]*>|$)/gi;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const HTML_TAG_RE =
  /<\/?(?:a|body|br|div|em|embed|form|h[1-6]|head|html|iframe|img|input|link|math|meta|object|p|pre|script|span|strong|style|svg|table|td|th|title|tr)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;
const AUTH_OR_COOKIE_QUOTED_RE =
  /(\\"|["'])(?<![A-Za-z0-9])(proxy-authorization|authorization|set-cookie|cookie)\1\s*([:=])\s*(?:\[redacted\](?=$|[\s&,;}\])"'])|\\"(?:[^"\\]|\\\\|\\(?!"))*(?:\\"|$)|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|[^\s,}\]]+)/gi;
const AUTH_OR_COOKIE_HEADER_RE =
  /(?<![A-Za-z0-9])(proxy-authorization|authorization|set-cookie|cookie)\s*(:)\s*(?:\[redacted\](?=$|[\r\n])|(?:\\"(?:[^"\\]|\\\\|\\(?!"))*\\"|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')(?=\s*(?:[,}\]]|$))|[^\r\n]*)/gi;
const SECRET_QUOTED_KEY_RE =
  /(\\"|["'])(?<![A-Za-z0-9])(x-tng-api-key|passwd|pwd|password|client[_-]?secret|live[_-]?token|session[_-]?token|auth[_-]?token|bearer[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|code[_-]?verifier|private[_-]?key|api[_-]?key|access[_-]?key|secret[_-]?key|auth[_-]?key|secret|token)\1\s*([:=])\s*(?:\[redacted\](?=$|[\s&,;}\])"'])|\\"(?:[^"\\]|\\\\|\\(?!"))*(?:\\"|$)|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|[^\s,}\]]+)/gi;
const SECRET_KV_RE =
  /(?<![A-Za-z0-9])(x-tng-api-key|passwd|pwd|password|client[_-]?secret|live[_-]?token|session[_-]?token|auth[_-]?token|bearer[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|code[_-]?verifier|private[_-]?key|api[_-]?key|access[_-]?key|secret[_-]?key|auth[_-]?key|secret|token)\s*([:=])\s*(?:\[redacted\](?=$|[\s&,;}\])"'<>])|\\"(?:[^"\\]|\\\\|\\(?!"))*(?:\\"|$)|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|(?:(?:bearer|basic|token|api[_-]?key|key|oauth)\s+)?[^\s&"',;}\]<>]+)/gi;
const SECRET_QUERY_PARAM_RE =
  /(?:(?<![A-Za-z0-9])|(?<=%(?:3[Ff]|26|3[Bb]|20|22|27)))(x-tng-api-key|live[_-]?token|session[_-]?token|auth[_-]?token|bearer[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|code[_-]?verifier|password|passwd|pwd|secret|token|key|auth|code|state)(=|%3[Dd])(?:\[redacted\](?=$|[\s&,;}\])"'<>])|\\"(?:[^"\\]|\\\\|\\(?!"))*(?:\\"|$)|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|(?:(?!%(?:26|23|3[Bb]|20|22|27))[^\s&#"',;}\]<>])+)/gi;
const AUTH_SCHEME_RE =
  /(?<![A-Za-z0-9])([Bb][Ee][Aa][Rr][Ee][Rr]|Basic)\s+[A-Za-z0-9._~+/=-]{6,}|(?<![A-Za-z0-9])(basic)\s+(?=[A-Za-z0-9._~+/=-]*[A-Z0-9+/=])[A-Za-z0-9._~+/=-]{6,}/g;
const TOKEN_LITERAL_RE =
  /(?<![A-Za-z0-9])(?:eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}|(?:gh[pousr]|github_pat|pk_(?:live|test)|sk_(?:live|test)|hf|npm)_[A-Za-z0-9_-]{12,}|(?:glpat|sk|pypi|xox[baprs])-[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16})(?![A-Za-z0-9_-])/g;
const URL_USERINFO_RE = /(?<![A-Za-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s/@?#]+@/gi;
const REDACTED_MARKER = '[redacted]';

function readStringProp(obj: unknown, key: string): string {
  try {
    if (!obj || typeof obj !== 'object') return '';
    const val = (obj as Record<string, unknown>)[key];
    return typeof val === 'string' ? val : '';
  } catch {
    return '';
  }
}

function sliceSafe(text: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (text.length <= maxLen) return text;
  let end = maxLen;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

function sliceTailSafe(text: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (text.length <= maxLen) return text;
  let start = text.length - maxLen;
  const code = text.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) start += 1;
  return text.slice(start);
}

function redactErrorSecrets(text: string): string {
  return text
    .replace(PEM_PRIVATE_KEY_RE, REDACTED_MARKER)
    .replace(AUTH_OR_COOKIE_QUOTED_RE, `$1$2$1$3${REDACTED_MARKER}`)
    .replace(AUTH_OR_COOKIE_HEADER_RE, `$1$2 ${REDACTED_MARKER}`)
    .replace(SECRET_QUOTED_KEY_RE, `$1$2$1$3${REDACTED_MARKER}`)
    .replace(SECRET_KV_RE, `$1$2${REDACTED_MARKER}`)
    .replace(SECRET_QUERY_PARAM_RE, (full, name: string, sep: string, offset: number, src: string) => {
      const lower = name.toLowerCase();
      if (lower === 'code' || lower === 'state') {
        const before = offset > 0 ? src.slice(Math.max(0, offset - 3), offset) : '';
        const isQueryParam =
          before.endsWith('?') ||
          before.endsWith('&') ||
          before.endsWith(';') ||
          /%3[Ff]$|%26$|%3[Bb]$/.test(before);
        if (!isQueryParam) return full;
      }
      return `${name}${sep}${REDACTED_MARKER}`;
    })
    .replace(AUTH_SCHEME_RE, (_m, scheme1: string | undefined, scheme2: string | undefined) => {
      return `${scheme1 ?? scheme2 ?? 'Bearer'} ${REDACTED_MARKER}`;
    })
    .replace(TOKEN_LITERAL_RE, REDACTED_MARKER)
    .replace(URL_USERINFO_RE, `$1${REDACTED_MARKER}@`);
}

function stripUnsafeControlAndAnsi(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    // Strip CSI ANSI escape sequences (ESC [ ... final-byte)
    if (code === 0x1b && text.charCodeAt(i + 1) === 0x5b) {
      let j = i + 2;
      while (j < text.length) {
        const c = text.charCodeAt(j);
        if (c >= 0x40 && c <= 0x7e) {
          i = j;
          break;
        }
        if (c < 0x20 || c > 0x3f) {
          i = j - 1;
          break;
        }
        j += 1;
      }
      if (j >= text.length) i = text.length;
      continue;
    }
    const isUnsafeControl =
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
    const isBidiOverride =
      (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
    if (isUnsafeControl || isBidiOverride) {
      out += ' ';
      continue;
    }
    out += text[i];
  }
  return out;
}

function trimPartialRedacted(text: string): string {
  const idx = text.lastIndexOf('[');
  if (idx === -1) return text;
  const tail = text.slice(idx);
  if (tail.includes(']')) return text;
  if (tail.length < REDACTED_MARKER.length && REDACTED_MARKER.startsWith(tail)) {
    return text.slice(0, idx);
  }
  return text;
}

/**
 * Strip raw stack traces, Python tracebacks, Rust panic backtraces, HTML
 * error bodies, control characters, and credential/token leaks from an unknown
 * thrown value, returning a concise, user-safe single-line message.
 */
export function sanitizeErrorMessage(
  err: unknown,
  fallback = 'An unexpected error occurred.',
): string {
  const safeFallback =
    typeof fallback === 'string' && fallback.trim() ? fallback.trim() : 'An unexpected error occurred.';
  let raw = '';
  if (err instanceof Error) {
    raw = readStringProp(err, 'message').trim() || readStringProp(err, 'name').trim();
  } else if (typeof err === 'string') {
    raw = err;
  } else if (err && typeof err === 'object') {
    const errProp = readStringProp(err, 'error');
    const msgProp = readStringProp(err, 'message');
    const reasonProp = readStringProp(err, 'reason');
    if (errProp.trim()) {
      raw = errProp;
    } else if (msgProp.trim()) {
      raw = msgProp;
    } else if (reasonProp.trim()) {
      raw = reasonProp;
    }
  }

  raw = raw.trim();
  if (!raw) return safeFallback;

  const hasTraceback = raw.includes('Traceback (most recent call last):');
  if (raw.length > MAX_RAW_ERROR_CHARS) {
    raw = hasTraceback
      ? sliceTailSafe(raw, MAX_RAW_ERROR_CHARS)
      : sliceSafe(raw, MAX_RAW_ERROR_CHARS + 512);
  }

  raw = stripUnsafeControlAndAnsi(raw);

  // Strip HTML error pages (e.g. 502 Bad Gateway from reverse proxy)
  if (/^\s*(?:<!doctype\b|<html\b|<head\b|<body\b)/i.test(raw)) {
    const titleMatch = raw.match(/<title[^>]*>([^<]+)<\/title>/i);
    if (titleMatch?.[1]?.trim()) {
      raw = titleMatch[1].trim();
    } else {
      return safeFallback;
    }
  }

  raw = raw
    .replace(HTML_SCRIPT_STYLE_RE, ' ')
    .replace(HTML_COMMENT_RE, ' ')
    .replace(HTML_TAG_RE, ' ');
  raw = redactErrorSecrets(raw);

  // Python traceback: keep only the final exception summary line
  if (hasTraceback || /Traceback \(most recent call last\):/i.test(raw)) {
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
  summary = redactErrorSecrets(summary).replace(/\s+/g, ' ').trim();

  if (!summary) return safeFallback;
  if (summary.length > MAX_SUMMARY_CHARS) {
    const clipped = trimPartialRedacted(sliceSafe(summary, MAX_SUMMARY_CHARS - 3)).trimEnd();
    return clipped ? `${clipped}...` : safeFallback;
  }
  return summary;
}

export function isBenignRuntimeError(err: unknown): boolean {
  let msg = '';
  if (err instanceof Error) {
    msg = `${readStringProp(err, 'name')}: ${readStringProp(err, 'message')}`;
  } else if (typeof err === 'string') {
    msg = err;
  } else if (err && typeof err === 'object') {
    msg = [readStringProp(err, 'name'), readStringProp(err, 'message'), readStringProp(err, 'reason')]
      .filter(Boolean)
      .join(': ');
  }
  if (!msg) return false;
  return BENIGN_RUNTIME_PATTERNS.some((re) => re.test(msg));
}

function ensureErrorBoundaryStyles(): void {
  if (typeof document === 'undefined' || !document.head) return;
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
  private actionsAc = new AbortController();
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
    this.actionsAc.abort();
    this.actionsAc = new AbortController();
    const { signal } = this.actionsAc;
    this.actionsEl.textContent = '';

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'cgs-error-boundary-btn is-primary';
    retryBtn.dataset.action = 'error-retry';
    retryBtn.textContent =
      typeof this.actions.retryLabel === 'string' && this.actions.retryLabel.trim()
        ? this.actions.retryLabel
        : 'Retry';
    retryBtn.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        const onRetry = this.actions.onRetry;
        this.clear();
        if (onRetry) {
          onRetry();
        } else if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
          window.location.reload();
        }
      },
      { signal },
    );
    this.actionsEl.appendChild(retryBtn);

    if (this.actions.onOpenLocalFile) {
      const localBtn = document.createElement('button');
      localBtn.type = 'button';
      localBtn.className = 'cgs-error-boundary-btn';
      localBtn.dataset.action = 'error-open-local';
      localBtn.textContent =
        typeof this.actions.openLocalLabel === 'string' && this.actions.openLocalLabel.trim()
          ? this.actions.openLocalLabel
          : 'Open Local File';
      localBtn.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          const onOpenLocalFile = this.actions.onOpenLocalFile;
          this.clear();
          onOpenLocalFile?.();
        },
        { signal },
      );
      this.actionsEl.appendChild(localBtn);
    }

    if (this.actions.onInstallManagedEnv) {
      const envBtn = document.createElement('button');
      envBtn.type = 'button';
      envBtn.className = 'cgs-error-boundary-btn';
      envBtn.dataset.action = 'error-install-env';
      envBtn.textContent =
        typeof this.actions.installEnvLabel === 'string' && this.actions.installEnvLabel.trim()
          ? this.actions.installEnvLabel
          : 'Install Managed Env';
      envBtn.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          const onInstallManagedEnv = this.actions.onInstallManagedEnv;
          this.clear();
          onInstallManagedEnv?.();
        },
        { signal },
      );
      this.actionsEl.appendChild(envBtn);
    }

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'cgs-error-boundary-btn';
    dismissBtn.dataset.action = 'error-dismiss';
    dismissBtn.textContent = 'Dismiss';
    dismissBtn.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        this.clear();
      },
      { signal },
    );
    this.actionsEl.appendChild(dismissBtn);
  }

  capture(err: unknown, contextTitle = 'Workspace error'): void {
    if (this.destroyed || isBenignRuntimeError(err)) return;
    this.titleEl.textContent = sanitizeErrorMessage(contextTitle, 'Workspace error');
    this.msgEl.textContent = sanitizeErrorMessage(err);
    this.el.hidden = false;
  }

  clear(): void {
    this.el.hidden = true;
    this.titleEl.textContent = 'Something went wrong';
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
    if (this.destroyed) return;
    this.destroyed = true;
    this.actionsAc.abort();
    this.actions = {};
    this.clear();
    this.actionsEl.textContent = '';
    this.el.remove();
  }
}

export function installGlobalErrorBoundary(
  opts: GlobalErrorBoundaryOptions = {},
): { boundary: ErrorBoundary; dispose: () => void } {
  const boundary = new ErrorBoundary(opts);
  let disposed = false;

  const onWindowError = (event: ErrorEvent): void => {
    if (!event || disposed) return;
    const err = event.error ?? event.message;
    if (isBenignRuntimeError(err)) return;
    boundary.capture(err, 'Unexpected workspace error');
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
    if (!event || disposed) return;
    if (isBenignRuntimeError(event.reason)) return;
    boundary.capture(event.reason, 'Background operation failed');
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('error', onWindowError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    }
    opts.signal?.removeEventListener('abort', dispose);
    boundary.destroy();
  };

  if (opts.signal?.aborted) {
    dispose();
    return { boundary, dispose };
  }

  const host = opts.container ?? (typeof document !== 'undefined' ? document.body : null);
  if (host) {
    host.appendChild(boundary.el);
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('error', onWindowError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
  }

  opts.signal?.addEventListener('abort', dispose, { once: true });

  return { boundary, dispose };
}
