import '../styles/workflow-workbench-modal.css';
import {
  buildWorkflowShareUrl,
  exportWorkflowPython,
  getWorkflowById,
  SCIENCE_WORKFLOWS,
  WORKFLOW_CATEGORIES,
  workflowEngine,
  type ScienceWorkflowDef,
  type WorkflowCategoryId,
  type WorkflowContextSnapshot,
} from '../state/workflowEngine';
import { escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { bindRovingTablist } from '../lib/rovingTablist';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
import { safeFixed } from '../utils/safeFormat';
export interface WorkflowWorkbenchModalOptions {
  getContext: () => WorkflowContextSnapshot;
  onLaunchWorkflowStep: (workflow: ScienceWorkflowDef, stepIndex: number) => void;
  onCopyText: (text: string) => Promise<boolean>;
  onNotify?: (message: string, sub?: string) => void;
}

const CHEVRON_ARROW_SVG = `
<svg class="wf-flow-arrow" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M3 8h9.5"/>
  <path d="M9.2 4.6L12.6 8l-3.4 3.4"/>
</svg>
`;

const LINK_ICON_SVG = `
<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M6.6 9.4l2.8-2.8"/>
  <path d="M8.8 11.4l-1.5 1.5a2.6 2.6 0 0 1-3.7-3.7l1.5-1.5"/>
  <path d="M7.2 4.6l1.5-1.5a2.6 2.6 0 0 1 3.7 3.7l-1.5 1.5"/>
</svg>
`;

const CHECK_ICON_SVG = `
<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M3.2 8.4l3.1 3.1 6.5-6.8"/>
</svg>
`;

const VALID_WORKFLOW_CATEGORIES = new Set<WorkflowCategoryId>(
  WORKFLOW_CATEGORIES.map((c) => c.id),
);

function clampStepIndex(raw: unknown, length: number): number {
  if (!Number.isFinite(length) || length <= 0) return 0;
  const maxIdx = Math.max(0, Math.trunc(length) - 1);
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return Math.min(maxIdx, Math.max(0, Math.trunc(raw)));
}

function safeErrorText(err: unknown, fallback = 'Action failed'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned;
}

export class WorkflowWorkbenchModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private listenerCleanups: Array<() => void> = [];
  private flashTimers = new Map<HTMLElement, number>();
  private destroyed = false;
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (this.destroyed || typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => bindRovingTablist(tl));
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private openState = false;
  private activeCategory: WorkflowCategoryId = 'all';
  private contextBarEl: HTMLElement | null = null;
  private filterBarEl: HTMLElement | null = null;
  private gridEl: HTMLElement | null = null;
  private activeResumeWrapEl: HTMLElement | null = null;
  private footerMetaEl: HTMLElement | null = null;
  private unsubWorkflow: (() => void) | null = null;

  constructor(private options: WorkflowWorkbenchModalOptions) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop wf-backdrop';
    this.el.setAttribute('data-workflow-workbench', '');
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();

    this.unsubWorkflow = workflowEngine.subscribe(() => {
      if (!this.destroyed && this.openState) {
        this.renderDynamic();
      }
    });
  }

  private listen(
    target: EventTarget | null,
    type: string,
    handler: EventListenerOrEventListenerObject,
  ): void {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler);
    this.listenerCleanups.push(() => {
      if (typeof target.removeEventListener === 'function') {
        target.removeEventListener(type, handler);
      }
    });
  }

  private clearFlashTimers(): void {
    const clear =
      typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
        ? window.clearTimeout.bind(window)
        : clearTimeout;
    for (const timerId of this.flashTimers.values()) {
      clear(timerId);
    }
    this.flashTimers.clear();
  }

  private async runCopyAction(
    btn: HTMLButtonElement,
    text: string,
    okLabel: string,
    fallbackLabel: string,
    okMsg: string,
    fallbackMsg: string,
    sub: string,
  ): Promise<void> {
    if (this.destroyed || !this.openState) return;
    try {
      const ok = await this.options.onCopyText(text);
      if (this.destroyed || !this.openState) return;
      uisfx.play(ok ? 'select' : 'click');
      if (btn.isConnected) {
        this.flashButtonLabel(btn, ok ? okLabel : fallbackLabel);
      }
      this.options.onNotify?.(ok ? okMsg : fallbackMsg, sub);
    } catch (err) {
      if (this.destroyed || !this.openState) return;
      uisfx.play('click');
      if (btn.isConnected) {
        this.flashButtonLabel(btn, 'Copy Failed');
      }
      this.options.onNotify?.('Copy failed', safeErrorText(err, 'Clipboard unavailable'));
    }
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="wf-card" role="dialog" aria-modal="true" aria-labelledby="wf-modal-title">
        <div class="wf-header">
          <div class="wf-header-left">
            <div class="wf-title-row">
              <span class="wf-title-icon" aria-hidden="true">${iconSvg('history-tree', 17)}</span>
              <h2 id="wf-modal-title" class="wf-title">Guided Science Workflows</h2>
              <span class="wf-count-pill mono">${SCIENCE_WORKFLOWS.length} Curated Pipelines</span>
            </div>
            <p class="wf-subtitle" role="status" aria-live="polite">
              Chain specialized astrophysics labs end-to-end while preserving active galaxy, redshift, and sightline context.
            </p>
          </div>
          <button
            type="button"
            class="icon-btn wf-close-btn"
            data-action="close"
            data-cursor="pointer"
            aria-label="Close Guided Science Workflows"
            data-tooltip="Close (Esc)"
          >
            ${iconSvg('close', 15)}
          </button>
        </div>

        <div class="wf-context-strip" data-slot="context-bar" aria-label="Shared studio context"></div>

        <div class="wf-toolbar">
          <div class="wf-filters" data-slot="filter-bar" role="tablist" aria-label="Workflow categories"></div>
          <div class="wf-active-resume" data-slot="active-resume"></div>
        </div>

        <div class="wf-body">
          <div class="wf-grid" id="wf-panel-grid" data-slot="grid" role="tabpanel" aria-labelledby="wf-tab-all">${renderSkeletonCardStack({
            label: 'Loading guided science workflows',
            cards: [
              { titleWidth: 48, lineWidths: [84, 62] },
              { titleWidth: 42, lineWidths: [76, 58] },
            ],
          })}</div>
        </div>

        <div class="wf-footer">
          <span class="wf-footer-meta mono cgs-parts" data-slot="footer-meta">
            <span>Deep-linkable via ?workflow=&lt;id&gt;&amp;step=&lt;n&gt;</span> <span>Progress saved locally</span>
          </span>
          <div class="wf-footer-right">
            <span class="wf-footer-hint">Click any pipeline step node to jump directly into that lab</span>
          </div>
        </div>
      </div>
    `;

    this.contextBarEl = this.el.querySelector('[data-slot="context-bar"]');
    this.filterBarEl = this.el.querySelector('[data-slot="filter-bar"]');
    this.gridEl = this.el.querySelector('[data-slot="grid"]');
    this.activeResumeWrapEl = this.el.querySelector('[data-slot="active-resume"]');
    this.footerMetaEl = this.el.querySelector('[data-slot="footer-meta"]');

    this.listenerCleanups.push(
      bindBackdropClickGuard(this.el, () => {
        if (!this.destroyed) this.close();
      }),
    );

    this.listen(this.el.querySelector('[data-action="close"]'), 'click', () => {
      if (!this.destroyed) this.close();
    });

    this.listen(this.filterBarEl, 'click', (e) => {
      if (this.destroyed) return;
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-wf-cat]');
      if (!btn) return;
      const rawCat = btn.dataset.wfCat ?? '';
      if (!VALID_WORKFLOW_CATEGORIES.has(rawCat as WorkflowCategoryId)) return;
      const cat = rawCat as WorkflowCategoryId;
      if (cat !== this.activeCategory) {
        uisfx.play('click');
        this.activeCategory = cat;
        this.renderFilters();
        this.renderGrid();
      }
    });

    this.listen(this.activeResumeWrapEl, 'click', (e) => {
      if (this.destroyed) return;
      const resumeBtn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-action="resume-active"]');
      if (resumeBtn) {
        const activeWf = workflowEngine.getActiveWorkflow();
        if (!activeWf || activeWf.steps.length === 0) return;
        const stepIdx = clampStepIndex(
          workflowEngine.getState().currentStepIndex,
          activeWf.steps.length,
        );
        uisfx.play('select');
        this.close({ silent: true });
        this.options.onLaunchWorkflowStep(activeWf, stepIdx);
      }
    });

    this.listen(this.gridEl, 'click', (e) => {
      if (this.destroyed) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const stepNode = target.closest<HTMLButtonElement>('[data-wf-step-launch]');
      if (stepNode) {
        const wfId = stepNode.dataset.wfId ?? '';
        const parsedIdx = Number.parseInt(stepNode.dataset.wfStepLaunch ?? '0', 10);
        const wf = getWorkflowById(wfId);
        if (!wf || wf.steps.length === 0) return;
        const stepIdx = clampStepIndex(parsedIdx, wf.steps.length);
        uisfx.play('select');
        this.close({ silent: true });
        this.options.onLaunchWorkflowStep(wf, stepIdx);
        return;
      }

      const actionBtn = target.closest<HTMLButtonElement>('[data-wf-action]');
      if (!actionBtn) return;
      const wfId = actionBtn.dataset.wfId ?? '';
      const action = actionBtn.dataset.wfAction;
      const wf = getWorkflowById(wfId);
      if (!wf) return;

      if (action === 'launch') {
        if (wf.steps.length === 0) return;
        uisfx.play('select');
        const st = workflowEngine.getState();
        const isCurrentActive = st.activeWorkflowId === wf.id;
        const rawStart = isCurrentActive
          ? st.currentStepIndex
          : workflowEngine.getNextIncompleteStepIndex(wf.id);
        const startIdx = clampStepIndex(rawStart, wf.steps.length);
        this.close({ silent: true });
        this.options.onLaunchWorkflowStep(wf, startIdx);
      } else if (action === 'copy-link') {
        const st = workflowEngine.getState();
        const stepIdx =
          st.activeWorkflowId === wf.id
            ? clampStepIndex(st.currentStepIndex, wf.steps.length)
            : 0;
        const url = buildWorkflowShareUrl(wf.id, stepIdx);
        void this.runCopyAction(
          actionBtn,
          url,
          'Copied ✓',
          'Link Ready',
          'Copied shareable workflow link',
          'Workflow link ready',
          `?workflow=${wf.id}&step=${stepIdx + 1}`,
        );
      } else if (action === 'copy-python') {
        let script: string;
        try {
          script = exportWorkflowPython(wf.id, this.options.getContext());
        } catch (err) {
          this.options.onNotify?.('Script export failed', safeErrorText(err, 'Unable to build script'));
          return;
        }
        void this.runCopyAction(
          actionBtn,
          script,
          'Copied .py ✓',
          'Script Ready',
          'Copied Python pipeline script',
          'Python pipeline ready',
          `${wf.title} (${wf.steps.length} steps, cgs_client)`,
        );
      } else if (action === 'reset') {
        uisfx.play('click');
        workflowEngine.resetWorkflowProgress(wf.id);
        this.options.onNotify?.('Reset workflow progress', wf.title);
      }
    });
  }

  private flashButtonLabel(btn: HTMLButtonElement, tempText: string): void {
    if (this.destroyed || !this.openState) return;
    const labelEl = btn.querySelector<HTMLElement>('[data-btn-label]');
    if (!labelEl) return;
    const clear =
      typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
        ? window.clearTimeout.bind(window)
        : clearTimeout;
    const prevTimer = this.flashTimers.get(btn);
    if (prevTimer !== undefined) {
      clear(prevTimer);
      this.flashTimers.delete(btn);
    }
    const orig = labelEl.dataset.origLabel ?? labelEl.textContent ?? '';
    labelEl.dataset.origLabel = orig;
    labelEl.textContent = tempText;
    btn.classList.add('is-copied');
    const schedule =
      typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout.bind(window)
        : setTimeout;
    const timerId = schedule(() => {
      this.flashTimers.delete(btn);
      if (!this.destroyed && this.openState && labelEl.isConnected) {
        labelEl.textContent = orig;
        btn.classList.remove('is-copied');
      }
    }, 1700) as unknown as number;
    this.flashTimers.set(btn, timerId);
  }

  private renderContextBar(): void {
    if (!this.contextBarEl) return;
    const ctx = this.options.getContext?.() ?? null;
    const objectName = ctx?.objectName ? String(ctx.objectName) : '—';
    const scale = ctx?.scale ? String(ctx.scale) : '—';
    const redshift = safeFixed(ctx?.redshift, 2);
    const bKpc = safeFixed(ctx?.bKpc, 1);
    const activeField = ctx?.activeField ? String(ctx.activeField) : '—';
    this.contextBarEl.innerHTML = `
      <span class="wf-ctx-kicker">Shared Context</span>
      <span class="wf-ctx-sep" aria-hidden="true"></span>
      <span class="wf-ctx-item">
        <span class="wf-ctx-lbl">Target</span>
        <strong class="wf-ctx-val">${escapeHtml(objectName)}</strong>
      </span>
      <span class="wf-ctx-sep" aria-hidden="true"></span>
      <span class="wf-ctx-item">
        <span class="wf-ctx-lbl">Scale</span>
        <strong class="wf-ctx-val mono">${escapeHtml(scale)}</strong>
      </span>
      <span class="wf-ctx-sep" aria-hidden="true"></span>
      <span class="wf-ctx-item">
        <span class="wf-ctx-lbl">Redshift</span>
        <strong class="wf-ctx-val mono">z = ${escapeHtml(redshift)}</strong>
      </span>
      <span class="wf-ctx-sep" aria-hidden="true"></span>
      <span class="wf-ctx-item">
        <span class="wf-ctx-lbl">Impact</span>
        <strong class="wf-ctx-val mono">b = ${escapeHtml(bKpc)} kpc</strong>
      </span>
      <span class="wf-ctx-sep" aria-hidden="true"></span>
      <span class="wf-ctx-item">
        <span class="wf-ctx-lbl">Field</span>
        <strong class="wf-ctx-val mono">${escapeHtml(activeField)}</strong>
      </span>
    `;
  }

  private renderFilters(): void {
    if (!this.filterBarEl) return;
    const counts: Record<WorkflowCategoryId, number> = {
      all: SCIENCE_WORKFLOWS.length,
      'cgm-galaxies': SCIENCE_WORKFLOWS.filter((w) => w.category === 'cgm-galaxies').length,
      'stars-planets': SCIENCE_WORKFLOWS.filter((w) => w.category === 'stars-planets').length,
      'compact-high-energy': SCIENCE_WORKFLOWS.filter((w) => w.category === 'compact-high-energy').length,
      'cosmology-scale': SCIENCE_WORKFLOWS.filter((w) => w.category === 'cosmology-scale').length,
    };

    const existingTabs = Array.from(
      this.filterBarEl.querySelectorAll<HTMLButtonElement>('[data-wf-cat]'),
    );
    if (existingTabs.length === WORKFLOW_CATEGORIES.length) {
      for (const btn of existingTabs) {
        const catId = btn.dataset.wfCat as WorkflowCategoryId;
        const active = catId === this.activeCategory;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
        btn.tabIndex = active ? 0 : -1;
        btn.setAttribute('tabindex', active ? '0' : '-1');
        const countEl = btn.querySelector<HTMLElement>('.wf-filter-count');
        if (countEl && catId in counts) {
          countEl.textContent = String(counts[catId]);
        }
      }
      this.gridEl?.setAttribute('aria-labelledby', `wf-tab-${this.activeCategory}`);
      return;
    }

    this.filterBarEl.innerHTML = WORKFLOW_CATEGORIES.map((cat) => {
      const active = cat.id === this.activeCategory;
      return `
        <button
          type="button"
          id="wf-tab-${escapeHtml(cat.id)}"
          class="wf-filter-pill${active ? ' active' : ''}"
          role="tab"
          tabindex="${active ? '0' : '-1'}"
          aria-selected="${active ? 'true' : 'false'}"
          aria-controls="wf-panel-grid"
          data-wf-cat="${cat.id}"
          data-cursor="pointer"
        >
          <span>${escapeHtml(cat.label)}</span>
          <span class="wf-filter-count mono">${counts[cat.id]}</span>
        </button>
      `;
    }).join('');
    this.gridEl?.setAttribute('aria-labelledby', `wf-tab-${this.activeCategory}`);
  }

  private renderActiveResume(): void {
    if (!this.activeResumeWrapEl) return;
    const activeWf = workflowEngine.getActiveWorkflow();
    if (!activeWf || activeWf.steps.length === 0) {
      this.activeResumeWrapEl.innerHTML = '';
      return;
    }
    const st = workflowEngine.getState();
    const safeIdx = clampStepIndex(st.currentStepIndex, activeWf.steps.length);
    const stepNum = safeIdx + 1;
    this.activeResumeWrapEl.innerHTML = `
      <button type="button" class="wf-resume-pill" data-action="resume-active" data-cursor="pointer">
        <span class="wf-resume-dot" aria-hidden="true"></span>
        <span>Active: ${escapeHtml(activeWf.title)}</span>
        <span class="wf-resume-step mono">Step ${stepNum}/${activeWf.steps.length}</span>
        <span aria-hidden="true">→</span>
      </button>
    `;
  }

  private renderGrid(): void {
    if (!this.gridEl) return;
    this.clearFlashTimers();
    const st = workflowEngine.getState();
    const visible =
      this.activeCategory === 'all'
        ? SCIENCE_WORKFLOWS
        : SCIENCE_WORKFLOWS.filter((w) => w.category === this.activeCategory);

    this.gridEl.innerHTML = visible
      .map((wf) => {
        const doneCount = Math.max(0, workflowEngine.getCompletedCount(wf.id));
        const total = wf.steps.length;
        const isComplete = total > 0 && doneCount >= total;
        const isActive = st.activeWorkflowId === wf.id;
        const hasProgress = doneCount > 0 && !isComplete;
        const activeStepIdx = isActive && total > 0 ? clampStepIndex(st.currentStepIndex, total) : -1;

        const progressLabel = isComplete
          ? `Complete (${total}/${total})`
          : doneCount > 0
            ? `${doneCount}/${total} done`
            : `${total} steps`;

        const progressClass = isComplete
          ? 'wf-progress-pill is-complete'
          : doneCount > 0
            ? 'wf-progress-pill is-partial'
            : 'wf-progress-pill';

        const primaryLabel = isActive
          ? `Resume Step ${Math.max(1, activeStepIdx + 1)} →`
          : hasProgress
            ? `Resume (${doneCount}/${total}) →`
            : isComplete
              ? 'Re-run Workflow →'
              : 'Launch Workflow →';

        const flowHtml = wf.steps
          .map((step, idx) => {
            const completed = workflowEngine.isStepCompleted(wf.id, step.id);
            const current = isActive && idx === activeStepIdx;
            const nodeCls = [
              'wf-step-node',
              completed ? 'is-done' : '',
              current ? 'is-current' : '',
            ]
              .filter(Boolean)
              .join(' ');

            return `
              <span class="wf-flow-item" role="listitem">
                <button
                  type="button"
                  class="${nodeCls}"
                  data-wf-id="${escapeHtml(wf.id)}"
                  data-wf-step-launch="${idx}"
                  data-cursor="pointer"
                  data-tooltip="Jump to Step ${idx + 1}: ${escapeHtml(step.title.replace(/\$/g, ''))} — ${escapeHtml(step.description.replace(/\$/g, ''))}"
                >
                  <span class="wf-step-idx mono">${completed ? CHECK_ICON_SVG : idx + 1}</span>
                  <span class="wf-step-meta">
                    <span class="wf-step-label">${formatMathHtml(step.shortLabel)}</span>
                    <span class="wf-step-badge mono">${formatMathHtml(step.labBadge)}</span>
                  </span>
                </button>
                ${idx < wf.steps.length - 1 ? CHEVRON_ARROW_SVG : ''}
              </span>
            `;
          })
          .join('');

        return `
          <article class="wf-pipeline-card${isActive ? ' is-active' : ''}" data-wf-card="${escapeHtml(wf.id)}">
            <div class="wf-card-top">
              <div class="wf-card-badges">
                <span class="wf-scale-badge wf-scale-${wf.targetScale.toLowerCase()} mono">${escapeHtml(wf.targetScale)}</span>
                <span class="wf-time-badge mono">~${wf.estimatedMinutes} min</span>
                ${isActive ? '<span class="wf-live-badge">Active</span>' : ''}
              </div>
              <div class="wf-card-progress-wrap">
                <span class="${progressClass} mono">${escapeHtml(progressLabel)}</span>
                ${
                  doneCount > 0
                    ? `<button type="button" class="wf-reset-link" data-wf-id="${escapeHtml(wf.id)}" data-wf-action="reset" data-cursor="pointer" data-tooltip="Reset completion progress">Reset</button>`
                    : ''
                }
              </div>
            </div>

            <h3 class="wf-card-title">${formatMathHtml(wf.title)}</h3>
            <p class="wf-card-goal">${formatMathHtml(wf.scientificGoal)}</p>

            <div class="wf-flow-diagram" role="list" aria-label="${escapeHtml(wf.title)} steps">
              ${flowHtml}
            </div>

            <div class="wf-card-context">
              <span class="wf-card-context-lbl">Shared context:</span>
              <span class="wf-card-context-text">${formatMathHtml(wf.sharedContextSummary)}</span>
            </div>
            <div class="wf-card-context">
              <span class="wf-card-context-lbl">Key refs:</span>
              <span class="wf-card-context-text">${escapeHtml(wf.citations.join('; '))}</span>
            </div>

            <div class="wf-card-actions">
              <button
                type="button"
                class="wf-btn wf-btn-primary"
                data-wf-id="${escapeHtml(wf.id)}"
                data-wf-action="launch"
                data-cursor="pointer"
              >
                <span>${escapeHtml(primaryLabel)}</span>
              </button>
              <button
                type="button"
                class="wf-btn wf-btn-secondary"
                data-wf-id="${escapeHtml(wf.id)}"
                data-wf-action="copy-link"
                data-cursor="pointer"
                data-tooltip="Copy shareable deep-link URL (?workflow=${escapeHtml(wf.id)})"
              >
                ${LINK_ICON_SVG}
                <span data-btn-label>Copy Link</span>
              </button>
              <button
                type="button"
                class="wf-btn wf-btn-secondary"
                data-wf-id="${escapeHtml(wf.id)}"
                data-wf-action="copy-python"
                data-cursor="pointer"
                data-tooltip="Copy reproducible Python cgs_client pipeline script"
              >
                ${iconSvg('terminal', 13)}
                <span data-btn-label>Python Script</span>
              </button>
            </div>
          </article>
        `;
      })
      .join('');

    const totalCompletedSteps = SCIENCE_WORKFLOWS.reduce(
      (acc, w) => acc + workflowEngine.getCompletedCount(w.id),
      0,
    );
    const totalAllSteps = SCIENCE_WORKFLOWS.reduce((acc, w) => acc + w.steps.length, 0);
    if (this.footerMetaEl) {
      this.footerMetaEl.textContent = `Deep-linkable via ?workflow=<id>&step=<n>; ${totalCompletedSteps}/${totalAllSteps} total steps completed across ${SCIENCE_WORKFLOWS.length} pipelines`;
    }
  }

  private renderDynamic(): void {
    if (this.destroyed) return;
    this.renderContextBar();
    this.renderFilters();
    this.renderActiveResume();
    this.renderGrid();
  }

  open(): void {
    if (this.destroyed) return;
    const wasOpen = this.openState;
    this.openState = true;
    this.renderDynamic();
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    if (!wasOpen) {
      uisfx.play('popover-open');
    }
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.clearFlashTimers();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!this.openState) return;
    this.openState = false;
    if (!opts?.silent) {
      uisfx.play('popover-close');
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unsubWorkflow?.();
    this.unsubWorkflow = null;
    this.clearFlashTimers();
    this._unbindRovingTablists();
    for (const cleanup of this.listenerCleanups) cleanup();
    this.listenerCleanups = [];
    this.close({ silent: true });
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.el.remove();
  }
}
