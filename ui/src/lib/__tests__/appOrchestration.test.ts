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
    assert.equal(
      findFirstObjectForScale(
        'CGM',
        null as unknown as readonly CosmicObject[],
        [null as unknown as CosmicObject, ...catalog],
      )?.id,
      'cat-cgm',
    );
  });

  it('isolates runtime errors and rejects non-string/control-char inputs safely', () => {
    assert.equal(basenameOf(null as unknown as string), '');
    assert.equal(isAbsoluteFilePath(undefined as unknown as string), false);
    assert.equal(isAbsoluteFilePath('/tmp/snap\nnext'), false);
    assert.equal(isAbsoluteFilePath('/tmp/snap\0bad'), false);
    assert.equal(parseFileUri(123 as unknown as string), null);
    assert.equal(parseFileUri('file:///tmp/a%00b.hdf5'), null);
    assert.equal(parseFileUri('file://evil.example/etc/passwd'), null);

    // hasDraggedFiles isolates throwing getters and non-finite lengths
    assert.equal(hasDraggedFiles(null as unknown as { dataTransfer: null }), false);
    assert.equal(
      hasDraggedFiles({
        get dataTransfer(): never {
          throw new Error('blocked');
        },
      }),
      false,
    );
    assert.equal(
      hasDraggedFiles({ dataTransfer: { types: { length: Number.POSITIVE_INFINITY } as ArrayLike<string>, files: [] } }),
      false,
    );
    assert.equal(
      hasDraggedFiles({ dataTransfer: { types: { length: 1e12 } as ArrayLike<string>, files: [] } }),
      false,
    );

    // extractNativePathFromDrop isolates throwing File.path and partial DataTransfer errors
    const badFile = Object.defineProperty({}, 'path', {
      get() {
        throw new Error('restricted');
      },
    }) as Partial<File> & { path?: unknown };
    assert.equal(
      extractNativePathFromDrop(badFile, {
        getData: (t: string) => {
          if (t === 'text/uri-list') throw new Error('uri blocked');
          return ' /mnt/recovered.h5 ';
        },
      }),
      '/mnt/recovered.h5',
    );
    assert.equal(
      extractNativePathFromDrop(null, {
        getData: (t: string) => (t === 'text/plain' ? '/not/a/path\nline two' : ''),
      }),
      null,
    );

    // readFavoriteIds deduplicates and writeFavoriteIds isolates storage & dispatch errors
    mem.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(['a', 'b', 'a', '  ', 'b']));
    assert.deepEqual(readFavoriteIds(), ['a', 'b']);
    assert.deepEqual(writeFavoriteIds(null as unknown as string[]), []);

    const origWindow = globalThis.window;
    const origStorageEvent = globalThis.StorageEvent;
    let dispatched = 0;
    const throwingWindow = {
      dispatchEvent: () => {
        dispatched += 1;
        throw new Error('listener boom');
      },
    } as unknown as Window & typeof globalThis;
    Object.defineProperty(globalThis, 'window', { value: throwingWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'StorageEvent', {
      value: class FakeStorageEvent {
        constructor(public type: string, public init?: unknown) {}
      },
      configurable: true,
      writable: true,
    });
    try {
      assert.deepEqual(writeFavoriteIds(['x', 'x', 'y']), ['x', 'y']);
      assert.equal(dispatched, 1);
      assert.deepEqual(readFavoriteIds(), ['x', 'y']);

      // When localStorage.setItem throws, dispatchEvent is skipped and cleaned IDs are returned
      dispatched = 0;
      Object.defineProperty(globalThis, 'localStorage', {
        value: {
          ...mem,
          setItem: () => {
            throw new Error('quota exceeded');
          },
          getItem: (k: string) => mem.getItem(k),
        },
        configurable: true,
        writable: true,
      });
      assert.deepEqual(writeFavoriteIds(['z']), ['z']);
      assert.equal(dispatched, 0);
    } finally {
      Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'StorageEvent', { value: origStorageEvent, configurable: true, writable: true });
    }
  });
});
