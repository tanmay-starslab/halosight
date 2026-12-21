/** Remembers the latest error-like toasts in a bounded ring buffer so a bug report can mention the most recent one. Kept tiny: imported by the toast controller. */
const ERROR_TOAST = /fail|error|could not|couldn't|unable|unavailable|denied|timed out|invalid/i;
const MAX_ERROR_TOAST_ENTRIES = 16;
const MAX_ERROR_TOAST_CHARS = 500;
const MAX_ERROR_SCAN_CHARS = 4096;
const MAX_SUB_PARTS = 16;

const errorToasts: string[] = [];

function sliceSafe(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  let end = maxLen;
  if (end > 0) {
    const lastCode = text.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

function cleanPart(raw: string): string {
  const bounded = sliceSafe(raw, MAX_ERROR_SCAN_CHARS);
  let out = '';
  let inControl = false;
  for (let i = 0; i < bounded.length; i += 1) {
    const code = bounded.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      if (!inControl) {
        out += ' ';
        inControl = true;
      }
    } else {
      out += bounded[i];
      inControl = false;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function noteToastForFeedback(message: string, sub?: string | readonly string[]): void {
  const parts: string[] = [];
  if (typeof message === 'string') {
    const cleaned = cleanPart(message);
    if (cleaned) parts.push(cleaned);
  }
  if (typeof sub === 'string') {
    const cleaned = cleanPart(sub);
    if (cleaned) parts.push(cleaned);
  } else if (Array.isArray(sub)) {
    const limit = Math.min(sub.length, MAX_SUB_PARTS);
    for (let i = 0; i < limit; i += 1) {
      const item: unknown = sub[i];
      if (typeof item === 'string') {
        const cleaned = cleanPart(item);
        if (cleaned) parts.push(cleaned);
      }
    }
  }
  if (parts.length === 0) return;
  const scanned = sliceSafe(parts.join(' '), MAX_ERROR_SCAN_CHARS);
  if (!ERROR_TOAST.test(scanned)) return;
  const entry = sliceSafe(scanned, MAX_ERROR_TOAST_CHARS).trimEnd();
  if (!entry) return;
  const existingIdx = errorToasts.indexOf(entry);
  if (existingIdx !== -1) errorToasts.splice(existingIdx, 1);
  errorToasts.push(entry);
  while (errorToasts.length > MAX_ERROR_TOAST_ENTRIES) {
    errorToasts.shift();
  }
}

export function getLastErrorToast(): string {
  return errorToasts.length > 0 ? errorToasts[errorToasts.length - 1] : '';
}

export function getRecentErrorToasts(): string[] {
  return errorToasts.slice();
}

export function clearFeedbackToastLog(): void {
  errorToasts.length = 0;
}
