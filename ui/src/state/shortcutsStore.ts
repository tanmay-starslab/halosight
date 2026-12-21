import { DEFAULT_SHORTCUT_ENTRIES, LABS_HUB_ID_SET } from '../data/defaultShortcuts';
import type { LabHubEntry } from '../data/labsHubCatalog';

export const SHORTCUTS_STORAGE_KEY = 'cgs_sidebar_shortcuts_v1';

const MAX_SHORTCUTS_STORAGE_BYTES = 64 * 1024;

export const DEFAULT_SHORTCUT_IDS: readonly string[] = Object.freeze(
  DEFAULT_SHORTCUT_ENTRIES.map((entry) => entry.id),
);

export interface ShortcutsStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const CATALOG_BY_ID = new Map<string, LabHubEntry>(
  DEFAULT_SHORTCUT_ENTRIES.map((entry) => [entry.id, entry]),
);

function normalizeLabId(id: unknown): string {
  return typeof id === 'string' ? id.trim() : '';
}

function isKnownLabId(id: string): boolean {
  return id.length > 0 && (LABS_HUB_ID_SET.has(id) || CATALOG_BY_ID.has(id));
}

/**
 * Hydrate full `LabHubEntry` metadata once the lazy `labsHubCatalog` chunk loads.
 */
export function registerLabsHubCatalog(entries: readonly LabHubEntry[]): void {
  if (!Array.isArray(entries)) return;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const id = normalizeLabId(entry.id);
    if (!id) continue;
    CATALOG_BY_ID.set(id, entry.id === id ? entry : { ...entry, id });
  }
}

export function hasUnresolvedShortcutIds(ids: readonly string[]): boolean {
  if (!Array.isArray(ids)) return false;
  for (const id of ids) {
    const normalized = normalizeLabId(id);
    if (normalized && !CATALOG_BY_ID.has(normalized)) return true;
  }
  return false;
}

export function getLabCatalogEntry(id: string): LabHubEntry | undefined {
  const normalized = normalizeLabId(id);
  return normalized ? CATALOG_BY_ID.get(normalized) : undefined;
}

/**
 * Validate, deduplicate, and preserve order of shortcut IDs against known labs.
 */
export function sanitizeShortcutIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_SHORTCUT_IDS];
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const item of raw) {
    const trimmed = normalizeLabId(item);
    if (!trimmed || seen.has(trimmed)) continue;
    if (!isKnownLabId(trimmed)) continue;
    seen.add(trimmed);
    valid.push(trimmed);
  }
  return valid;
}

function getDefaultStorage(): ShortcutsStorageLike | null {
  try {
    const ls = (globalThis as { localStorage?: ShortcutsStorageLike | null }).localStorage;
    if (
      ls !== undefined &&
      ls !== null &&
      typeof ls.getItem === 'function' &&
      typeof ls.setItem === 'function'
    ) {
      return ls;
    }
  } catch {
    // ignore private browsing / SSR restrictions
  }
  return null;
}

function utf8ByteLength(value: string): number {
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(value).byteLength : value.length;
}

export function loadPinnedShortcutIds(storage?: ShortcutsStorageLike | null): string[] {
  const storeRef = storage === undefined ? getDefaultStorage() : storage;
  if (!storeRef || typeof storeRef.getItem !== 'function') return [...DEFAULT_SHORTCUT_IDS];
  try {
    const raw = storeRef.getItem(SHORTCUTS_STORAGE_KEY);
    if (
      typeof raw !== 'string' ||
      raw.length > MAX_SHORTCUTS_STORAGE_BYTES ||
      utf8ByteLength(raw) > MAX_SHORTCUTS_STORAGE_BYTES
    ) {
      return [...DEFAULT_SHORTCUT_IDS];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_SHORTCUT_IDS];
    if (parsed.length === 0) return [];
    const cleaned = sanitizeShortcutIds(parsed);
    return cleaned.length > 0 ? cleaned : [...DEFAULT_SHORTCUT_IDS];
  } catch {
    return [...DEFAULT_SHORTCUT_IDS];
  }
}

export function savePinnedShortcutIds(
  ids: readonly string[],
  storage?: ShortcutsStorageLike | null,
): void {
  if (!Array.isArray(ids)) return;
  const storeRef = storage === undefined ? getDefaultStorage() : storage;
  if (!storeRef || typeof storeRef.setItem !== 'function') return;
  try {
    storeRef.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(sanitizeShortcutIds(ids)));
  } catch {
    // ignore quota / privacy errors
  }
}

export interface ShortcutsStore {
  getIds(): readonly string[];
  getEntries(): LabHubEntry[];
  isPinned(id: string): boolean;
  pin(id: string): boolean;
  unpin(id: string): boolean;
  toggle(id: string): boolean;
  setIds(ids: readonly string[]): void;
  resetDefaults(): void;
  isDefault(): boolean;
  reloadFromStorage(): void;
  subscribe(listener: () => void): () => void;
}

export function createShortcutsStore(storage?: ShortcutsStorageLike | null): ShortcutsStore {
  let pinnedIds: readonly string[] = Object.freeze(loadPinnedShortcutIds(storage));
  const listeners = new Set<() => void>();

  const emit = (): void => {
    for (const fn of Array.from(listeners)) {
      try {
        fn();
      } catch {
        // isolate subscriber errors so store commits and sibling listeners still complete
      }
    }
  };

  const commit = (next: string[]): void => {
    pinnedIds = Object.freeze([...next]);
    savePinnedShortcutIds(pinnedIds, storage);
    emit();
  };

  return {
    getIds(): readonly string[] {
      return pinnedIds;
    },

    getEntries(): LabHubEntry[] {
      const out: LabHubEntry[] = [];
      for (const id of pinnedIds) {
        const entry = CATALOG_BY_ID.get(id);
        if (entry) out.push(entry);
      }
      return out;
    },

    isPinned(id: string): boolean {
      const normalized = normalizeLabId(id);
      return normalized.length > 0 && pinnedIds.includes(normalized);
    },

    pin(id: string): boolean {
      const normalized = normalizeLabId(id);
      if (!isKnownLabId(normalized)) return false;
      if (pinnedIds.includes(normalized)) return false;
      commit([...pinnedIds, normalized]);
      return true;
    },

    unpin(id: string): boolean {
      const normalized = normalizeLabId(id);
      if (!normalized || !pinnedIds.includes(normalized)) return false;
      commit(pinnedIds.filter((x) => x !== normalized));
      return true;
    },

    toggle(id: string): boolean {
      const normalized = normalizeLabId(id);
      if (!isKnownLabId(normalized)) return false;
      if (pinnedIds.includes(normalized)) {
        commit(pinnedIds.filter((x) => x !== normalized));
        return false;
      }
      commit([...pinnedIds, normalized]);
      return true;
    },

    setIds(ids: readonly string[]): void {
      commit(sanitizeShortcutIds(ids));
    },

    resetDefaults(): void {
      commit([...DEFAULT_SHORTCUT_IDS]);
    },

    isDefault(): boolean {
      if (pinnedIds.length !== DEFAULT_SHORTCUT_IDS.length) return false;
      for (let i = 0; i < pinnedIds.length; i += 1) {
        if (pinnedIds[i] !== DEFAULT_SHORTCUT_IDS[i]) return false;
      }
      return true;
    },

    reloadFromStorage(): void {
      pinnedIds = Object.freeze(loadPinnedShortcutIds(storage));
      emit();
    },

    subscribe(listener: () => void): () => void {
      if (typeof listener !== 'function') {
        return () => undefined;
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const shortcutsStore: ShortcutsStore = createShortcutsStore();
