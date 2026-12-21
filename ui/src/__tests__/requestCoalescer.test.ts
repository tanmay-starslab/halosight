import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import {
  DEFAULT_COALESCER_TTL_MS,
  RequestCoalescer,
  appendRefreshQueryParam,
} from '../lib/requestCoalescer';
import {
  fetchBackendsStatusJson,
  fetchEnvsStatusJson,
  fetchToolkitStatusJson,
  invalidateStatusCaches,
  notifyEnvMutationCompleted,
} from '../api/coreClient';
import {
  clearEnvCache,
  fetchEnvs,
  startEnvAction,
  type EnvsStatus,
} from '../lib/managedEnvs';
import {
  fetchBackendsStatus,
  resetBackendsStatusCacheForTests,
} from '../lib/backendProvenance';

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeEnvsStatus(state: 'absent' | 'ready'): EnvsStatus {
  return {
    root: '/tmp/envs',
    uv: '/usr/bin/uv',
    python: '3.12',
    free_bytes: 1024 * 1024 * 1024,
    groups: [
      {
        id: 'cgm',
        description: 'CGM toolkit group',
        state,
        bundled_lock: 'lock-1',
        installed_lock: state === 'ready' ? 'lock-1' : null,
        size_bytes: state === 'ready' ? 120_000_000 : null,
        download_estimate_bytes: 150_000_000,
        locked_packages: 12,
        packages: [],
        changes: [],
        selftest: null,
        op: null,
      },
    ],
  };
}

describe('appendRefreshQueryParam', () => {
  it('appends ?refresh=true or &refresh=true and normalizes existing refresh params', () => {
    assert.equal(
      appendRefreshQueryParam('/api/backends/status'),
      '/api/backends/status?refresh=true',
    );
    assert.equal(
      appendRefreshQueryParam('http://127.0.0.1:8080/api/envs?sizes=1'),
      'http://127.0.0.1:8080/api/envs?sizes=1&refresh=true',
    );
    assert.equal(
      appendRefreshQueryParam('/api/toolkits/agama/status?refresh=1'),
      '/api/toolkits/agama/status?refresh=true',
    );
    assert.equal(
      appendRefreshQueryParam('/api/envs?sizes=1&refresh=false#top'),
      '/api/envs?sizes=1&refresh=true#top',
    );
  });
});

