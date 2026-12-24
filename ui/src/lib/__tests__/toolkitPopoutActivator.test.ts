/**
 * Offline unit tests for `toolkitPopoutActivator.ts`.
 *
 * Uses HaloSight's built-in `node:test` + `esbuild` runner (`ui/scripts/run-tests.mjs`;
 * this package does not install Vitest or oxlint).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createToolkitPopoutActivator,
  openPoppedOutLab,
  type ToolkitPopoutTargetView,
} from '../toolkitPopoutActivator';
import { getToolkitById } from '../toolkitRegistry';

function makeHarness(overrides?: Partial<Parameters<typeof createToolkitPopoutActivator>[0]>) {
  const calls: string[] = [];
  const activeHistory: Array<string | null> = [];
  const datasetHistory: Array<string | null> = [];
  const shellHistory: boolean[] = [];
  const viewHistory: Array<string | null> = [];
  const errors: unknown[] = [];
  let showShellCount = 0;

  const defaultView: ToolkitPopoutTargetView = {
    setFitsPath: (p) => {
      calls.push(`view.setFitsPath:${p ?? 'null'}`);
    },
    setToolkit: (id) => {
      calls.push(`view.setToolkit:${id ?? 'null'}`);
      viewHistory.push(id);
      return Boolean(id);
    },
  };

  const deps: Parameters<typeof createToolkitPopoutActivator>[0] = {
    loadRegistry: () => {
      calls.push('loadRegistry');
      return Promise.resolve({ getToolkitById });
    },
    ensurePopoutView: () => {
      calls.push('ensurePopoutView');
      return Promise.resolve(defaultView);
    },
    getExistingPopoutView: () => defaultView,
    setActiveToolkit: (id) => {
      calls.push(`setActiveToolkit:${id ?? 'null'}`);
      activeHistory.push(id);
    },
    setDatasetToolkit: (id) => {
      calls.push(`setDatasetToolkit:${id ?? 'null'}`);
      datasetHistory.push(id);
    },
    setShellVisible: (vis) => {
      calls.push(`setShellVisible:${vis}`);
      shellHistory.push(vis);
    },
    getActiveFitsPath: () => '/tmp/obs.fits',
    onShowShell: () => {
      showShellCount += 1;
      calls.push('onShowShell');
    },
    onError: (err) => {
      errors.push(err);
      calls.push('onError');
    },
    ...overrides,
  };

  const activate = createToolkitPopoutActivator(deps);
  return {
    activate,
    calls,
    activeHistory,
    datasetHistory,
    shellHistory,
    viewHistory,
    errors,
    defaultView,
    getShowShellCount: () => showShellCount,
  };
}

describe('createToolkitPopoutActivator hardening', () => {
  it('coalesces duplicate in-flight activations and allows re-activation after settle', async () => {
    let resolveLoad!: (mod: { getToolkitById: typeof getToolkitById }) => void;
    let loadCount = 0;
    let viewCount = 0;

    const h = makeHarness({
      loadRegistry: () => {
        loadCount += 1;
        if (loadCount === 1) {
          return new Promise((r) => {
            resolveLoad = r;
          });
        }
        return Promise.resolve({ getToolkitById });
      },
      ensurePopoutView: () => {
        viewCount += 1;
        return Promise.resolve(h.defaultView);
      },
    });

    const p1 = h.activate('cloudy');
    const p2 = h.activate('  CLOUDY  ');
    assert.equal(p1, p2, 'duplicate in-flight activation must return the same promise');
    assert.equal(loadCount, 1);
    assert.equal(viewCount, 1);

    resolveLoad({ getToolkitById });
    await Promise.all([p1, p2]);

    assert.deepEqual(h.activeHistory, ['cloudy']);
    assert.deepEqual(h.datasetHistory, ['cloudy']);
    assert.deepEqual(h.shellHistory, [false]);
    assert.deepEqual(h.viewHistory, ['cloudy']);

    // Settled call with same ID can run again (e.g. if view was reset externally)
    await h.activate('cloudy');
    assert.equal(loadCount, 2);
  });

  it('starts a new activation when in-flight options differ', async () => {
    let resolveFirst!: (mod: { getToolkitById: typeof getToolkitById }) => void;
    let resolveSecond!: (mod: { getToolkitById: typeof getToolkitById }) => void;
    let call = 0;
    const seenOpts: Array<{ updateUrl?: boolean; pushState?: boolean } | undefined> = [];

    const h = makeHarness({
      loadRegistry: () => {
        call += 1;
        return new Promise((r) => {
          if (call === 1) resolveFirst = r;
          else resolveSecond = r;
        });
      },
      setActiveToolkit: (_id, opts) => {
        seenOpts.push(opts);
      },
    });

    const p1 = h.activate('cloudy', { updateUrl: false });
    const p2 = h.activate('cloudy', { updateUrl: true, pushState: true });
    assert.notEqual(p1, p2);

    resolveFirst({ getToolkitById });
    resolveSecond({ getToolkitById });
    await Promise.all([p1, p2]);

    assert.deepEqual(seenOpts, [{ updateUrl: true, pushState: true }]);
  });

  it('restores shell and reports error when popup view is null/blocked or registry is malformed', async () => {
    const nullView = makeHarness({
      ensurePopoutView: () => Promise.resolve(null),
      getExistingPopoutView: () => null,
    });
    await nullView.activate('cloudy');
    assert.equal(nullView.errors.length, 1);
    assert.deepEqual(nullView.activeHistory, [null]);
    assert.deepEqual(nullView.datasetHistory, [null]);
    assert.deepEqual(nullView.shellHistory, [true]);
    assert.equal(nullView.getShowShellCount(), 1);

    const partialView = makeHarness({
      ensurePopoutView: () => Promise.resolve({} as ToolkitPopoutTargetView),
      getExistingPopoutView: () => null,
    });
    await partialView.activate('cloudy');
    assert.equal(partialView.errors.length, 1);
    assert.deepEqual(partialView.shellHistory, [true]);

    const badRegistry = makeHarness({
      loadRegistry: () => Promise.resolve({} as { getToolkitById: typeof getToolkitById }),
    });
    await badRegistry.activate('cloudy');
    assert.equal(badRegistry.errors.length, 1);
    assert.deepEqual(badRegistry.shellHistory, [true]);
  });

  it('restores shell without hiding it when popoutView.setToolkit returns false', async () => {
    const h = makeHarness({
      ensurePopoutView: () =>
        Promise.resolve({
          setFitsPath: () => {},
          setToolkit: () => false,
        }),
    });
    await h.activate('cloudy');
    assert.equal(h.errors.length, 0);
    assert.deepEqual(h.activeHistory, [null]);
    assert.deepEqual(h.datasetHistory, [null]);
    assert.deepEqual(h.shellHistory, [true]);
    assert.equal(h.getShowShellCount(), 1);
  });

  it('catches synchronous throws from loadRegistry or ensurePopoutView cleanly', async () => {
    const syncThrow = makeHarness({
      loadRegistry: () => {
        throw new Error('sync boom');
      },
    });
    await syncThrow.activate('cloudy');
    assert.equal(syncThrow.errors.length, 1);
    assert.deepEqual(syncThrow.shellHistory, [true]);
    assert.equal(syncThrow.getShowShellCount(), 1);
  });

  it('treats empty, whitespace-only, and non-string toolkit IDs as immediate exit without loading chunks', async () => {
    const h = makeHarness();
    for (const bad of [null, undefined, '', '   ', 42, {}, []]) {
      await h.activate(bad as string | null);
    }
    assert.ok(!h.calls.includes('loadRegistry'));
    assert.ok(!h.calls.includes('ensurePopoutView'));
    assert.equal(h.getShowShellCount(), 7);
  });

  it('cleans up AbortSignal listeners on dispose and suppresses stale async commits', async () => {
    const controller = new AbortController();
    let addCalls = 0;
    let removeCalls = 0;
    const origAdd = controller.signal.addEventListener.bind(controller.signal);
    const origRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = ((...args: Parameters<typeof origAdd>) => {
      addCalls += 1;
      return origAdd(...args);
    }) as typeof controller.signal.addEventListener;
    controller.signal.removeEventListener = ((...args: Parameters<typeof origRemove>) => {
      removeCalls += 1;
      return origRemove(...args);
    }) as typeof controller.signal.removeEventListener;

    let resolveLoad!: (mod: { getToolkitById: typeof getToolkitById }) => void;
    const h = makeHarness({
      signal: controller.signal,
      loadRegistry: () =>
        new Promise((r) => {
          resolveLoad = r;
        }),
    });
    assert.equal(addCalls, 1);

    const pending = h.activate('cloudy');
    h.activate.dispose();
    h.activate.dispose(); // idempotent
    assert.equal(removeCalls, 1);

    resolveLoad({ getToolkitById });
    await pending;
    assert.deepEqual(h.activeHistory, []);
    assert.deepEqual(h.shellHistory, []);

    // Post-dispose calls are no-ops
    await h.activate('pyneb');
    assert.deepEqual(h.calls, ['ensurePopoutView']);

    // Already-aborted signal starts disposed without attaching listeners
    const aborted = new AbortController();
    aborted.abort();
    let abortedAddCalls = 0;
    const origAbortedAdd = aborted.signal.addEventListener.bind(aborted.signal);
    aborted.signal.addEventListener = ((...args: Parameters<typeof origAbortedAdd>) => {
      abortedAddCalls += 1;
      return origAbortedAdd(...args);
    }) as typeof aborted.signal.addEventListener;
    const hAborted = makeHarness({ signal: aborted.signal });
    assert.equal(abortedAddCalls, 0);
    await hAborted.activate('cloudy');
    assert.deepEqual(hAborted.calls, []);
  });

  it('guards against re-entrant abort inside loadRegistry', async () => {
    const controller = new AbortController();
    const h = makeHarness({
      signal: controller.signal,
      loadRegistry: () => {
        controller.abort();
        return Promise.resolve({ getToolkitById });
      },
    });
    await h.activate('cloudy');
    assert.deepEqual(h.activeHistory, []);
    assert.deepEqual(h.shellHistory, []);
    assert.equal(h.errors.length, 0);
  });

  it('guards against re-entrant exit inside popoutView.setToolkit', async () => {
    let activateRef!: ReturnType<typeof createToolkitPopoutActivator>;
    const h = makeHarness({
      ensurePopoutView: () =>
        Promise.resolve({
          setFitsPath: () => {},
          setToolkit: (id) => {
            if (id === 'cloudy') {
              void activateRef(null);
            }
            return Boolean(id);
          },
        }),
    });
    activateRef = h.activate;
    await h.activate('cloudy');
    assert.deepEqual(h.activeHistory, [null]);
    assert.deepEqual(h.datasetHistory, [null]);
    assert.deepEqual(h.shellHistory, [true]);
  });

  it('does not leak an unhandledRejection when loadRegistry rejects and ensurePopoutView throws synchronously', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const h = makeHarness({
        loadRegistry: () => Promise.reject(new Error('chunk load failed')),
        ensurePopoutView: () => {
          throw new Error('sync view init failed');
        },
      });
      await h.activate('cloudy');
      await new Promise((r) => setTimeout(r, 0));

      assert.equal(unhandled.length, 0);
      assert.equal(h.errors.length, 1);
      assert.deepEqual(h.shellHistory, [true]);
      assert.equal(h.getShowShellCount(), 1);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('suppresses setToolkit when setFitsPath disposes or re-enters synchronously', async () => {
    let setToolkitCalls = 0;
    const h = makeHarness({
      ensurePopoutView: () =>
        Promise.resolve({
          setFitsPath: () => {
            h.activate.dispose();
          },
          setToolkit: () => {
            setToolkitCalls += 1;
            return true;
          },
        }),
    });
    await h.activate('cloudy');
    assert.equal(setToolkitCalls, 0);
    assert.deepEqual(h.activeHistory, []);
    assert.deepEqual(h.shellHistory, []);
  });
});

describe('openPoppedOutLab', () => {
  it('opens the lab of the popped-out toolkit with its preset, and names the window', async () => {
    const { getToolkitById, getToolkitRegistry } = await import('../toolkitRegistry');
    const seen: unknown[] = [];
    const run = (toolkitId: string, search = '') =>
      openPoppedOutLab({
        toolkitId, search,
        loadRegistry: async () => ({ getToolkitById }),
        setTitle: (t) => seen.push(t),
        openLab: (id, preset) => seen.push([id, preset]),
      });
    await run('galpy-gala', '?toolkit=galpy-gala&preset=gd1_stream');
    assert.deepEqual(seen, ['galpy / gala, HaloSight', [getToolkitById('galpy-gala')!.deepLinkLabId, 'gd1_stream']]);
    seen.length = 0;
    await run('nosuchlab');
    assert.deepEqual(seen, []);
    for (const t of getToolkitRegistry()) await run(t.id);
    const titles = seen.filter((x) => typeof x === 'string');
    assert.equal(new Set(titles).size, titles.length, 'every lab window has its own title');
  });
});
