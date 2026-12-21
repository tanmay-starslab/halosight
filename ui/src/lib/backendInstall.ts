import { API_BASE, getDesktopAuthToken, readApiErrorMessage, sanitizeApiErrorText } from '../api/client';

const MAX_TIMER_DELAY_MS = 2_147_483_647;
const MAX_NDJSON_LINE_CHARS = 1024 * 1024;
const MAX_LOG_LINE_CHARS = 4096;
const ALLOWED_GIT_HOSTS = new Set(['github.com', 'gitlab.lam.fr']);

const URL_USERINFO_RE = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;
const ENV_SECRET_ASSIGN_RE =
  /\b([A-Z0-9_]*(?:TOKEN|SECRET|API_KEY|APIKEY|PASSWORD|PASSWD|AUTH_HEADER|ACCESS_KEY))\s*([:=])\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s&,;}\]]+)/gi;
const CLI_SECRET_FLAG_RE =
  /(?<![A-Za-z0-9_-])(--(?:token|password|passwd|api[-_]?key|secret|auth[-_]?token|bearer|header)|-H)(?:=|\s+)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\S+)/gi;
const COMMAND_LEAK_RE =
  /(?:\/[^\s"']+\/)?(?:python(?:\d+(?:\.\d+)?)?\s+-m\s+pip|uv\s+(?:pip\s+)?(?:install|sync))\s+[^\r\n]*/gi;
const LOG_SECRET_LITERAL_RE =
  /(?:[Bb][Ee][Aa][Rr][Ee][Rr]\s+[A-Za-z0-9._~+/=-]{6,}|[Bb][Aa][Ss][Ii][Cc]\s+[A-Za-z0-9._~+/=-]{8,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}|(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b)/g;

export interface BackendInstallResult {
  ok: boolean;
  code: number | null;
  error: string | null;
}

function makeNamedError(name: 'AbortError' | 'TimeoutError', message: string, reason?: unknown): Error {
  if (name === 'AbortError' && reason instanceof Error) return reason;
  const msg = typeof reason === 'string' && reason.trim() ? reason.trim() : message;
  if (typeof DOMException !== 'undefined') return new DOMException(msg, name);
  const err = new Error(msg);
  err.name = name;
  return err;
}

/** @internal */
export function normalizeApiBase(apiBase?: string): string {
  const base = typeof apiBase === 'string' ? apiBase : API_BASE;
  return base.trim().replace(/\/+$/, '');
}

/** @internal */
export function sanitizeInstallError(raw: string): string {
  if (typeof raw !== 'string') return '';
  const scrubbed = raw
    .replace(URL_USERINFO_RE, '$1[redacted]@')
    .replace(ENV_SECRET_ASSIGN_RE, '$1$2[redacted]')
    .replace(CLI_SECRET_FLAG_RE, '$1 [redacted]')
    .replace(COMMAND_LEAK_RE, '[command redacted]');
  return sanitizeApiErrorText(scrubbed);
}

/** @internal */
export function redactInstallLogLine(raw: string): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || (code >= 0x20 && code !== 0x7f)) out += raw[i];
  }
  out = out
    .replace(URL_USERINFO_RE, '$1[redacted]@')
    .replace(ENV_SECRET_ASSIGN_RE, '$1$2[redacted]')
    .replace(CLI_SECRET_FLAG_RE, '$1 [redacted]')
    .replace(LOG_SECRET_LITERAL_RE, '[redacted]');
  const tok = getDesktopAuthToken();
  if (typeof tok === 'string') {
    const trimmed = tok.trim();
    if (trimmed.length >= 6) {
      out = out.split(trimmed).join('[redacted]');
      const encoded = encodeURIComponent(trimmed);
      if (encoded !== trimmed) out = out.split(encoded).join('[redacted]');
    }
  }
  if (out.length > MAX_LOG_LINE_CHARS) {
    return `${out.slice(0, MAX_LOG_LINE_CHARS - 3)}...`;
  }
  return out;
}

/** @internal */
export async function readInstallError(resp: Response): Promise<string> {
  const status =
    resp && typeof resp.status === 'number' && Number.isFinite(resp.status) ? resp.status : 0;
  const fallback = status > 0 ? `HTTP ${status}` : 'HTTP error';
  const raw = await readApiErrorMessage(resp, { jsonOnly: true, fields: ['error'], fallback });
  return sanitizeInstallError(raw) || fallback;
}

