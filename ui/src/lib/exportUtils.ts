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
    .replace(/"""/g, '\\"\\"\\"')
    .replace(/"$/g, '\\"');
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
