/**
 * Pure orchestration helpers extracted from `ui/src/main.ts` for unit-testable
 * path/drop parsing, physical unit scaling, favorite ID persistence, and scale selection.
 */

import type { CosmicObject, ScaleId } from '../types';

export const FAVORITES_STORAGE_KEY = 'cgs_favorites_v1';

const hasControlChar = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

export function basenameOf(path: string): string {
  if (typeof path !== 'string') return '';
  const cleaned = path.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function isAbsoluteFilePath(candidate: string): boolean {
  if (typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (!trimmed || hasControlChar(trimmed)) return false;
  return (
    trimmed.startsWith('/') ||
    trimmed.startsWith('~/') ||
    trimmed.startsWith('\\\\') ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  );
}

export function parseFileUri(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  for (const line of lines) {
    if (!/^file:\/\//i.test(line)) continue;
    try {
      const stripped = line.replace(/^file:\/\/(?:localhost)?/i, '');
      let decoded = decodeURIComponent(stripped);
      if (/^\/[A-Za-z]:[\\/]/.test(decoded)) {
        decoded = decoded.slice(1);
      }
      if (isAbsoluteFilePath(decoded)) return decoded;
    } catch {
      // ignore malformed URI
    }
  }
  return null;
}

export function hasDraggedFiles(
  e: Pick<DragEvent, 'dataTransfer'> | { dataTransfer?: { types?: ArrayLike<string>; files?: ArrayLike<unknown> } | null },
): boolean {
  try {
    const dt = e?.dataTransfer;
    if (!dt) return false;
    const types = dt.types;
    if (types && typeof types.length === 'number' && Number.isFinite(types.length)) {
      const len = Math.min(256, Math.max(0, Math.floor(types.length)));
      for (let i = 0; i < len; i++) {
        const t = types[i];
        if (t === 'Files' || t === 'application/x-moz-file') return true;
      }
    }
    const filesLen = dt.files?.length;
    return typeof filesLen === 'number' && Number.isFinite(filesLen) && filesLen > 0;
  } catch {
    return false;
  }
}

export function extractNativePathFromDrop(
  file: (Partial<File> & { path?: unknown }) | null,
  dt: Pick<DataTransfer, 'getData'> | null,
): string | null {
  try {
    const maybePath = file?.path;
    if (typeof maybePath === 'string' && isAbsoluteFilePath(maybePath)) {
      return maybePath.trim();
    }
  } catch {
    // ignore restricted File.path getter
  }
  if (dt && typeof dt.getData === 'function') {
    try {
      const uriList = dt.getData('text/uri-list');
      const fromUri = typeof uriList === 'string' && uriList ? parseFileUri(uriList) : null;
      if (fromUri) return fromUri;
    } catch {
      // ignore restricted DataTransfer text/uri-list access
    }
    try {
      const plain = dt.getData('text/plain');
      if (typeof plain === 'string' && plain) {
        const fromPlainUri = parseFileUri(plain);
        if (fromPlainUri) return fromPlainUri;
        if (isAbsoluteFilePath(plain)) return plain.trim();
      }
    } catch {
      // ignore restricted DataTransfer text/plain access
    }
  }
  return null;
}

export function unitToKpcFactor(unit: CosmicObject['unit']): number {
  if (unit === 'Mpc') return 1000;
  if (unit === 'pc') return 1e-3;
  if (unit === 'AU') return 4.8481368e-9;
  return 1;
}

function resolveStorageKey(storageKey: string): string {
  return typeof storageKey === 'string' && storageKey.length > 0 ? storageKey : FAVORITES_STORAGE_KEY;
}

export function readFavoriteIds(storageKey: string = FAVORITES_STORAGE_KEY): string[] {
  const key = resolveStorageKey(storageKey);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(new Set(parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)));
  } catch {
    return [];
  }
}

export function writeFavoriteIds(ids: string[], storageKey: string = FAVORITES_STORAGE_KEY): string[] {
  const key = resolveStorageKey(storageKey);
  const rawIds = Array.isArray(ids) ? ids : [];
  const cleaned = Array.from(
    new Set(rawIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)),
  );
  let nextRaw: string | null = null;
  try {
    nextRaw = JSON.stringify(cleaned);
    localStorage.setItem(key, nextRaw);
  } catch {
    return cleaned;
  }
  try {
    if (
      typeof window !== 'undefined' &&
      typeof window.dispatchEvent === 'function' &&
      typeof StorageEvent !== 'undefined'
    ) {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key,
          newValue: nextRaw,
        }),
      );
    }
  } catch {
    // isolate StorageEvent dispatch / listener failures
  }
  return cleaned;
}

export function findFirstObjectForScale(
  scale: ScaleId,
  nativeSnapshots: readonly CosmicObject[],
  catalogObjects: readonly CosmicObject[],
): CosmicObject | undefined {
  if (Array.isArray(nativeSnapshots)) {
    for (const o of nativeSnapshots) {
      if (o && o.scale === scale) return o;
    }
  }
  if (Array.isArray(catalogObjects)) {
    for (const o of catalogObjects) {
      if (o && o.scale === scale) return o;
    }
  }
  return undefined;
}