describe('RequestCoalescer', () => {
  it('deduplicates concurrent in-flight GET requests into a single fetch', async () => {
    let nowMs = 1_000;
    const coalescer = new RequestCoalescer({ defaultTtlMs: 15_000, now: () => nowMs });

    let fetchCount = 0;
    let resolveFetch!: (value: { ok: boolean; seq: number }) => void;
    const fetcher = (_url: string) => {
      fetchCount += 1;
      return new Promise<{ ok: boolean; seq: number }>((res) => {
        resolveFetch = res;
      });
    };

    const p1 = coalescer.get('/api/backends/status', fetcher);
    const p2 = coalescer.get('/api/backends/status', fetcher);
    const p3 = coalescer.get('/api/backends/status', fetcher);

    assert.equal(fetchCount, 1);
    assert.equal(coalescer.inflightCount(), 1);

    resolveFetch({ ok: true, seq: 1 });
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.deepEqual(r1, { ok: true, seq: 1 });
    assert.deepEqual(r2, r1);
    assert.deepEqual(r3, r1);
    assert.equal(coalescer.inflightCount(), 0);
    assert.equal(coalescer.size(), 1);
  });

  it('serves cached responses within short TTL and re-fetches after expiry', async () => {
    let nowMs = 10_000;
    const coalescer = new RequestCoalescer({
      defaultTtlMs: DEFAULT_COALESCER_TTL_MS,
      now: () => nowMs,
    });

    let seq = 0;
    const seenUrls: string[] = [];
    const fetcher = async (url: string) => {
      seenUrls.push(url);
      seq += 1;
      return { seq };
    };

    const first = await coalescer.get('/api/envs', fetcher);
    assert.deepEqual(first, { seq: 1 });

    // Within 15s TTL -> cache hit, zero extra fetches
    nowMs += 14_999;
    const hit = await coalescer.get('/api/envs', fetcher);
    assert.deepEqual(hit, { seq: 1 });
    assert.equal(seenUrls.length, 1);

    // At/past TTL boundary -> expired, fetches fresh value
    nowMs += 1;
    const refreshed = await coalescer.get('/api/envs', fetcher);
    assert.deepEqual(refreshed, { seq: 2 });
    assert.equal(seenUrls.length, 2);
    assert.equal(seenUrls[1], '/api/envs');
  });

  it('bypasses warm TTL cache when refresh=true and appends ?refresh=true', async () => {
    let nowMs = 5_000;
    const coalescer = new RequestCoalescer({ defaultTtlMs: 15_000, now: () => nowMs });

    const seenUrls: string[] = [];
    let seq = 0;
    const fetcher = async (url: string) => {
      seenUrls.push(url);
      seq += 1;
      return { seq, url };
    };

    const initial = await coalescer.get('/api/toolkits/agama/status', fetcher);
    assert.equal(initial.seq, 1);
    assert.equal(seenUrls[0], '/api/toolkits/agama/status');

    // Still within TTL, but refresh: true bypasses cache & appends ?refresh=true
    nowMs += 1_000;
    const forced = await coalescer.get('/api/toolkits/agama/status', fetcher, { refresh: true });
    assert.equal(forced.seq, 2);
    assert.equal(seenUrls[1], '/api/toolkits/agama/status?refresh=true');

    // Subsequent non-refresh read sees the updated cached value without another fetch
    const cachedAfterRefresh = await coalescer.get('/api/toolkits/agama/status', fetcher);
    assert.equal(cachedAfterRefresh.seq, 2);
    assert.equal(seenUrls.length, 2);
  });

  it('never caches failed/rejected requests (errors cannot poison the cache)', async () => {
    const coalescer = new RequestCoalescer({ defaultTtlMs: 15_000 });

    let attempts = 0;
    const fetcher = async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error('HTTP 503');
      }
      return { healthy: true, attempts };
    };

    await assert.rejects(
      coalescer.get('/api/backends/status', fetcher),
      /HTTP 503/,
    );
    assert.equal(coalescer.size(), 0);
    assert.equal(coalescer.inflightCount(), 0);

    const retry = await coalescer.get('/api/backends/status', fetcher);
    assert.deepEqual(retry, { healthy: true, attempts: 2 });
    assert.equal(attempts, 2);
    assert.equal(coalescer.size(), 1);
  });

  it('isolates per-caller AbortSignal so one aborted caller does not cancel shared in-flight fetch', async () => {
    const coalescer = new RequestCoalescer({ defaultTtlMs: 15_000 });

    let fetchCount = 0;
    let resolveFetch!: (val: { ready: boolean }) => void;
    const fetcher = () => {
      fetchCount += 1;
      return new Promise<{ ready: boolean }>((res) => {
        resolveFetch = res;
      });
    };

    const ctrlA = new AbortController();
    const ctrlB = new AbortController();

    const pA = coalescer.get('/api/envs', fetcher, { signal: ctrlA.signal });
    const pB = coalescer.get('/api/envs', fetcher, { signal: ctrlB.signal });
    assert.equal(fetchCount, 1);

    ctrlA.abort();
    await assert.rejects(pA, (err: unknown) => err instanceof Error && err.name === 'AbortError');

    resolveFetch({ ready: true });
    const resB = await pB;
    assert.deepEqual(resB, { ready: true });

    // Pre-aborted signal rejects immediately without firing a fetch
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      coalescer.get('/api/toolkits/yt/status', fetcher, { signal: preAborted.signal }),
      (err: unknown) => err instanceof Error && err.name === 'AbortError',
    );
    assert.equal(fetchCount, 1);

    // When the sole caller (or all callers) abort, the underlying fetch signal IS aborted
    let underlyingAborted = false;
    const soleCtrl = new AbortController();
    const solePromise = coalescer.get(
      '/api/toolkits/sole/status',
      (_url, sharedSignal) =>
        new Promise<{ ok: boolean }>((_res, rej) => {
          sharedSignal.addEventListener('abort', () => {
            underlyingAborted = true;
            rej(new Error('aborted'));
          });
        }),
      { signal: soleCtrl.signal },
    );
    soleCtrl.abort();
    assert.equal(underlyingAborted, true);
    await assert.rejects(solePromise, (err: unknown) => err instanceof Error && err.name === 'AbortError');
    assert.equal(coalescer.inflightCount(), 0);
  });

  it('invalidates by path prefix and prevents stale in-flight responses from repopulating cache', async () => {
    const coalescer = new RequestCoalescer({ defaultTtlMs: 15_000 });

    let resolveStale!: (val: { version: string }) => void;
    const stalePromise = coalescer.get('http://127.0.0.1:8080/api/toolkits/agama/status', () => {
      return new Promise<{ version: string }>((res) => {
        resolveStale = res;
      });
    });

    // Also populate another cached key to verify targeted prefix invalidation
    await coalescer.get('http://127.0.0.1:8080/api/other/status', async () => ({ keep: true }));

    // Invalidate /api/toolkits/ while the stale request is still in flight
    coalescer.invalidate('/api/toolkits/');
    assert.equal(coalescer.inflightCount(), 0);
    assert.deepEqual(coalescer.peek('http://127.0.0.1:8080/api/other/status'), { keep: true });

    // Even when the stale request eventually resolves, it must NOT repopulate the cache
    const staleVal = await (() => {
      resolveStale({ version: 'stale' });
      return stalePromise;
    })();
    assert.deepEqual(staleVal, { version: 'stale' });
    assert.equal(
      coalescer.peek('http://127.0.0.1:8080/api/toolkits/agama/status'),
      undefined,
    );
  });

  it('prevents an older overlapping request from overwriting a newer refresh=true cache entry', async () => {
    const coalescer = new RequestCoalescer({ defaultTtlMs: 15_000 });

    let resolveOlder!: (val: { state: string }) => void;
    const olderPromise = coalescer.get('/api/envs', () => {
      return new Promise<{ state: string }>((res) => {
        resolveOlder = res;
      });
    });

    // While olderPromise is still in flight, a forced refresh completes with fresher data
    const refreshed = await coalescer.get(
      '/api/envs',
      async () => ({ state: 'ready' }),
      { refresh: true },
    );
    assert.deepEqual(refreshed, { state: 'ready' });
    assert.deepEqual(coalescer.peek('/api/envs'), { state: 'ready' });

    // Older request resolves later: its caller still gets its value, but it must NOT clobber the cache
    resolveOlder({ state: 'absent' });
    assert.deepEqual(await olderPromise, { state: 'absent' });
    assert.deepEqual(coalescer.peek('/api/envs'), { state: 'ready' });

    const nextRead = await coalescer.get('/api/envs', async () => ({ state: 'unexpected' }));
    assert.deepEqual(nextRead, { state: 'ready' });
  });
});

