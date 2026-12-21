import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import {
  DEFAULT_IDLE_WARMUP_FALLBACK_DELAY_MS,
  DEFAULT_IDLE_WARMUP_TIMEOUT_MS,
  createDefaultStatusWarmupTasks,
  isDocumentHidden,
  isSaveDataEnabled,
  scheduleIdleWarmup,
  shouldSkipIdleWarmup,
  type IdleWarmupStatus,
} from '../lib/idleWarmup';
import {
  fetchBackendsStatusJson,
  invalidateStatusCaches,
} from '../api/coreClient';
import { fetchEnvs } from '../lib/managedEnvs';

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function invokeCallback(cb: (() => void) | null): void {
  assert.ok(cb !== null, 'expected idle/timeout callback to be scheduled');
  cb();
}

describe('idleWarmup environment guards', () => {
  it('detects navigator.connection.saveData and document.hidden accurately', () => {
    assert.equal(isSaveDataEnabled({ connection: { saveData: true } }), true);
    assert.equal(isSaveDataEnabled({ connection: { saveData: false } }), false);
    assert.equal(isSaveDataEnabled({ connection: null }), false);
    assert.equal(isSaveDataEnabled(null), false);

    assert.equal(isDocumentHidden({ hidden: true }), true);
    assert.equal(isDocumentHidden({ hidden: false }), false);
    assert.equal(isDocumentHidden(null), false);

    assert.equal(
      shouldSkipIdleWarmup({
        navigator: { connection: { saveData: true } },
        document: { hidden: false },
      }),
      true,
    );
    assert.equal(
      shouldSkipIdleWarmup({
        navigator: { connection: { saveData: false } },
        document: { hidden: true },
      }),
      true,
    );
    assert.equal(
      shouldSkipIdleWarmup({
        navigator: { connection: { saveData: false } },
        document: { hidden: false },
      }),
      false,
    );

    const throwingNav = {} as { connection?: { saveData?: boolean } };
    Object.defineProperty(throwingNav, 'connection', {
      get() {
        throw new Error('blocked connection API');
      },
    });
    const throwingDoc = {} as { hidden?: boolean };
    Object.defineProperty(throwingDoc, 'hidden', {
      get() {
        throw new Error('blocked visibility API');
      },
    });
    assert.equal(isSaveDataEnabled(throwingNav), false);
    assert.equal(isDocumentHidden(throwingDoc), false);
    assert.equal(shouldSkipIdleWarmup({ navigator: throwingNav, document: throwingDoc }), false);
  });
});

