import { API_BASE } from '../api/client';

export interface BackendInstallResult {
  ok: boolean;
  code: number | null;
  error: string | null;
}

/**
 * `POST /api/backends/install` for one backend id and follow pip's streamed NDJSON output.
 * The server picks the pip arguments from its own catalog; only the id is sent.
 */
export async function installBackendPackage(
  id: string,
  onLine: (line: string) => void,
  opts: { apiBase?: string; fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<BackendInstallResult> {
  const doFetch = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  const resp = await doFetch(`${opts.apiBase ?? API_BASE}/api/backends/install`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
    signal: opts.signal,
  });
  if (!resp.ok || !resp.body) {
    let error = `HTTP ${resp.status}`;
    try {
      const body = (await resp.json()) as { error?: string };
      if (body.error) error = body.error;
    } catch {
      // not JSON
    }
    return { ok: false, code: null, error };
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: BackendInstallResult = { ok: false, code: null, error: 'Install stream ended early' };
  const handle = (raw: string) => {
    if (!raw.trim()) return;
    let frame: { t?: string; line?: string; ok?: boolean; code?: number | null; error?: string | null };
    try {
      frame = JSON.parse(raw);
    } catch {
      return;
    }
    if (frame.t === 'log' && typeof frame.line === 'string') onLine(frame.line);
    if (frame.t === 'done') {
      result = { ok: frame.ok === true, code: frame.code ?? null, error: frame.error ?? null };
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      handle(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf('\n');
    }
  }
  handle(buffer + decoder.decode());
  return result;
}

/** Text for a failed install: the server error, else pip's own last line (its reason), else the exit code. */
export function installFailureLine(result: BackendInstallResult, lastLog: string | null): string {
  return result.error ?? lastLog ?? `pip exited with code ${result.code ?? 'unknown'}`;
}

/** Mirrors the server rule: only catalog `pip install` entries for Python packages can be installed. */
export function canInstallBackend(pkg: { installed: boolean; kind: string; install_cmd: string }): boolean {
  return !pkg.installed && pkg.kind !== 'binary' && /^pip install \S/.test((pkg.install_cmd ?? '').trim());
}