/** @internal */
export function createScopedAbort(
  signal?: AbortSignal,
  timeoutMs?: number,
): { signal: AbortSignal | undefined; timedOut: () => boolean; cleanup: () => void } {
  const hasTimeout = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0;
  if (!hasTimeout) {
    return { signal, timedOut: () => false, cleanup: () => {} };
  }
  const safeDelay = Math.min(Math.floor(timeoutMs), MAX_TIMER_DELAY_MS);
  const ctrl = new AbortController();
  let didTimeout = false;
  let onParentAbort: (() => void) | null = null;
  if (signal) {
    if (signal.aborted) {
      ctrl.abort(signal.reason);
    } else {
      onParentAbort = () => ctrl.abort(signal.reason);
      signal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    didTimeout = true;
    ctrl.abort(makeNamedError('TimeoutError', `Request timed out after ${safeDelay} ms`));
  }, safeDelay);
  let cleaned = false;
  return {
    signal: ctrl.signal,
    timedOut: () => didTimeout,
    cleanup: () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timer);
      if (signal && onParentAbort) {
        signal.removeEventListener('abort', onParentAbort);
      }
      onParentAbort = null;
    },
  };
}

/**
 * `POST /api/backends/install` for one backend id and follow pip's streamed NDJSON output.
 * The server picks the pip arguments from its own catalog; only the id is sent.
 */
