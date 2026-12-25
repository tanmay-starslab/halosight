import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import {
  clearFeedbackToastLog,
  getLastErrorToast,
  getRecentErrorToasts,
  noteToastForFeedback,
} from '../feedbackToastLog';
import { createToastController, type ToastSub } from '../toastController';

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  await Promise.resolve();
}

describe('feedbackToastLog hardening', () => {
  it('bounds ring buffer capacity, deduplicates repeated errors, and returns immutable snapshots', () => {
    clearFeedbackToastLog();
    for (let i = 1; i <= 25; i += 1) {
      noteToastForFeedback(`Error number ${i}`);
    }
    const recent = getRecentErrorToasts();
    assert.equal(recent.length, 16);
    assert.equal(recent[0], 'Error number 10');
    assert.equal(recent[15], 'Error number 25');
    assert.equal(getLastErrorToast(), 'Error number 25');

    // Mutating returned snapshot must not corrupt internal buffer
    recent.push('injected');
    assert.equal(getRecentErrorToasts().length, 16);

    // Repeating an earlier error moves it to most recent without duplicating
    noteToastForFeedback('Error number 12');
    const afterDup = getRecentErrorToasts();
    assert.equal(afterDup.length, 16);
    assert.equal(afterDup.filter((e) => e === 'Error number 12').length, 1);
    assert.equal(getLastErrorToast(), 'Error number 12');

    // Consecutive duplicates do not grow or churn the buffer
    noteToastForFeedback('Error number 12');
    noteToastForFeedback('Error number 12');
    assert.deepEqual(getRecentErrorToasts(), afterDup);
    clearFeedbackToastLog();
  });

  it('ignores blank/non-string entries, handles bad sub arrays, strips control chars, and caps entry length', () => {
    clearFeedbackToastLog();
    noteToastForFeedback('   ', '   ');
    noteToastForFeedback(null as unknown as string, undefined);
    noteToastForFeedback('Failed\r\n\x00to\tconnect', 42 as unknown as ToastSub);
    assert.equal(getLastErrorToast(), 'Failed to connect');

    noteToastForFeedback('Request error', ['  ', null as unknown as string, 'timeout\x1b[31m']);
    assert.equal(getLastErrorToast(), 'Request error timeout [31m');

    const huge = `Failed: ${'a'.repeat(5000)}`;
    noteToastForFeedback(huge);
    assert.equal(getLastErrorToast().length, 500);

    // Sub parts beyond cap do not cause unbounded work or memory
    const manyParts = Array.from({ length: 1000 }, (_, i) => `part-${i}`);
    noteToastForFeedback('Unable to load', manyParts);
    assert.ok(getLastErrorToast().length <= 500);
    assert.ok(!getLastErrorToast().includes('part-999'));
    clearFeedbackToastLog();
  });
});

