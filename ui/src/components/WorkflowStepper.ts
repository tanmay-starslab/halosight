import '../styles/workflow-stepper.css';
import {
  buildWorkflowShareUrl,
  clampWorkflowStepIndex,
  workflowEngine,
  type ActiveWorkflowState,
  type ScienceWorkflowDef,
  type WorkflowStepDef,
} from '../state/workflowEngine';
import { escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

export interface WorkflowStepperOptions {
  onLaunchStep: (workflow: ScienceWorkflowDef, step: WorkflowStepDef, stepIndex: number) => void;
  onOpenWorkbench: () => void;
  onCopyText: (text: string) => Promise<boolean>;
  onNotify?: (message: string, sub?: string) => void;
}

const CHECK_MINI_SVG = `
<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M3.2 8.4l3.1 3.1 6.5-6.8"/>
</svg>
`;

const SHARE_MINI_SVG = `
<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M6.6 9.4l2.8-2.8"/>
  <path d="M8.8 11.4l-1.5 1.5a2.6 2.6 0 0 1-3.7-3.7l1.5-1.5"/>
  <path d="M7.2 4.6l1.5-1.5a2.6 2.6 0 0 1 3.7 3.7l-1.5 1.5"/>
</svg>
`;

const STRICT_STEP_INT_RE = /^[+-]?\d+$/;

export class WorkflowStepper {
  readonly el: HTMLElement;
  private unsubWorkflow: (() => void) | null = null;
  private shareLabelTimer: number | null = null;
  private destroyed = false;

  constructor(private options: WorkflowStepperOptions) {
    this.el = document.createElement('aside');
    this.el.className = 'wf-stepper';
    this.el.setAttribute('data-workflow-stepper', '');
    this.el.setAttribute('aria-label', 'Active Guided Science Workflow');
    this.el.hidden = true;

    this.bindEvents();
    this.sync(workflowEngine.getState());
    this.unsubWorkflow = workflowEngine.subscribe((st) => this.sync(st));
  }

  private clearShareLabelTimer(): void {
    if (this.shareLabelTimer !== null) {
      window.clearTimeout(this.shareLabelTimer);
      this.shareLabelTimer = null;
    }
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (this.destroyed) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const stepBtn = target.closest<HTMLButtonElement>('[data-stepper-index]');
      if (stepBtn) {
        if (stepBtn.disabled || stepBtn.getAttribute('aria-disabled') === 'true') return;
        const rawIdx = (stepBtn.dataset.stepperIndex ?? '').trim();
        if (!STRICT_STEP_INT_RE.test(rawIdx)) return;
        const idx = Number.parseInt(rawIdx, 10);
        const wf = workflowEngine.getActiveWorkflow();
        if (!wf || wf.steps.length === 0) {
          this.sync(workflowEngine.getState());
          return;
        }
        if (!Number.isFinite(idx)) return;
        const step = workflowEngine.goToStep(idx);
        if (step) {
          const clampedIdx = clampWorkflowStepIndex(
            wf.steps.length,
            workflowEngine.getState().currentStepIndex,
          );
          uisfx.play('select');
          this.options.onLaunchStep(wf, step, clampedIdx);
        }
        return;
      }

      const actionBtn = target.closest<HTMLButtonElement>('[data-stepper-action]');
      if (!actionBtn) return;
      const action = actionBtn.dataset.stepperAction;
      const wf = workflowEngine.getActiveWorkflow();

      if (action === 'open-workbench') {
        uisfx.play('click');
        this.options.onOpenWorkbench();
        return;
      }

      if (action === 'close') {
        uisfx.play('popover-close');
        workflowEngine.closeActiveWorkflow();
        this.options.onNotify?.('Closed workflow stepper', 'Progress remains saved in Guided Science Workflows');
        return;
      }

      if (!wf || wf.steps.length === 0) {
        this.sync(workflowEngine.getState());
        return;
      }

      if (action === 'launch-current') {
        const st = workflowEngine.getState();
        const curIdx = clampWorkflowStepIndex(wf.steps.length, st.currentStepIndex);
        const step = workflowEngine.getCurrentStep();
        if (step) {
          uisfx.play('select');
          this.options.onLaunchStep(wf, step, curIdx);
        }
      } else if (action === 'done-next') {
        if (actionBtn.disabled || actionBtn.getAttribute('aria-disabled') === 'true') return;
        const st = workflowEngine.getState();
        const curIdx = clampWorkflowStepIndex(wf.steps.length, st.currentStepIndex);
        const isLast = curIdx >= wf.steps.length - 1;
        const curStep = wf.steps[curIdx];
        if (!curStep) return;
        const curDone = workflowEngine.isStepCompleted(wf.id, curStep.id);
        const allDone = workflowEngine.getCompletedCount(wf.id) >= wf.steps.length;
        if (isLast && curDone && allDone) return;
        uisfx.play('select');
        const res = workflowEngine.markCurrentDoneAndNext();
        if (res.nextStep) {
          this.options.onLaunchStep(wf, res.nextStep, res.nextStepIndex);
        } else if (res.completedWorkflow) {
          this.options.onNotify?.(`Workflow Complete: ${wf.title}`, `${wf.steps.length}/${wf.steps.length} steps finished`);
        }
      } else if (action === 'share-url') {
        const st = workflowEngine.getState();
        const curIdx = clampWorkflowStepIndex(wf.steps.length, st.currentStepIndex);
        const url = buildWorkflowShareUrl(wf.id, curIdx);
        void this.options.onCopyText(url).then((ok) => {
          if (this.destroyed) return;
          uisfx.play(ok ? 'select' : 'click');
          const lbl = actionBtn.querySelector<HTMLElement>('[data-share-lbl]');
          if (lbl && lbl.isConnected) {
            this.clearShareLabelTimer();
            lbl.textContent = ok ? 'Copied ✓' : 'Ready';
            this.shareLabelTimer = window.setTimeout(() => {
              this.shareLabelTimer = null;
              if (!this.destroyed && lbl.isConnected) lbl.textContent = 'Share';
            }, 1600);
          }
          this.options.onNotify?.(
            ok ? 'Copied shareable workflow URL' : 'Workflow deep-link ready',
            `?workflow=${wf.id}&step=${curIdx + 1}`,
          );
        });
      }
    });
  }

  private sync(state: ActiveWorkflowState): void {
    if (this.destroyed) return;
    const wf = workflowEngine.getActiveWorkflow();
    if (!wf || !state.activeWorkflowId || wf.steps.length === 0) {
      this.clearShareLabelTimer();
      this.el.hidden = true;
      this.el.classList.remove('visible');
      this.el.innerHTML = '';
      return;
    }

    const curIdx = clampWorkflowStepIndex(wf.steps.length, state.currentStepIndex);
    const curStep = wf.steps[curIdx];
    if (!curStep) {
      this.clearShareLabelTimer();
      this.el.hidden = true;
      this.el.classList.remove('visible');
      this.el.innerHTML = '';
      return;
    }
    this.clearShareLabelTimer();
    const isLast = curIdx >= wf.steps.length - 1;
    const allDone = workflowEngine.getCompletedCount(wf.id) >= wf.steps.length;
    const curDone = workflowEngine.isStepCompleted(wf.id, curStep.id);

    const pillsHtml = wf.steps
      .map((step, idx) => {
        const done = workflowEngine.isStepCompleted(wf.id, step.id);
        const active = idx === curIdx;
        const cls = [
          'wf-stepper-pill',
          active ? 'is-active' : '',
          done ? 'is-done' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const cleanTitle = step.title.replace(/\$/g, '');
        return `
          <span class="wf-stepper-item" role="listitem">
            <button
              type="button"
              class="${cls}"
              data-stepper-index="${idx}"
              aria-current="${active ? 'step' : 'false'}"
              aria-label="Step ${idx + 1}: ${escapeHtml(cleanTitle)}"
              data-tooltip="Step ${idx + 1}: ${escapeHtml(cleanTitle)} (${escapeHtml(step.labBadge)})"
            >
              <span class="wf-stepper-num mono">${done ? CHECK_MINI_SVG : idx + 1}</span>
              ${active ? `<span class="wf-stepper-step-name">${formatMathHtml(step.shortLabel)}</span>` : ''}
            </button>
            ${idx < wf.steps.length - 1 ? '<span class="wf-stepper-conn" aria-hidden="true"></span>' : ''}
          </span>
        `;
      })
      .join('');

    const completedState = isLast && curDone && allDone;
    const doneNextLabel = completedState
      ? 'Completed ✓'
      : isLast
        ? 'Mark Done ✓'
        : 'Mark Done & Next →';

    this.el.innerHTML = `
      <div class="wf-stepper-inner">
        <button
          type="button"
          class="wf-stepper-brand"
          data-stepper-action="open-workbench"
          data-tooltip="Open Guided Science Workflows gallery"
        >
          <span class="wf-stepper-icon" aria-hidden="true">${iconSvg('history-tree', 13)}</span>
          <span class="wf-stepper-title">${formatMathHtml(wf.title)}</span>
          <span class="wf-stepper-counter mono">Step ${curIdx + 1} of ${wf.steps.length}</span>
        </button>

        <span class="wf-stepper-divider" aria-hidden="true"></span>

        <div class="wf-stepper-pills" role="list" aria-label="Workflow steps">
          ${pillsHtml}
        </div>

        <span class="wf-stepper-divider" aria-hidden="true"></span>

        <div class="wf-stepper-actions">
          <button
            type="button"
            class="wf-stepper-btn wf-stepper-btn-ghost"
            data-stepper-action="launch-current"
            data-tooltip="Open ${escapeHtml(curStep ? curStep.title.replace(/\$/g, '') : 'current step')}"
          >
            <span>Launch Step</span>
          </button>
          <button
            type="button"
            class="wf-stepper-btn wf-stepper-btn-primary${isLast && allDone ? ' is-complete' : ''}"
            data-stepper-action="done-next"
            ${completedState ? 'disabled aria-disabled="true"' : ''}
          >
            <span>${escapeHtml(doneNextLabel)}</span>
          </button>
          <button
            type="button"
            class="wf-stepper-btn wf-stepper-btn-ghost wf-stepper-share-btn"
            data-stepper-action="share-url"
            data-tooltip="Copy shareable deep-link URL"
            aria-label="Copy shareable workflow URL"
          >
            ${SHARE_MINI_SVG}
            <span data-share-lbl>Share</span>
          </button>
          <button
            type="button"
            class="wf-stepper-close"
            data-stepper-action="close"
            data-tooltip="Close workflow stepper"
            aria-label="Close active workflow stepper"
          >
            ${iconSvg('close', 12)}
          </button>
        </div>
      </div>
    `;

    this.el.hidden = false;
    this.el.classList.add('visible');
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearShareLabelTimer();
    this.unsubWorkflow?.();
    this.unsubWorkflow = null;
    this.el.hidden = true;
    this.el.classList.remove('visible');
    this.el.remove();
  }
}