describe('coreClient + managedEnvs status coalescing & env-mutation invalidation', () => {
  beforeEach(() => {
    invalidateStatusCaches();
    resetBackendsStatusCacheForTests();
  });

  it('coalesces concurrent coreClient status fetchers and sends ?refresh=true on manual refresh', async () => {
    const seenUrls: string[] = [];
    let backendSeq = 0;
    let toolkitSeq = 0;

    const mockFetch = (async (input: string | URL) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes('/api/backends/status')) {
        backendSeq += 1;
        return makeJsonResponse({ installed_packages: backendSeq, packages: [] });
      }
      if (url.includes('/api/toolkits/agama/status')) {
        toolkitSeq += 1;
        return makeJsonResponse({ native_available: true, seq: toolkitSeq });
      }
      return makeJsonResponse(makeEnvsStatus('ready'));
    }) as unknown as typeof fetch;

    const [b1, b2] = await Promise.all([
      fetchBackendsStatusJson<{ installed_packages: number }>({
        apiBase: 'http://ssh.local',
        fetchImpl: mockFetch,
      }),
      fetchBackendsStatusJson<{ installed_packages: number }>({
        apiBase: 'http://ssh.local',
        fetchImpl: mockFetch,
      }),
    ]);
    assert.equal(b1.installed_packages, 1);
    assert.equal(b2.installed_packages, 1);
    assert.equal(seenUrls.filter((u) => u.includes('/api/backends/status')).length, 1);

    // Manual refresh bypasses cache and appends ?refresh=true
    const bRefresh = await fetchBackendsStatusJson<{ installed_packages: number }>({
      apiBase: 'http://ssh.local',
      fetchImpl: mockFetch,
      refresh: true,
    });
    assert.equal(bRefresh.installed_packages, 2);
    assert.equal(
      seenUrls[seenUrls.length - 1],
      'http://ssh.local/api/backends/status?refresh=true',
    );

    // Toolkit status coalescing + ?refresh=true
    const [t1, t2] = await Promise.all([
      fetchToolkitStatusJson<{ seq: number }>('agama', {
        apiBase: 'http://ssh.local',
        fetchImpl: mockFetch,
      }),
      fetchToolkitStatusJson<{ seq: number }>('agama', {
        apiBase: 'http://ssh.local',
        fetchImpl: mockFetch,
      }),
    ]);
    assert.equal(t1.seq, 1);
    assert.equal(t2.seq, 1);
    const tRefresh = await fetchToolkitStatusJson<{ seq: number }>('agama', {
      apiBase: 'http://ssh.local',
      fetchImpl: mockFetch,
      refresh: true,
    });
    assert.equal(tRefresh.seq, 2);
    assert.equal(
      seenUrls[seenUrls.length - 1],
      'http://ssh.local/api/toolkits/agama/status?refresh=true',
    );

    // Envs status with sizes=true & refresh=true
    await fetchEnvsStatusJson({
      sizes: true,
      refresh: true,
      apiBase: 'http://ssh.local',
      fetchImpl: mockFetch,
    });
    assert.equal(
      seenUrls[seenUrls.length - 1],
      'http://ssh.local/api/envs?sizes=1&refresh=true',
    );
  });

  it('automatically invalidates /api/envs, /api/backends/status, and /api/toolkits/ caches on env mutation', async () => {
    let envState: 'absent' | 'ready' = 'absent';
    let backendVersion = 1;
    let toolkitReady = false;
    const seenUrls: string[] = [];

    const mockFetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      seenUrls.push(`${init?.method ?? 'GET'} ${url}`);
      if (init?.method === 'POST' && url.endsWith('/api/envs/cgm/install')) {
        envState = 'ready';
        backendVersion = 2;
        toolkitReady = true;
        return makeJsonResponse({ op_id: 'op-123' }, 202);
      }
      if (init?.method === 'DELETE' && url.endsWith('/api/envs/cache')) {
        return makeJsonResponse({ ok: true }, 200);
      }
      if (url.includes('/api/envs')) {
        return makeJsonResponse(makeEnvsStatus(envState));
      }
      if (url.includes('/api/backends/status')) {
        return makeJsonResponse({
          python_version: '3.12',
          env_type: 'uv',
          installed_packages: backendVersion,
          total_packages: 10,
          packages: [],
          modes: {},
        });
      }
      if (url.includes('/api/toolkits/pyigm/status')) {
        return makeJsonResponse({ native_available: toolkitReady });
      }
      return makeJsonResponse({}, 404);
    }) as unknown as typeof fetch;

    const apiBase = 'http://ssh.local';

    // Prime all three caches (plus backendProvenance cache)
    const e1 = await fetchEnvs(false, { apiBase, fetchImpl: mockFetch });
    const t1 = await fetchToolkitStatusJson<{ native_available: boolean }>('pyigm', {
      apiBase,
      fetchImpl: mockFetch,
    });
    const b1 = await fetchBackendsStatus({ apiBase, fetcher: mockFetch });
    assert.equal(e1.groups[0].state, 'absent');
    assert.equal(t1.native_available, false);
    assert.equal(b1?.installed_packages, 1);

    // Repeat reads hit caches (zero additional network calls)
    const beforeCalls = seenUrls.length;
    await fetchEnvs(false, { apiBase, fetchImpl: mockFetch });
    await fetchToolkitStatusJson('pyigm', { apiBase, fetchImpl: mockFetch });
    await fetchBackendsStatus({ apiBase, fetcher: mockFetch });
    assert.equal(seenUrls.length, beforeCalls);

    // Env mutation via startEnvAction invalidates all cached status/env entries
    const installRes = await startEnvAction('cgm', 'install', { apiBase, fetchImpl: mockFetch });
    assert.equal(installRes.opId, 'op-123');

    const e2 = await fetchEnvs(false, { apiBase, fetchImpl: mockFetch });
    const t2 = await fetchToolkitStatusJson<{ native_available: boolean }>('pyigm', {
      apiBase,
      fetchImpl: mockFetch,
    });
    const b2 = await fetchBackendsStatus({ apiBase, fetcher: mockFetch });
    assert.equal(e2.groups[0].state, 'ready');
    assert.equal(t2.native_available, true);
    assert.equal(b2?.installed_packages, 2);

    // clearEnvCache also invalidates caches
    const clearErr = await clearEnvCache({ apiBase, fetchImpl: mockFetch });
    assert.equal(clearErr, null);
    const beforeAfterClear = seenUrls.length;
    await fetchEnvs(false, { apiBase, fetchImpl: mockFetch });
    assert.equal(seenUrls.length, beforeAfterClear + 1);

    // Direct notifyEnvMutationCompleted also invalidates
    notifyEnvMutationCompleted();
    const beforeAfterNotify = seenUrls.length;
    await fetchToolkitStatusJson('pyigm', { apiBase, fetchImpl: mockFetch });
    assert.equal(seenUrls.length, beforeAfterNotify + 1);
  });

  it('wires SettingsModal Re-scan button to force-refresh both backends status and managed envs', () => {
    const settingsSrc = readFileSync(
      resolve(process.cwd(), 'src/components/SettingsModal.ts'),
      'utf8',
    );
    assert.match(settingsSrc, /fetchBackendsStatusJson<BackendsStatusPayload>/);
    assert.match(settingsSrc, /refresh:\s*forceRefresh/);
    assert.match(settingsSrc, /this\.managedEnvs\?\.refresh\(true\)/);

    const managedEnvsSectionSrc = readFileSync(
      resolve(process.cwd(), 'src/components/ManagedEnvsSection.ts'),
      'utf8',
    );
    assert.match(managedEnvsSectionSrc, /refresh\(force = false\): Promise<void>/);
    assert.match(managedEnvsSectionSrc, /fetchEnvs\(true,\s*\{\s*signal:\s*ctrl\.signal,\s*refresh:\s*force\s*\}\)/);
  });
});

