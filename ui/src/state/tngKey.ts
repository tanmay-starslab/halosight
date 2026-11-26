/**
 * Shared IllustrisTNG session API key state (in-memory + tab-only `sessionStorage`).
 * Never written to `localStorage` or disk. Shared across `TngApiTab` and `SettingsModal`.
 */

const SESSION_KEY_STORAGE = 'cgs_tng_session_api_key';
const SESSION_REMEMBER_STORAGE = 'cgs_tng_remember_session';

type KeyListener = (key: string) => void;

let memoryApiKey = '';
let initialized = false;
const listeners = new Set<KeyListener>();

const INVISIBLE_OR_SPACE_RE = /[\s\u00A0\u200B\u200C\u200D\u2060\uFEFF\u00AD]+/g;
const LEADING_PREFIX_RE = /^(?:x-tng-api-key\s*[:=]|api-key\s*[:=]|tng_api_key\s*[:=]|bearer[\s\u00A0]+)/i;

/**
 * Strip surrounding quotes, common header prefixes (`api-key:`, `x-tng-api-key:`,
 * `Bearer `), and Unicode/invisible whitespace (`\u200B`, `\uFEFF`, `\u00A0`, `\r`, `\n`,
 * tabs, spaces) so pasted TNG API keys work reliably.
 */
export function cleanTngApiKey(raw: string): string {
  if (!raw) return '';
  // Reject non-whitespace ASCII control characters (NUL, ESC, DEL, VT, FF)
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) {
      return '';
    }
  }

  let cur = raw.trim().replace(/^[\u00A0\u200B\u200C\u200D\u2060\uFEFF\u00AD]+|[\u00A0\u200B\u200C\u200D\u2060\uFEFF\u00AD]+$/g, '');
  for (let pass = 0; pass < 6; pass++) {
    const prev = cur;
    cur = cur.trim().replace(/^[\u00A0\u200B\u200C\u200D\u2060\uFEFF\u00AD]+|[\u00A0\u200B\u200C\u200D\u2060\uFEFF\u00AD]+$/g, '');
    if (
      cur.length >= 2 &&
      ((cur.startsWith('"') && cur.endsWith('"')) ||
        (cur.startsWith("'") && cur.endsWith("'")) ||
        (cur.startsWith('`') && cur.endsWith('`')) ||
        (cur.startsWith('\u201C') && cur.endsWith('\u201D')) ||
        (cur.startsWith('\u2018') && cur.endsWith('\u2019')))
    ) {
      cur = cur.slice(1, -1).trim();
    }
    cur = cur.replace(LEADING_PREFIX_RE, '').trim();
    if (cur === prev) break;
  }

  const cleaned = cur.replace(INVISIBLE_OR_SPACE_RE, '');
  if (!cleaned || cleaned.length > 256) return '';
  for (let i = 0; i < cleaned.length; i++) {
    const code = cleaned.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) {
      return '';
    }
  }
  return cleaned;
}

/**
 * Default to `true` (keep in tab `sessionStorage`) unless explicitly unchecked by the user.
 */
export function isTngRememberSessionEnabled(): boolean {
  try {
    const raw = sessionStorage.getItem(SESSION_REMEMBER_STORAGE);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function setTngRememberSessionEnabled(enabled: boolean): void {
  try {
    sessionStorage.setItem(SESSION_REMEMBER_STORAGE, enabled ? '1' : '0');
    if (enabled && memoryApiKey) {
      sessionStorage.setItem(SESSION_KEY_STORAGE, memoryApiKey);
    } else if (!enabled) {
      sessionStorage.removeItem(SESSION_KEY_STORAGE);
    }
  } catch {
    // sessionStorage unavailable
  }
}

function hydrateOnce(): void {
  if (initialized) return;
  initialized = true;
  if (!isTngRememberSessionEnabled()) return;
  try {
    const saved = sessionStorage.getItem(SESSION_KEY_STORAGE);
    if (saved) {
      const cleaned = cleanTngApiKey(saved);
      memoryApiKey = cleaned;
      if (cleaned !== saved) {
        if (cleaned) sessionStorage.setItem(SESSION_KEY_STORAGE, cleaned);
        else sessionStorage.removeItem(SESSION_KEY_STORAGE);
      }
    }
  } catch {
    // sessionStorage unavailable
  }
}

export function getTngSessionApiKey(): string | undefined {
  hydrateOnce();
  return memoryApiKey.length > 0 ? memoryApiKey : undefined;
}

export function setTngSessionApiKey(raw: string, remember?: boolean): string {
  hydrateOnce();
  const cleaned = cleanTngApiKey(raw);
  const changed = cleaned !== memoryApiKey;
  memoryApiKey = cleaned;

  const shouldRemember = remember !== undefined ? remember : isTngRememberSessionEnabled();
  try {
    if (remember !== undefined) {
      sessionStorage.setItem(SESSION_REMEMBER_STORAGE, shouldRemember ? '1' : '0');
    }
    if (shouldRemember && cleaned) {
      sessionStorage.setItem(SESSION_KEY_STORAGE, cleaned);
    } else {
      sessionStorage.removeItem(SESSION_KEY_STORAGE);
    }
  } catch {
    // sessionStorage unavailable
  }

  if (changed) {
    for (const fn of listeners) {
      try {
        fn(cleaned);
      } catch {
        // isolate subscriber errors
      }
    }
  }
  return cleaned;
}

export function subscribeTngSessionApiKey(listener: KeyListener): () => void {
  hydrateOnce();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
