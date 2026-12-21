/**
 * Persistent Star / Favorite quick-pin store for Labs & Toolkits across
 * StudioWorkspace and LabsHubModal.
 *
 * Uses localStorage with safe try/catch fallback to an in-memory Set so it
 * never throws in private browsing, SSR, or unit-test environments.
 */

import { normalizeToolkitId } from '../lib/toolkitIds';

export const LAB_FAVORITES_STORAGE_KEY = 'halosight.starredLabs.v1';

const MAX_FAVORITES_STORAGE_BYTES = 128 * 1024;

type FavoritesListener = (ids: ReadonlySet<string>) => void;

const listeners = new Set<FavoritesListener>();
const boundWindows = new WeakSet<object>();
let memoryFavorites: Set<string> | null = null;

interface ParsedFavoritesPayload {
  favorites: Set<string>;
  needsRepair: boolean;
}

function utf8ByteLength(value: string): number {
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(value).byteLength : value.length;
}

function parseFavoritesPayload(raw: string | null): ParsedFavoritesPayload {
  const next = new Set<string>();
  if (raw === null) return { favorites: next, needsRepair: false };
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_FAVORITES_STORAGE_BYTES) {
    return { favorites: next, needsRepair: true };
  }
  if (utf8ByteLength(raw) > MAX_FAVORITES_STORAGE_BYTES) {
    return { favorites: next, needsRepair: true };
  }
  let needsRepair = false;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return { favorites: next, needsRepair: true };
    }
    for (const item of parsed) {
      if (typeof item !== 'string') {
        needsRepair = true;
        continue;
      }
      const norm = normalizeFavoriteKey(item);
      if (!norm) {
        needsRepair = true;
        continue;
      }
      if (item !== norm || next.has(norm)) {
        needsRepair = true;
      }
      next.add(norm);
    }
  } catch {
    // Corrupted JSON: fall back cleanly to empty set and flag storage for repair.
    return { favorites: next, needsRepair: true };
  }
  return { favorites: next, needsRepair };
}

function notifyListeners(next: ReadonlySet<string>): void {
  const snapshot: ReadonlySet<string> = new Set(next);
  for (const fn of Array.from(listeners)) {
    try {
      fn(snapshot);
    } catch {
      // Never let one subscriber break others.
    }
  }
}

/**
 * Resolve any lab ID, toolkit ID, or `toolkit:<id>` key to a single canonical
 * favorite key so Dual-Engine Toolkits, LABS_HUB_CATALOG cards, and
 * StudioWorkspace cards share identical starred state without double-counting.
 */
export function normalizeFavoriteKey(id: string): string {
  if (typeof id !== 'string') return '';
  const clean = id.trim();
  if (!clean) return '';
  if (clean.toLowerCase().startsWith('toolkit:')) {
    let rawTk = clean.slice('toolkit:'.length).trim();
    while (rawTk.toLowerCase().startsWith('toolkit:')) {
      rawTk = rawTk.slice('toolkit:'.length).trim();
    }
    if (!rawTk) return '';
    const canonical = normalizeToolkitId(rawTk);
    return canonical ? `toolkit:${canonical}` : `toolkit:${rawTk}`;
  }
  const canonical = normalizeToolkitId(clean);
  return canonical ? `toolkit:${canonical}` : clean;
}

function handleStorageEvent(ev: StorageEvent): void {
  try {
    if (ev.storageArea && typeof localStorage !== 'undefined' && ev.storageArea !== localStorage) {
      return;
    }
  } catch {
    // Ignore restricted localStorage access errors.
  }
  if (ev.key !== null && ev.key !== LAB_FAVORITES_STORAGE_KEY) return;
  if (typeof ev.newValue === 'string') {
    memoryFavorites = parseFavoritesPayload(ev.newValue).favorites;
    notifyListeners(memoryFavorites);
    return;
  }
  memoryFavorites = new Set();
  notifyListeners(memoryFavorites);
}

