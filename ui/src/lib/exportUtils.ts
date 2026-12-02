/**
 * Shared UI export & download helpers:
 * - Single-pass LaTeX escaping for all 10 LaTeX special characters
 * - RFC-4180 CSV cell escaping (including CR/LF, comma, and double-quote)
 * - Safe Python / POSIX shell escaping for reproducible script exports
 * - Centralized Blob download helper with deferred URL.revokeObjectURL
 */

const LATEX_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '\\': '\\textbackslash{}',
  '#': '\\#',
  '$': '\\$',
  '%': '\\%',
  '&': '\\&',
  '_': '\\_',
  '{': '\\{',
  '}': '\\}',
  '^': '\\textasciicircum{}',
  '~': '\\textasciitilde{}',
};

/**
 * Escape all 10 LaTeX special characters in a single pass so replacement
 * sequences (such as `\textbackslash{}`) are never re-escaped.
 */
export function escapeLatex(text: string): string {
  return text.replace(/[\\#$%&_{}^~]/g, (ch) => LATEX_ESCAPE_MAP[ch] ?? ch);
}

/**
 * RFC-4180 CSV cell escaper. Quotes any value containing `"`, `,`, `\r`, or `\n`
 * and doubles internal double-quotes.
 */
export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  const s = String(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Format a string as a safe Python double-quoted string literal.
 */
export function escapePythonString(value: string): string {
  return JSON.stringify(value);
}

/**
 * Sanitize text interpolated into a single-line Python `"""..."""` docstring
 * or `# ...` comment so it cannot terminate the docstring or inject new lines.
 */
export function sanitizePythonDocstring(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');
}

/**
 * Escape a string for safe inclusion inside POSIX single quotes (`'...'`).
 */
export function escapeShellSingleQuoted(value: string): string {
  return value.replace(/'/g, "'\\''");
}

/**
 * Trigger a browser file download from a Blob, appending the anchor to
 * `document.body` (required by Firefox) and deferring `URL.revokeObjectURL`
 * so asynchronous browser download pipelines do not race with revocation.
 */
export function triggerBlobDownload(
  blob: Blob,
  filename: string,
  revokeDelayMs = 1000,
): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  const schedule = typeof window !== 'undefined' ? window.setTimeout : setTimeout;
  schedule(() => URL.revokeObjectURL(url), revokeDelayMs);
}

/**
 * Convenience helper to download a UTF-8 text payload as a file.
 */
export function downloadTextFile(
  content: string,
  filename: string,
  mime = 'text/plain;charset=utf-8',
  revokeDelayMs = 1000,
): void {
  triggerBlobDownload(new Blob([content], { type: mime }), filename, revokeDelayMs);
}

export type CsvCellValue = string | number | boolean | null | undefined;

/**
 * Build an RFC-4180 compliant CSV string from column headers and row arrays.
 * Ends with a trailing newline for clean POSIX / spreadsheet ingestion.
 */
export function buildCsvContent(
  headers: readonly string[],
  rows: readonly (readonly CsvCellValue[])[],
): string {
  const lines: string[] = [headers.map((h) => escapeCsvCell(h)).join(',')];
  for (const row of rows) {
    lines.push(row.map((cell) => escapeCsvCell(cell)).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Serialize a value as formatted JSON and trigger a browser download.
 */
export function downloadJsonFile(
  data: unknown,
  filename: string,
  indent = 2,
  revokeDelayMs = 1000,
): void {
  const json = typeof data === 'string' ? data : JSON.stringify(data, null, indent);
  downloadTextFile(json, filename, 'application/json;charset=utf-8', revokeDelayMs);
}

/**
 * Build an RFC-4180 CSV payload from headers and rows and trigger a browser download.
 */
export function downloadCsvFile(
  headers: readonly string[],
  rows: readonly (readonly CsvCellValue[])[],
  filename: string,
  revokeDelayMs = 1000,
): void {
  downloadTextFile(buildCsvContent(headers, rows), filename, 'text/csv;charset=utf-8', revokeDelayMs);
}

/**
 * Download a Python script (`.py`) with UTF-8 `text/x-python` MIME type.
 */
export function downloadPythonFile(
  script: string,
  filename: string,
  revokeDelayMs = 1000,
): void {
  downloadTextFile(script, filename, 'text/x-python;charset=utf-8', revokeDelayMs);
}

/**
 * Download a BibTeX citation file (`.bib`) with UTF-8 `application/x-bibtex` MIME type.
 */
export function downloadBibtexFile(
  bibtex: string,
  filename: string,
  revokeDelayMs = 1000,
): void {
  downloadTextFile(bibtex, filename, 'application/x-bibtex;charset=utf-8', revokeDelayMs);
}

/**
 * Copy text to the system clipboard with a safe DOM textarea fallback for
 * non-secure or headless browser contexts where `navigator.clipboard` is unavailable.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export interface CopyFeedbackOptions {
  /** Optional button whose textContent temporarily switches to `copiedLabel`. */
  button?: HTMLButtonElement | null;
  /** Temporary label shown on `button` after a successful copy (default: `'Copied'`). */
  copiedLabel?: string;
  /** Duration in ms before restoring `button.textContent` (default: `1500`). */
  durationMs?: number;
  /** Optional notification callback invoked on successful copy. */
  onNotify?: (title: string, sub?: string) => void;
  /** Notification title when `onNotify` is provided. */
  notifyTitle?: string;
  /** Notification subtitle when `onNotify` is provided. */
  notifySub?: string;
}

/**
 * Copy text to the clipboard and optionally show transient button feedback and/or
 * invoke a toast notification callback.
 */
export async function copyTextWithFeedback(
  text: string,
  opts: CopyFeedbackOptions = {},
): Promise<boolean> {
  const ok = await copyTextToClipboard(text);
  if (!ok) return false;
  if (opts.button) {
    const btn = opts.button;
    const prev = btn.dataset.origLabel ?? btn.textContent ?? '';
    btn.dataset.origLabel = prev;
    btn.textContent = opts.copiedLabel ?? 'Copied';
    const schedule = typeof window !== 'undefined' ? window.setTimeout : setTimeout;
    schedule(() => {
      if (btn.textContent === (opts.copiedLabel ?? 'Copied')) {
        btn.textContent = prev;
      }
      delete btn.dataset.origLabel;
    }, opts.durationMs ?? 1500);
  }
  if (opts.onNotify && opts.notifyTitle) {
    opts.onNotify(opts.notifyTitle, opts.notifySub);
  }
  return true;
}
