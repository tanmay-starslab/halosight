/**
 * Shared IllustrisTNG API key state.
 * Persists across browser sessions in `localStorage` by default, with an explicit
 * `Session only` opt-in toggle (`sessionStorage`) and `clearTngApiKey()` forget control.
 * Never logged, exported in configs/reports, or written to server disk.
 * Shared across `TngApiTab` and `SettingsModal`.
 */

const LOCAL_KEY_STORAGE = 'cgs_tng_api_key';
const SESSION_ONLY_STORAGE = 'cgs_tng_session_only';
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

function safeGetItem(storage: Storage | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeSetItem(storage: Storage | undefined, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // storage unavailable
  }
}

function safeRemoveItem(storage: Storage | undefined, key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    // storage unavailable
  }
}

function getLocalStorage(): Storage | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

function getSessionStorage(): Storage | undefined {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Returns `true` when the user opted into `Session only` mode (`sessionStorage`).
 * Defaults to `false` (persistent `localStorage` across sessions).
 */
export function isTngSessionOnlyMode(): boolean {
  const raw = safeGetItem(getLocalStorage(), SESSION_ONLY_STORAGE);
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  return false;
}

/**
 * Toggle between persistent `localStorage` (default, `sessionOnly = false`) and
 * tab-scoped `sessionStorage` (`sessionOnly = true`). Moves any active key cleanly
 * between stores without losing it.
 */
export function setTngSessionOnlyMode(sessionOnly: boolean): void {
  hydrateOnce();
  const ls = getLocalStorage();
  const ss = getSessionStorage();
  safeSetItem(ls, SESSION_ONLY_STORAGE, sessionOnly ? '1' : '0');
  safeSetItem(ss, SESSION_REMEMBER_STORAGE, sessionOnly ? '0' : '1');
  if (sessionOnly) {
    safeRemoveItem(ls, LOCAL_KEY_STORAGE);
    if (memoryApiKey) {
      safeSetItem(ss, SESSION_KEY_STORAGE, memoryApiKey);
    } else {
      safeRemoveItem(ss, SESSION_KEY_STORAGE);
    }
  } else {
    safeRemoveItem(ss, SESSION_KEY_STORAGE);
    if (memoryApiKey) {
      safeSetItem(ls, LOCAL_KEY_STORAGE, memoryApiKey);
    } else {
      safeRemoveItem(ls, LOCAL_KEY_STORAGE);
    }
  }
}

/**
 * Backwards-compatible alias: returns `true` when persistent storage is enabled
 * (i.e. NOT in session-only mode).
 */
export function isTngRememberSessionEnabled(): boolean {
  return !isTngSessionOnlyMode();
}

/**
 * Backwards-compatible alias: `enabled = true` persists across sessions (`localStorage`),
 * `enabled = false` switches to `Session only` (`sessionStorage`).
 */
export function setTngRememberSessionEnabled(enabled: boolean): void {
  setTngSessionOnlyMode(!enabled);
}

/**
 * Returns `true` when "Remember key locally" is active (persisted in `localStorage`
 * across browser sessions rather than tab-scoped `sessionStorage`).
 */
export function isTngRememberKeyLocally(): boolean {
  return !isTngSessionOnlyMode();
}

/**
 * Set whether the IllustrisTNG API key should be remembered locally across browser
 * sessions (`localStorage`) or kept only for the current tab session (`sessionStorage`).
 */
export function setTngRememberKeyLocally(remember: boolean): void {
  setTngSessionOnlyMode(!remember);
}

function hydrateOnce(): void {
  if (initialized) return;
  initialized = true;
  const ls = getLocalStorage();
  const ss = getSessionStorage();
  const sessionOnly = isTngSessionOnlyMode();

  if (sessionOnly) {
    safeRemoveItem(ls, LOCAL_KEY_STORAGE);
    const saved = safeGetItem(ss, SESSION_KEY_STORAGE);
    if (saved) {
      const cleaned = cleanTngApiKey(saved);
      memoryApiKey = cleaned;
      if (cleaned !== saved) {
        if (cleaned) safeSetItem(ss, SESSION_KEY_STORAGE, cleaned);
        else safeRemoveItem(ss, SESSION_KEY_STORAGE);
      }
    }
    return;
  }

  // Persistent mode (default): prefer localStorage, migrating any legacy sessionStorage key.
  const localSaved = safeGetItem(ls, LOCAL_KEY_STORAGE);
  if (localSaved) {
    const cleaned = cleanTngApiKey(localSaved);
    memoryApiKey = cleaned;
    if (cleaned !== localSaved) {
      if (cleaned) safeSetItem(ls, LOCAL_KEY_STORAGE, cleaned);
      else safeRemoveItem(ls, LOCAL_KEY_STORAGE);
    }
    safeRemoveItem(ss, SESSION_KEY_STORAGE);
    return;
  }

  const legacySessionSaved = safeGetItem(ss, SESSION_KEY_STORAGE);
  if (legacySessionSaved) {
    const cleaned = cleanTngApiKey(legacySessionSaved);
    memoryApiKey = cleaned;
    if (cleaned) {
      safeSetItem(ls, LOCAL_KEY_STORAGE, cleaned);
    }
    safeRemoveItem(ss, SESSION_KEY_STORAGE);
  }
}

export function getTngSessionApiKey(): string | undefined {
  hydrateOnce();
  return memoryApiKey.length > 0 ? memoryApiKey : undefined;
}

export function setTngSessionApiKey(raw: string, rememberAcrossSessions?: boolean): string {
  hydrateOnce();
  const cleaned = cleanTngApiKey(raw);
  const changed = cleaned !== memoryApiKey;
  memoryApiKey = cleaned;

  const ls = getLocalStorage();
  const ss = getSessionStorage();
  const sessionOnly =
    rememberAcrossSessions !== undefined ? !rememberAcrossSessions : isTngSessionOnlyMode();

  if (rememberAcrossSessions !== undefined) {
    safeSetItem(ls, SESSION_ONLY_STORAGE, sessionOnly ? '1' : '0');
    safeSetItem(ss, SESSION_REMEMBER_STORAGE, sessionOnly ? '0' : '1');
  }

  if (!cleaned) {
    safeRemoveItem(ls, LOCAL_KEY_STORAGE);
    safeRemoveItem(ss, SESSION_KEY_STORAGE);
  } else if (sessionOnly) {
    safeRemoveItem(ls, LOCAL_KEY_STORAGE);
    safeSetItem(ss, SESSION_KEY_STORAGE, cleaned);
  } else {
    safeRemoveItem(ss, SESSION_KEY_STORAGE);
    safeSetItem(ls, LOCAL_KEY_STORAGE, cleaned);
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

/**
 * Explicitly forget/clear the TNG API key from memory, `localStorage`, and `sessionStorage`.
 */
export function clearTngApiKey(): void {
  setTngSessionApiKey('');
}

export function subscribeTngSessionApiKey(listener: KeyListener): () => void {
  hydrateOnce();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Reset module hydration state for isolated unit tests.
 */
export function resetTngKeyStateForTests(): void {
  memoryApiKey = '';
  initialized = false;
  listeners.clear();
}
