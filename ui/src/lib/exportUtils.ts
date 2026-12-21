/**
 * Shared UI export & download helpers:
 * - Single-pass LaTeX escaping for all 10 LaTeX special characters
 * - RFC-4180 CSV cell escaping (including CR/LF, comma, double-quote, and formula-injection hygiene)
 * - Safe Python / POSIX shell escaping for reproducible script exports
 * - Export filename sanitization (path traversal, control chars, Windows-reserved chars/names)
 * - Centralized Blob download helper with empty-data guards and deferred URL.revokeObjectURL
 */

const WINDOWS_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\s*(?:\.|$))/i;
const PURE_CSV_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const DEFAULT_EXPORT_FILENAME = 'download';
const DEFAULT_MAX_FILENAME_LENGTH = 200;

/**
 * Sanitize a suggested browser download filename:
 * - Drops directory prefixes across POSIX (`/`) and Windows (`\`) separators
 * - Removes ASCII control characters (`0x00–0x1f`, `0x7f`)
 * - Replaces Windows-reserved characters (`< > : " / \ | ? *`) with `_`
 * - Collapses `..` runs and strips leading dots and trailing dots/spaces
 * - Prefixes Windows-reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1–9`, `LPT1–9`)
 * - Truncates to `maxLength` while preserving a short trailing extension
 * - Falls back to `fallback` when the result is empty or has no alphanumeric characters
 */
function isUnsafeFilenameControlCode(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

function stripUnsafeFilenameControls(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    if (!isUnsafeFilenameControlCode(value.charCodeAt(i))) {
      out += value[i];
    }
  }
  return out;
}

function removeDomElement(el: Element | null): void {
  if (!el) return;
  if (typeof el.remove === 'function') {
    el.remove();
  } else if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
    el.parentNode.removeChild(el);
  }
}

function sanitizeSingleFilename(raw: unknown, maxLength: number): string | null {
  if (typeof raw !== 'string') return null;

  const withoutControls = stripUnsafeFilenameControls(raw);
  const trimmed = withoutControls.trim();
  if (!trimmed) return null;

  // Reject trailing separator (e.g. "dir/") rather than turning a directory name into a file.
  if (/[/\\]$/.test(trimmed)) return null;

  // Keep only the final path segment across POSIX and Windows separators.
  const basename = (trimmed.split(/[/\\]+/).pop() ?? '').trim();
  if (!basename) return null;

  let safe = basename
    .replace(/[<>:"/\\|?*]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');

  if (!safe || !/[a-zA-Z0-9]/.test(safe)) {
    return null;
  }

  if (WINDOWS_RESERVED_NAME_RE.test(safe)) {
    safe = `_${safe}`;
  }

  const limit = Number.isInteger(maxLength) && maxLength >= 1 ? maxLength : DEFAULT_MAX_FILENAME_LENGTH;
  if (safe.length > limit) {
    const dotIdx = safe.lastIndexOf('.');
    const hasExt = dotIdx > 0 && safe.length - dotIdx <= 16 && safe.length - dotIdx < limit;
    if (hasExt) {
      const ext = safe.slice(dotIdx);
      const stem = safe.slice(0, limit - ext.length).replace(/[. ]+$/, '');
      safe = `${stem}${ext}`;
    } else {
      safe = safe.slice(0, limit).replace(/[. ]+$/, '');
    }
  }

  if (!safe || !/[a-zA-Z0-9]/.test(safe)) {
    return null;
  }
  return safe;
}

export function sanitizeExportFilename(
  filename: string | null | undefined,
  fallback = DEFAULT_EXPORT_FILENAME,
  maxLength = DEFAULT_MAX_FILENAME_LENGTH,
): string {
  const safeName = sanitizeSingleFilename(filename, maxLength);
  if (safeName !== null) return safeName;
  const safeFallback = sanitizeSingleFilename(fallback, maxLength);
  return safeFallback ?? DEFAULT_EXPORT_FILENAME;
}

function neutralizeCsvFormula(value: string): string {
  if (value.length === 0) return value;
  const first = value[0];
  if (first === '\t' || first === '\r' || first === '\n') {
    return `'${value}`;
  }
  if ((first === '=' || first === '@') && value.length > 1) {
    return `'${value}`;
  }
  if ((first === '+' || first === '-') && value.length > 1 && !PURE_CSV_NUMBER_RE.test(value)) {
    return `'${value}`;
  }
  if (first === ' ') {
    const trimmed = value.trimStart();
    if (
      trimmed.length > 1 &&
      (trimmed[0] === '=' ||
        trimmed[0] === '@' ||
        ((trimmed[0] === '+' || trimmed[0] === '-') && !PURE_CSV_NUMBER_RE.test(trimmed)))
    ) {
      return `'${value}`;
    }
  }
  return value;
}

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
  return text.replace(/[\\#$%&_{}^~]/g, (ch) =>
    Object.prototype.hasOwnProperty.call(LATEX_ESCAPE_MAP, ch) ? LATEX_ESCAPE_MAP[ch] : ch,
  );
}

/**
 * RFC-4180 CSV cell escaper with spreadsheet formula-injection neutralization
 * (CWE-1236). Quotes any value containing `"`, `,`, `\r`, or `\n` and doubles
 * internal double-quotes. Numeric values and pure numeric strings are left
 * unprefixed so scientific tables retain numeric parsing.
 */
export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'symbol') return '';
  let raw: string;
  try {
    raw = String(value);
  } catch {
    return '';
  }
  const s = neutralizeCsvFormula(raw);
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
 * Trigger a browser file download from a Blob, sanitizing the filename, skipping
 * empty blobs, appending the anchor to `document.body` (required by Firefox),
 * and deferring `URL.revokeObjectURL` inside a `finally` block so exceptions
 * never leak object URLs or detached anchors.
 */
export function triggerBlobDownload(
  blob: Blob,
  filename: string,
  revokeDelayMs = 1000,
): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  if (!document.body || typeof URL.createObjectURL !== 'function') return;
  if (
    !blob ||
    typeof blob !== 'object' ||
    (typeof blob.size === 'number' && (!Number.isFinite(blob.size) || blob.size <= 0))
  ) {
    return;
  }
  const safeName = sanitizeExportFilename(filename);
  const safeDelay = Number.isFinite(revokeDelayMs) && revokeDelayMs >= 0 ? revokeDelayMs : 1000;
  const schedule =
    typeof window !== 'undefined' && typeof window.setTimeout === 'function'
      ? window.setTimeout.bind(window)
      : setTimeout;
  const url = URL.createObjectURL(blob);
  if (typeof url !== 'string' || url.length === 0) return;
  let revoked = false;
  const revoke = () => {
    if (revoked) return;
    revoked = true;
    try {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    } catch {
      // ignore revocation errors in torn-down environments
    }
  };
  let a: HTMLAnchorElement | null = null;
  try {
    a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
  } finally {
    try {
      removeDomElement(a);
    } catch {
      // ignore DOM teardown errors so URL revocation still runs
    }
    try {
      schedule(revoke, safeDelay);
    } catch {
      revoke();
    }
  }
}

