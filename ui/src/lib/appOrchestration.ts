/**
 * Pure orchestration helpers extracted from `ui/src/main.ts` for unit-testable
 * path/drop parsing, physical unit scaling, favorite ID persistence, and scale selection.
 */

import type { CosmicObject, ScaleId } from '../types';

export const FAVORITES_STORAGE_KEY = 'cgs_favorites_v1';

export function basenameOf(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function isAbsoluteFilePath(candidate: string): boolean {
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('/') ||
    trimmed.startsWith('~/') ||
    trimmed.startsWith('\\\\') ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  );
}

export function parseFileUri(raw: string): string | null {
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
  const dt = e.dataTransfer;
  if (!dt) return false;
  if (dt.types) {
    for (let i = 0; i < dt.types.length; i++) {
      const t = dt.types[i];
      if (t === 'Files' || t === 'application/x-moz-file') return true;
    }
  }
  return (dt.files?.length ?? 0) > 0;
}

export function extractNativePathFromDrop(
  file: (Partial<File> & { path?: unknown }) | null,
  dt: Pick<DataTransfer, 'getData'> | null,
): string | null {
  const maybePath = file?.path;
  if (typeof maybePath === 'string' && isAbsoluteFilePath(maybePath)) {
    return maybePath.trim();
  }
  if (dt) {
    try {
      const uriList = dt.getData('text/uri-list');
      const fromUri = uriList ? parseFileUri(uriList) : null;
      if (fromUri) return fromUri;
      const plain = dt.getData('text/plain');
      if (plain) {
        const fromPlainUri = parseFileUri(plain);
        if (fromPlainUri) return fromPlainUri;
        if (isAbsoluteFilePath(plain)) return plain.trim();
      }
    } catch {
      // ignore restricted DataTransfer access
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

export function readFavoriteIds(storageKey: string = FAVORITES_STORAGE_KEY): string[] {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
  } catch {
    return [];
  }
}

export function writeFavoriteIds(ids: string[], storageKey: string = FAVORITES_STORAGE_KEY): string[] {
  const cleaned = Array.from(
    new Set(ids.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)),
  );
  try {
    const nextRaw = JSON.stringify(cleaned);
    localStorage.setItem(storageKey, nextRaw);
    if (typeof window !== 'undefined' && typeof StorageEvent !== 'undefined') {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: storageKey,
          newValue: nextRaw,
        }),
      );
    }
  } catch {
    // ignore storage errors
  }
  return cleaned;
}

export function findFirstObjectForScale(
  scale: ScaleId,
  nativeSnapshots: readonly CosmicObject[],
  catalogObjects: readonly CosmicObject[],
): CosmicObject | undefined {
  return [...nativeSnapshots, ...catalogObjects].find((o) => o.scale === scale);
}
