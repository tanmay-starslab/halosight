import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { CosmicObject } from '../../types';
import {
  basenameOf,
  extractNativePathFromDrop,
  FAVORITES_STORAGE_KEY,
  findFirstObjectForScale,
  hasDraggedFiles,
  isAbsoluteFilePath,
  parseFileUri,
  readFavoriteIds,
  unitToKpcFactor,
  writeFavoriteIds,
} from '../appOrchestration';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

describe('lib/appOrchestration', () => {
  const origStorage = globalThis.localStorage;
  let mem: MemoryStorage;

  beforeEach(() => {
    mem = new MemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: mem,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: origStorage,
      configurable: true,
      writable: true,
    });
  });

  it('extracts basenames across POSIX and Windows paths with trailing slashes', () => {
    assert.equal(basenameOf('/data/sims/snap_099.hdf5'), 'snap_099.hdf5');
    assert.equal(basenameOf('/data/sims/snapdir_099///'), 'snapdir_099');
    assert.equal(basenameOf('C:\\sims\\cube.fits\\'), 'cube.fits');
    assert.equal(basenameOf('snapshot.h5'), 'snapshot.h5');
  });

  it('validates absolute file paths across POSIX, home-relative, UNC, and Windows drive paths', () => {
    assert.equal(isAbsoluteFilePath('/tmp/snap.hdf5'), true);
    assert.equal(isAbsoluteFilePath('~/data/cube.fits'), true);
    assert.equal(isAbsoluteFilePath('\\\\server\\share\\snap.h5'), true);
    assert.equal(isAbsoluteFilePath('D:/astro/cube.fits'), true);
    assert.equal(isAbsoluteFilePath('relative/path.fits'), false);
    assert.equal(isAbsoluteFilePath('   '), false);
  });

  it('parses file:// URIs including comments, localhost, percent-encoding, and Windows drive letters', () => {
    assert.equal(
      parseFileUri('# comment\nfile:///tmp/my%20sim/snap_099.hdf5\n'),
      '/tmp/my sim/snap_099.hdf5',
    );
    assert.equal(
      parseFileUri('file://localhost/Users/astro/cube.fits'),
      '/Users/astro/cube.fits',
    );
    assert.equal(
      parseFileUri('file:///C:/Users/astro/snap.h5'),
      'C:/Users/astro/snap.h5',
    );
    assert.equal(parseFileUri('https://example.com/snap.hdf5'), null);
    assert.equal(parseFileUri('file:///%E0%A4%A'), null);
  });

  it('detects dragged files and extracts native paths from File.path or DataTransfer', () => {
    assert.equal(hasDraggedFiles({ dataTransfer: null }), false);
    assert.equal(hasDraggedFiles({ dataTransfer: { types: ['Files'], files: [] } }), true);
    assert.equal(
      hasDraggedFiles({ dataTransfer: { types: ['application/x-moz-file'], files: [] } }),
      true,
    );
    assert.equal(
      hasDraggedFiles({ dataTransfer: { types: ['text/plain'], files: [{}] } }),
      true,
    );
    assert.equal(
      hasDraggedFiles({ dataTransfer: { types: ['text/plain'], files: [] } }),
      false,
    );

    // Electron/Tauri File.path takes priority
    assert.equal(
      extractNativePathFromDrop({ path: ' /data/halo.hdf5 ' }, null),
      '/data/halo.hdf5',
    );
    // Fallback to text/uri-list
    assert.equal(
      extractNativePathFromDrop(null, {
        getData: (t: string) => (t === 'text/uri-list' ? 'file:///mnt/cube.fits' : ''),
      }),
      '/mnt/cube.fits',
    );
    // Fallback to text/plain absolute path
    assert.equal(
      extractNativePathFromDrop(null, {
        getData: (t: string) => (t === 'text/plain' ? ' /mnt/plain.h5 ' : ''),
      }),
      '/mnt/plain.h5',
    );
    // Restricted DataTransfer throws -> returns null
    assert.equal(
      extractNativePathFromDrop(null, {
        getData: () => {
          throw new Error('restricted');
        },
      }),
      null,
    );
  });

  it('converts physical length units to kpc factors accurately', () => {
    assert.equal(unitToKpcFactor('Mpc'), 1000);
    assert.equal(unitToKpcFactor('kpc'), 1);
    assert.equal(unitToKpcFactor('pc'), 1e-3);
    assert.ok(Math.abs(unitToKpcFactor('AU') - 4.8481368e-9) < 1e-16);
  });

  it('persists, deduplicates, and sanitizes favorite IDs in localStorage', () => {
    assert.deepEqual(readFavoriteIds(), []);
    const written = writeFavoriteIds(['a', 'b', 'a', '  ', 'c']);
    assert.deepEqual(written, ['a', 'b', 'c']);
    assert.deepEqual(readFavoriteIds(), ['a', 'b', 'c']);

    mem.setItem(FAVORITES_STORAGE_KEY, '{bad json');
    assert.deepEqual(readFavoriteIds(), []);

    mem.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(['ok', 42, '', null, 'ok2']));
    assert.deepEqual(readFavoriteIds(), ['ok', 'ok2']);
  });

  it('prefers nativeSnapshots over catalogObjects when finding first object for a scale', () => {
    const native = [{ id: 'native-icm', scale: 'ICM' }] as unknown as CosmicObject[];
    const catalog = [
      { id: 'cat-cgm', scale: 'CGM' },
      { id: 'cat-icm', scale: 'ICM' },
    ] as unknown as CosmicObject[];

    assert.equal(findFirstObjectForScale('ICM', native, catalog)?.id, 'native-icm');
    assert.equal(findFirstObjectForScale('CGM', native, catalog)?.id, 'cat-cgm');
    assert.equal(findFirstObjectForScale('IGM', native, catalog), undefined);
  });
});