function ensureStorageSyncBound(): void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  if (boundWindows.has(window)) return;
  boundWindows.add(window);
  window.addEventListener('storage', handleStorageEvent);
}

function repairStoredFavorites(next: Set<string>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (next.size === 0) {
      if (typeof localStorage.removeItem === 'function') {
        localStorage.removeItem(LAB_FAVORITES_STORAGE_KEY);
      }
    } else if (typeof localStorage.setItem === 'function') {
      localStorage.setItem(LAB_FAVORITES_STORAGE_KEY, JSON.stringify(Array.from(next)));
    }
  } catch {
    // Quota exceeded or private mode: keep recovered in-memory state.
  }
}

function readStorage(): Set<string> {
  ensureStorageSyncBound();
  if (memoryFavorites !== null) {
    return new Set(memoryFavorites);
  }
  let next = new Set<string>();
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
      const raw = localStorage.getItem(LAB_FAVORITES_STORAGE_KEY);
      const parsed = parseFavoritesPayload(raw);
      next = parsed.favorites;
      if (parsed.needsRepair) {
        repairStoredFavorites(next);
      }
    }
  } catch {
    // Storage disabled: fall back cleanly to empty set.
  }
  memoryFavorites = next;
  return new Set(next);
}

function writeStorage(next: Set<string>): void {
  ensureStorageSyncBound();
  memoryFavorites = new Set(next);
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
      localStorage.setItem(LAB_FAVORITES_STORAGE_KEY, JSON.stringify(Array.from(next)));
    }
  } catch {
    // Quota exceeded or private mode: keep in-memory state working smoothly.
  }
  notifyListeners(next);
}

export function favoriteKeyForLab(labId: string): string {
  if (typeof labId !== 'string') return '';
  return normalizeFavoriteKey(labId);
}

export function favoriteKeyForToolkit(toolkitId: string): string {
  if (typeof toolkitId !== 'string') return '';
  const trimmed = toolkitId.trim();
  if (!trimmed) return '';
  return normalizeFavoriteKey(
    trimmed.toLowerCase().startsWith('toolkit:') ? trimmed : `toolkit:${trimmed}`,
  );
}

export function getLabFavorites(): ReadonlySet<string> {
  return readStorage();
}

export function isLabFavorite(id: string): boolean {
  const clean = normalizeFavoriteKey(id);
  return clean ? readStorage().has(clean) : false;
}

export function setLabFavorite(id: string, starred: boolean): boolean {
  const clean = normalizeFavoriteKey(id);
  if (!clean) return false;
  const current = readStorage();
  if (current.has(clean) === starred) return starred;
  if (starred) {
    current.add(clean);
  } else {
    current.delete(clean);
  }
  writeStorage(current);
  return current.has(clean);
}

export function toggleLabFavorite(id: string): boolean {
  const clean = normalizeFavoriteKey(id);
  if (!clean) return false;
  const current = readStorage();
  const nextStarred = !current.has(clean);
  if (nextStarred) {
    current.add(clean);
  } else {
    current.delete(clean);
  }
  writeStorage(current);
  return nextStarred;
}

export function clearLabFavorites(): void {
  writeStorage(new Set());
}

/** Reset the in-memory cache (primarily for unit tests switching localStorage mocks). */
export function resetLabFavoritesCacheForTests(): void {
  memoryFavorites = null;
}

export function subscribeLabFavorites(listener: FavoritesListener): () => void {
  if (typeof listener !== 'function') return () => {};
  ensureStorageSyncBound();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Stable partition that pins starred items to the top while preserving
 * relative catalog order within starred and unstarred groups.
 */
export function sortWithFavoritesFirst<T>(
  items: readonly T[],
  getKey: (item: T) => string,
  favorites: ReadonlySet<string> = getLabFavorites(),
): T[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  if (!favorites || favorites.size === 0) return items.slice();
  const pinned: T[] = [];
  const rest: T[] = [];
  for (const item of items) {
    if (favorites.has(getKey(item))) {
      pinned.push(item);
    } else {
      rest.push(item);
    }
  }
  return pinned.concat(rest);
}
