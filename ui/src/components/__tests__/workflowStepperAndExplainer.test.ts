import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { WorkflowStepper } from '../WorkflowStepper';
import { SpectrumExplainerModal } from '../SpectrumExplainerModal';
import { WORKFLOW_STORAGE_KEY, workflowEngine } from '../../state/workflowEngine';

function flushAsync(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

describe('WorkflowStepper & SpectrumExplainerModal DOM behavioral tests (happy-dom)', () => {
  it('WorkflowStepper restores persisted active workflow, launches steps, marks done & next, shares URL, and closes cleanly', async () => {
    await withDom(async ({ document, window }) => {
      const launched: string[] = [];
      const copied: string[] = [];
      const notices: Array<{ msg: string; sub?: string }> = [];
      let workbenchOpened = 0;

      workflowEngine.closeActiveWorkflow();
      workflowEngine.resetWorkflowProgress('cgm-absorber-paper');
      workflowEngine.startWorkflow('cgm-absorber-paper', 1);

      const stepper = new WorkflowStepper({
        onLaunchStep: (wf, step, idx) => launched.push(`${wf.id}:${step.id}:${idx}`),
        onOpenWorkbench: () => {
          workbenchOpened += 1;
        },
        onCopyText: async (text) => {
          copied.push(text);
          return true;
        },
        onNotify: (msg, sub) => notices.push({ msg, sub }),
      });
      document.body.appendChild(stepper.el);

      try {
        // Visible on mount when activeWorkflow is set, with valid role="list" / role="listitem"
        assert.equal(stepper.el.hidden, false);
        assert.equal(stepper.el.classList.contains('visible'), true);
        assert.match(stepper.el.textContent ?? '', /Step 2 of 4/);

        const pillList = stepper.el.querySelector<HTMLElement>('.wf-stepper-pills[role="list"]');
        assert.ok(pillList);
        assert.equal(
          Array.from(pillList.children).every((c) => c.getAttribute('role') === 'listitem'),
          true,
          'every child of .wf-stepper-pills[role="list"] must have role="listitem"',
        );
        assert.equal(pillList.querySelectorAll('[role="listitem"]').length, 4);

        // Clicking a step pill switches step and invokes onLaunchStep
        const firstPill = stepper.el.querySelector<HTMLButtonElement>('[data-stepper-index="0"]');
        assert.ok(firstPill);
        firstPill.click();
        assert.equal(workflowEngine.getState().currentStepIndex, 0);
        assert.equal(launched[0], 'cgm-absorber-paper:cast-spectra:0');

        // Launch Step button invokes onLaunchStep for current step
        stepper.el.querySelector<HTMLButtonElement>('[data-stepper-action="launch-current"]')?.click();
        assert.equal(launched[1], 'cgm-absorber-paper:cast-spectra:0');

        // Mark Done & Next marks step completed and advances through to completion
        stepper.el.querySelector<HTMLButtonElement>('[data-stepper-action="done-next"]')?.click();
        assert.equal(workflowEngine.isStepCompleted('cgm-absorber-paper', 'cast-spectra'), true);
        assert.equal(workflowEngine.getState().currentStepIndex, 1);

        stepper.el.querySelector<HTMLButtonElement>('[data-stepper-action="done-next"]')?.click();
        stepper.el.querySelector<HTMLButtonElement>('[data-stepper-action="done-next"]')?.click();
        stepper.el.querySelector<HTMLButtonElement>('[data-stepper-action="done-next"]')?.click();
        assert.equal(workflowEngine.getCompletedCount('cgm-absorber-paper'), 4);
        const completeNoticeCount = notices.filter((n) => n.msg.includes('Workflow Complete:')).length;
        assert.equal(completeNoticeCount, 1);

        // Completed button must be disabled and re-clicking it must be a no-op
        const doneNextBtn = stepper.el.querySelector<HTMLButtonElement>('[data-stepper-action="done-next"]');
        assert.ok(doneNextBtn);
        assert.equal(doneNextBtn.textContent?.trim(), 'Completed ✓');
        assert.equal(doneNextBtn.disabled, true);
        assert.equal(doneNextBtn.getAttribute('aria-disabled'), 'true');
        doneNextBtn.click();
        assert.equal(notices.filter((n) => n.msg.includes('Workflow Complete:')).length, 1);

        // Share URL copies deep link
        stepper.el.querySelector<HTMLButtonElement>('[data-stepper-action="share-url"]')?.click();
        await flushAsync();
        assert.equal(copied.length, 1);
        assert.ok(copied[0].includes('workflow=cgm-absorber-paper&step=4'));

        // Brand button opens workbench
        stepper.el.querySelector<HTMLButtonElement>('[data-stepper-action="open-workbench"]')?.click();
        assert.equal(workbenchOpened, 1);

        // Close button hides stepper while preserving completed steps in localStorage
        stepper.el.querySelector<HTMLButtonElement>('[data-stepper-action="close"]')?.click();
        assert.equal(stepper.el.hidden, true);
        assert.equal(workflowEngine.getActiveWorkflow(), null);
        assert.equal(workflowEngine.getCompletedCount('cgm-absorber-paper'), 4);
        const stored = JSON.parse(window.localStorage.getItem(WORKFLOW_STORAGE_KEY) || '{}');
        assert.equal(stored.activeWorkflowId, null);
      } finally {
        workflowEngine.closeActiveWorkflow();
        workflowEngine.resetWorkflowProgress('cgm-absorber-paper');
        stepper.destroy();
        assert.equal(stepper.el.isConnected, false);
      }
    });
  });

  it('SpectrumExplainerModal handles open/close/fullscreen/postMessage/a11y badge and tears down all listeners + MutationObserver on destroy()', async () => {
    await withDom(async ({ window, document }) => {
      let closeEvents = 0;
      let observerDisconnected = 0;

      const OrigObserver = globalThis.MutationObserver;
      class TrackedObserver {
        private inner: MutationObserver;
        constructor(cb: MutationCallback) {
          this.inner = new OrigObserver(cb);
        }
        observe(target: Node, options?: MutationObserverInit): void {
          this.inner.observe(target, options);
        }
        disconnect(): void {
          observerDisconnected += 1;
          this.inner.disconnect();
        }
        takeRecords(): MutationRecord[] {
          return this.inner.takeRecords();
        }
      }
      globalThis.MutationObserver = TrackedObserver as unknown as typeof MutationObserver;

      const opener = document.createElement('button');
      opener.textContent = 'Explainer';
      document.body.appendChild(opener);
      opener.focus();

      const modal = new SpectrumExplainerModal({
        onClose: () => {
          closeEvents += 1;
        },
      });

      try {
        // 1. Decorative beam badge must be aria-hidden without role="status" / aria-live,
        // while a separate non-hidden live region announces explainer updates.
        const badge = modal.el.querySelector('.explainer-beam-badge');
        assert.ok(badge);
        assert.equal(badge.getAttribute('aria-hidden'), 'true');
        assert.equal(badge.getAttribute('role'), null);
        assert.equal(badge.getAttribute('aria-live'), null);
        const liveStatus = modal.el.querySelector('[data-explainer-status][role="status"][aria-live="polite"]');
        assert.ok(liveStatus);
        assert.equal(liveStatus.getAttribute('aria-hidden'), null);

        // 2. Open, load story case, and focus first control
        modal.open('multiphase');
        await flushAsync();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.getActiveCase(), 'multiphase');
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.ok(modal.el.contains(document.activeElement));

        // 3. Fullscreen toggle & Escape exits fullscreen before closing modal
        await modal.toggleFullscreen();
        assert.equal(modal.isFullscreen(), true);
        const fsBtn = modal.el.querySelector<HTMLButtonElement>('[data-explainer-fullscreen]')!;
        assert.equal(fsBtn.getAttribute('aria-pressed'), 'true');

        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        await flushAsync();
        assert.equal(modal.isFullscreen(), false);
        assert.equal(modal.isOpen(), true, 'first Escape exits fullscreen without closing modal');

        // 4. postMessage from frame closes modal and restores opener focus
        const frame = modal.el.querySelector<HTMLIFrameElement>('[data-explainer-frame]')!;
        const dispatchWinMsg = (data: unknown, source?: unknown) => {
          const ev = new window.MessageEvent('message', {
            data,
            origin: window.location.origin,
            source: source as unknown as typeof window | null | undefined,
          });
          window.dispatchEvent(ev as unknown as Parameters<typeof window.dispatchEvent>[0]);
        };
        dispatchWinMsg({ type: 'cgs:explainer-close' }, frame.contentWindow);
        await flushAsync();
        assert.equal(modal.isOpen(), false);
        assert.equal(closeEvents, 1);
        assert.strictEqual(document.activeElement, opener);

        // 5. Re-open, verify postMessage escape exits fullscreen or closes, then destroy() tears down everything
        modal.open('multiphase');
        await flushAsync();
        await modal.enterFullscreen();
        dispatchWinMsg({ type: 'cgs:explainer-escape' }, frame.contentWindow);
        await flushAsync();
        assert.equal(modal.isFullscreen(), false);
        assert.equal(modal.isOpen(), true);

        modal.destroy();
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.isConnected, false);
        assert.equal(observerDisconnected >= 1, true, 'destroy() must disconnect MutationObserver');

        // Post-destroy window message and fullscreenchange must not mutate state or throw
        dispatchWinMsg({ type: 'cgs:explainer-close' });
        document.dispatchEvent(new window.Event('fullscreenchange') as unknown as Event);
        assert.equal(closeEvents, 2);
      } finally {
        modal.dispose();
        globalThis.MutationObserver = OrigObserver;
      }
    });
  });
});