/**
 * Convenience helper to download a non-empty UTF-8 text payload as a file.
 */
export function downloadTextFile(
  content: string,
  filename: string,
  mime = 'text/plain;charset=utf-8',
  revokeDelayMs = 1000,
): void {
  if (typeof content !== 'string' || content.length === 0) return;
  const safeMime = typeof mime === 'string' && mime.trim().length > 0 ? mime : 'text/plain;charset=utf-8';
  triggerBlobDownload(new Blob([content], { type: safeMime }), filename, revokeDelayMs);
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
  const safeHeaders = Array.isArray(headers) ? headers : [];
  const safeRows = Array.isArray(rows) ? rows : [];
  const lines: string[] = [];
  if (safeHeaders.length > 0) {
    lines.push(safeHeaders.map((h) => escapeCsvCell(h)).join(','));
  }
  for (const row of safeRows) {
    if (!Array.isArray(row)) continue;
    lines.push(row.map((cell) => escapeCsvCell(cell)).join(','));
  }
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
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
  if (data === undefined || data === null) return;
  if (typeof data === 'number' && !Number.isFinite(data)) return;
  const safeIndent = Number.isFinite(indent) && indent >= 0 ? indent : 2;
  let json: string | undefined;
  try {
    json = typeof data === 'string' ? data : JSON.stringify(data, null, safeIndent);
  } catch {
    return;
  }
  if (typeof json !== 'string' || json.length === 0) return;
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
  const csv = buildCsvContent(headers, rows);
  if (csv.length === 0) return;
  downloadTextFile(csv, filename, 'text/csv;charset=utf-8', revokeDelayMs);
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
  if (typeof document === 'undefined' || !document.body) return false;
  let ta: HTMLTextAreaElement | null = null;
  try {
    ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    return typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
  } catch {
    return false;
  } finally {
    try {
      removeDomElement(ta);
    } catch {
      // ignore teardown errors
    }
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
    const schedule =
      typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout.bind(window)
        : setTimeout;
    const safeDuration =
      typeof opts.durationMs === 'number' && Number.isFinite(opts.durationMs) && opts.durationMs >= 0
        ? opts.durationMs
        : 1500;
    try {
      schedule(() => {
        if (btn.textContent === (opts.copiedLabel ?? 'Copied')) {
          btn.textContent = prev;
        }
        delete btn.dataset.origLabel;
      }, safeDuration);
    } catch {
      if (btn.textContent === (opts.copiedLabel ?? 'Copied')) {
        btn.textContent = prev;
      }
      delete btn.dataset.origLabel;
    }
  }
  if (opts.onNotify && opts.notifyTitle) {
    opts.onNotify(opts.notifyTitle, opts.notifySub);
  }
  return true;
}