describe('RequestCoalescer hardening', () => {
  it('cleans up immediately on synchronous throw, propagates error, and allows immediate retry', async () => {
    const coalescer = new RequestCoalescer({ defaultTtlMs: 15_000 });
    let calls = 0;
    const p1 = coalescer.get('/api/sync-fail', () => {
      calls += 1;
      throw new Error('sync boom');
    });
    // Must not leave a dead entry in inflight even before microtasks drain
    assert.equal(coalescer.inflightCount(), 0);
    assert.equal(coalescer.size(), 0);

    const p2 = coalescer.get('/api/sync-fail', async () => {
      calls += 1;
      return { recovered: true };
    });
    await assert.rejects(p1, /sync boom/);
    assert.deepEqual(await p2, { recovered: true });
    assert.equal(calls, 2);
    assert.equal(coalescer.inflightCount(), 0);
  });

  it('propagates non-Error rejection values identically to all coalesced callers', async () => {
    const coalescer = new RequestCoalescer({ defaultTtlMs: 15_000 });
    let rejectFetch!: (reason?: unknown) => void;
    const fetcher = () =>
      new Promise<unknown>((_res, rej) => {
        rejectFetch = rej;
      });
    const p1 = coalescer.get('/api/non-error', fetcher);
    const p2 = coalescer.get('/api/non-error', fetcher);
    rejectFetch('plain-string-error');
    const results = await Promise.allSettled([p1, p2]);
    assert.deepEqual(results, [
      { status: 'rejected', reason: 'plain-string-error' },
      { status: 'rejected', reason: 'plain-string-error' },
    ]);
    assert.equal(coalescer.inflightCount(), 0);
    assert.equal(coalescer.size(), 0);
  });

  it('isolates throwing shared controller abort without crashing or hanging callers', async () => {
    const coalescer = new RequestCoalescer({ defaultTtlMs: 15_000 });
    const origAbort = AbortController.prototype.abort;
    const callerCtrl = new AbortController();
    let threwForShared = false;
    AbortController.prototype.abort = function (this: AbortController, reason?: unknown) {
      if (this !== callerCtrl) {
        threwForShared = true;
        throw new Error('abort exploded');
      }
      return origAbort.call(this, reason);
    };
    try {
      const p = coalescer.get(
        '/api/throwing-abort',
        (_url, sharedSignal) =>
          new Promise<{ ok: boolean }>(() => {
            assert.equal(sharedSignal.aborted, false);
          }),
        { signal: callerCtrl.signal },
      );
      callerCtrl.abort();
      await assert.rejects(p, (err: unknown) => err instanceof Error && err.name === 'AbortError');
      assert.equal(threwForShared, true);
      assert.equal(coalescer.inflightCount(), 0);
    } finally {
      AbortController.prototype.abort = origAbort;
    }
  });

  it('normalizes bare refresh flags, trailing ampersands, and preserves non-refresh params', () => {
    assert.equal(
      appendRefreshQueryParam('/api/envs?refresh'),
      '/api/envs?refresh=true',
    );
    assert.equal(
      appendRefreshQueryParam('/api/envs?foo=1&refresh&bar=2#h'),
      '/api/envs?foo=1&refresh=true&bar=2#h',
    );
    assert.equal(
      appendRefreshQueryParam('/api/envs?foo=1&'),
      '/api/envs?foo=1&refresh=true',
    );
    assert.equal(
      appendRefreshQueryParam('/api/envs?norefresh=1&refresh_token=abc'),
      '/api/envs?norefresh=1&refresh_token=abc&refresh=true',
    );
  });

  it('clears warm cache on successful refresh with ttlMs=0 but preserves it if refresh fails', async () => {
    const coalescer = new RequestCoalescer({ defaultTtlMs: 15_000 });
    await coalescer.get('/api/item', async () => ({ v: 1 }));
    assert.deepEqual(coalescer.peek('/api/item'), { v: 1 });

    await assert.rejects(
      coalescer.get(
        '/api/item',
        async () => {
          throw new Error('temp error');
        },
        { refresh: true, ttlMs: 0 },
      ),
      /temp error/,
    );
    assert.deepEqual(coalescer.peek('/api/item'), { v: 1 });

    const fresh = await coalescer.get('/api/item', async () => ({ v: 2 }), {
      refresh: true,
      ttlMs: 0,
    });
    assert.deepEqual(fresh, { v: 2 });
    assert.equal(coalescer.peek('/api/item'), undefined);
  });

  it('safely defaults non-finite options, ignores empty-string invalidation, and guards prototype keys', async () => {
    const coalescer = new RequestCoalescer({
      defaultTtlMs: Number.NaN,
      maxEntries: Number.NaN,
    });
    for (let i = 0; i < 140; i++) {
      await coalescer.get(`/api/k/${i}`, async () => i);
    }
    assert.equal(coalescer.size(), 128);

    // Empty-string prefix must not wipe the entire cache
    coalescer.invalidate('');
    assert.equal(coalescer.size(), 128);

    // Prototype keys work cleanly without colliding with Object.prototype
    const protoKeys = ['__proto__', 'constructor', 'toString'];
    for (const k of protoKeys) {
      assert.equal(await coalescer.get(k, async () => `val:${k}`), `val:${k}`);
      assert.equal(coalescer.peek(k), `val:${k}`);
    }

    // Invalid opts.ttlMs = NaN skips caching instead of storing NaN expiry
    assert.equal(
      await coalescer.get('/api/nan-ttl', async () => 'x', { ttlMs: Number.NaN }),
      'x',
    );
    assert.equal(coalescer.peek('/api/nan-ttl'), undefined);

    // Global invalidate() with no arguments clears all entries
    coalescer.invalidate();
    assert.equal(coalescer.size(), 0);
  });

  it('prevents out-of-order superseded refreshes from overwriting the latest cache entry', async () => {
    const coalescer = new RequestCoalescer({ defaultTtlMs: 15_000 });
    const resolvers: Array<(v: { seq: number }) => void> = [];
    const makeFetcher = () => () =>
      new Promise<{ seq: number }>((res) => {
        resolvers.push(res);
      });

    const p1 = coalescer.get('/api/race', makeFetcher());
    const p2 = coalescer.get('/api/race', makeFetcher(), { refresh: true });
    const p3 = coalescer.get('/api/race', makeFetcher(), { refresh: true });

    resolvers[2]({ seq: 3 });
    assert.deepEqual(await p3, { seq: 3 });
    resolvers[1]({ seq: 2 });
    assert.deepEqual(await p2, { seq: 2 });
    resolvers[0]({ seq: 1 });
    assert.deepEqual(await p1, { seq: 1 });

    assert.deepEqual(coalescer.peek('/api/race'), { seq: 3 });
    assert.equal(coalescer.inflightCount(), 0);
  });

  it('snapshots invalidation listeners so unsubscribe/add/throw during emit are safe', () => {
    const coalescer = new RequestCoalescer();
    const events: string[] = [];
    let unsubSecond = () => {};
    let addedDuringEmitCalls = 0;

    coalescer.onInvalidate(() => {
      events.push('first-throws');
      unsubSecond();
      coalescer.onInvalidate(() => {
        addedDuringEmitCalls += 1;
      });
      throw new Error('listener boom');
    });
    unsubSecond = coalescer.onInvalidate(() => {
      events.push('second');
    });
    coalescer.onInvalidate((p) => {
      events.push(`third:${p ?? 'all'}`);
    });

    coalescer.invalidate('/api/foo');
    assert.deepEqual(events, ['first-throws', 'third:/api/foo']);
    assert.equal(addedDuringEmitCalls, 0);
  });

  it('prevents synchronously invalidated or superseded re-entrant fetches from polluting cache', async () => {
    const coalescer = new RequestCoalescer({ defaultTtlMs: 15_000 });
    const val = await coalescer.get('/api/sync-inv', async () => {
      coalescer.invalidate('/api/sync-inv');
      return { stale: true };
    });
    assert.deepEqual(val, { stale: true });
    assert.equal(coalescer.peek('/api/sync-inv'), undefined);
    assert.equal(coalescer.inflightCount(), 0);
  });
});
