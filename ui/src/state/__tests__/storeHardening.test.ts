import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CATALOG_OBJECTS, NATIVE_BENCHMARK_CLUSTER, NATIVE_BENCHMARK_GALAXY } from '../../data/catalog';
import { SAVED_SUITE_FILTER } from '../../lib/objectFilter';
import { withDom } from '../../test/domHarness';
import {
  StudioStore,
  WORKSPACE_STORAGE_KEY,
  readPersistedDefaultScale,
} from '../store';

describe('state/store StudioStore hardening', () => {
  it('isolates subscriber errors and protects unsubscribe/subscribe/changed mutation during emit', () =>
    withDom(() => {
      const s = new StudioStore();
      const events: string[] = [];
      let unsubB = () => {};
      let addedC = false;

      const unsubThrow = s.subscribe((_st, changed) => {
        events.push(`throw:${[...changed].join(',')}`);
        changed.clear();
        throw new Error('subscriber boom');
      });
      const unsubA = s.subscribe((_st, changed) => {
        events.push(`A:${[...changed].join(',')}`);
        unsubB();
        if (!addedC) {
          addedC = true;
          s.subscribe((_st2, ch2) => {
            events.push(`C:${[...ch2].join(',')}`);
          });
        }
      });
      unsubB = s.subscribe((_st, changed) => {
        events.push(`B:${[...changed].join(',')}`);
      });

      const origWarn = console.warn;
      const warnings: unknown[] = [];
      console.warn = (...args: unknown[]) => {
        warnings.push(args);
      };
      try {
        assert.doesNotThrow(() => s.patch({ searchQuery: 'ngc' }));
        assert.deepEqual(events, ['throw:searchQuery', 'A:searchQuery']);
        assert.equal(warnings.length, 1);

        // No-op patch does not invoke subscribers
        s.patch({ searchQuery: 'ngc' });
        assert.deepEqual(events, ['throw:searchQuery', 'A:searchQuery']);

        // Next patch invokes C as well
        s.patch({ searchQuery: 'm31' });
        assert.deepEqual(events, [
          'throw:searchQuery',
          'A:searchQuery',
          'throw:searchQuery',
          'A:searchQuery',
          'C:searchQuery',
        ]);
      } finally {
        console.warn = origWarn;
        unsubThrow();
        unsubA();
        unsubB();
      }
    }));

  it('handles re-entrant patch calls cleanly without losing updates', () =>
    withDom(() => {
      const s = new StudioStore();
      const seenQueries: string[] = [];
      const unsub = s.subscribe((st, changed) => {
        if (changed.has('searchQuery')) {
          seenQueries.push(st.searchQuery);
          if (st.searchQuery === 'trigger') {
            s.patch({ searchQuery: 'nested' });
          }
        }
      });
      try {
        s.patch({ searchQuery: 'trigger' });
        assert.equal(s.get().searchQuery, 'nested');
        assert.deepEqual(seenQueries, ['trigger', 'nested']);
      } finally {
        unsub();
      }
    }));

  it('guards patch, applyTransferPreset, and persisted reads against prototype pollution and malformed data', () =>
    withDom(() => {
      const s = new StudioStore();
      let calls = 0;
      const unsub = s.subscribe(() => {
        calls += 1;
      });
      try {
        s.patch(null as unknown as Record<string, never>);
        s.patch(JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2}}'));
        assert.equal(calls, 0);
        assert.equal(({} as Record<string, unknown>).polluted, undefined);
        assert.equal(Object.prototype.hasOwnProperty.call(s.get(), '__proto__'), false);

        const presetBefore = s.get().transfer.preset;
        s.applyTransferPreset('__proto__' as unknown as typeof presetBefore);
        s.applyTransferPreset('nonexistent' as unknown as typeof presetBefore);
        assert.equal(s.get().transfer.preset, presetBefore);
        assert.equal(calls, 0);

        // Persisted workspace rejects arrays and ignores prototype pollution
        localStorage.setItem(WORKSPACE_STORAGE_KEY, '["ICM","bad"]');
        const fromArr = new StudioStore();
        assert.equal(fromArr.get().activeScale, 'CGM');

        localStorage.setItem(
          'cgs_studio_settings_v1',
          '{"__proto__":{"defaultScale":"ICM"},"settings":["ICM"]}',
        );
        assert.equal(readPersistedDefaultScale(), undefined);

        localStorage.setItem(
        'cgs_studio_settings_v1',
        JSON.stringify({ settings: { defaultScale: 'ICM' } }),
      );
      assert.equal(readPersistedDefaultScale(), 'ICM');
      } finally {
        unsub();
      }
    }));

  it('supports headless patch calls without document or requestAnimationFrame', () => {
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const prevRaf = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
    const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
    try {
      Object.defineProperty(globalThis, 'document', { configurable: true, value: undefined });
      Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: undefined });
      Object.defineProperty(globalThis, 'window', { configurable: true, value: undefined });

      const s = new StudioStore();
      assert.doesNotThrow(() => {
        s.patch({
          theme: s.get().theme === 'dark' ? 'light' : 'dark',
          colorblindSafe: true,
          uiMode: 'explorer',
          experienceMode: 'guided',
        });
      });
      assert.equal(s.get().colorblindSafe, true);
      assert.equal(s.get().uiMode, 'explorer');
      assert.equal(s.get().experienceMode, 'guided');
    } finally {
      if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc);
      else delete (globalThis as Record<string, unknown>).document;
      if (prevRaf) Object.defineProperty(globalThis, 'requestAnimationFrame', prevRaf);
      else delete (globalThis as Record<string, unknown>).requestAnimationFrame;
      if (prevWin) Object.defineProperty(globalThis, 'window', prevWin);
      else delete (globalThis as Record<string, unknown>).window;
    }
  });

  it('resets stale zoom/filter/sightline state on selectObject and handles invalid boxSize', () =>
    withDom(() => {
      const s = new StudioStore();
      s.selectObject(NATIVE_BENCHMARK_GALAXY);
      s.selectSightline('sl-1', { impactB: 0.4, azimuthDeg: 90, inclinationDeg: 45 });
      s.patch({
        searchQuery: 'foo',
        suiteFilter: 'TNG50',
        sortBy: 'mass-desc',
        zoomCenter: [10, 20, 30],
        lodLevel: 1,
      });

      s.selectObject({
        ...NATIVE_BENCHMARK_CLUSTER,
        boxSize: Number.NaN,
      });
      const st = s.get();
      assert.equal(st.activeScale, 'ICM');
      assert.equal(s.getSelectedSightlineId(), null);
      assert.equal(st.searchQuery, '');
      assert.equal(st.suiteFilter, 'ALL');
      assert.equal(st.sortBy, 'default');
      assert.deepEqual(st.zoomCenter, [0, 0, 0]);
      assert.equal(st.lodLevel, 3);
      assert.equal(st.zoomHalfExtent, NATIVE_BENCHMARK_CLUSTER.boxSize / 2);

      // Saved filter persists across scale switches
      s.patch({ suiteFilter: SAVED_SUITE_FILTER, searchQuery: 'keep-me' });
      const cgmObj = CATALOG_OBJECTS.find((o) => o.scale === 'CGM')!;
      s.selectObject({ ...cgmObj, boxSize: 0 });
      assert.equal(s.get().suiteFilter, SAVED_SUITE_FILTER);
      assert.equal(s.get().searchQuery, 'keep-me');
      assert.equal(s.get().zoomHalfExtent, NATIVE_BENCHMARK_GALAXY.boxSize / 2);
    }));

  it('restores suppressHashSync on re-entrant navigation and survives restricted history/storage', () =>
    withDom(
      ({ window }) => {
        const s = new StudioStore();
        assert.equal(s.applyHashNavigation(''), false);

        // Cancel a pending deferred catalog lookup when navigating back to the current scale/object
        const priv = s as unknown as {
          pendingCatalogObject: { objectId: string; scale: string | null } | null;
          pendingCatalogToken: number;
          suppressHashSync: boolean;
        };
        priv.pendingCatalogObject = { objectId: 'nonexistent-deferred-id', scale: 'CGM' };
        const oldToken = priv.pendingCatalogToken;
        assert.equal(s.applyHashNavigation(`#scale=${s.get().activeScale}`), true);
        assert.equal(priv.pendingCatalogObject, null);
        assert.equal(priv.pendingCatalogToken, oldToken + 1);
        assert.equal(priv.suppressHashSync, false);

        // Re-entrant applyHashNavigation preserves outer suppressHashSync
        let innerSuppressedDuringOuter = true;
        const replaceCalls: string[] = [];
        const origReplace = window.history.replaceState.bind(window.history);
        window.history.replaceState = (_data, _unused, url) => {
          replaceCalls.push(String(url));
        };
        let entered = false;
        const unsub = s.subscribe((_st, changed) => {
          if (changed.has('theme') && !entered) {
            entered = true;
            s.applyHashNavigation('#layout=split');
            innerSuppressedDuringOuter = priv.suppressHashSync;
          }
        });
        try {
          s.applyHashNavigation('#theme=light');
          assert.equal(innerSuppressedDuringOuter, true);
          assert.equal(priv.suppressHashSync, false);
          assert.equal(replaceCalls.length, 1);

          // Throwing history.replaceState never crashes patch()
          window.history.replaceState = () => {
            throw new Error('SecurityError');
          };
          assert.doesNotThrow(() => s.patch({ theme: 'dark' }));

          // normalizeLayoutForWorkspace restores suppressHashSync
          s.patch({ layoutMode: 'spectra' });
          s.normalizeLayoutForWorkspace('cgm', { syncHash: false });
          assert.equal(s.get().layoutMode, '3d');
          assert.equal(priv.suppressHashSync, false);
        } finally {
          unsub();
          window.history.replaceState = origReplace;
        }
      },
      { url: 'http://localhost:5173/' },
    ));
});
