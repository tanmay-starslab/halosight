import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../test/domHarness';
import { HelpModal } from '../components/HelpModal';
import { WorkflowStepper } from '../components/WorkflowStepper';
import { store } from '../state/store';
import {
  buildWorkflowShareUrl,
  clampWorkflowStepIndex,
  parseWorkflowUrlParams,
  syncWorkflowUrl,
  WORKFLOW_STORAGE_KEY,
  WorkflowEngine,
  workflowEngine,
} from '../state/workflowEngine';
import type { HelpTabId } from '../types';

function flushAsync(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function statsResponse(cacheFiles: number, cacheMb: number): Response {
  return new Response(
    JSON.stringify({
      cache_files: cacheFiles,
      cache_mb: cacheMb,
      scales: { CGM: cacheFiles },
      core_version: '0.9.4',
      cache_dir: '/tmp/cgs-cache',
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('workflowEngine bounds clamping & missing/unknown step recovery', () => {
  it('clampWorkflowStepIndex clamps out-of-range, fractional, -0, infinite, and NaN indices', () => {
    assert.equal(clampWorkflowStepIndex(4, -5), 0);
    assert.equal(clampWorkflowStepIndex(4, 99), 3);
    assert.equal(clampWorkflowStepIndex(4, 1.9), 1);
    assert.equal(Object.is(clampWorkflowStepIndex(4, -0.5), 0), true);
    assert.equal(clampWorkflowStepIndex(4, Infinity), 3);
    assert.equal(clampWorkflowStepIndex(4, -Infinity), 0);
    assert.equal(clampWorkflowStepIndex(4, Number.NaN, 2), 2);
    assert.equal(clampWorkflowStepIndex(4, Number.NaN, 99), 3);
    assert.equal(clampWorkflowStepIndex(4, Number.NaN, -4), 0);
    assert.equal(clampWorkflowStepIndex(4, Number.NaN, Number.NaN), 0);
    assert.equal(clampWorkflowStepIndex(4, Number.NaN, Infinity), 3);
    assert.equal(clampWorkflowStepIndex(4, Number.NaN, -Infinity), 0);
    assert.equal(clampWorkflowStepIndex(0, 2), 0);
    assert.equal(clampWorkflowStepIndex(-3, 2), 0);
    assert.equal(clampWorkflowStepIndex(Number.NaN, 2), 0);
    assert.equal(clampWorkflowStepIndex(4, '2' as unknown as number, 1), 1);
  });

  it('parseWorkflowUrlParams rejects malformed step tokens, clamps numeric bounds, and recovers from unknown search workflow', () => {
    for (const bad of ['abc', '2abc', '1.5', '0x2', 'NaN', '']) {
      assert.deepEqual(parseWorkflowUrlParams(`?workflow=cgm-absorber-paper&step=${bad}`, ''), {
        workflowId: 'cgm-absorber-paper',
        stepIndex: 0,
        explicitStep: false,
      });
    }
    assert.deepEqual(parseWorkflowUrlParams('?workflow=cgm-absorber-paper&step=0', ''), {
      workflowId: 'cgm-absorber-paper',
      stepIndex: 0,
      explicitStep: true,
    });
    assert.deepEqual(parseWorkflowUrlParams('?workflow=cgm-absorber-paper&step=-5', ''), {
      workflowId: 'cgm-absorber-paper',
      stepIndex: 0,
      explicitStep: true,
    });
    assert.deepEqual(parseWorkflowUrlParams('?workflow=cgm-absorber-paper&step=999', ''), {
      workflowId: 'cgm-absorber-paper',
      stepIndex: 3,
      explicitStep: true,
    });
    assert.deepEqual(
      parseWorkflowUrlParams('?workflow=does-not-exist&step=2', '#workflow=cgm-absorber-paper&step=3'),
      {
        workflowId: 'cgm-absorber-paper',
        stepIndex: 2,
        explicitStep: true,
      },
    );
  });

  it('buildWorkflowShareUrl and syncWorkflowUrl clamp non-finite/fractional steps and clear unknown workflow IDs', async () => {
    await withDom(({ window }) => {
      const shareNan = buildWorkflowShareUrl(' cgm-absorber-paper ', Number.NaN);
      assert.match(shareNan, /workflow=cgm-absorber-paper/);
      assert.match(shareNan, /step=1\b/);
      assert.doesNotMatch(shareNan, /NaN|%20/);

      const shareFloat = buildWorkflowShareUrl('cgm-absorber-paper', 2.9);
      assert.match(shareFloat, /step=3\b/);

      const shareInf = buildWorkflowShareUrl('cgm-absorber-paper', Infinity);
      assert.match(shareInf, /step=4\b/);

      syncWorkflowUrl('cgm-absorber-paper', 1.8);
      assert.equal(new URL(window.location.href).searchParams.get('workflow'), 'cgm-absorber-paper');
      assert.equal(new URL(window.location.href).searchParams.get('step'), '2');

      syncWorkflowUrl('cgm-absorber-paper', Number.NaN);
      assert.equal(new URL(window.location.href).searchParams.get('step'), '1');

      syncWorkflowUrl('unknown-workflow', 2);
      assert.equal(new URL(window.location.href).searchParams.get('workflow'), null);
      assert.equal(new URL(window.location.href).searchParams.get('step'), null);
    });
  });

  it('recovers cleanly from corrupt, unknown, padded, and out-of-bounds localStorage state', async () => {
    await withDom(({ window }) => {
      // 1. Unknown active workflow + mixed valid/invalid/padded completed maps
      window.localStorage.setItem(
        WORKFLOW_STORAGE_KEY,
        JSON.stringify({
          activeWorkflowId: 'removed-legacy-workflow',
          currentStepIndex: 99,
          completedStepsByWorkflow: {
            'cgm-absorber-paper': ['cast-spectra', 'deleted-step', 'cast-spectra', 42],
            '  cgm-absorber-paper  ': ['blind-finder'],
            'ghost-wf': ['step-1'],
            'sim-onboarding-lod': 'not-an-array',
          },
          updatedAt: Number.NaN,
        }),
      );
      const e1 = new WorkflowEngine();
      assert.equal(e1.getActiveWorkflow(), null);
      assert.equal(e1.getState().currentStepIndex, 0);
      assert.deepEqual(e1.getCompletedStepIds('cgm-absorber-paper'), ['cast-spectra', 'blind-finder']);
      assert.equal(e1.getCompletedCount('cgm-absorber-paper'), 2);
      assert.equal(e1.getCompletedCount('ghost-wf'), 0);
      assert.equal(Number.isFinite(e1.getState().updatedAt), true);

      // 2. Padded valid activeWorkflowId + out-of-bounds float currentStepIndex
      window.localStorage.setItem(
        WORKFLOW_STORAGE_KEY,
        JSON.stringify({
          activeWorkflowId: '  cgm-absorber-paper  ',
          currentStepIndex: 77.9,
          completedStepsByWorkflow: {},
          updatedAt: -5,
        }),
      );
      const e2 = new WorkflowEngine();
      assert.equal(e2.getActiveWorkflow()?.id, 'cgm-absorber-paper');
      assert.equal(e2.getState().currentStepIndex, 3);
      assert.equal(e2.getState().updatedAt >= 0, true);

      // 3. Invalid JSON
      window.localStorage.setItem(WORKFLOW_STORAGE_KEY, '{broken json');
      const e3 = new WorkflowEngine();
      assert.equal(e3.getActiveWorkflow(), null);
      assert.equal(e3.getState().currentStepIndex, 0);
    });
  });

  it('guards goToStep/startWorkflow/markStepCompleted/reset/close against NaN, out-of-bounds, mutation, and unknown state', async () => {
    await withDom(() => {
      const engine = new WorkflowEngine();
      let notifications = 0;
      const unsub = engine.subscribe(() => {
        notifications += 1;
      });

      assert.equal(engine.startWorkflow('nonexistent-wf', 0), null);
      assert.equal(engine.startWorkflow('  cgm-absorber-paper  ', 99)?.id, 'cgm-absorber-paper');
      assert.equal(engine.getState().currentStepIndex, 3);
      assert.equal(engine.startWorkflow('cgm-absorber-paper', -4)?.id, 'cgm-absorber-paper');
      assert.equal(engine.getState().currentStepIndex, 0);

      engine.markStepCompleted('  cgm-absorber-paper  ', 'cast-spectra');
      engine.markStepCompleted('cgm-absorber-paper', 'missing-step');
      engine.markStepCompleted('ghost-wf', 'cast-spectra');
      assert.equal(engine.isStepCompleted('cgm-absorber-paper', 'cast-spectra'), true);
      assert.equal(engine.isStepCompleted('cgm-absorber-paper', 'missing-step'), false);

      // Defensive copy from getCompletedStepIds
      const copy = engine.getCompletedStepIds('cgm-absorber-paper');
      copy.push('fake-step');
      assert.deepEqual(engine.getCompletedStepIds('cgm-absorber-paper'), ['cast-spectra']);

      // NaN step index in startWorkflow resumes at next incomplete step (1)
      engine.startWorkflow('cgm-absorber-paper', Number.NaN);
      assert.equal(engine.getState().currentStepIndex, 1);

      // goToStep clamps -5, 99, 2.9, Infinity, -Infinity; rejects NaN without corrupting or notifying
      assert.equal(engine.goToStep(2.9)?.id, 'bayesian-cloudy');
      assert.equal(engine.getState().currentStepIndex, 2);
      const notifyBeforeNan = notifications;
      assert.equal(engine.goToStep(Number.NaN), null);
      assert.equal(engine.getState().currentStepIndex, 2);
      assert.equal(notifications, notifyBeforeNan);

      assert.equal(engine.goToStep(Infinity)?.id, 'vo-bibtex');
      assert.equal(engine.getState().currentStepIndex, 3);
      assert.equal(engine.goToStep(-Infinity)?.id, 'cast-spectra');
      assert.equal(engine.getState().currentStepIndex, 0);

      // Externally corrupted currentStepIndex heals on goToStep(NaN)
      const internal = engine as unknown as { state: { activeWorkflowId: string | null; currentStepIndex: number; completedStepsByWorkflow: Record<string, string[]>; updatedAt: number } };
      internal.state = { ...internal.state, currentStepIndex: 99 };
      assert.equal(engine.goToStep(Number.NaN), null);
      assert.equal(engine.getState().currentStepIndex, 3);

      // Corrupted currentStepIndex recovers in applyUrlDeepLink without explicit &step=
      internal.state = { ...internal.state, currentStepIndex: Number.NaN };
      const deepLinked = engine.applyUrlDeepLink('?workflow=cgm-absorber-paper', '');
      assert.equal(deepLinked?.stepIndex, 1);
      assert.equal(engine.getState().currentStepIndex, 1);

      // Reset works with padded ID
      engine.resetWorkflowProgress('  cgm-absorber-paper  ');
      assert.equal(engine.getCompletedCount('cgm-absorber-paper'), 0);
      assert.equal(engine.getState().currentStepIndex, 0);

      // Externally corrupted unknown activeWorkflowId clears on goToStep / markCurrentDoneAndNext
      internal.state = { ...internal.state, activeWorkflowId: 'unknown-wf', currentStepIndex: 5 };
      assert.equal(engine.goToStep(0), null);
      assert.equal(engine.getState().activeWorkflowId, null);
      assert.equal(engine.getState().currentStepIndex, 0);

      internal.state = { ...internal.state, activeWorkflowId: 'unknown-wf', currentStepIndex: 2 };
      const doneRes = engine.markCurrentDoneAndNext();
      assert.equal(doneRes.workflow, null);
      assert.equal(engine.getState().activeWorkflowId, null);
      assert.equal(engine.getState().currentStepIndex, 0);

      unsub();
    });
  });
});

describe('WorkflowStepper bounds clamping, invalid step recovery & timer cleanup (happy-dom)', () => {
  it('clamps out-of-bounds data-stepper-index, ignores malformed/disabled pills, heals corrupt state, and cleans up Share timer on destroy', async () => {
    await withDom(async ({ document }) => {
      const launched: Array<{ stepId: string; idx: number }> = [];
      const copied: string[] = [];
      const notices: Array<{ msg: string; sub?: string }> = [];
      const copyDeferred = deferred<boolean>();
      let copyCalls = 0;

      workflowEngine.closeActiveWorkflow();
      workflowEngine.resetWorkflowProgress('cgm-absorber-paper');
      workflowEngine.startWorkflow('cgm-absorber-paper', 1);

      const stepper = new WorkflowStepper({
        onLaunchStep: (_wf, step, idx) => launched.push({ stepId: step.id, idx }),
        onOpenWorkbench: () => {},
        onCopyText: async (text) => {
          copyCalls += 1;
          copied.push(text);
          if (copyCalls === 3) return copyDeferred.promise;
          return true;
        },
        onNotify: (msg, sub) => notices.push({ msg, sub }),
      });
      document.body.appendChild(stepper.el);

      try {
        // 1. Out-of-bounds data-stepper-index clamps index passed to onLaunchStep
        const firstPill = stepper.el.querySelector<HTMLButtonElement>('[data-stepper-index="0"]')!;
        firstPill.dataset.stepperIndex = '99';
        firstPill.click();
        assert.equal(workflowEngine.getState().currentStepIndex, 3);
        assert.deepEqual(launched[0], { stepId: 'vo-bibtex', idx: 3 });

        const lastPill = stepper.el.querySelector<HTMLButtonElement>('[data-stepper-index="3"]')!;
        lastPill.dataset.stepperIndex = '-7';
        lastPill.click();
        assert.equal(workflowEngine.getState().currentStepIndex, 0);
        assert.deepEqual(launched[1], { stepId: 'cast-spectra', idx: 0 });

        // 2. Malformed & disabled data-stepper-index values are ignored
        const countBeforeInvalid = launched.length;
        const malformedPill = stepper.el.querySelector<HTMLButtonElement>('[data-stepper-index="1"]')!;
        for (const bad of ['abc', '2xyz', '1.5', '']) {
          malformedPill.dataset.stepperIndex = bad;
          malformedPill.click();
        }
        const disabledPill = stepper.el.querySelector<HTMLButtonElement>('[data-stepper-index="2"]')!;
        disabledPill.disabled = true;
        disabledPill.click();
        assert.equal(launched.length, countBeforeInvalid);

        // 3. Corrupt currentStepIndex=NaN renders clamped Step 1 of 4 and launches clamped index 0
        const engineInternal = workflowEngine as unknown as {
          state: { activeWorkflowId: string | null; currentStepIndex: number };
          persistAndNotify: (syncUrl?: boolean) => void;
        };
        engineInternal.state = { ...engineInternal.state, currentStepIndex: Number.NaN };
        engineInternal.persistAndNotify(false);
        assert.match(stepper.el.textContent ?? '', /Step 1 of 4/);
        assert.doesNotMatch(stepper.el.textContent ?? '', /NaN/);

        stepper.el.querySelector<HTMLButtonElement>('[data-stepper-action="launch-current"]')?.click();
        assert.deepEqual(launched[launched.length - 1], { stepId: 'cast-spectra', idx: 0 });

        // 4. Rapid double-click on Share still resets label to 'Share' (not stuck on 'Copied ✓')
        const shareBtn = stepper.el.querySelector<HTMLButtonElement>('[data-stepper-action="share-url"]')!;
        shareBtn.click();
        await flushAsync();
        assert.equal(shareBtn.querySelector('[data-share-lbl]')?.textContent, 'Copied ✓');
        shareBtn.click();
        await flushAsync();
        await new Promise((r) => setTimeout(r, 1700));
        assert.equal(shareBtn.querySelector('[data-share-lbl]')?.textContent, 'Share');

        // 5. Destroy while Share copy promise is pending ignores late resolution
        const noticesBeforeDestroy = notices.length;
        shareBtn.click();
        stepper.destroy();
        copyDeferred.resolve(true);
        await flushAsync();
        assert.equal(notices.length, noticesBeforeDestroy);
        assert.equal(stepper.el.hidden, true);
        assert.equal(stepper.el.isConnected, false);

        // 6. Unknown activeWorkflowId hides and clears stepper DOM on sync
        const s2 = new WorkflowStepper({
          onLaunchStep: () => {},
          onOpenWorkbench: () => {},
          onCopyText: async () => true,
        });
        document.body.appendChild(s2.el);
        try {
          engineInternal.state = { ...engineInternal.state, activeWorkflowId: 'unknown-wf', currentStepIndex: 2 };
          engineInternal.persistAndNotify(false);
          assert.equal(s2.el.hidden, true);
          assert.equal(s2.el.innerHTML, '');
        } finally {
          s2.destroy();
        }
      } finally {
        workflowEngine.closeActiveWorkflow();
        workflowEngine.resetWorkflowProgress('cgm-absorber-paper');
        stepper.destroy();
      }
    });
  });
});

describe('HelpModal re-entrancy, Escape/focus-return cleanup, tab recovery & abort safety (happy-dom)', () => {
  it('guards re-entrant open()/close(), suppresses duplicate fetches while open, and handles unknown helpTab', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      let statsCalls = 0;
      globalThis.fetch = (async () => {
        statsCalls += 1;
        return statsResponse(5, 12.5);
      }) as typeof fetch;

      store.closeAllModals();
      const modal = new HelpModal();
      document.body.appendChild(modal.el);

      let reentrantUnsub: (() => void) | null = null;
      let reentrantHits = 0;

      try {
        // Re-entrant modal.open() inside store subscriber does not recurse infinitely
        reentrantUnsub = store.subscribe((st, changed) => {
          if (changed.has('helpModalOpen') && st.helpModalOpen && reentrantHits === 0) {
            reentrantHits += 1;
            modal.open('credits');
          }
        });
        modal.open('quickstart');
        await flushAsync();
        assert.equal(reentrantHits, 1);
        assert.equal(store.get().helpModalOpen, true);
        assert.equal(statsCalls, 1);

        // Calling open() while already open does NOT trigger duplicate stats fetch or wipe confirm state
        const clearBtn = modal.el.querySelector<HTMLButtonElement>('[data-cache-clear]')!;
        clearBtn.click();
        assert.equal(clearBtn.textContent, 'Confirm Clear?');
        modal.open('credits');
        await flushAsync();
        assert.equal(statsCalls, 1);
        assert.equal(store.get().helpTab, 'credits');
        assert.equal(clearBtn.textContent, 'Confirm Clear?');

        // Unknown helpTab recovers to quickstart (never renders "undefined")
        modal.open('nonexistent-tab' as HelpTabId);
        await flushAsync();
        assert.equal(store.get().helpTab, 'quickstart');
        const content = modal.el.querySelector('[data-slot="tab-content"]')?.textContent ?? '';
        assert.doesNotMatch(content, /^\s*undefined\s*$/);
        assert.equal(
          modal.el.querySelector('[data-help-tab="quickstart"]')?.getAttribute('aria-selected'),
          'true',
        );

        // Re-entrant close() and open() inside store subscriber while closing stay cleanly closed
        reentrantUnsub();
        let closeHits = 0;
        reentrantUnsub = store.subscribe((st, changed) => {
          if (changed.has('helpModalOpen') && !st.helpModalOpen && closeHits === 0) {
            closeHits += 1;
            modal.close();
            modal.open('credits');
          }
        });
        modal.close();
        await flushAsync();
        assert.equal(closeHits, 1);
        assert.equal(store.get().helpModalOpen, false);
        assert.equal(modal.el.classList.contains('open'), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        // Subscriber calling close() during open() leaves modal closed and does not fire stats fetch
        reentrantUnsub();
        const statsBefore = statsCalls;
        reentrantUnsub = store.subscribe((st, changed) => {
          if (changed.has('helpModalOpen') && st.helpModalOpen) {
            modal.close();
          }
        });
        modal.open('layers');
        await flushAsync();
        assert.equal(store.get().helpModalOpen, false);
        assert.equal(modal.el.classList.contains('open'), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(statsCalls, statsBefore);

        // Dispatching Escape while closed is ignored (listener detached)
        const docEsc = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        document.dispatchEvent(docEsc as unknown as Event);
        assert.equal(docEsc.defaultPrevented, false);
      } finally {
        reentrantUnsub?.();
        modal.destroy();
        store.closeAllModals();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('consumes Escape, restores focus to opener, detaches listener cleanly, cancels stale /api/stats on close/destroy, and preserves focus on clipboard fallback', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const statsSignals: AbortSignal[] = [];
      const statsDeferreds: Array<Deferred<Response>> = [];
      const clearDeferred = deferred<Response>();
      const clearSignals: AbortSignal[] = [];

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/stats')) {
          const d = deferred<Response>();
          statsDeferreds.push(d);
          if (init?.signal) statsSignals.push(init.signal);
          return d.promise;
        }
        if (url.endsWith('/api/cache/clear')) {
          if (init?.signal) clearSignals.push(init.signal);
          return clearDeferred.promise;
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      // Force execCommand fallback for copyTextReliable
      Object.defineProperty(window.navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw new Error('clipboard denied');
          },
        },
      });
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: window.navigator,
      });
      (document as unknown as { execCommand: (cmd: string) => boolean }).execCommand = () => true;

      store.closeAllModals();
      const opener = document.createElement('button');
      opener.textContent = 'Open Help';
      document.body.appendChild(opener);
      opener.focus();

      const modal = new HelpModal();
      document.body.appendChild(modal.el);

      try {
        modal.open('quickstart');
        await flushAsync();
        assert.equal(statsSignals.length, 1);
        assert.ok(modal.el.contains(document.activeElement));

        // Copy Link fallback preserves focus inside HelpModal
        const headerCopyBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="copy-share-link"]')!;
        headerCopyBtn.focus();
        headerCopyBtn.click();
        await flushAsync();
        assert.strictEqual(document.activeElement, headerCopyBtn);
        assert.equal(headerCopyBtn.textContent, 'Copied Link ✓');

        // Pressing Escape consumes event, closes modal, resets Copy Link label, aborts /api/stats, and restores focus to opener
        const esc1 = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        document.dispatchEvent(esc1 as unknown as Event);
        await flushAsync();
        assert.equal(esc1.defaultPrevented, true);
        assert.equal(store.get().helpModalOpen, false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(headerCopyBtn.textContent, 'Copy Link');
        assert.equal(statsSignals[0].aborted, true);
        assert.strictEqual(document.activeElement, opener);

        // Late resolution of aborted /api/stats must not overwrite summary text
        const summaryBefore = modal.el.querySelector('[data-cache-summary]')?.textContent ?? '';
        statsDeferreds[0].resolve(statsResponse(999, 999));
        await flushAsync();
        assert.equal(modal.el.querySelector('[data-cache-summary]')?.textContent ?? '', summaryBefore);

        // Second Escape after close must NOT be consumed by HelpModal
        const esc2 = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        document.dispatchEvent(esc2 as unknown as Event);
        assert.equal(esc2.defaultPrevented, false);

        // Re-open, start second stats fetch (aborted when superseded), start cache clear, close mid-flight -> reject must not show stale error
        modal.open('quickstart');
        await flushAsync();
        const statsRefreshP = modal.refreshCacheStats();
        assert.equal(statsSignals[1].aborted, true);
        statsDeferreds[2].resolve(statsResponse(3, 10.2));
        await statsRefreshP;
        assert.match(modal.el.querySelector('[data-cache-summary]')?.textContent ?? '', /3 cached assets/);

        const clearBtn = modal.el.querySelector<HTMLButtonElement>('[data-cache-clear]')!;
        clearBtn.click();
        clearBtn.click();
        await flushAsync();
        assert.equal(clearSignals.length, 1);

        modal.close({ silent: true });
        clearDeferred.reject(new Error('network down'));
        await flushAsync();
        const feedbackEl = modal.el.querySelector<HTMLElement>('[data-cache-feedback]')!;
        assert.equal(feedbackEl.hidden, true);

        // Idempotent destroy() aborts any active stats request cleanly
        modal.open('quickstart');
        await flushAsync();
        const lastStatsIdx = statsSignals.length - 1;
        modal.destroy();
        modal.destroy();
        assert.equal(statsSignals[lastStatsIdx].aborted, true);
        assert.equal(modal.el.isConnected, false);
        assert.equal(store.get().helpModalOpen, false);
      } finally {
        modal.destroy();
        store.closeAllModals();
        globalThis.fetch = origFetch;
      }
    });
  });
});
