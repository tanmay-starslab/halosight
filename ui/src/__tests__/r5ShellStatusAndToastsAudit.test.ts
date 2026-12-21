import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { BackgroundActivityDrawer } from '../components/BackgroundActivityDrawer';
import { PerfHud } from '../components/PerfHud';
import { StatusBar } from '../components/StatusBar';
import { createToastController } from '../lib/toastController';
import { activityStore, createActivityStore } from '../state/activityStore';
import { withDom } from '../test/domHarness';

function mockJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function flush(ms = 10): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
  await Promise.resolve();
}

describe('R5 Track 3 Wave 4 PR B — ui.shell.status & toasts audit (happy-dom)', () => {
  it('activityStore normalizes cancelled/canceled archive & task states, clamps bad byte/duration metrics, keeps active jobs first with stable terminal order, isolates throwing listeners, and ignores post-dispose calls', async () => {
    let fetchCalls = 0;
    const localStore = createActivityStore({
      pollIntervalMs: 60_000,
      fetchImpl: async (input) => {
        fetchCalls += 1;
        const url = String(input);
        if (url.endsWith('/api/telemetry')) {
          return mockJson({ engine_mode: 'native', cpu_cores: 8 });
        }
        if (url.endsWith('/api/tng/spectra/archive/status')) {
          return mockJson({
            jobs: [
              {
                job_id: 'arch-old-done',
                filename: 'old.hdf5',
                sim: 'TNG50-1',
                snapshot: 80,
                status: 'completed',
                bytes_downloaded: -50,
                total_bytes: -100,
                updated_unix_s: 1_700_000_100,
              },
              {
                job_id: 'arch-canceled-us',
                filename: 'canceled_us.hdf5',
                sim: 'TNG50-1',
                snapshot: 91,
                status: 'canceled',
                bytes_downloaded: 250,
                total_bytes: 1000,
                error: 'User stopped download',
                updated_unix_s: 1_700_000_300,
              },
              {
                job_id: 'arch-cancelled-uk',
                filename: 'cancelled_uk.hdf5',
                sim: 'TNG50-1',
                snapshot: 92,
                status: 'CANCELLED',
                bytes_downloaded: 0,
                total_bytes: 1000,
                updated_unix_s: 1_700_000_400,
              },
              {
                job_id: 'arch-active',
                filename: 'active.hdf5',
                sim: 'TNG100-1',
                snapshot: 99,
                status: 'downloading',
                bytes_downloaded: 100,
                total_bytes: null,
                updated_unix_s: 1_700_000_001,
              },
            ],
          });
        }
        if (url.endsWith('/api/ai/tasks')) {
          return mockJson({
            tasks: [
              {
                id: 'task-canceled-us',
                title: 'Canceled fit',
                status: 'Canceled',
                progress: 33,
                summary: 'Aborted by caller',
                updated_at_ms: 1_700_000_500_000,
              },
            ],
          });
        }
        return mockJson({}, 404);
      },
    });

    const seen: boolean[] = [];
    localStore.subscribe(() => {
      throw new Error('broken subscriber');
    });
    localStore.subscribe((snap) => {
      seen.push(snap.online);
    });

    await localStore.pollNow();
    const snap = localStore.get();
    assert.ok(seen.includes(true), 'Healthy subscriber must still run when an earlier subscriber throws');
    assert.equal(snap.activeArchiveCount, 1, 'Cancelled archives must not count as active');
    assert.equal(snap.activeTaskCount, 0, 'Canceled task must not count as active');
    assert.equal(snap.totalActiveCount, 1);

    assert.deepEqual(
      snap.archiveDownloads.map((j) => [j.jobId, j.status]),
      [
        ['arch-active', 'downloading'],
        ['arch-old-done', 'completed'],
        ['arch-canceled-us', 'cancelled'],
        ['arch-cancelled-uk', 'cancelled'],
      ],
      'Active archive stays first, terminal archives preserve server order, and canceled normalizes to cancelled',
    );
    const oldDone = snap.archiveDownloads.find((j) => j.jobId === 'arch-old-done')!;
    assert.equal(oldDone.bytesDownloaded, 0);
    assert.equal(oldDone.totalBytes, null);
    assert.equal(snap.agentTasks[0].status, 'cancelled');

    localStore.recordApiTiming({
      endpoint: '/api/bad-duration',
      status: 200,
      durationMs: -42,
      ok: true,
      timestampMs: 1_700_000_600_000,
    });
    assert.equal(localStore.get().apiTimings[0].durationMs, 0);

    // Dispose stops future opens, polls, and subscriptions cleanly
    const callsBeforeDispose = fetchCalls;
    let postDisposeNotified = false;
    localStore.dispose();
    assert.equal(localStore.get().isOpen, false);
    assert.equal(localStore.get().isPolling, false);
    localStore.subscribe(() => {
      postDisposeNotified = true;
    });
    localStore.open();
    await localStore.pollNow();
    localStore.recordApiTiming({
      endpoint: '/api/after-dispose',
      status: 200,
      durationMs: 5,
      ok: true,
      timestampMs: 1_700_000_700_000,
    });
    assert.equal(fetchCalls, callsBeforeDispose);
    assert.equal(postDisposeNotified, false);
    assert.equal(localStore.get().isOpen, false);
    assert.equal(localStore.get().apiTimings.some((t) => t.endpoint === '/api/after-dispose'), false);
  });

  it('BackgroundActivityDrawer handles long job lists with expand/collapse, hidden failed/cancelled summary, indeterminate ARIA, transition-only polite aria-live, and clean dispose', async () => {
    await withDom(async ({ document }) => {
      let phase: 'initial' | 'progress' | 'failure' | 'offline' = 'initial';
      const localStore = createActivityStore({
        pollIntervalMs: 60_000,
        fetchImpl: async (input) => {
          const url = String(input);
          if (phase === 'offline') {
            throw new Error('server down');
          }
          if (url.endsWith('/api/telemetry')) {
            return mockJson({ engine_mode: 'native', cpu_cores: 12, ram_used_mb: 128, ram_total_mb: 1024 });
          }
          if (url.endsWith('/api/tng/spectra/archive/status')) {
            const jobs = [
              {
                job_id: 'arch-indeterminate',
                filename: 'streaming_unknown_size.hdf5',
                sim: 'TNG50-1',
                snapshot: 99,
                status:
                  phase === 'failure' ? 'failed' : 'downloading',
                bytes_downloaded: phase === 'progress' ? 2048 : 1024,
                total_bytes: null,
                error: phase === 'failure' ? 'HTTP 502 from archive' : null,
                updated_unix_s: 1_700_000_900,
              },
              {
                job_id: 'arch-cancelled-top',
                filename: 'stopped_early.hdf5',
                sim: 'TNG50-1',
                snapshot: 98,
                status: 'canceled',
                bytes_downloaded: 100,
                total_bytes: 1000,
                error: 'Cancelled by user',
                updated_unix_s: 1_700_000_890,
              },
              // 6 older terminal jobs push failed/cancelled items below the default 5-row cap
              ...Array.from({ length: 4 }, (_, i) => ({
                job_id: `arch-ok-${i}`,
                filename: `ok_${i}.hdf5`,
                sim: 'TNG50-1',
                snapshot: 97 - i,
                status: 'completed',
                bytes_downloaded: 1000,
                total_bytes: 1000,
                updated_unix_s: 1_700_000_850 - i,
              })),
              {
                job_id: 'arch-hidden-fail',
                filename: 'hidden_fail.hdf5',
                sim: 'TNG50-1',
                snapshot: 70,
                status: 'failed',
                bytes_downloaded: 200,
                total_bytes: 1000,
                error: 'SHA mismatch',
                updated_unix_s: 1_700_000_700,
              },
              {
                job_id: 'arch-hidden-cancel',
                filename: 'hidden_cancel.hdf5',
                sim: 'TNG50-1',
                snapshot: 69,
                status: 'cancelled',
                bytes_downloaded: 0,
                total_bytes: 1000,
                updated_unix_s: 1_700_000_690,
              },
            ];
            return mockJson({ jobs });
          }
          if (url.endsWith('/api/ai/tasks')) {
            const tasks = Array.from({ length: 7 }, (_, i) => ({
              id: `task-${i}`,
              title: `Batch task ${i}`,
              status:
                i === 0 && phase === 'failure'
                  ? 'cancelled'
                  : i === 6
                    ? 'failed'
                    : i === 0
                      ? 'running'
                      : 'completed',
              progress: i === 0 ? (phase === 'progress' ? 65 : 30) : i === 6 ? 120 : 100,
              summary: i === 6 ? 'Out of memory' : '',
              updated_at_ms: 1_700_000_900_000 - i * 1000,
            }));
            return mockJson({ tasks });
          }
          return mockJson({}, 404);
        },
      });

      const drawer = new BackgroundActivityDrawer(localStore);
      document.body.appendChild(drawer.el);

      try {
        // Drawer <section> itself must never declare aria-live
        assert.equal(drawer.el.hasAttribute('aria-live'), false);
        assert.equal(drawer.el.querySelector('[aria-live="assertive"]'), null);
        const liveEl = drawer.el.querySelector<HTMLElement>('[data-slot="live-announce"]')!;
        assert.equal(liveEl.getAttribute('role'), 'status');
        assert.equal(liveEl.getAttribute('aria-live'), 'polite');
        assert.equal(liveEl.getAttribute('aria-atomic'), 'true');

        localStore.open();
        await flush(30);

        // Initial open records baseline without spamming pre-existing failed/cancelled jobs
        assert.equal(liveEl.textContent, '');

        // Indeterminate download progressbar omits aria-valuenow and uses aria-valuetext
        const indetBar = drawer.el.querySelector<HTMLElement>(
          '[role="progressbar"][aria-label="Download progress for streaming_unknown_size.hdf5"]',
        )!;
        assert.equal(indetBar.hasAttribute('aria-valuenow'), false);
        assert.equal(indetBar.getAttribute('aria-valuetext'), 'In progress');

        // Cancelled archive download uses cancelled status & bar class and non-error diagnostic styling
        const cancelledRow = Array.from(drawer.el.querySelectorAll('.bg-act-row')).find((r) =>
          (r.textContent ?? '').includes('stopped_early.hdf5'),
        )!;
        assert.ok(cancelledRow.querySelector('.bg-act-status.cancelled'));
        assert.ok(cancelledRow.querySelector('.bg-act-bar-fill.cancelled'));
        const cancelledDiag = cancelledRow.querySelector('.bg-act-row-diag')!;
        assert.equal(cancelledDiag.classList.contains('err'), false);

        // Collapsed archive overflow note reports hidden failed & cancelled counts with Show all toggle
        const archiveOverflow = drawer.el.querySelector('.bg-act-section:nth-of-type(3) .bg-act-overflow-note')!;
        assert.match(archiveOverflow.textContent ?? '', /Showing 5 of 8/);
        assert.match(archiveOverflow.textContent ?? '', /1 failed/);
        assert.match(archiveOverflow.textContent ?? '', /1 cancelled/);
        assert.doesNotMatch(archiveOverflow.textContent ?? '', /[\u00b7\u2022|]/);

        const expandBtn = drawer.el.querySelector<HTMLButtonElement>(
          '[data-action="toggle-archives-expanded"]',
        )!;
        assert.equal(expandBtn.getAttribute('aria-expanded'), 'false');
        assert.equal(expandBtn.textContent?.trim(), 'Show all');
        assert.equal(expandBtn.getAttribute('aria-label'), 'Show all 8 archive downloads');
        expandBtn.focus();
        expandBtn.click();
        assert.match(drawer.el.textContent ?? '', /hidden_fail\.hdf5/);
        assert.match(drawer.el.textContent ?? '', /hidden_cancel\.hdf5/);
        const collapseBtn = drawer.el.querySelector<HTMLButtonElement>(
          '[data-action="toggle-archives-expanded"]',
        )!;
        assert.equal(collapseBtn.getAttribute('aria-expanded'), 'true');
        assert.equal(collapseBtn.textContent?.trim(), 'Show fewer');
        assert.equal(document.activeElement, collapseBtn);

        // Routine progress poll stays silent in polite live region and preserves focus
        phase = 'progress';
        await localStore.pollNow();
        assert.equal(liveEl.textContent, '', 'Routine progress updates must not announce');
        assert.equal(
          document.activeElement,
          drawer.el.querySelector('[data-action="toggle-archives-expanded"]'),
        );

        // Tasks expand clamps progress >100 to 100
        drawer.el.querySelector<HTMLButtonElement>('[data-action="toggle-tasks-expanded"]')!.click();
        const clampedTaskBar = drawer.el.querySelector<HTMLElement>(
          '[role="progressbar"][aria-label="Task progress for Batch task 6"]',
        )!;
        assert.equal(clampedTaskBar.getAttribute('aria-valuenow'), '100');

        // API timings overflow note when > 8 entries
        for (let i = 0; i < 10; i += 1) {
          localStore.recordApiTiming({
            endpoint: `/api/extra/${i}`,
            status: 200,
            durationMs: 12,
            ok: true,
            timestampMs: 1_700_000_900_000 + i,
          });
        }
        assert.match(drawer.el.textContent ?? '', /Showing 8 of/);

        // Transition to failed / cancelled announces politely once
        phase = 'failure';
        await localStore.pollNow();
        assert.match(liveEl.textContent ?? '', /Download failed: streaming_unknown_size\.hdf5/);
        assert.match(liveEl.textContent ?? '', /Task cancelled: Batch task 0/);

        // Transition to offline announces politely
        phase = 'offline';
        await localStore.pollNow();
        assert.match(liveEl.textContent ?? '', /Background activity offline/);

        // Clearing timings disables Clear button
        const clearBtn = drawer.el.querySelector<HTMLButtonElement>('[data-action="clear-timings"]')!;
        assert.equal(clearBtn.disabled, false);
        clearBtn.click();
        assert.equal(
          drawer.el.querySelector<HTMLButtonElement>('[data-action="clear-timings"]')!.disabled,
          true,
        );

        // Closing resets live baseline; disposing cleans up DOM & listeners
        localStore.close();
        assert.equal(liveEl.textContent, '');
      } finally {
        drawer.dispose();
        localStore.dispose();
        assert.equal(drawer.el.isConnected, false);
      }
    });
  });

  it('StatusBar surfaces failed state on Activity LED and aria-label without assertive spam and stops syncing after destroy()', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      let mode: 'failed' | 'partial-503' | 'offline' = 'failed';
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (mode === 'offline') throw new Error('offline');
        if (url.endsWith('/api/telemetry')) return mockJson({ engine_mode: 'native' });
        if (url.endsWith('/api/tng/spectra/archive/status')) {
          if (mode === 'partial-503') {
            return mockJson({ error: 'archive unavailable' }, 503);
          }
          return mockJson({
            jobs: [
              {
                job_id: 'f1',
                filename: 'broken.hdf5',
                sim: 'TNG50-1',
                snapshot: 90,
                status: 'failed',
                bytes_downloaded: 100,
                total_bytes: 500,
                error: 'boom',
                updated_unix_s: 1_700_000_000,
              },
            ],
          });
        }
        if (url.endsWith('/api/ai/tasks') && mode === 'partial-503') {
          return mockJson({ error: 'tasks unavailable' }, 503);
        }
        return mockJson({ tasks: [] });
      }) as typeof fetch;

      const statusBar = new StatusBar({});
      document.body.appendChild(statusBar.el);

      try {
        await activityStore.pollNow();
        const trigger = statusBar.getActivityTriggerEl();
        const led = statusBar.el.querySelector('[data-slot="activity-led"]')!;
        assert.equal(led.classList.contains('err'), true);
        assert.equal(led.classList.contains('busy'), false);
        assert.equal(led.classList.contains('live'), false);
        assert.equal(trigger.getAttribute('aria-label'), 'Background Activity, 1 failed');
        assert.equal(trigger.hasAttribute('aria-live'), false);

        // Partial outage (telemetry 200, archive/tasks 503) must clear stale failedCount
        mode = 'partial-503';
        await activityStore.pollNow();
        assert.equal(activityStore.get().online, true);
        assert.equal(activityStore.get().totalFailedCount, 0);
        assert.equal(led.classList.contains('err'), false);
        assert.equal(trigger.getAttribute('aria-label'), 'Background Activity');

        mode = 'failed';
        await activityStore.pollNow();
        assert.equal(led.classList.contains('err'), true);

        mode = 'offline';
        await activityStore.pollNow();
        assert.equal(led.classList.contains('err'), false);
        assert.equal(trigger.getAttribute('aria-label'), 'Background Activity');

        // After destroy(), subsequent store/activity updates do not mutate DOM
        statusBar.destroy();
        assert.equal(statusBar.el.isConnected, false);
        mode = 'failed';
        await activityStore.pollNow();
        assert.equal(trigger.getAttribute('aria-label'), 'Background Activity');
      } finally {
        mode = 'offline';
        await activityStore.pollNow();
        activityStore.close();
        statusBar.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('createToastController enforces safe config bounds, caps pending CSS queue, isolates error alert tone, and cleans up on dismissAll/dispose/AbortSignal', async () => {
    await withDom(async ({ document }) => {
      // 1. NaN durationMs/maxVisible fall back safely, blank messages are ignored, pre-CSS burst is capped
      let resolveCss!: () => void;
      const pendingCss = createToastController(document.body, {
        durationMs: Number.NaN,
        maxVisible: Number.POSITIVE_INFINITY,
        loadCss: () =>
          new Promise<void>((resolve) => {
            resolveCss = resolve;
          }),
      });

      pendingCss('   ');
      pendingCss('One');
      pendingCss('Two');
      pendingCss('Three');
      pendingCss('Four');
      assert.equal(document.querySelectorAll('.cgs-toast').length, 0);

      resolveCss();
      await flush(15);
      const afterLoad = Array.from(document.querySelectorAll<HTMLElement>('.cgs-toast.visible'));
      assert.equal(afterLoad.length, 3, 'Default maxVisible cap of 3 must hold even with Infinity');
      assert.deepEqual(
        afterLoad.map((el) => el.querySelector('.cgs-toast-text')?.textContent),
        ['Two', 'Three', 'Four'],
      );
      assert.equal(pendingCss.getActiveCount(), 3);
      pendingCss.dismissAll();
      assert.equal(pendingCss.getActiveCount(), 0);
      assert.equal(document.querySelectorAll('.cgs-toast').length, 0);
      pendingCss.dispose();

      // 2. CSS failure discards queued toasts cleanly
      let rejectCss!: (err: Error) => void;
      const failingCss = createToastController(document.body, {
        durationMs: 120,
        loadCss: () =>
          new Promise<void>((_resolve, reject) => {
            rejectCss = reject;
          }),
      });
      failingCss('Should vanish');
      rejectCss(new Error('offline css'));
      await flush(15);
      assert.equal(document.querySelectorAll('.cgs-toast').length, 0);
      failingCss.dispose();

      // 3. Default toasts are polite status; explicit tone:'error' uses alert/assertive + .is-error
      const typed = createToastController(document.body, { durationMs: 200, maxVisible: 2 });
      typed('Routine update', 'done');
      typed('Drawer load failed', 'chunk missing', { tone: 'error' });
      await flush(15);
      const toasts = Array.from(document.querySelectorAll<HTMLElement>('.cgs-toast.visible'));
      assert.equal(toasts.length, 2);
      assert.equal(toasts[0].getAttribute('role'), 'status');
      assert.equal(toasts[0].getAttribute('aria-live'), 'polite');
      assert.equal(toasts[0].classList.contains('is-error'), false);
      assert.equal(toasts[1].getAttribute('role'), 'alert');
      assert.equal(toasts[1].getAttribute('aria-live'), 'assertive');
      assert.equal(toasts[1].classList.contains('is-error'), true);
      typed.dispose();

      // 4. AbortSignal cancels active toasts and blocks subsequent spawns (including pending loadCss)
      const ac = new AbortController();
      let resolveLateCss!: () => void;
      const abortable = createToastController(document.body, {
        durationMs: 500,
        signal: ac.signal,
        loadCss: () =>
          new Promise<void>((resolve) => {
            resolveLateCss = resolve;
          }),
      });
      abortable('Pending before abort');
      ac.abort();
      resolveLateCss();
      await flush(15);
      abortable('After abort');
      await flush(15);
      assert.equal(abortable.getActiveCount(), 0);
      assert.equal(document.querySelectorAll('.cgs-toast').length, 0);
    });
  });

  it('PerfHud stops scheduling timers or RAF after destroy() and guards negative clock skew', async () => {
    await withDom(async ({ window, document }) => {
      let rafCalls = 0;
      const origSetTimeout = globalThis.setTimeout;
      const origPerfDescriptor = Object.getOwnPropertyDescriptor(performance, 'now');
      const origPerfNow = performance.now.bind(performance);
      let nowMs = 5000;
      let timerCallsAfterDestroy = 0;
      let countingTimers = false;
      const scheduledExpiryDelays: number[] = [];
      let lastExpiryCallback: (() => void) | null = null;

      Object.defineProperty(performance, 'now', {
        configurable: true,
        writable: true,
        value: () => nowMs,
      });

      window.requestAnimationFrame = (() => {
        rafCalls += 1;
        return rafCalls;
      }) as unknown as typeof window.requestAnimationFrame;
      window.cancelAnimationFrame = (() => {}) as unknown as typeof window.cancelAnimationFrame;
      globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
        if (typeof ms === 'number' && ms >= 1000) {
          scheduledExpiryDelays.push(ms);
          if (typeof fn === 'function') {
            lastExpiryCallback = () => (fn as (...a: unknown[]) => void)(...args);
          }
          if (countingTimers) {
            timerCallsAfterDestroy += 1;
          }
        }
        return origSetTimeout(fn, ms, ...args);
      }) as unknown as typeof setTimeout;

      try {
        const hud = new PerfHud();
        document.body.appendChild(hud.el);

        // Negative clock skew on setVisible(true): lastIframeUpdateMs=5000, now=1000 (elapsed < 0)
        // Must treat iframe telemetry as expired (fallback RAF) instead of scheduling delay > 2500ms
        nowMs = 5000;
        hud.updateGpuTelemetry({ fps: 60, frameMs: 16.7, renderer: 'Apple M3 Pro' });
        nowMs = 1000;
        const rafBeforeShowSkew = rafCalls;
        const delaysBeforeShowSkew = scheduledExpiryDelays.length;
        hud.setVisible(true);
        assert.equal(
          rafCalls,
          rafBeforeShowSkew + 1,
          'Negative clock skew on show must fall back to RAF immediately',
        );
        assert.equal(
          scheduledExpiryDelays.length,
          delaysBeforeShowSkew,
          'Negative clock skew must not schedule an extended expiry timer > IFRAME_TELEMETRY_TTL_MS',
        );

        // Negative clock skew when an already-scheduled expiry timer fires:
        // updateGpuTelemetry at now=5000 schedules 2500ms timer, then clock jumps back to now=1000
        nowMs = 5000;
        hud.updateGpuTelemetry({ fps: 60, frameMs: 16.7, renderer: 'Apple M3 Pro' });
        assert.equal(scheduledExpiryDelays[scheduledExpiryDelays.length - 1], 2500);
        const capturedExpiryCb = lastExpiryCallback as (() => void) | null;
        assert.ok(capturedExpiryCb, 'Expected expiry callback to be captured');
        nowMs = 1000;
        const rafBeforeTimerSkew = rafCalls;
        const delaysBeforeTimerSkew = scheduledExpiryDelays.length;
        capturedExpiryCb();
        assert.equal(
          rafCalls,
          rafBeforeTimerSkew + 1,
          'Negative clock skew inside expiry callback must fall back to RAF',
        );
        assert.equal(
          scheduledExpiryDelays.length,
          delaysBeforeTimerSkew,
          'Negative clock skew inside expiry callback must not reschedule delay > IFRAME_TELEMETRY_TTL_MS',
        );

        // Destroy while visible must prevent late telemetry or setVisible from reviving timers/RAF
        const rafBeforeDestroy = rafCalls;
        countingTimers = true;
        hud.destroy();
        hud.updateGpuTelemetry({ fps: 30, frameMs: 33.3, renderer: 'Apple M3 Pro' });
        hud.setVisible(true);
        await flush(20);
        assert.equal(rafCalls, rafBeforeDestroy);
        assert.equal(timerCallsAfterDestroy, 0);
        assert.equal(hud.el.isConnected, false);
      } finally {
        globalThis.setTimeout = origSetTimeout;
        if (origPerfDescriptor) {
          Object.defineProperty(performance, 'now', origPerfDescriptor);
        } else {
          Object.defineProperty(performance, 'now', {
            configurable: true,
            writable: true,
            value: origPerfNow,
          });
        }
      }
    });
  });

  it('keeps shell status/activity/toast files free of native title=, dot/pipe separators, emojis, and <section aria-live>', () => {
    const extractStringChunks = (src: string): string[] => {
      const chunks: string[] = [];
      let i = 0;
      const n = src.length;
      const readTemplate = (): void => {
        let cur = '';
        i += 1; // skip opening `
        while (i < n) {
          const ch = src[i];
          if (ch === '\\') {
            cur += src.slice(i, i + 2);
            i += 2;
            continue;
          }
          if (ch === '`') {
            chunks.push(cur);
            i += 1;
            return;
          }
          if (ch === '$' && src[i + 1] === '{') {
            chunks.push(cur);
            cur = '';
            i += 2;
            let depth = 1;
            while (i < n && depth > 0) {
              const inner = src[i];
              if (inner === "'" || inner === '"') {
                readQuoted(inner);
              } else if (inner === '`') {
                readTemplate();
              } else if (inner === '{') {
                depth += 1;
                i += 1;
              } else if (inner === '}') {
                depth -= 1;
                i += 1;
              } else {
                i += 1;
              }
            }
            continue;
          }
          cur += ch;
          i += 1;
        }
        chunks.push(cur);
      };
      const readQuoted = (quote: string): void => {
        let cur = '';
        i += 1;
        while (i < n) {
          const ch = src[i];
          if (ch === '\\') {
            cur += src.slice(i, i + 2);
            i += 2;
            continue;
          }
          if (ch === quote || ch === '\n') {
            chunks.push(cur);
            i += 1;
            return;
          }
          cur += ch;
          i += 1;
        }
        chunks.push(cur);
      };
      while (i < n) {
        const ch = src[i];
        if (ch === '/' && src[i + 1] === '/') {
          while (i < n && src[i] !== '\n') i += 1;
        } else if (ch === '/' && src[i + 1] === '*') {
          i += 2;
          while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
          i += 2;
        } else if (ch === "'" || ch === '"') {
          readQuoted(ch);
        } else if (ch === '`') {
          readTemplate();
        } else {
          i += 1;
        }
      }
      return chunks;
    };

    const files = [
      'src/components/StatusBar.ts',
      'src/components/BackgroundActivityDrawer.ts',
      'src/components/PerfHud.ts',
      'src/lib/toastController.ts',
    ];
    for (const rel of files) {
      const src = readFileSync(resolve(process.cwd(), rel), 'utf8');
      assert.ok(!/(?<![A-Za-z0-9_-])title\s*=/.test(src), `${rel} must not use native title=`);
      assert.ok(!/[\u00b7\u2022]/.test(src), `${rel} must not contain dot separators`);
      for (const chunk of extractStringChunks(src)) {
        assert.ok(!chunk.includes(' | '), `${rel} must not contain pipe separators (' | ')`);
      }
      assert.ok(
        !/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(src),
        `${rel} must not contain emojis`,
      );
      assert.ok(
        !/<section\b[^>]*\baria-live\s*=/.test(src),
        `${rel} must not place aria-live on a <section>`,
      );
    }
  });
});
