/**
 * Behavioral HappyDOM + Node unit tests hardening `ui/src/state/labFavorites.ts`.
 *
 * Uses HaloSight's built-in `node:test` + `esbuild` runner (`ui/scripts/run-tests.mjs`;
 * this package does not install Vitest).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  LAB_FAVORITES_STORAGE_KEY,
  clearLabFavorites,
  favoriteKeyForLab,
  favoriteKeyForToolkit,
  getLabFavorites,
  isLabFavorite,
  normalizeFavoriteKey,
  resetLabFavoritesCacheForTests,
  setLabFavorite,
  sortWithFavoritesFirst,
  subscribeLabFavorites,
  toggleLabFavorite,
} from '../labFavorites';
import { withDom } from '../../test/domHarness';

function createTrackedStorage(opts?: {
  initial?: Record<string, string>;
  omitRemoveItem?: boolean;
  throwOnGet?: boolean;
  throwOnSet?: boolean;
  throwOnRemove?: boolean;
}) {
  const map = new Map<string, string>(Object.entries(opts?.initial ?? {}));
  let setCalls = 0;
  let removeCalls = 0;
  const storage: Record<string, unknown> = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      if (opts?.throwOnGet) throw new Error('SecurityError');
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    setItem(key: string, value: string) {
      setCalls += 1;
      if (opts?.throwOnSet) throw new Error('QuotaExceededError');
      map.set(key, String(value));
    },
  };
  if (!opts?.omitRemoveItem) {
    storage.removeItem = (key: string) => {
      removeCalls += 1;
      if (opts?.throwOnRemove) throw new Error('SecurityError');
      map.delete(key);
    };
  }
  return {
    storage: storage as unknown as Storage,
    map,
    getSetCalls: () => setCalls,
    getRemoveCalls: () => removeCalls,
  };
}

describe('labFavorites corrupt JSON recovery, deduplication, and cross-tab sync', () => {
  it('recovers cleanly from corrupt, non-array, empty, and oversized localStorage payloads and removes them', async () => {
    await withDom(async () => {
      const corruptPayloads = [
        '{corrupt json',
        '["voigt-lab"',
        '',
        '   \t\n  ',
        'null',
        '42',
        'true',
        '"voigt-lab"',
        '{"voigt-lab":true}',
        JSON.stringify(Array.from({ length: 40_000 }, () => 'voigt-lab')),
      ];

      for (const raw of corruptPayloads) {
        const tracked = createTrackedStorage({
          initial: { [LAB_FAVORITES_STORAGE_KEY]: raw },
        });
        Object.defineProperty(globalThis, 'localStorage', {
          value: tracked.storage,
          configurable: true,
        });
        resetLabFavoritesCacheForTests();

        const favs = getLabFavorites();
        assert.equal(favs.size, 0, `expected empty set for payload length=${raw.length}`);
        assert.equal(
          tracked.map.has(LAB_FAVORITES_STORAGE_KEY),
          false,
          `expected corrupt payload to be removed (length=${raw.length})`,
        );
        assert.equal(tracked.getRemoveCalls(), 1);
      }

      // Mock storage lacking removeItem() or throwing on getItem/setItem/removeItem must never throw
      const noRemove = createTrackedStorage({
        initial: { [LAB_FAVORITES_STORAGE_KEY]: '{broken' },
        omitRemoveItem: true,
      });
      Object.defineProperty(globalThis, 'localStorage', {
        value: noRemove.storage,
        configurable: true,
      });
      resetLabFavoritesCacheForTests();
      assert.equal(getLabFavorites().size, 0);

      const throwing = createTrackedStorage({
        initial: { [LAB_FAVORITES_STORAGE_KEY]: '{broken' },
        throwOnGet: true,
        throwOnSet: true,
        throwOnRemove: true,
      });
      Object.defineProperty(globalThis, 'localStorage', {
        value: throwing.storage,
        configurable: true,
      });
      resetLabFavoritesCacheForTests();
      assert.equal(getLabFavorites().size, 0);
      assert.equal(toggleLabFavorite('voigt-lab'), true);
      assert.equal(isLabFavorite('voigt-lab'), true);

      // Non-string malformed getItem return value recovers cleanly
      Object.defineProperty(globalThis, 'localStorage', {
        value: {
          getItem: () => 123 as unknown as string,
          removeItem: () => {},
          setItem: () => {},
        },
        configurable: true,
      });
      resetLabFavoritesCacheForTests();
      assert.equal(getLabFavorites().size, 0);

      resetLabFavoritesCacheForTests();
    });
  });

  it('deduplicates aliases/whitespace/invalid items on load, self-heals storage, and avoids rewriting clean payloads', async () => {
    await withDom(async () => {
      const messyPayload = JSON.stringify([
        'voigt-lab',
        '  voigt-lab  ',
        'cloudy-toolkit',
        'toolkit:cloudy',
        'TOOLKIT:prospector',
        'prospector-toolkit',
        'toolkit:   ',
        '',
        '   ',
        42,
        null,
        { id: 'ion-zoom' },
      ]);

      const tracked = createTrackedStorage({
        initial: { [LAB_FAVORITES_STORAGE_KEY]: messyPayload },
      });
      Object.defineProperty(globalThis, 'localStorage', {
        value: tracked.storage,
        configurable: true,
      });
      resetLabFavoritesCacheForTests();

      const favs = getLabFavorites();
      assert.deepEqual(
        Array.from(favs),
        ['voigt-lab', 'toolkit:cloudy', 'toolkit:prospector'],
      );
      assert.equal(tracked.getSetCalls(), 1, 'messy payload should be rewritten once');
      assert.deepEqual(
        JSON.parse(tracked.map.get(LAB_FAVORITES_STORAGE_KEY) ?? '[]'),
        ['voigt-lab', 'toolkit:cloudy', 'toolkit:prospector'],
      );

      // Reloading the already-canonical payload must not trigger another write
      resetLabFavoritesCacheForTests();
      const reloaded = getLabFavorites();
      assert.deepEqual(
        Array.from(reloaded),
        ['voigt-lab', 'toolkit:cloudy', 'toolkit:prospector'],
      );
      assert.equal(tracked.getSetCalls(), 1, 'clean canonical payload must not be rewritten');

      // Self-heal legacy doubled toolkit:toolkit: prefix on its own
      const doubledTracked = createTrackedStorage({
        initial: {
          [LAB_FAVORITES_STORAGE_KEY]: JSON.stringify([
            'toolkit:toolkit:cloudy',
            'toolkit:TOOLKIT:  ',
          ]),
        },
      });
      Object.defineProperty(globalThis, 'localStorage', {
        value: doubledTracked.storage,
        configurable: true,
      });
      resetLabFavoritesCacheForTests();
      assert.deepEqual(Array.from(getLabFavorites()), ['toolkit:cloudy']);
      assert.equal(doubledTracked.getSetCalls(), 1, 'doubled prefix should self-heal in storage');
      assert.deepEqual(
        JSON.parse(doubledTracked.map.get(LAB_FAVORITES_STORAGE_KEY) ?? '[]'),
        ['toolkit:cloudy'],
      );

      // Payload with ONLY junk items removes the key
      const junkTracked = createTrackedStorage({
        initial: { [LAB_FAVORITES_STORAGE_KEY]: JSON.stringify(['', 'toolkit:  ', null, 7]) },
      });
      Object.defineProperty(globalThis, 'localStorage', {
        value: junkTracked.storage,
        configurable: true,
      });
      resetLabFavoritesCacheForTests();
      assert.equal(getLabFavorites().size, 0);
      assert.equal(junkTracked.map.has(LAB_FAVORITES_STORAGE_KEY), false);

      clearLabFavorites();
      resetLabFavoritesCacheForTests();
    });
  });

  it('normalizes keys safely against non-strings, empty toolkit prefixes, and double toolkit prefixes', () => {
    assert.equal(normalizeFavoriteKey(null as unknown as string), '');
    assert.equal(normalizeFavoriteKey(undefined as unknown as string), '');
    assert.equal(normalizeFavoriteKey(123 as unknown as string), '');
    assert.equal(normalizeFavoriteKey('   '), '');
    assert.equal(normalizeFavoriteKey('toolkit:'), '');
    assert.equal(normalizeFavoriteKey('toolkit:   '), '');
    assert.equal(normalizeFavoriteKey('toolkit:TOOLKIT:  '), '');
    assert.equal(normalizeFavoriteKey('TOOLKIT:  cloudy-toolkit '), 'toolkit:cloudy');
    assert.equal(normalizeFavoriteKey('toolkit:toolkit:cloudy'), 'toolkit:cloudy');
    assert.equal(normalizeFavoriteKey('toolkit:toolkit:toolkit:cloudy-toolkit'), 'toolkit:cloudy');
    assert.equal(normalizeFavoriteKey('toolkit:custom-ext'), 'toolkit:custom-ext');
    assert.equal(normalizeFavoriteKey('toolkit:toolkit:custom-ext'), 'toolkit:custom-ext');

    assert.equal(favoriteKeyForLab(null as unknown as string), '');
    assert.equal(favoriteKeyForLab('cloudy-toolkit'), 'toolkit:cloudy');
    assert.equal(favoriteKeyForLab('toolkit:toolkit:cloudy'), 'toolkit:cloudy');
    assert.equal(favoriteKeyForToolkit(null as unknown as string), '');
    assert.equal(favoriteKeyForToolkit('   '), '');
    assert.equal(favoriteKeyForToolkit('toolkit:cloudy'), 'toolkit:cloudy');
    assert.equal(favoriteKeyForToolkit('toolkit:toolkit:cloudy'), 'toolkit:cloudy');
    assert.equal(favoriteKeyForToolkit('toolkit:TOOLKIT:  '), '');
    assert.equal(favoriteKeyForToolkit('TOOLKIT:vpfit'), 'toolkit:vpfit');
  });

  it('skips no-op setLabFavorite writes, isolates throwing subscribers, and snapshots listener iteration', async () => {
    await withDom(async () => {
      const tracked = createTrackedStorage();
      Object.defineProperty(globalThis, 'localStorage', {
        value: tracked.storage,
        configurable: true,
      });
      resetLabFavoritesCacheForTests();
      clearLabFavorites();
      const writesAfterClear = tracked.getSetCalls();

      const seenA: number[] = [];
      const seenB: number[] = [];
      let lateCalls = 0;

      const unsubThrow = subscribeLabFavorites(() => {
        seenA.push(1);
        subscribeLabFavorites(() => {
          lateCalls += 1;
        });
        throw new Error('subscriber failure');
      });
      const unsubOk = subscribeLabFavorites((ids) => {
        seenB.push(ids.size);
      });
      const unsubNoop = subscribeLabFavorites(null as unknown as (ids: ReadonlySet<string>) => void);
      unsubNoop();

      // Setting false when already absent is a no-op
      assert.equal(setLabFavorite('voigt-lab', false), false);
      assert.equal(tracked.getSetCalls(), writesAfterClear);
      assert.equal(seenB.length, 0);

      // Adding fires A (throws) and still fires B; subscriber added mid-notify waits for next update
      assert.equal(setLabFavorite('voigt-lab', true), true);
      assert.equal(tracked.getSetCalls(), writesAfterClear + 1);
      assert.deepEqual(seenA, [1]);
      assert.deepEqual(seenB, [1]);
      assert.equal(lateCalls, 0);

      // Setting true when already present is a no-op
      assert.equal(setLabFavorite('voigt-lab', true), true);
      assert.equal(tracked.getSetCalls(), writesAfterClear + 1);
      assert.deepEqual(seenB, [1]);

      // Double unsubscribe is safe
      unsubThrow();
      unsubThrow();
      assert.equal(toggleLabFavorite('voigt-lab'), false);
      assert.equal(lateCalls, 1);
      assert.deepEqual(seenB, [1, 0]);

      unsubOk();
      clearLabFavorites();
      resetLabFavoritesCacheForTests();
    });
  });

  it('handles cross-tab StorageEvent corruption, deduplication, removal, unrelated keys, and wrong storageArea', async () => {
    await withDom(async ({ window }) => {
      const tracked = createTrackedStorage();
      Object.defineProperty(globalThis, 'localStorage', {
        value: tracked.storage,
        configurable: true,
      });
      resetLabFavoritesCacheForTests();
      clearLabFavorites();

      const notifications: string[][] = [];
      const unsub = subscribeLabFavorites((ids) => notifications.push(Array.from(ids)));
      const writesBefore = tracked.getSetCalls();

      // Duplicate/alias payload from another tab deduplicates in memory without rewriting localStorage
      window.dispatchEvent(
        new window.StorageEvent('storage', {
          key: LAB_FAVORITES_STORAGE_KEY,
          newValue: JSON.stringify(['cloudy-toolkit', 'toolkit:cloudy', 'voigt-lab', 'voigt-lab', 99]),
          storageArea: tracked.storage as never,
        }),
      );
      assert.deepEqual(Array.from(getLabFavorites()), ['toolkit:cloudy', 'voigt-lab']);
      assert.equal(tracked.getSetCalls(), writesBefore, 'storage event handler must not write back to localStorage');

      // Wrong storageArea (sessionStorage) is ignored
      window.dispatchEvent(
        new window.StorageEvent('storage', {
          key: LAB_FAVORITES_STORAGE_KEY,
          newValue: JSON.stringify(['ion-zoom']),
          storageArea: window.sessionStorage as never,
        }),
      );
      assert.deepEqual(Array.from(getLabFavorites()), ['toolkit:cloudy', 'voigt-lab']);

      // Unrelated key is ignored
      window.dispatchEvent(
        new window.StorageEvent('storage', {
          key: 'unrelated.key',
          newValue: JSON.stringify(['ion-zoom']),
          storageArea: tracked.storage as never,
        }),
      );
      assert.deepEqual(Array.from(getLabFavorites()), ['toolkit:cloudy', 'voigt-lab']);

      // Corrupt JSON in cross-tab event resets to empty safely without writing back
      window.dispatchEvent(
        new window.StorageEvent('storage', {
          key: LAB_FAVORITES_STORAGE_KEY,
          newValue: '{not-valid-json',
          storageArea: tracked.storage as never,
        }),
      );
      assert.equal(getLabFavorites().size, 0);
      assert.equal(tracked.getSetCalls(), writesBefore);

      // Seed again, then simulate key removal (newValue: null)
      setLabFavorite('voigt-lab', true);
      assert.equal(isLabFavorite('voigt-lab'), true);
      window.dispatchEvent(
        new window.StorageEvent('storage', {
          key: LAB_FAVORITES_STORAGE_KEY,
          newValue: null as unknown as string,
          storageArea: tracked.storage as never,
        }),
      );
      assert.equal(getLabFavorites().size, 0);
      assert.ok(notifications.length >= 4);

      unsub();
      clearLabFavorites();
      resetLabFavoritesCacheForTests();
    });
  });

  it('guards sortWithFavoritesFirst against empty/non-array inputs while keeping relative order', () => {
    assert.deepEqual(sortWithFavoritesFirst(null as unknown as string[], (x) => x, new Set()), []);
    assert.deepEqual(sortWithFavoritesFirst([], (x) => x, new Set(['a'])), []);
    const ordered = sortWithFavoritesFirst(
      ['a', 'b', 'c', 'd'],
      (x) => x,
      new Set(['d', 'b']),
    );
    assert.deepEqual(ordered, ['b', 'd', 'a', 'c']);
  });
});
