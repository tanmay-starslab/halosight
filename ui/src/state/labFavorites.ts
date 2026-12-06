/**
 * Persistent Star / Favorite quick-pin store for Labs & Toolkits across
 * StudioWorkspace and LabsHubModal.
 *
 * Uses localStorage with safe try/catch fallback to an in-memory Set so it
 * never throws in private browsing, SSR, or unit-test environments.
 */

import { normalizeToolkitId } from '../lib/toolkitIds';

export const LAB_FAVORITES_STORAGE_KEY = 'halosight.starredLabs.v1';

type FavoritesListener = (ids: ReadonlySet<string>) => void;

const listeners = new Set<FavoritesListener>();
const boundWindows = new WeakSet<object>();
let memoryFavorites: Set<string> | null = null;

function parseFavoritesPayload(raw: string | null): Set<string> {
  const next = new Set<string>();
  if (!raw) return next;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === 'string' && item.trim().length > 0) {
          const norm = normalizeFavoriteKey(item);
          if (norm) next.add(norm);
        }
      }
    }
  } catch {
    // Corrupted JSON: fall back cleanly to empty set.
  }
  return next;
}

function notifyListeners(next: ReadonlySet<string>): void {
  const snapshot: ReadonlySet<string> = new Set(next);
  for (const fn of listeners) {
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
  const clean = id.trim();
  if (!clean) return '';
  if (clean.startsWith('toolkit:')) {
    const rawTk = clean.slice('toolkit:'.length);
    const canonical = normalizeToolkitId(rawTk);
    return canonical ? `toolkit:${canonical}` : clean;
  }
  const canonical = normalizeToolkitId(clean);
  return canonical ? `toolkit:${canonical}` : clean;
}

function handleStorageEvent(ev: StorageEvent): void {
  if (ev.key !== null && ev.key !== LAB_FAVORITES_STORAGE_KEY) return;
  if (typeof ev.newValue === 'string') {
    memoryFavorites = parseFavoritesPayload(ev.newValue);
    notifyListeners(memoryFavorites);
    return;
  }
  memoryFavorites = null;
  notifyListeners(readStorage());
}

function ensureStorageSyncBound(): void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  if (boundWindows.has(window)) return;
  boundWindows.add(window);
  window.addEventListener('storage', handleStorageEvent);
}

function readStorage(): Set<string> {
  ensureStorageSyncBound();
  if (memoryFavorites !== null) {
    return new Set(memoryFavorites);
  }
  let next = new Set<string>();
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(LAB_FAVORITES_STORAGE_KEY);
      next = parseFavoritesPayload(raw);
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
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LAB_FAVORITES_STORAGE_KEY, JSON.stringify(Array.from(next)));
    }
  } catch {
    // Quota exceeded or private mode: keep in-memory state working smoothly.
  }
  notifyListeners(next);
}

export function favoriteKeyForLab(labId: string): string {
  return normalizeFavoriteKey(labId);
}

export function favoriteKeyForToolkit(toolkitId: string): string {
  return normalizeFavoriteKey(`toolkit:${toolkitId}`);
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
  if (favorites.size === 0) return items.slice();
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