describe('toastController hardening', () => {
  it('deduplicates active and pending messages while refreshing active timer', async () => {
    await withDom(async ({ document }) => {
      const origSetTimeout = globalThis.setTimeout;
      const origClearTimeout = globalThis.clearTimeout;
      const cleared: unknown[] = [];
      let nextId = 1;
      const timers = new Map<number, { fn: () => void; ms: number }>();

      globalThis.setTimeout = ((fn: TimerHandler, ms?: number) => {
        const id = nextId++;
        if (typeof fn === 'function') {
          timers.set(id, { fn: fn as () => void, ms: ms ?? 0 });
        }
        return id as unknown as ReturnType<typeof setTimeout>;
      }) as unknown as typeof setTimeout;
      globalThis.clearTimeout = ((id: unknown) => {
        cleared.push(id);
        timers.delete(id as number);
      }) as typeof clearTimeout;

      try {
        let resolveCss!: () => void;
        const ctrl = createToastController(document.body, {
          durationMs: 1000,
          maxVisible: 3,
          loadCss: () => new Promise<void>((resolve) => { resolveCss = resolve; }),
        });

        // Pending duplicate collapses into a single toast before CSS resolves
        ctrl('Saved   file', ['ok', '  ']);
        ctrl('Saved file', ['ok']);
        ctrl('Second notice');
        resolveCss();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();

        assert.equal(ctrl.getActiveCount(), 2);
        assert.equal(document.querySelectorAll('.cgs-toast').length, 2);

        // Showing duplicate while active clears old timer and replaces it without adding DOM nodes
        const clearedBefore = cleared.length;
        ctrl('Saved file', ['ok']);
        assert.equal(ctrl.getActiveCount(), 2);
        assert.equal(document.querySelectorAll('.cgs-toast').length, 2);
        assert.equal(cleared.length, clearedBefore + 1);

        // Different tone is treated as distinct
        ctrl('Saved file', ['ok'], { tone: 'error' });
        assert.equal(ctrl.getActiveCount(), 3);

        // Firing cleared timer id is harmless; dismissAll clears every remaining timer
        const remainingIds = Array.from(timers.keys());
        assert.equal(remainingIds.length, 3);
        ctrl.dismissAll();
        assert.equal(ctrl.getActiveCount(), 0);
        assert.equal(timers.size, 0);
        for (const id of remainingIds) {
          assert.ok(cleared.includes(id));
        }

        ctrl.dispose();
        assert.equal(timers.size, 0);
      } finally {
        globalThis.setTimeout = origSetTimeout;
        globalThis.clearTimeout = origClearTimeout;
      }
    });
  });

  it('cleans up timers on eviction and dispose, including timer id 0', async () => {
    await withDom(async ({ document }) => {
      const origSetTimeout = globalThis.setTimeout;
      const origClearTimeout = globalThis.clearTimeout;
      const cleared: number[] = [];
      let nextId = 0; // Start at 0 to verify falsy timer IDs are still cleared

      globalThis.setTimeout = (() => {
        const id = nextId++;
        return id as unknown as ReturnType<typeof setTimeout>;
      }) as unknown as typeof setTimeout;
      globalThis.clearTimeout = ((id: unknown) => {
        cleared.push(id as number);
      }) as typeof clearTimeout;

      try {
        const ctrl = createToastController(document.body, { durationMs: 500, maxVisible: 2 });
        ctrl('Toast A');
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        ctrl('Toast B');
        // Evicts Toast A (timer id 0)
        ctrl('Toast C');
        assert.equal(ctrl.getActiveCount(), 2);
        assert.ok(cleared.includes(0), 'Expected falsy timer id 0 to be cleared on eviction');

        ctrl.dispose();
        assert.equal(ctrl.getActiveCount(), 0);
        assert.ok(cleared.includes(1));
        assert.ok(cleared.includes(2));
        // Double dispose is idempotent
        ctrl.dispose();
        assert.equal(cleared.length, 3);
      } finally {
        globalThis.setTimeout = origSetTimeout;
        globalThis.clearTimeout = origClearTimeout;
      }
    });
  });

  it('renders HTML/script payloads strictly as textContent and handles malformed sub/control chars/huge configs safely', async () => {
    await withDom(async ({ document }) => {
      const xssMsg = '<img src=x onerror=alert(1)> <script>window.__xss=1</script>';
      const xssSub = ['<b>bold</b>', '<svg onload=alert(2)>'];
      const ctrl = createToastController(document.body, {
        durationMs: 1e12, // Must clamp below 32-bit setTimeout overflow
        maxVisible: 10_000, // Must clamp to MAX_ALLOWED_VISIBLE_TOASTS (20)
        loadCss: () => {
          throw new Error('sync loadCss failure');
        },
      });

      // Synchronous throw from loadCss must not escape or leave broken state
      ctrl('Will fail sync');
      await flushMicrotasks();
      assert.equal(ctrl.getActiveCount(), 0);
      ctrl.dispose();

      const safeCtrl = createToastController(document.body, {
        durationMs: 1e12,
        maxVisible: 10_000,
      });
      safeCtrl(xssMsg, xssSub);
      await flushMicrotasks();

      const toast = document.querySelector('.cgs-toast')!;
      assert.ok(toast);
      assert.equal(toast.querySelector('img'), null);
      assert.equal(toast.querySelector('script'), null);
      assert.equal(toast.querySelector('svg'), null);
      assert.equal(toast.querySelector('b'), null);
      assert.equal(toast.querySelector('.cgs-toast-text')?.textContent, xssMsg);
      assert.ok(toast.querySelector('.cgs-toast-sub')?.textContent?.includes('<b>bold</b>'));

      // Empty/whitespace/non-string messages and blank sub arrays are handled cleanly
      safeCtrl('   ');
      safeCtrl(123 as unknown as string);
      safeCtrl('No empty sub span', ['   ', null as unknown as string]);
      const lastToast = Array.from(document.querySelectorAll('.cgs-toast')).pop()!;
      assert.equal(lastToast.querySelector('.cgs-toast-sub'), null);

      // Control characters and oversized strings are sanitized and bounded
      safeCtrl(`Line1\r\n\x00${'z'.repeat(2000)}`, '  sub\t\x1fline  ');
      const boundedToast = Array.from(document.querySelectorAll('.cgs-toast')).pop()!;
      const text = boundedToast.querySelector('.cgs-toast-text')?.textContent ?? '';
      assert.equal(text.length, 512);
      assert.ok(!Array.from(text).some((ch) => {
        const code = ch.charCodeAt(0);
        return code < 0x20 || code === 0x7f;
      }));
      assert.equal(boundedToast.querySelector('.cgs-toast-sub')?.textContent, 'sub line');

      // maxVisible upper cap holds at 20
      for (let i = 0; i < 30; i += 1) {
        safeCtrl(`Burst ${i}`);
      }
      assert.equal(safeCtrl.getActiveCount(), 20);
      safeCtrl.dispose();
      assert.equal(document.querySelectorAll('.cgs-toast').length, 0);
    });
  });

  it('handles missing/throwing root, non-object options, and malformed signal objects safely', async () => {
    await withDom(async ({ document }) => {
      const brokenRoot = {
        appendChild() {
          throw new Error('detached');
        },
      } as unknown as HTMLElement;
      const ctrl = createToastController(brokenRoot, null as unknown as Record<string, never>);
      ctrl('Should not throw');
      await flushMicrotasks();
      assert.equal(ctrl.getActiveCount(), 0);
      ctrl.dispose();

      // Passing `{ signal: {} }` or a signal with throwing getter must not throw TypeError
      const badSignalCtrl = createToastController(document.body, {
        signal: {} as unknown as AbortSignal,
      });
      badSignalCtrl('Works despite malformed signal');
      await flushMicrotasks();
      assert.equal(badSignalCtrl.getActiveCount(), 1);
      badSignalCtrl.dispose();

      const throwingSignalCtrl = createToastController(document.body, {
        signal: {
          get aborted(): boolean {
            throw new Error('broken aborted getter');
          },
          addEventListener() {
            throw new Error('broken addEventListener');
          },
          removeEventListener() {
            throw new Error('broken removeEventListener');
          },
        } as unknown as AbortSignal,
      });
      throwingSignalCtrl('Works despite throwing signal');
      await flushMicrotasks();
      assert.equal(throwingSignalCtrl.getActiveCount(), 1);
      throwingSignalCtrl.dispose();

      const ac = new AbortController();
      const abortCtrl = createToastController(document.body, { signal: ac.signal });
      abortCtrl('Will abort');
      await flushMicrotasks();
      assert.equal(abortCtrl.getActiveCount(), 1);
      ac.abort();
      assert.equal(abortCtrl.getActiveCount(), 0);

      // A notice is a sentence to read: it outlives an ordinary message.
      const timeouts: number[] = [];
      const realSetTimeout = globalThis.setTimeout;
      globalThis.setTimeout = ((fn: () => void, ms: number) => (ms ? timeouts.push(ms) : realSetTimeout(fn, 0))) as unknown as typeof setTimeout;
      const noticeCtrl = createToastController(document.body);
      try {
        noticeCtrl('Read me', undefined, { tone: 'notice' });
        noticeCtrl('Saved');
        await flushMicrotasks();
      } finally {
        globalThis.setTimeout = realSetTimeout;
      }
      assert.ok(document.querySelector('.cgs-toast.is-notice'));
      assert.deepEqual(timeouts, [15_000, 2400]);
      noticeCtrl.dispose();

      assert.equal(document.querySelectorAll('.cgs-toast').length, 0);
    });
  });
});
