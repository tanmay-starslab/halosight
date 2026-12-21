import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  type ActivityStore,
  computeHitRatePct,
  createActivityStore,
  formatBytes,
  formatDurationMs,
  formatTimestamp,
} from '../activityStore';

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function flushAsync(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

async function waitForPollIdle(store: ActivityStore, timeoutMs = 2000): Promise<void> {
  if (!store.get().isPolling) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for activityStore poll to finish`));
    }, timeoutMs);
    const unsubscribe = store.subscribe((snapshot) => {
      if (!snapshot.isPolling) {
        clearTimeout(timer);
        unsubscribe();
        resolve();
      }
    });
    if (!store.get().isPolling) {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    }
  });
}

describe('activityStore helpers', () => {
  it('computes cache hit rates safely including zero-total edge cases', () => {
    assert.equal(computeHitRatePct(0, 0), null);
    assert.equal(computeHitRatePct(80, 20), 80);
    assert.equal(computeHitRatePct(2, 1), 66.7);
    assert.equal(computeHitRatePct(0, 5), 0);
  });

  it('formats byte counts, durations, and timestamps cleanly', () => {
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(2048), '2.0 KB');
    assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
    assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), '2.50 GB');

    assert.equal(formatDurationMs(null), '--');
    assert.equal(formatDurationMs(0.4), '<1 ms');
    assert.equal(formatDurationMs(42.3), '42 ms');
    assert.equal(formatDurationMs(1250), '1.25 s');

    assert.equal(formatTimestamp(0), '--:--:--');
    assert.match(formatTimestamp(1_700_000_000_000), /^\d{2}:\d{2}:\d{2}$/);
  });
});

describe('activityStore lifecycle and polling', () => {
  it('performs zero polling or timer scheduling while closed', () => {
    let fetchCalls = 0;
    let intervalSets = 0;

    const store = createActivityStore({
      apiBase: 'http://127.0.0.1:8787',
      fetchImpl: async () => {
        fetchCalls += 1;
        return mockJsonResponse({});
      },
      setIntervalImpl: () => {
        intervalSets += 1;
        return 1 as unknown as ReturnType<typeof setInterval>;
      },
      clearIntervalImpl: () => {},
    });

    assert.equal(store.get().isOpen, false);
    assert.equal(fetchCalls, 0);
    assert.equal(intervalSets, 0);
    store.dispose();
  });

  it('polls telemetry, archive downloads, and AI tasks only while open and stops cleanly on close', async () => {
    const requestedUrls: string[] = [];
    let activeTimers = 0;
    let clearedTimers = 0;
    let timerCallback: (() => void) | null = null;
    let fakeNow = 1_700_000_000_000;

    const store = createActivityStore({
      apiBase: 'http://127.0.0.1:8787',
      pollIntervalMs: 2500,
      nowImpl: () => {
        fakeNow += 12;
        return fakeNow;
      },
      setIntervalImpl: (fn) => {
        activeTimers += 1;
        timerCallback = fn;
        return activeTimers as unknown as ReturnType<typeof setInterval>;
      },
      clearIntervalImpl: () => {
        clearedTimers += 1;
        timerCallback = null;
      },
      fetchImpl: async (input) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.endsWith('/api/telemetry')) {
          return mockJsonResponse({
            engine_mode: 'native-kdtree-rayon',
            uptime_sec: 120,
            cpu_cores: 16,
            rss_mb: 412.5,
            ram_used_mb: 412,
            ram_total_mb: 16384,
            cache_files: 42,
            cache_mb: 128.4,
            last_raycast_ms: 8.4,
            last_voigt_ms: 3.1,
            last_voxelize_ms: 14.2,
            local_viz_hits: 90,
            local_viz_misses: 10,
            local_viz_evictions: 2,
            local_viz_entries: 18,
            local_viz_bytes: 32 * 1024 * 1024,
            object_cache_hits: 40,
            object_cache_misses: 10,
            object_cache_evictions: 1,
            disk_cache_hits: 15,
            disk_cache_misses: 5,
          });
        }
        if (url.endsWith('/api/tng/spectra/archive/status')) {
          return mockJsonResponse({
            active_count: 1,
            total_count: 2,
            jobs: [
              {
                job_id: 'tng-arch-1',
                filename: 'tng50_snap99_salsa.hdf5',
                sim: 'TNG50-1',
                snapshot: 99,
                status: 'downloading',
                bytes_downloaded: 50_000_000,
                total_bytes: 100_000_000,
                cache_hit: false,
                error: null,
                updated_unix_s: 1_700_000_000,
              },
              {
                job_id: 'tng-arch-0',
                filename: 'tng100_snap91_salsa.hdf5',
                sim: 'TNG100-1',
                snapshot: 91,
                status: 'completed',
                bytes_downloaded: 80_000_000,
                total_bytes: 80_000_000,
                cache_hit: true,
                error: null,
                updated_unix_s: 1_699_999_900,
              },
            ],
          });
        }
        if (url.endsWith('/api/ai/tasks')) {
          return mockJsonResponse({
            tasks: [
              {
                id: 'task-1',
                title: 'Batch Voigt fit across 24 sightlines',
                status: 'running',
                progress: 65,
                skill_id: 'voigt-batch',
                automation_id: null,
                summary: 'Fitting O VI doublet',
                updated_at_ms: 1_700_000_000_500,
              },
              {
                id: 'task-0',
                title: 'Archive sync sweep',
                status: 'completed',
                progress: 100,
                skill_id: null,
                automation_id: 'auto-1',
                summary: 'Completed',
                updated_at_ms: 1_699_999_950_000,
              },
            ],
          });
        }
        return mockJsonResponse({}, 404);
      },
    });

    store.open();
    // Wait for immediate initial poll to settle (Response.prototype.json() uses Web Streams in Node 22+)
    await waitForPollIdle(store);

    const snap = store.get();
    assert.equal(snap.isOpen, true);
    assert.equal(snap.online, true);
    assert.equal(activeTimers, 1);
    assert.equal(requestedUrls.length, 3);
    assert.equal(snap.telemetry.cpuCores, 16);
    assert.equal(snap.telemetry.lodHitRatePct, 90);
    assert.equal(snap.telemetry.objectHitRatePct, 80);
    assert.equal(snap.telemetry.diskHitRatePct, 75);
    assert.equal(snap.activeArchiveCount, 1);
    assert.equal(snap.archiveDownloads[0].progressPct, 50);
    assert.equal(snap.activeTaskCount, 1);
    assert.equal(snap.totalActiveCount, 2);
    assert.equal(snap.apiTimings.length, 3);

    // Close must clear interval and prevent further ticks
    store.close();
    assert.equal(store.get().isOpen, false);
    assert.equal(clearedTimers, 1);
    assert.equal(timerCallback, null);

    const callsAfterClose = requestedUrls.length;
    assert.equal(callsAfterClose, 3);
    store.dispose();
  });

  it('caps API timing entries and supports clearApiTimings and offline fallback', async () => {
    const store = createActivityStore({
      maxApiTimings: 4,
      fetchImpl: async () => {
        throw new Error('network down');
      },
    });

    for (let i = 0; i < 6; i += 1) {
      store.recordApiTiming({
        endpoint: `/api/test/${i}`,
        status: 200,
        durationMs: 10 + i,
        ok: true,
        timestampMs: 1_700_000_000_000 + i * 1000,
      });
    }
    assert.equal(store.get().apiTimings.length, 4);
    assert.equal(store.get().apiTimings[0].endpoint, '/api/test/5');

    store.clearApiTimings();
    assert.equal(store.get().apiTimings.length, 0);

    await store.pollNow();
    assert.equal(store.get().online, false);
    assert.equal(store.get().apiTimings.length, 3);
    assert.equal(store.get().apiTimings.every((t) => !t.ok && t.status === null), true);

    store.dispose();
  });

  it('aborts in-flight fetches on close() and prevents stale poll finally from clobbering a reopened poll', async () => {
    interface DeferredFetch {
      url: string;
      signal: AbortSignal | null | undefined;
      resolve: (res: Response) => void;
      reject: (err: unknown) => void;
    }

    const pending: DeferredFetch[] = [];
    let timerCallback: (() => void) | null = null;

    const store = createActivityStore({
      apiBase: 'http://127.0.0.1:8787',
      pollIntervalMs: 2500,
      setIntervalImpl: (fn) => {
        timerCallback = fn;
        return 1 as unknown as ReturnType<typeof setInterval>;
      },
      clearIntervalImpl: () => {
        timerCallback = null;
      },
      fetchImpl: (input, init) =>
        new Promise<Response>((resolve, reject) => {
          pending.push({
            url: String(input),
            signal: init?.signal,
            resolve,
            reject,
          });
        }),
    });

    // Poll #1 starts on open()
    store.open();
    assert.equal(store.get().isPolling, true);
    assert.equal(pending.length, 3);
    const poll1 = pending.slice(0, 3);
    assert.equal(poll1.every((req) => req.signal && !req.signal.aborted), true);

    // Close immediately aborts poll #1's AbortSignal
    store.close();
    assert.equal(store.get().isOpen, false);
    assert.equal(store.get().isPolling, false);
    assert.equal(poll1.every((req) => req.signal?.aborted === true), true);

    // Rapid reopen before poll #1's aborted fetches settle starts poll #2
    store.open();
    assert.equal(store.get().isOpen, true);
    assert.equal(store.get().isPolling, true);
    assert.equal(pending.length, 6);
    const poll2 = pending.slice(3, 6);
    assert.equal(poll2.every((req) => req.signal && !req.signal.aborted), true);

    // Now settle poll #1's aborted fetches; its finally block must NOT clobber poll #2
    for (const req of poll1) {
      req.reject(new DOMException('Aborted', 'AbortError'));
    }
    await flushAsync();

    assert.equal(store.get().isPolling, true);
    assert.equal(store.get().online, false);

    // An interval tick while poll #2 is still in flight must NOT launch overlapping poll #3
    assert.ok(timerCallback, 'expected active polling interval');
    (timerCallback as () => void)();
    assert.equal(pending.length, 6);

    // Now resolve poll #2 cleanly
    for (const req of poll2) {
      if (req.url.endsWith('/api/telemetry')) {
        req.resolve(mockJsonResponse({ engine_mode: 'reopened-ok', cpu_cores: 8 }));
      } else if (req.url.endsWith('/api/tng/spectra/archive/status')) {
        req.resolve(mockJsonResponse({ jobs: [] }));
      } else {
        req.resolve(mockJsonResponse({ tasks: [] }));
      }
    }
    await waitForPollIdle(store);

    assert.equal(store.get().isPolling, false);
    assert.equal(store.get().online, true);
    assert.equal(store.get().telemetry.engineMode, 'reopened-ok');
    assert.equal(store.get().telemetry.cpuCores, 8);

    store.dispose();
  });

  it('preserves snapshot: null and z_tag for non-catalog archive downloads instead of coercing to 0', async () => {
    const store = createActivityStore({
      apiBase: 'http://127.0.0.1:8787',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/api/tng/spectra/archive/status')) {
          return mockJsonResponse({
            jobs: [
              {
                job_id: 'tng-ztag-1',
                filename: 'tng50_z2.0_salsa.hdf5',
                sim: 'TNG50-1',
                snapshot: null,
                z_tag: 'z2.0',
                status: 'downloading',
                bytes_downloaded: 1024,
                total_bytes: 4096,
                cache_hit: false,
                error: null,
                updated_unix_s: 1_700_000_000,
              },
              {
                job_id: 'tng-missing-snap',
                filename: 'tng100_custom.hdf5',
                sim: 'TNG100-1',
                status: 'pending',
                bytes_downloaded: 0,
                total_bytes: null,
                cache_hit: false,
                error: null,
                updated_unix_s: 1_700_000_010,
              },
              {
                job_id: 'tng-snap-zero',
                filename: 'tng50_snap0.hdf5',
                sim: 'TNG50-1',
                snapshot: 0,
                z_tag: 'z20.0',
                status: 'completed',
                bytes_downloaded: 2048,
                total_bytes: 2048,
                cache_hit: true,
                error: null,
                updated_unix_s: 1_700_000_020,
              },
            ],
          });
        }
        return mockJsonResponse({});
      },
    });

    await store.pollNow();
    const jobs = store.get().archiveDownloads;
    assert.equal(jobs.length, 3);

    assert.equal(jobs[0].jobId, 'tng-ztag-1');
    assert.equal(jobs[0].snapshot, null);
    assert.equal(jobs[0].zTag, 'z2.0');

    assert.equal(jobs[1].jobId, 'tng-missing-snap');
    assert.equal(jobs[1].snapshot, null);
    assert.equal(jobs[1].zTag, null);

    assert.equal(jobs[2].jobId, 'tng-snap-zero');
    assert.equal(jobs[2].snapshot, 0);
    assert.equal(jobs[2].zTag, 'z20.0');

    store.dispose();
  });

  it('prioritizes active jobs and tasks ahead of terminal items and clears stale active counts when offline or endpoint fails', async () => {
    let mode: 'online-mixed' | 'arch-fail' | 'offline' = 'online-mixed';

    const store = createActivityStore({
      apiBase: 'http://127.0.0.1:8787',
      fetchImpl: async (input) => {
        const url = String(input);
        if (mode === 'offline') {
          throw new Error('connection refused');
        }
        if (url.endsWith('/api/telemetry')) {
          return mockJsonResponse({ engine_mode: 'native-kdtree-rayon', cpu_cores: 8 });
        }
        if (url.endsWith('/api/tng/spectra/archive/status')) {
          if (mode === 'arch-fail') {
            return mockJsonResponse({ error: 'unavailable' }, 503);
          }
          const jobs = [
            ...Array.from({ length: 6 }, (_, i) => ({
              job_id: `done-${i}`,
              filename: `done_${i}.hdf5`,
              sim: 'TNG50-1',
              snapshot: 99 - i,
              status: i % 2 === 0 ? 'completed' : 'failed',
              bytes_downloaded: 1024,
              total_bytes: 2048,
              cache_hit: false,
              error: i % 2 === 1 ? 'checksum mismatch' : null,
              updated_unix_s: 1_700_000_500 - i,
            })),
            {
              job_id: 'active-late',
              filename: 'active_late.hdf5',
              sim: 'TNG50-1',
              snapshot: 50,
              status: 'downloading',
              bytes_downloaded: 500,
              total_bytes: 1000,
              cache_hit: false,
              error: null,
              updated_unix_s: 1_700_000_001,
            },
          ];
          return mockJsonResponse({ jobs });
        }
        if (url.endsWith('/api/ai/tasks')) {
          return mockJsonResponse({
            tasks: [
              {
                id: 't-done',
                title: 'Completed sweep',
                status: 'completed',
                progress: 100,
                summary: 'Finished',
                updated_at_ms: 1_700_000_900_000,
              },
              {
                id: 't-run',
                title: 'Active fit',
                status: 'running',
                progress: 40,
                summary: 'Running step 2',
                updated_at_ms: 1_700_000_100_000,
              },
            ],
          });
        }
        return mockJsonResponse({}, 404);
      },
    });

    await store.pollNow();
    let snap = store.get();
    assert.equal(snap.online, true);
    assert.equal(snap.activeArchiveCount, 1);
    assert.equal(snap.activeTaskCount, 1);
    assert.equal(snap.totalActiveCount, 2);
    assert.equal(snap.archiveDownloads[0].jobId, 'active-late');
    assert.equal(snap.archiveDownloads[1].jobId, 'done-0');
    assert.equal(snap.agentTasks[0].id, 't-run');
    assert.equal(snap.agentTasks[1].id, 't-done');

    // Archive endpoint failure clears stale activeArchiveCount and failedArchiveCount even when telemetry succeeds
    mode = 'arch-fail';
    await store.pollNow();
    snap = store.get();
    assert.equal(snap.online, true);
    assert.equal(snap.activeArchiveCount, 0);
    assert.equal(snap.activeTaskCount, 1);
    assert.equal(snap.totalActiveCount, 1);
    assert.equal(snap.failedArchiveCount, 0);
    assert.equal(snap.failedTaskCount, 0);
    assert.equal(snap.totalFailedCount, 0);

    // Full server offline clears all active and failed counts
    mode = 'offline';
    await store.pollNow();
    snap = store.get();
    assert.equal(snap.online, false);
    assert.equal(snap.activeArchiveCount, 0);
    assert.equal(snap.activeTaskCount, 0);
    assert.equal(snap.totalActiveCount, 0);
    assert.equal(snap.failedArchiveCount, 0);
    assert.equal(snap.failedTaskCount, 0);
    assert.equal(snap.totalFailedCount, 0);

    store.dispose();
  });

  it('caps archive download and agent task history while preserving active jobs ahead of terminal history', async () => {
    const store = createActivityStore({
      apiBase: 'http://127.0.0.1:8787',
      maxArchiveDownloads: 4,
      maxAgentTasks: 3,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/api/telemetry')) {
          return mockJsonResponse({ engine_mode: 'native', cpu_cores: 4 });
        }
        if (url.endsWith('/api/tng/spectra/archive/status')) {
          return mockJsonResponse({
            jobs: [
              ...Array.from({ length: 8 }, (_, i) => ({
                job_id: `done-${i}`,
                filename: `done_${i}.hdf5`,
                status: i % 2 === 0 ? 'completed' : 'failed',
                bytes_downloaded: 100,
                total_bytes: 100,
                updated_unix_s: 1_700_000_000 + i,
              })),
              {
                job_id: 'active-1',
                filename: 'active_1.hdf5',
                status: 'downloading',
                bytes_downloaded: 20,
                total_bytes: 100,
                updated_unix_s: 1_700_000_050,
              },
              {
                job_id: 'active-2',
                filename: 'active_2.hdf5',
                status: 'pending',
                bytes_downloaded: 0,
                total_bytes: 100,
                updated_unix_s: 1_700_000_051,
              },
            ],
          });
        }
        if (url.endsWith('/api/ai/tasks')) {
          return mockJsonResponse({
            tasks: [
              ...Array.from({ length: 6 }, (_, i) => ({
                id: `task-done-${i}`,
                title: `Done ${i}`,
                status: 'completed',
                progress: 100,
                updated_at_ms: 1_700_000_000_000 + i * 1000,
              })),
              {
                id: 'task-run',
                title: 'Running',
                status: 'running',
                progress: 50,
                updated_at_ms: 1_700_000_000_100,
              },
            ],
          });
        }
        return mockJsonResponse({}, 404);
      },
    });

    await store.pollNow();
    const snap = store.get();
    assert.equal(snap.archiveDownloads.length, 4);
    assert.deepEqual(
      snap.archiveDownloads.map((j) => j.jobId),
      ['active-1', 'active-2', 'done-7', 'done-6'],
    );
    assert.equal(snap.activeArchiveCount, 2);
    assert.equal(snap.failedArchiveCount, 1);

    assert.equal(snap.agentTasks.length, 3);
    assert.deepEqual(
      snap.agentTasks.map((t) => t.id),
      ['task-run', 'task-done-5', 'task-done-4'],
    );
    assert.equal(snap.activeTaskCount, 1);
    store.dispose();
  });

  it('preserves all active tasks and archive downloads past maxEntries caps and keeps active counts accurate', async () => {
    const store = createActivityStore({
      apiBase: 'http://127.0.0.1:8787',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/api/telemetry')) {
          return mockJsonResponse({ engine_mode: 'native', cpu_cores: 8 });
        }
        if (url.endsWith('/api/tng/spectra/archive/status')) {
          return mockJsonResponse({
            jobs: [
              ...Array.from({ length: 10 }, (_, i) => ({
                job_id: `arch-term-${i}`,
                filename: `arch_term_${i}.hdf5`,
                status: 'completed',
                bytes_downloaded: 100,
                total_bytes: 100,
                updated_unix_s: 1_700_000_000 + i,
              })),
              ...Array.from({ length: 105 }, (_, i) => ({
                job_id: `arch-active-${i}`,
                filename: `arch_active_${i}.hdf5`,
                status: i % 2 === 0 ? 'downloading' : 'pending',
                bytes_downloaded: 25,
                total_bytes: 100,
                updated_unix_s: 1_700_001_000 + i,
              })),
            ],
          });
        }
        if (url.endsWith('/api/ai/tasks')) {
          return mockJsonResponse({
            tasks: [
              ...Array.from({ length: 10 }, (_, i) => ({
                id: `task-term-${i}`,
                title: `Terminal ${i}`,
                status: i % 2 === 0 ? 'completed' : 'failed',
                progress: 100,
                updated_at_ms: 1_700_000_000_000 + i,
              })),
              ...Array.from({ length: 105 }, (_, i) => ({
                id: `task-active-${i}`,
                title: `Active ${i}`,
                status: i % 3 === 0 ? 'queued' : i % 3 === 1 ? 'pending' : 'running',
                progress: 10,
                updated_at_ms: 1_700_001_000_000 + i,
              })),
            ],
          });
        }
        return mockJsonResponse({}, 404);
      },
    });

    await store.pollNow();
    const snap = store.get();
    assert.equal(snap.archiveDownloads.length, 105);
    assert.equal(snap.activeArchiveCount, 105);
    assert.equal(snap.agentTasks.length, 105);
    assert.equal(snap.activeTaskCount, 105);
    assert.equal(snap.totalActiveCount, 210);
    assert.equal(
      snap.agentTasks.every((t) => t.id.startsWith('task-active-')),
      true,
    );
    store.dispose();

    const smallCapStore = createActivityStore({
      apiBase: 'http://127.0.0.1:8787',
      maxArchiveDownloads: 2,
      maxAgentTasks: 2,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/api/tng/spectra/archive/status')) {
          return mockJsonResponse({
            jobs: [
              { job_id: 'a1', filename: 'a1.hdf5', status: 'downloading', updated_unix_s: 10 },
              { job_id: 'a2', filename: 'a2.hdf5', status: 'pending', updated_unix_s: 11 },
              { job_id: 'a3', filename: 'a3.hdf5', status: 'downloading', updated_unix_s: 12 },
              { job_id: 't1', filename: 't1.hdf5', status: 'completed', updated_unix_s: 20 },
            ],
          });
        }
        if (url.endsWith('/api/ai/tasks')) {
          return mockJsonResponse({
            tasks: [
              { id: 'r1', title: 'R1', status: 'running', updated_at_ms: 10 },
              { id: 'r2', title: 'R2', status: 'queued', updated_at_ms: 11 },
              { id: 'r3', title: 'R3', status: 'pending', updated_at_ms: 12 },
              { id: 'r4', title: 'R4', status: 'running', updated_at_ms: 13 },
              { id: 'd1', title: 'D1', status: 'completed', updated_at_ms: 20 },
            ],
          });
        }
        return mockJsonResponse({});
      },
    });

    await smallCapStore.pollNow();
    const smallSnap = smallCapStore.get();
    assert.equal(smallSnap.archiveDownloads.length, 3);
    assert.equal(smallSnap.activeArchiveCount, 3);
    assert.equal(smallSnap.agentTasks.length, 4);
    assert.equal(smallSnap.activeTaskCount, 4);
    assert.equal(smallSnap.totalActiveCount, 7);
    smallCapStore.dispose();
  });

  it('deduplicates duplicate job/task IDs, keeps newer status over stale updates, drops blank IDs, handles unknown cancels, and rejects non-object telemetry arrays', async () => {
    const store = createActivityStore({
      apiBase: 'http://127.0.0.1:8787',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/api/telemetry')) {
          return mockJsonResponse([{ unexpected: true }]);
        }
        if (url.endsWith('/api/tng/spectra/archive/status')) {
          return mockJsonResponse({
            jobs: [
              { job_id: '   ', filename: 'blank.hdf5', status: 'downloading' },
              {
                job_id: ' dup-1 ',
                filename: 'dup.hdf5',
                status: 'cancelled',
                bytes_downloaded: 40,
                total_bytes: 100,
                updated_unix_s: 200,
              },
              // Stale older duplicate must NOT revert cancelled job back to downloading
              {
                job_id: 'dup-1',
                filename: 'dup.hdf5',
                status: 'downloading',
                bytes_downloaded: 10,
                total_bytes: 100,
                updated_unix_s: 150,
              },
              // Equal-timestamp later update/cancel wins
              {
                job_id: 'dup-eq',
                filename: 'eq.hdf5',
                status: 'downloading',
                bytes_downloaded: 10,
                total_bytes: 100,
                updated_unix_s: 300,
              },
              {
                job_id: 'dup-eq',
                filename: '',
                sim: '   ',
                status: 'canceled',
                bytes_downloaded: 20,
                total_bytes: 100,
                updated_unix_s: 300,
              },
              // Equal-timestamp stale active update arriving AFTER terminal cancel must NOT revert it
              {
                job_id: 'dup-eq-term-first',
                filename: 'eq-term.hdf5',
                status: 'cancelled',
                bytes_downloaded: 50,
                total_bytes: 100,
                updated_unix_s: 350,
              },
              {
                job_id: 'dup-eq-term-first',
                filename: 'eq-term.hdf5',
                status: 'downloading',
                bytes_downloaded: 10,
                total_bytes: 100,
                updated_unix_s: 350,
              },
              // Cancel arriving for previously unseen job ID
              {
                job_id: 'unknown-cancel',
                filename: 'ghost.hdf5',
                status: 'cancelled',
                bytes_downloaded: 0,
                total_bytes: null,
                updated_unix_s: 400,
              },
            ],
          });
        }
        if (url.endsWith('/api/ai/tasks')) {
          return mockJsonResponse({
            tasks: [
              { id: '  ', title: 'Blank', status: 'running' },
              { id: 't1', title: 'Old run', status: 'running', progress: 20, updated_at_ms: 100 },
              { id: ' t1 ', title: 'New cancel', status: 'cancelled', progress: 20, updated_at_ms: 200 },
              { id: 't1', title: 'Stale retry', status: 'running', progress: 50, updated_at_ms: 150 },
              { id: 't2', title: 'Negative ts', status: 'completed', progress: 100, updated_at_ms: -50 },
              { id: 't-ghost', title: 'Ghost cancel', status: 'canceled', progress: 0, updated_at_ms: 300 },
              { id: 't-eq-term', title: 'Done first', status: 'completed', progress: 100, updated_at_ms: 400 },
              { id: 't-eq-term', title: 'Stale same-ts run', status: 'running', progress: 40, updated_at_ms: 400 },
            ],
          });
        }
        return mockJsonResponse({}, 404);
      },
    });

    await store.pollNow();
    const snap = store.get();
    assert.equal(snap.telemetry.connected, false);
    assert.equal(snap.online, true);
    assert.equal(snap.activeArchiveCount, 0);
    assert.equal(snap.activeTaskCount, 0);
    assert.equal(snap.totalActiveCount, 0);

    assert.equal(snap.archiveDownloads.length, 4);
    const dup1 = snap.archiveDownloads.find((j) => j.jobId === 'dup-1')!;
    assert.equal(dup1.status, 'cancelled');
    assert.equal(dup1.bytesDownloaded, 40);
    const dupEq = snap.archiveDownloads.find((j) => j.jobId === 'dup-eq')!;
    assert.equal(dupEq.status, 'cancelled');
    assert.equal(dupEq.filename, 'dup-eq');
    assert.equal(dupEq.sim, 'TNG');
    assert.equal(
      snap.archiveDownloads.find((j) => j.jobId === 'dup-eq-term-first')?.status,
      'cancelled',
    );
    assert.equal(
      snap.archiveDownloads.find((j) => j.jobId === 'unknown-cancel')?.status,
      'cancelled',
    );

    assert.equal(snap.agentTasks.length, 4);
    const t1 = snap.agentTasks.find((t) => t.id === 't1')!;
    assert.equal(t1.status, 'cancelled');
    assert.equal(t1.title, 'New cancel');
    assert.equal(snap.agentTasks.find((t) => t.id === 't2')?.updatedAtMs, 0);
    assert.equal(snap.agentTasks.find((t) => t.id === 't-ghost')?.status, 'cancelled');
    assert.equal(snap.agentTasks.find((t) => t.id === 't-eq-term')?.status, 'completed');
    store.dispose();
  });

  it('sanitizes invalid option limits and recordApiTiming fields safely', async () => {
    const store = createActivityStore({
      maxApiTimings: Number.NaN,
      maxArchiveDownloads: Number.POSITIVE_INFINITY,
      maxAgentTasks: -5,
      pollIntervalMs: Number.NaN,
      nowImpl: () => 1_700_000_123_000,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/api/tng/spectra/archive/status')) {
          return mockJsonResponse({
            jobs: Array.from({ length: 105 }, (_, i) => ({
              job_id: `inf-arch-${i}`,
              filename: `inf_${i}.hdf5`,
              status: 'completed',
              updated_unix_s: 1_700_000_000 + i,
            })),
          });
        }
        if (url.endsWith('/api/ai/tasks')) {
          return mockJsonResponse({
            tasks: Array.from({ length: 5 }, (_, i) => ({
              id: `neg-task-${i}`,
              title: `Neg ${i}`,
              status: 'completed',
              updated_at_ms: 1_700_000_000_000 + i,
            })),
          });
        }
        return mockJsonResponse({});
      },
    });

    for (let i = 0; i < 30; i += 1) {
      store.recordApiTiming({
        endpoint: i === 29 ? (null as unknown as string) : `/api/x/${i}`,
        status: i === 29 ? Number.NaN : 200,
        durationMs: i === 29 ? Number.NaN : i,
        ok: i === 29 ? (1 as unknown as boolean) : true,
        timestampMs: i === 29 ? Number.NaN : 1_700_000_000_000 + i,
      });
    }
    const timings = store.get().apiTimings;
    assert.equal(timings.length, 24, 'NaN maxApiTimings must fall back to default 24');
    assert.equal(timings[0].endpoint, '');
    assert.equal(timings[0].status, null);
    assert.equal(timings[0].durationMs, 0);
    assert.equal(timings[0].ok, true);
    assert.equal(timings[0].timestampMs, 1_700_000_123_000);

    await store.pollNow();
    assert.equal(
      store.get().archiveDownloads.length,
      100,
      'Infinity maxArchiveDownloads must fall back to default 100',
    );
    assert.equal(
      store.get().agentTasks.length,
      1,
      'negative maxAgentTasks must clamp to minimum 1',
    );
    store.dispose();
  });

  it('isolates throwing listeners (Error and non-Error), cleans up subscribers cleanly during emit, and prevents leaks when closed/disposed synchronously inside a listener', async () => {
    let fetchCalls = 0;
    let intervalSets = 0;
    const store = createActivityStore({
      apiBase: 'http://127.0.0.1:8787',
      setIntervalImpl: () => {
        intervalSets += 1;
        return intervalSets as unknown as ReturnType<typeof setInterval>;
      },
      clearIntervalImpl: () => {},
      fetchImpl: async () => {
        fetchCalls += 1;
        return mockJsonResponse({});
      },
    });

    const events: string[] = [];
    const unsubThrowErr = store.subscribe(() => {
      throw new Error('boom');
    });
    const unsubThrowStr = store.subscribe(() => {
      throw 'non-error throw';
    });
    let lateCalls = 0;
    const unsubLate = store.subscribe(() => {
      lateCalls += 1;
    });
    let removedMidEmitCalls = 0;
    let unsubRemovedMidEmit = () => {};
    let addedMidEmitCalls = 0;
    const unsubMutator = store.subscribe((snap) => {
      events.push(`mut:${snap.apiTimings.length}`);
      unsubRemovedMidEmit();
      store.subscribe(() => {
        addedMidEmitCalls += 1;
      });
    });
    unsubRemovedMidEmit = store.subscribe(() => {
      removedMidEmitCalls += 1;
    });

    store.recordApiTiming({
      endpoint: '/api/check',
      status: 200,
      durationMs: 5,
      ok: true,
      timestampMs: 1_700_000_000_000,
    });

    assert.equal(lateCalls, 1);
    assert.deepEqual(events, ['mut:1']);
    assert.equal(removedMidEmitCalls, 0, 'listener unsubscribed earlier in emit must not run');
    assert.equal(addedMidEmitCalls, 0, 'listener subscribed during emit must not run until next emit');

    // Double unsubscribe is idempotent
    unsubLate();
    unsubLate();
    unsubThrowErr();
    unsubThrowStr();
    unsubMutator();

    // Synchronous close() inside open() listener must abort polling loop & timer scheduling
    const unsubCloseOnOpen = store.subscribe((snap) => {
      if (snap.isOpen) {
        store.close();
      }
    });
    store.open();
    assert.equal(store.get().isOpen, false);
    assert.equal(fetchCalls, 0);
    assert.equal(intervalSets, 0);
    unsubCloseOnOpen();

    // Synchronous dispose() inside isPolling:true listener must prevent fetches and interval scheduling
    store.subscribe((snap) => {
      if (snap.isPolling) {
        store.dispose();
      }
    });
    store.open();
    await flushAsync();
    assert.equal(store.get().isOpen, false);
    assert.equal(store.get().isPolling, false);
    assert.equal(fetchCalls, 0);
    assert.equal(intervalSets, 0);

    // Calling dispose() twice is a safe no-op
    store.dispose();
  });

  it('does not leak an interval when a subscriber calls close() then open() synchronously during isPolling:true', async () => {
    const activeHandles = new Set<number>();
    let nextHandle = 1;
    const store = createActivityStore({
      apiBase: 'http://127.0.0.1:8787',
      setIntervalImpl: () => {
        const id = nextHandle++;
        activeHandles.add(id);
        return id as unknown as ReturnType<typeof setInterval>;
      },
      clearIntervalImpl: (handle) => {
        activeHandles.delete(handle as unknown as number);
      },
      fetchImpl: async () => mockJsonResponse({}),
    });

    let triggered = false;
    const unsub = store.subscribe((snap) => {
      if (snap.isPolling && !triggered) {
        triggered = true;
        store.close();
        store.open();
      }
    });

    store.open();
    await waitForPollIdle(store);
    unsub();

    assert.equal(activeHandles.size, 1, 'exactly one polling interval must remain active');
    store.close();
    assert.equal(activeHandles.size, 0, 'close() must clear the single active interval without leaking');
    store.dispose();
  });
});