describe('scheduleIdleWarmup', () => {
  beforeEach(() => {
    invalidateStatusCaches();
  });

  it('uses requestIdleCallback when available and runs tasks once idle', async () => {
    let scheduledCb: (() => void) | null = null;
    let receivedTimeout: number | undefined;
    let taskCalls = 0;
    let settledStatus: IdleWarmupStatus | null = null;

    const settledPromise = new Promise<IdleWarmupStatus>((res) => {
      const handle = scheduleIdleWarmup({
        navigator: { connection: { saveData: false } },
        document: { hidden: false },
        requestIdleCallback: (cb, opts) => {
          scheduledCb = cb;
          receivedTimeout = opts?.timeout;
          return 42;
        },
        cancelIdleCallback: () => undefined,
        tasks: [
          async (signal) => {
            assert.equal(signal.aborted, false);
            taskCalls += 1;
          },
        ],
        onSettled: (status) => {
          settledStatus = status;
          res(status);
        },
      });

      assert.equal(handle.cancelled, false);
      assert.equal(handle.skipped, false);
      assert.equal(handle.completed, false);
      assert.equal(taskCalls, 0);
      assert.equal(receivedTimeout, DEFAULT_IDLE_WARMUP_TIMEOUT_MS);
      invokeCallback(scheduledCb);
    });

    const status = await settledPromise;
    assert.equal(status, 'completed');
    assert.equal(settledStatus, 'completed');
    assert.equal(taskCalls, 1);
  });

  it('falls back to setTimeout(..., 1500) when requestIdleCallback is unavailable', async () => {
    let scheduledCb: (() => void) | null = null;
    let receivedDelay = -1;
    let taskRan = false;

    const done = new Promise<IdleWarmupStatus>((res) => {
      scheduleIdleWarmup({
        navigator: null,
        document: { hidden: false },
        requestIdleCallback: null,
        setTimeout: (cb, ms) => {
          scheduledCb = cb;
          receivedDelay = ms;
          return 7 as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimeout: () => undefined,
        tasks: [
          () => {
            taskRan = true;
          },
        ],
        onSettled: res,
      });
    });

    assert.equal(receivedDelay, DEFAULT_IDLE_WARMUP_FALLBACK_DELAY_MS);
    assert.equal(taskRan, false);
    invokeCallback(scheduledCb);

    assert.equal(await done, 'completed');
    assert.equal(taskRan, true);
  });

  it('skips scheduling when navigator.connection.saveData is enabled', () => {
    let scheduled = false;
    let taskRan = false;
    let settledStatus: IdleWarmupStatus | null = null;

    const handle = scheduleIdleWarmup({
      navigator: { connection: { saveData: true } },
      document: { hidden: false },
      requestIdleCallback: () => {
        scheduled = true;
        return 1;
      },
      tasks: [
        () => {
          taskRan = true;
        },
      ],
      onSettled: (s) => {
        settledStatus = s;
      },
    });

    assert.equal(handle.skipped, true);
    assert.equal(handle.completed, false);
    assert.equal(handle.cancelled, false);
    assert.equal(scheduled, false);
    assert.equal(taskRan, false);
    assert.equal(settledStatus, 'skipped');
  });

  it('skips when document.hidden is true at schedule time or becomes true before idle fires', () => {
    // Hidden at schedule time
    let scheduled = false;
    const h1 = scheduleIdleWarmup({
      navigator: { connection: { saveData: false } },
      document: { hidden: true },
      requestIdleCallback: () => {
        scheduled = true;
        return 1;
      },
      tasks: [() => undefined],
    });
    assert.equal(h1.skipped, true);
    assert.equal(scheduled, false);

    // Becomes hidden after scheduling, before idle callback executes
    const docState = { hidden: false };
    let scheduledCb: (() => void) | null = null;
    let taskRan = false;
    let settledStatus: IdleWarmupStatus | null = null;

    const h2 = scheduleIdleWarmup({
      navigator: { connection: { saveData: false } },
      document: docState,
      requestIdleCallback: (cb) => {
        scheduledCb = cb;
        return 2;
      },
      tasks: [
        () => {
          taskRan = true;
        },
      ],
      onSettled: (s) => {
        settledStatus = s;
      },
    });

    docState.hidden = true;
    invokeCallback(scheduledCb);

    assert.equal(h2.skipped, true);
    assert.equal(taskRan, false);
    assert.equal(settledStatus, 'skipped');
  });

  it('cancels pending idle callback / fallback timer and aborts in-flight work on cancel()', () => {
    // 1. Cancel pending requestIdleCallback
    let cancelledIdleId: number | null = null;
    let taskRan = false;
    const hIdle = scheduleIdleWarmup({
      navigator: null,
      document: { hidden: false },
      requestIdleCallback: () => 99,
      cancelIdleCallback: (id) => {
        cancelledIdleId = id;
      },
      tasks: [
        () => {
          taskRan = true;
        },
      ],
    });

    hIdle.cancel();
    hIdle.cancel(); // idempotent
    assert.equal(hIdle.cancelled, true);
    assert.equal(hIdle.controller.signal.aborted, true);
    assert.equal(cancelledIdleId, 99);
    assert.equal(taskRan, false);

    // 2. Cancel pending setTimeout fallback
    let cancelledTimerId: ReturnType<typeof setTimeout> | null = null;
    const fakeTimer = 123 as unknown as ReturnType<typeof setTimeout>;
    const hTimer = scheduleIdleWarmup({
      navigator: null,
      document: { hidden: false },
      requestIdleCallback: null,
      setTimeout: () => fakeTimer,
      clearTimeout: (id) => {
        cancelledTimerId = id;
      },
      tasks: [
        () => {
          taskRan = true;
        },
      ],
    });

    hTimer.cancel();
    assert.equal(hTimer.cancelled, true);
    assert.equal(cancelledTimerId, fakeTimer);
    assert.equal(taskRan, false);

    // 3. Cancel while task is in flight via external AbortSignal
    const external = new AbortController();
    let scheduledCb: (() => void) | null = null;
    let taskSignalAborted = false;
    const hInflight = scheduleIdleWarmup({
      navigator: null,
      document: { hidden: false },
      signal: external.signal,
      requestIdleCallback: (cb) => {
        scheduledCb = cb;
        return 55;
      },
      tasks: [
        (signal) =>
          new Promise<void>((resolve) => {
            signal.addEventListener(
              'abort',
              () => {
                taskSignalAborted = true;
                resolve();
              },
              { once: true },
            );
          }),
      ],
    });

    invokeCallback(scheduledCb);
    external.abort(new Error('pagehide'));
    assert.equal(hInflight.cancelled, true);
    assert.equal(hInflight.controller.signal.aborted, true);
    assert.equal(taskSignalAborted, true);
  });

  it('handles pre-aborted external AbortSignal without scheduling', () => {
    const external = new AbortController();
    external.abort();
    let scheduled = false;
    const handle = scheduleIdleWarmup({
      signal: external.signal,
      requestIdleCallback: () => {
        scheduled = true;
        return 1;
      },
    });
    assert.equal(handle.cancelled, true);
    assert.equal(scheduled, false);
  });

  it('swallows synchronous throws and async rejections silently without console errors', async () => {
    let scheduledCb: (() => void) | null = null;
    const consoleErrors: unknown[][] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      consoleErrors.push(args);
    };

    try {
      const done = new Promise<IdleWarmupStatus>((res) => {
        scheduleIdleWarmup({
          navigator: null,
          document: { hidden: false },
          requestIdleCallback: (cb) => {
            scheduledCb = cb;
            return 10;
          },
          tasks: [
            () => {
              throw new Error('sync boom');
            },
            async () => {
              throw new Error('async network failure');
            },
          ],
          onSettled: res,
        });
      });

      invokeCallback(scheduledCb);
      const status = await done;
      assert.equal(status, 'completed');
      assert.equal(consoleErrors.length, 0);
    } finally {
      console.error = origError;
    }
  });

  it('falls back to setTimeout when requestIdleCallback throws, and skips cleanly if both throw', async () => {
    let timerCb: (() => void) | null = null;
    let ran = false;
    const done = new Promise<IdleWarmupStatus>((res) => {
      scheduleIdleWarmup({
        navigator: null,
        document: { hidden: false },
        fallbackDelayMs: Number.NaN,
        idleTimeoutMs: Number.POSITIVE_INFINITY,
        requestIdleCallback: () => {
          throw new Error('rIC unsupported');
        },
        setTimeout: (cb, ms) => {
          assert.equal(ms, DEFAULT_IDLE_WARMUP_FALLBACK_DELAY_MS);
          timerCb = cb;
          return 11 as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimeout: () => undefined,
        tasks: [
          () => {
            ran = true;
          },
        ],
        onSettled: res,
      });
    });
    invokeCallback(timerCb);
    assert.equal(await done, 'completed');
    assert.equal(ran, true);

    const external = new AbortController();
    let settled: IdleWarmupStatus | null = null;
    let removed = false;
    const origRemove = external.signal.removeEventListener.bind(external.signal);
    external.signal.removeEventListener = ((...args: Parameters<AbortSignal['removeEventListener']>) => {
      removed = true;
      return origRemove(...args);
    }) as AbortSignal['removeEventListener'];

    const h = scheduleIdleWarmup({
      navigator: null,
      document: { hidden: false },
      signal: external.signal,
      requestIdleCallback: () => {
        throw new Error('rIC boom');
      },
      setTimeout: () => {
        throw new Error('setTimeout boom');
      },
      onSettled: (s) => {
        settled = s;
      },
    });
    assert.equal(h.skipped, true);
    assert.equal(settled, 'skipped');
    assert.equal(removed, true, 'must detach abort listener when scheduling fails');
  });

  it('prevents duplicate execution, ignores bogus cancel for sync callbacks, cancels handle 0, and isolates cancel/onSettled errors', async () => {
    // 1. Handle id 0 is cancelled on cancel()
    let cancelledId: number | null = null;
    const hZero = scheduleIdleWarmup({
      navigator: null,
      document: { hidden: false },
      requestIdleCallback: () => 0,
      cancelIdleCallback: (id) => {
        cancelledId = id;
      },
      tasks: [() => undefined],
    });
    hZero.cancel();
    assert.equal(cancelledId, 0);

    // 2. Sync rIC invocation does not call cancelIdleCallback on later cancel; duplicate call is ignored
    // and keeps the external AbortSignal attached while tasks are in flight
    const externalSync = new AbortController();
    let savedCb: (() => void) | null = null;
    let cancelCalls = 0;
    let taskCalls = 0;
    let syncTaskSignalAborted = false;
    let resolveTask!: () => void;
    const hSync = scheduleIdleWarmup({
      navigator: null,
      document: { hidden: false },
      signal: externalSync.signal,
      requestIdleCallback: (cb) => {
        savedCb = cb;
        cb();
        return 77;
      },
      cancelIdleCallback: () => {
        cancelCalls += 1;
      },
      tasks: [
        (signal) =>
          new Promise<void>((resolve) => {
            taskCalls += 1;
            signal.addEventListener(
              'abort',
              () => {
                syncTaskSignalAborted = true;
                resolve();
              },
              { once: true },
            );
            resolveTask = resolve;
          }),
      ],
    });
    invokeCallback(savedCb);
    assert.equal(taskCalls, 1, 'duplicate idle callback invocation must not re-run tasks');
    externalSync.abort(new Error('pagehide'));
    assert.equal(hSync.cancelled, true, 'external AbortSignal must still cancel after duplicate callback');
    assert.equal(hSync.controller.signal.aborted, true);
    assert.equal(syncTaskSignalAborted, true, 'task signal must abort after duplicate callback');
    assert.equal(cancelCalls, 0, 'already-started sync callback must not be cancelled by stale id');
    resolveTask();
    await Promise.resolve();

    // 2b. Direct handle.controller.abort() settles as cancelled rather than completed
    let directAbortStatus: IdleWarmupStatus | null = null;
    let directAbortCb: (() => void) | null = null;
    let directAbortHandle: ReturnType<typeof scheduleIdleWarmup> | null = null;
    directAbortHandle = scheduleIdleWarmup({
      navigator: null,
      document: { hidden: false },
      requestIdleCallback: (cb) => {
        directAbortCb = cb;
        return 78;
      },
      tasks: [
        (signal) =>
          new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
            directAbortHandle?.controller.abort(new Error('direct-abort'));
          }),
      ],
      onSettled: (s) => {
        directAbortStatus = s;
      },
    });
    invokeCallback(directAbortCb);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(directAbortHandle.cancelled, true);
    assert.equal(directAbortHandle.completed, false);
    assert.equal(directAbortStatus, 'cancelled');

    // 3. Task calling handle.cancel() synchronously stops subsequent tasks and suppresses completed settlement
    let secondTaskRan = false;
    let settledStatus: IdleWarmupStatus | null = null;
    let cancelCb: (() => void) | null = null;
    let throwingCancelCalled = false;
    let hRef: ReturnType<typeof scheduleIdleWarmup> | null = null;
    hRef = scheduleIdleWarmup({
      navigator: null,
      document: { hidden: false },
      requestIdleCallback: (cb) => {
        cancelCb = cb;
        return 88;
      },
      cancelIdleCallback: () => {
        throwingCancelCalled = true;
        throw new Error('cancelIdleCallback failed');
      },
      tasks: [
        () => {
          hRef?.cancel();
        },
        () => {
          secondTaskRan = true;
        },
        null as unknown as () => void,
      ],
      onSettled: (s) => {
        settledStatus = s;
        throw new Error('observer boom');
      },
    });
    invokeCallback(cancelCb);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(hRef.cancelled, true);
    assert.equal(hRef.completed, false);
    assert.equal(settledStatus, 'cancelled');
    assert.equal(secondTaskRan, false);
    assert.equal(throwingCancelCalled, false, 'cancel after callback started skips cancelIdleCallback');

    // 4. Throwing cancelIdleCallback during pending cancel still marks cancelled and aborts controller
    let settledPending: IdleWarmupStatus | null = null;
    const hPending = scheduleIdleWarmup({
      navigator: null,
      document: { hidden: false },
      requestIdleCallback: () => 91,
      cancelIdleCallback: () => {
        throw new Error('cIC boom');
      },
      onSettled: (s) => {
        settledPending = s;
        throw new Error('observer boom');
      },
    });
    assert.doesNotThrow(() => hPending.cancel());
    assert.equal(hPending.cancelled, true);
    assert.equal(hPending.controller.signal.aborted, true);
    assert.equal(settledPending, 'cancelled');
  });

  it('snapshots tasks and skips non-function task entries without failing', async () => {
    let cbRef: (() => void) | null = null;
    const calls: string[] = [];
    const tasks = [
      () => {
        calls.push('a');
      },
      'not-a-function' as unknown as () => void,
    ];
    const done = new Promise<IdleWarmupStatus>((res) => {
      scheduleIdleWarmup({
        navigator: null,
        document: { hidden: false },
        requestIdleCallback: (cb) => {
          cbRef = cb;
          return 12;
        },
        tasks,
        onSettled: res,
      });
    });
    tasks.push(() => {
      calls.push('mutated');
    });
    invokeCallback(cbRef);
    assert.equal(await done, 'completed');
    assert.deepEqual(calls, ['a']);
  });

  it('warms statusRequestCoalescer caches so subsequent Settings/Envs/Toolkit opens hit in 0 ms', async () => {
    const fetchedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.endsWith('/api/backends/status')) {
        return makeJsonResponse({ installed_packages: 18, total_packages: 24, packages: [] });
      }
      if (url.endsWith('/api/envs')) {
        return makeJsonResponse({ root: '/tmp/envs', uv: '/usr/bin/uv', python: '3.12', groups: [] });
      }
      if (url.endsWith('/api/envs?sizes=1')) {
        return makeJsonResponse({
          root: '/tmp/envs',
          uv: '/usr/bin/uv',
          python: '3.12',
          free_bytes: 1024,
          groups: [],
        });
      }
      return makeJsonResponse({ error: 'unexpected' }, 404);
    };

    let scheduledCb: (() => void) | null = null;
    const done = new Promise<IdleWarmupStatus>((res) => {
      scheduleIdleWarmup({
        navigator: { connection: { saveData: false } },
        document: { hidden: false },
        requestIdleCallback: (cb) => {
          scheduledCb = cb;
          return 1;
        },
        tasks: createDefaultStatusWarmupTasks({
          apiBase: 'http://127.0.0.1:8080',
          fetchImpl: mockFetch,
        }),
        onSettled: res,
      });
    });

    assert.equal(fetchedUrls.length, 0);
    invokeCallback(scheduledCb);
    assert.equal(await done, 'completed');
    assert.deepEqual(fetchedUrls.slice().sort(), [
      'http://127.0.0.1:8080/api/backends/status',
      'http://127.0.0.1:8080/api/envs',
      'http://127.0.0.1:8080/api/envs?sizes=1',
    ]);

    // Opening Settings, Toolkit modals (fetchEnvs(false)), and ManagedEnvsSection (fetchEnvs(true))
    // now hits warm coalescer caches with ZERO new network calls.
    const backends = await fetchBackendsStatusJson<{ installed_packages: number }>({
      apiBase: 'http://127.0.0.1:8080',
      fetchImpl: mockFetch,
    });
    const toolkitEnvs = await fetchEnvs(false, {
      apiBase: 'http://127.0.0.1:8080',
      fetchImpl: mockFetch,
    });
    const managedEnvs = await fetchEnvs(true, {
      apiBase: 'http://127.0.0.1:8080',
      fetchImpl: mockFetch,
    });

    assert.equal(backends.installed_packages, 18);
    assert.equal(toolkitEnvs.python, '3.12');
    assert.equal(managedEnvs.free_bytes, 1024);
    assert.equal(fetchedUrls.length, 3, 'warm cache should serve all three callers with 0 extra fetches');
  });
});