export async function installBackendPackage(
  id: string,
  onLine: (line: string) => void,
  opts: { apiBase?: string; fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<BackendInstallResult> {
  const cleanId = typeof id === 'string' ? id.trim() : '';
  if (!cleanId || /[\x00-\x1f\x7f]/.test(cleanId)) {
    return { ok: false, code: null, error: 'Invalid backend id' };
  }
  const emitLine = typeof onLine === 'function' ? onLine : () => {};
  const safeOpts = opts ?? {};
  const doFetch = safeOpts.fetchImpl ?? ((input, init) => fetch(input, init));
  const scoped = createScopedAbort(safeOpts.signal, safeOpts.timeoutMs);
  try {
    const resp = await doFetch(`${normalizeApiBase(safeOpts.apiBase)}/api/backends/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: cleanId }),
      signal: scoped.signal,
    });
    if (!resp.ok) {
      return { ok: false, code: null, error: await readInstallError(resp) };
    }
    if (!resp.body) {
      return { ok: false, code: null, error: 'Empty install response stream' };
    }
    const contentType = (resp.headers?.get?.('content-type') ?? '').toLowerCase();
    if (contentType.includes('text/html')) {
      if (typeof resp.body.cancel === 'function') {
        void resp.body.cancel().catch(() => {});
      }
      return { ok: false, code: null, error: 'Expected NDJSON install stream but received HTML' };
    }
    let result: BackendInstallResult = { ok: false, code: null, error: 'Install stream ended early' };
    let done = false;
    await readNdjson(
      resp.body,
      (frame) => {
        if (done) return;
        if (frame.t === 'log' && typeof frame.line === 'string') {
          emitLine(redactInstallLogLine(frame.line));
        } else if (frame.t === 'done') {
          done = true;
          const code = typeof frame.code === 'number' && Number.isInteger(frame.code) ? frame.code : null;
          const rawErr = typeof frame.error === 'string' ? sanitizeInstallError(frame.error) : '';
          const error = rawErr || null;
          const ok = frame.ok === true && (code === null || code === 0) && error === null;
          result = { ok, code, error };
        }
      },
      { signal: scoped.signal },
    );
    return result;
  } catch (err) {
    if (scoped.timedOut()) {
      throw makeNamedError('TimeoutError', 'Backend install timed out');
    }
    throw err;
  } finally {
    scoped.cleanup();
  }
}

/** Read an NDJSON body, calling `onFrame` for each parsed object (unparseable lines are skipped). */
export async function readNdjson(
  body: ReadableStream<Uint8Array>,
  onFrame: (frame: Record<string, unknown>) => void,
  opts: { signal?: AbortSignal; maxLineChars?: number } = {},
): Promise<void> {
  if (!body || typeof body.getReader !== 'function' || typeof onFrame !== 'function') return;
  const signal = opts?.signal;
  if (signal?.aborted) {
    if (typeof body.cancel === 'function') void body.cancel(signal.reason).catch(() => {});
    throw makeNamedError('AbortError', 'Aborted', signal.reason);
  }
  const maxLineChars =
    typeof opts?.maxLineChars === 'number' && Number.isFinite(opts.maxLineChars) && opts.maxLineChars > 0
      ? Math.floor(opts.maxLineChars)
      : MAX_NDJSON_LINE_CHARS;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let discarding = false;
  let finished = false;
  const onAbort = () => {
    void reader.cancel(signal?.reason).catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const handle = (raw: string) => {
    if (!raw.trim()) return;
    try {
      const frame: unknown = JSON.parse(raw);
      if (frame && typeof frame === 'object' && !Array.isArray(frame)) {
        onFrame(frame as Record<string, unknown>);
      }
    } catch {
      // not JSON
    }
  };
  try {
    for (;;) {
      if (signal?.aborted) {
        throw makeNamedError('AbortError', 'Aborted', signal.reason);
      }
      const { done, value } = await reader.read();
      if (signal?.aborted) {
        throw makeNamedError('AbortError', 'Aborted', signal.reason);
      }
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      let chunk = decoder.decode(value, { stream: true });
      while (chunk.length > 0) {
        if (discarding) {
          const nl = chunk.indexOf('\n');
          if (nl < 0) {
            chunk = '';
            break;
          }
          discarding = false;
          chunk = chunk.slice(nl + 1);
          continue;
        }
        buffer += chunk;
        chunk = '';
        let nl = buffer.indexOf('\n');
        while (nl >= 0) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (line.length <= maxLineChars) handle(line);
          nl = buffer.indexOf('\n');
        }
        if (buffer.length > maxLineChars) {
          buffer = '';
          discarding = true;
        }
      }
    }
    const tail = decoder.decode();
    if (!discarding && buffer.length + tail.length <= maxLineChars) {
      handle(buffer + tail);
    }
    finished = true;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!finished) {
      void reader.cancel().catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      // already released
    }
  }
}

/** Text for a failed install: the server error, else pip's own last line (its reason), else the exit code. */
export function installFailureLine(result: BackendInstallResult, lastLog: string | null): string {
  const err = typeof result?.error === 'string' ? sanitizeInstallError(result.error) : '';
  if (err) return err;
  const log = typeof lastLog === 'string' ? sanitizeInstallError(lastLog) : '';
  if (log) return log;
  const code =
    typeof result?.code === 'number' && Number.isInteger(result.code) ? result.code : 'unknown';
  return `pip exited with code ${code}`;
}

function isValidPipRequirement(token: string): boolean {
  if (!token) return false;
  if (token.startsWith('git+https://')) {
    const rest = token.slice('git+https://'.length);
    const slash = rest.indexOf('/');
    if (slash <= 0) return false;
    const host = rest.slice(0, slash);
    const path = rest.slice(slash + 1);
    if (!ALLOWED_GIT_HOSTS.has(host) || !path.includes('/') || rest.includes('..')) return false;
    if (!path.split('/').every((seg) => seg.length > 0)) return false;
    return /^[A-Za-z0-9\-_./@#=+]+$/.test(rest);
  }
  if (token.includes('..')) return false;
  return /^[A-Za-z0-9][A-Za-z0-9\-_.\[\],<>=!~]*$/.test(token);
}

/** Mirrors the server rule: only catalog `pip install` entries for Python packages can be installed. */
export function canInstallBackend(pkg: { installed: boolean; kind: string; install_cmd: string }): boolean {
  if (!pkg || typeof pkg !== 'object') return false;
  if (pkg.installed !== false || typeof pkg.kind !== 'string' || pkg.kind === 'binary') return false;
  if (typeof pkg.install_cmd !== 'string') return false;
  const trimmed = pkg.install_cmd.trim();
  if (!trimmed.startsWith('pip install ')) return false;
  const tokens = trimmed.slice('pip install '.length).trim().split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every(isValidPipRequirement);
}
