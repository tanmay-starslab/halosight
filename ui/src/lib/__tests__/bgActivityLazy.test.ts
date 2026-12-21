import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  createLazyBgActivityController,
  type LazyBgActivityDrawerInstance,
} from '../bgActivityLazy';
import { withDom } from '../../test/domHarness';
import type { ActivityListener, ActivitySnapshot, ActivityStore } from '../../state/activityStore';

function makeStubStore(initialOpen = false) {
  let isOpen = initialOpen;
  let closeCalls = 0;
  let unsubCalls = 0;
  let throwOnClose = false;
  let throwOnUnsub = false;
  const listeners = new Set<ActivityListener>();

  const emit = () => {
    const snap = { isOpen } as ActivitySnapshot;
    for (const fn of Array.from(listeners)) {
      fn(snap);
    }
  };

  const store = {
    get: () => ({ isOpen }) as ActivitySnapshot,
    subscribe: (fn: ActivityListener) => {
      listeners.add(fn);
      return () => {
        unsubCalls += 1;
        listeners.delete(fn);
        if (throwOnUnsub) {
          throw new Error('unsub failed');
        }
      };
    },
    open: () => {
      isOpen = true;
      emit();
    },
    close: () => {
      closeCalls += 1;
      isOpen = false;
      if (throwOnClose) {
        throw new Error('close failed');
      }
      emit();
    },
  } as unknown as ActivityStore;

  return {
    store,
    listenerCount: () => listeners.size,
    getCloseCalls: () => closeCalls,
    getUnsubCalls: () => unsubCalls,
    setThrowOnClose: (v: boolean) => {
      throwOnClose = v;
    },
    setThrowOnUnsub: (v: boolean) => {
      throwOnUnsub = v;
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

describe('createLazyBgActivityController hardening', () => {
  it('deduplicates concurrent ensureLoaded/open calls into a single dynamic import', async () => {
    await withDom(async ({ document }) => {
      const harness = makeStubStore(false);
      let loadCalls = 0;
      let constructCalls = 0;
      let resolveLoad!: (mod: {
        BackgroundActivityDrawer: new (store: ActivityStore) => LazyBgActivityDrawerInstance;
      }) => void;

      class FakeDrawer implements LazyBgActivityDrawerInstance {
        readonly el = document.createElement('div');
        attachTrigger(): void {}
        dispose(): void {
          this.el.remove();
        }
      }

      const ctrl = createLazyBgActivityController({
        store: harness.store,
        root: document.body,
        loadDrawer: () => {
          loadCalls += 1;
          return new Promise((resolve) => {
            resolveLoad = resolve;
          });
        },
      });

      try {
        ctrl.ensureLoaded();
        ctrl.ensureLoaded();
        harness.store.open();
        ctrl.ensureLoaded();
        assert.equal(loadCalls, 1, 'concurrent calls must share one in-flight import');

        resolveLoad({
          BackgroundActivityDrawer: class extends FakeDrawer {
            constructor() {
              super();
              constructCalls += 1;
            }
          },
        });
        await flushMicrotasks();

        assert.equal(constructCalls, 1);
        assert.ok(ctrl.getDrawerEl()?.isConnected);
        assert.equal(harness.listenerCount(), 0, 'subscription must be released after mount');
      } finally {
        ctrl.dispose();
      }
    });
  });

  it('recovers cleanly from synchronous throws, rejected imports, and missing constructors', async () => {
    await withDom(async ({ document }) => {
      const harness = makeStubStore(false);
      const errors: string[] = [];
      let attempt = 0;

      class FakeDrawer implements LazyBgActivityDrawerInstance {
        readonly el = document.createElement('div');
        attachTrigger(): void {}
        dispose(): void {
          this.el.remove();
        }
      }

      const ctrl = createLazyBgActivityController({
        store: harness.store,
        root: document.body,
        loadDrawer: () => {
          attempt += 1;
          if (attempt === 1) throw new Error('sync throw');
          if (attempt === 2) return Promise.reject(new Error('async reject'));
          if (attempt === 3) {
            return Promise.resolve({} as {
              BackgroundActivityDrawer: new (store: ActivityStore) => LazyBgActivityDrawerInstance;
            });
          }
          return Promise.resolve({ BackgroundActivityDrawer: FakeDrawer });
        },
        onError: (err) => {
          errors.push(err instanceof Error ? err.message : String(err));
        },
      });

      try {
        // 1. Synchronous throw
        harness.store.open();
        assert.equal(attempt, 1);
        assert.equal(harness.store.get().isOpen, false);
        assert.equal(ctrl.getDrawerEl(), undefined);

        // 2. Async rejection
        harness.store.open();
        await flushMicrotasks();
        assert.equal(attempt, 2);
        assert.equal(harness.store.get().isOpen, false);

        // 3. Resolved module without BackgroundActivityDrawer constructor
        harness.store.open();
        await flushMicrotasks();
        assert.equal(attempt, 3);
        assert.equal(harness.store.get().isOpen, false);
        assert.match(errors[2], /constructor unavailable/);

        // 4. Retry succeeds
        harness.store.open();
        await flushMicrotasks();
        assert.equal(attempt, 4);
        assert.equal(harness.store.get().isOpen, true);
        assert.ok(ctrl.getDrawerEl()?.isConnected);
        assert.deepEqual(errors.slice(0, 2), ['sync throw', 'async reject']);
      } finally {
        ctrl.dispose();
      }
    });
  });

  it('disposes drawer and allows retry if attachTrigger throws, and isolates onError/store.close errors', async () => {
    await withDom(async ({ document }) => {
      const harness = makeStubStore(false);
      let drawerDisposeCalls = 0;
      let shouldThrowAttach = true;
      let attempt = 0;
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);

      class FlakyDrawer implements LazyBgActivityDrawerInstance {
        readonly el = document.createElement('div');
        attachTrigger(): void {
          if (shouldThrowAttach) {
            throw new Error('trigger attach failed');
          }
        }
        dispose(): void {
          drawerDisposeCalls += 1;
          this.el.remove();
        }
      }

      const ctrl = createLazyBgActivityController({
        store: harness.store,
        root: document.body,
        loadDrawer: async () => {
          attempt += 1;
          return { BackgroundActivityDrawer: FlakyDrawer };
        },
        onError: () => {
          throw new Error('onError boom');
        },
      });

      try {
        harness.setThrowOnClose(true);
        harness.store.open();
        await flushMicrotasks();

        assert.equal(attempt, 1);
        assert.equal(drawerDisposeCalls, 1, 'failed mount must dispose constructed drawer');
        assert.equal(ctrl.getDrawerEl(), undefined);
        assert.equal(harness.store.get().isOpen, false);
        assert.equal(unhandled.length, 0, 'throwing onError/store.close must not reject unhandled');

        shouldThrowAttach = false;
        harness.setThrowOnClose(false);
        harness.store.open();
        await flushMicrotasks();
        assert.equal(attempt, 2);
        assert.ok(ctrl.getDrawerEl()?.isConnected);
      } finally {
        process.off('unhandledRejection', onUnhandled);
        ctrl.dispose();
      }
    });
  });

  it('cleans up idempotently on double dispose, isolates teardown errors, and ignores late loads', async () => {
    await withDom(async ({ document }) => {
      // Case A: double-dispose + throwing unsub/dispose + DOM removal when drawer has no dispose()
      const hA = makeStubStore(false);
      hA.setThrowOnUnsub(true);
      let drawerDisposeCalls = 0;

      class ThrowingDrawer implements LazyBgActivityDrawerInstance {
        readonly el = document.createElement('div');
        attachTrigger(): void {}
        dispose(): void {
          drawerDisposeCalls += 1;
          throw new Error('drawer dispose boom');
        }
      }

      const ctrlA = createLazyBgActivityController({
        store: hA.store,
        root: document.body,
        loadDrawer: async () => ({ BackgroundActivityDrawer: ThrowingDrawer }),
      });

      hA.store.open();
      await flushMicrotasks();
      const mountedEl = ctrlA.getDrawerEl();
      assert.ok(mountedEl?.isConnected);

      assert.doesNotThrow(() => ctrlA.dispose());
      assert.doesNotThrow(() => ctrlA.dispose());
      assert.equal(drawerDisposeCalls, 1, 'double dispose must invoke drawer.dispose once');
      assert.equal(hA.getUnsubCalls(), 1, 'unsub must only be called once');
      assert.equal(ctrlA.getDrawerEl(), undefined);
      assert.equal(mountedEl?.isConnected, false, 'drawer element must be detached on dispose');

      // Case B: dispose while import is in flight ignores resolution and rejection
      const hB = makeStubStore(false);
      let resolveLate!: (mod: {
        BackgroundActivityDrawer: new (store: ActivityStore) => LazyBgActivityDrawerInstance;
      }) => void;
      let lateConstructed = 0;
      let lateErrors = 0;

      class LateDrawer implements LazyBgActivityDrawerInstance {
        readonly el = document.createElement('div');
        constructor() {
          lateConstructed += 1;
        }
        attachTrigger(): void {}
      }

      const ctrlB = createLazyBgActivityController({
        store: hB.store,
        root: document.body,
        loadDrawer: () =>
          new Promise((resolve) => {
            resolveLate = resolve;
          }),
        onError: () => {
          lateErrors += 1;
        },
      });

      hB.store.open();
      ctrlB.dispose();
      ctrlB.dispose();
      resolveLate({ BackgroundActivityDrawer: LateDrawer });
      await flushMicrotasks();

      assert.equal(lateConstructed, 0);
      assert.equal(lateErrors, 0);
      assert.equal(hB.listenerCount(), 0);
      assert.equal(hB.getUnsubCalls(), 1);
    });
  });

  it('cleans up drawer if dispose is invoked re-entrantly during attachTrigger', async () => {
    await withDom(async ({ document }) => {
      const harness = makeStubStore(false);
      let drawerDisposeCalls = 0;
      let ctrlRef: ReturnType<typeof createLazyBgActivityController> | null = null;

      class ReentrantDrawer implements LazyBgActivityDrawerInstance {
        readonly el = document.createElement('div');
        attachTrigger(): void {
          ctrlRef?.dispose();
        }
        dispose(): void {
          drawerDisposeCalls += 1;
          this.el.remove();
        }
      }

      const ctrl = createLazyBgActivityController({
        store: harness.store,
        root: document.body,
        loadDrawer: async () => ({ BackgroundActivityDrawer: ReentrantDrawer }),
      });
      ctrlRef = ctrl;

      harness.store.open();
      await flushMicrotasks();

      assert.equal(drawerDisposeCalls, 1);
      assert.equal(ctrl.getDrawerEl(), undefined);
      assert.equal(document.body.children.length, 0);
    });
  });
});