describe('Wave 169A UI wiring & shimmer skeleton contracts', () => {
  it('wires scheduleIdleWarmup and disposer cleanup in main.ts', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    assert.match(mainSrc, /import \{ scheduleIdleWarmup \} from '\.\/lib\/idleWarmup';/);
    assert.match(mainSrc, /const idleWarmup = scheduleIdleWarmup\(\);/);
    assert.match(mainSrc, /idleWarmup\.cancel\(\);/);
  });

  it('defines theme-aware shimmer skeletons with reduced-motion support in nonblocking-loading.css', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/styles/nonblocking-loading.css'),
      'utf8',
    );
    assert.match(css, /\.cgs-skeleton-card\b/);
    assert.match(css, /\.cgs-skeleton-line\b/);
    assert.match(css, /\[data-theme='light'\] \.cgs-skeleton-card\b/);
    assert.match(css, /\[data-theme='light'\] \.cgs-skeleton-line\b/);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(css, /\.cgs-skeleton-line::after/);
  });

  it('uses shimmer skeletons in SettingsModal, ManagedEnvsSection, and ArchiveCollectorModal', () => {
    const settingsSrc = readFileSync(
      resolve(process.cwd(), 'src/components/SettingsModal.ts'),
      'utf8',
    );
    const envsSrc = readFileSync(
      resolve(process.cwd(), 'src/components/ManagedEnvsSection.ts'),
      'utf8',
    );
    const archiveSrc = readFileSync(
      resolve(process.cwd(), 'src/components/ArchiveCollectorModal.ts'),
      'utf8',
    );
    assert.match(settingsSrc, /cgs-skeleton-card/);
    assert.match(settingsSrc, /cgs-skeleton-line/);
    assert.match(envsSrc, /cgs-skeleton-card/);
    assert.match(envsSrc, /cgs-skeleton-line/);
    assert.match(archiveSrc, /cgs-skeleton-card/);
    assert.match(archiveSrc, /cgs-skeleton-line/);
  });
});
