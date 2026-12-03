import { DEFAULT_SHORTCUT_ENTRIES, LABS_HUB_ID_SET } from '../data/defaultShortcuts';
import type { LabHubEntry } from '../data/labsHubCatalog';

export const SHORTCUTS_STORAGE_KEY = 'cgs_sidebar_shortcuts_v1';

export const DEFAULT_SHORTCUT_IDS: readonly string[] = [
  'voigt-lab',
  'ion-zoom',
  'blind-finder',
  'multisim-compare',
  'remote-compute',
] as const;

export interface ShortcutsStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const CATALOG_BY_ID = new Map<string, LabHubEntry>(
  DEFAULT_SHORTCUT_ENTRIES.map((entry) => [entry.id, entry]),
);

function isKnownLabId(id: string): boolean {
  return LABS_HUB_ID_SET.has(id) || CATALOG_BY_ID.has(id);
}

/**
 * Hydrate full `LabHubEntry` metadata once the lazy `labsHubCatalog` chunk loads.
 */
export function registerLabsHubCatalog(entries: readonly LabHubEntry[]): void {
  for (const entry of entries) {
    CATALOG_BY_ID.set(entry.id, entry);
  }
}

export function hasUnresolvedShortcutIds(ids: readonly string[]): boolean {
  for (const id of ids) {
    if (!CATALOG_BY_ID.has(id)) return true;
  }
  return false;
}

export function getLabCatalogEntry(id: string): LabHubEntry | undefined {
  return CATALOG_BY_ID.get(id);
}

/**
 * Validate, deduplicate, and preserve order of shortcut IDs against known labs.
 */
export function sanitizeShortcutIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_SHORTCUT_IDS];
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    if (!isKnownLabId(trimmed)) continue;
    seen.add(trimmed);
    valid.push(trimmed);
  }
  return valid;
}

function getDefaultStorage(): ShortcutsStorageLike | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // ignore private browsing / SSR restrictions
  }
  return null;
}

export function loadPinnedShortcutIds(storage?: ShortcutsStorageLike | null): string[] {
  const storeRef = storage === undefined ? getDefaultStorage() : storage;
  if (!storeRef) return [...DEFAULT_SHORTCUT_IDS];
  try {
    const raw = storeRef.getItem(SHORTCUTS_STORAGE_KEY);
    if (raw === null) return [...DEFAULT_SHORTCUT_IDS];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_SHORTCUT_IDS];
    return sanitizeShortcutIds(parsed);
  } catch {
    return [...DEFAULT_SHORTCUT_IDS];
  }
}

export function savePinnedShortcutIds(
  ids: readonly string[],
  storage?: ShortcutsStorageLike | null,
): void {
  const storeRef = storage === undefined ? getDefaultStorage() : storage;
  if (!storeRef) return;
  try {
    storeRef.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(ids));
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
  let pinnedIds: string[] = loadPinnedShortcutIds(storage);
  const listeners = new Set<() => void>();

  const emit = (): void => {
    for (const fn of listeners) fn();
  };

  const commit = (next: string[]): void => {
    pinnedIds = next;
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
      return pinnedIds.includes(id);
    },

    pin(id: string): boolean {
      if (!isKnownLabId(id)) return false;
      if (pinnedIds.includes(id)) return false;
      commit([...pinnedIds, id]);
      return true;
    },

    unpin(id: string): boolean {
      if (!pinnedIds.includes(id)) return false;
      commit(pinnedIds.filter((x) => x !== id));
      return true;
    },

    toggle(id: string): boolean {
      if (!isKnownLabId(id)) return false;
      if (pinnedIds.includes(id)) {
        commit(pinnedIds.filter((x) => x !== id));
        return false;
      }
      commit([...pinnedIds, id]);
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
      pinnedIds = loadPinnedShortcutIds(storage);
      emit();
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const shortcutsStore: ShortcutsStore = createShortcutsStore();
