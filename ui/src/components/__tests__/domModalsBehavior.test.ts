import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { ModalManager } from '../../state/modalManager';
import { createLazyModal, type ModalHandle } from '../../lib/lazyModal';
import { AskChatDrawer, appendMarkdownParagraph } from '../AskChatDrawer';
import { SettingsModal } from '../SettingsModal';
import { LabsHubModal } from '../LabsHubModal';
import { ScaleLadderModal } from '../ScaleLadderModal';
import { WorkflowWorkbenchModal } from '../WorkflowWorkbenchModal';
import { workflowEngine } from '../../state/workflowEngine';
import { GalapyToolkitModal } from '../GalapyToolkitModal';
import { BlindFinderModal } from '../BlindFinderModal';
import { ProjectBundleModal } from '../ProjectBundleModal';
import { sanitizeProjectBundle } from '../../lib/projectBundle';

class FakeManagedModal implements ModalHandle {
  readonly el: HTMLElement;
  openCount = 0;
  closeCount = 0;
  private openState = false;

  constructor(doc: Document, id: string) {
    this.el = doc.createElement('div');
    this.el.dataset.fakeModal = id;
    this.el.setAttribute('aria-hidden', 'true');
  }

  open(): void {
    this.openState = true;
    this.openCount += 1;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
  }

  close(): void {
    this.openState = false;
    this.closeCount += 1;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
  }

  isOpen(): boolean {
    return this.openState;
  }
}

describe('Interactive Modal & Drawer DOM behavior (happy-dom)', () => {
  it('ModalManager + createLazyModal enforces lazy DOM mount, mutual exclusion, nonExclusive drawers, and LIFO Escape', async () => {
    await withDom(async ({ document }) => {
      const modalManager = new ModalManager();
      const openerBtn = document.createElement('button');
      openerBtn.type = 'button';
      document.body.appendChild(openerBtn);
      openerBtn.focus();

      let loadCountA = 0;
      const modalA = createLazyModal(
        'modalA',
        async () => {
          loadCountA += 1;
          return { Modal: FakeManagedModal };
        },
        (mod) => new mod.Modal(document, 'A'),
        { modalManager, mountRoot: document.body },
      );

      const modalB = createLazyModal(
        'modalB',
        async () => ({ Modal: FakeManagedModal }),
        (mod) => new mod.Modal(document, 'B'),
        { modalManager, mountRoot: document.body },
      );

      const drawer = createLazyModal(
        'drawer',
        async () => ({ Modal: FakeManagedModal }),
        (mod) => new mod.Modal(document, 'drawer'),
        { modalManager, mountRoot: document.body, nonExclusive: true },
      );

      assert.equal(modalA.isLoaded(), false);
      assert.equal(document.querySelector('[data-fake-modal="A"]'), null);

      const instA = await modalA.open();
      assert.ok(instA);
      assert.equal(loadCountA, 1);
      assert.equal(modalA.isLoaded(), true);
      assert.equal(modalA.isOpen(), true);
      assert.ok(document.querySelector('[data-fake-modal="A"]')?.isConnected);

      // Opening nonExclusive drawer must keep exclusive modalA open
      await drawer.open();
      assert.equal(modalA.isOpen(), true);
      assert.equal(drawer.isOpen(), true);

      // Opening exclusive modalB must silently close exclusive modalA, leaving drawer open
      await modalB.open();
      assert.equal(modalB.isOpen(), true);
      assert.equal(modalA.isOpen(), false);
      assert.equal(drawer.isOpen(), true);

      // LIFO Escape dismisses topmost (modalB) first, then drawer, then restores opener focus
      assert.equal(modalManager.dismissTopOnEscape(), true);
      assert.equal(modalB.isOpen(), false);
      assert.equal(drawer.isOpen(), true);

      assert.equal(modalManager.dismissTopOnEscape(), true);
      assert.equal(drawer.isOpen(), false);
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(document.activeElement, openerBtn);
    });
  });

  it('AskChatDrawer renders fenced code blocks XSS-safely, opens/closes cleanly, and aborts in-flight fetch on close', async () => {
    await withDom(async ({ document }) => {
      // 1. Direct DOM verification of appendMarkdownParagraph XSS safety
      const container = document.createElement('div');
      appendMarkdownParagraph(
        container,
        '```python\nprint("<script>alert(1)</script>")\n```',
      );
      const pre = container.querySelector('pre');
      const code = container.querySelector('code.ask-msg-code-block');
      assert.ok(pre && code, 'Fenced block must render <pre><code class="ask-msg-code-block">');
      assert.equal(container.querySelectorAll('script').length, 0, 'Must never inject executable <script>');
      assert.equal(code.textContent, 'print("<script>alert(1)</script>")');

      // 2. AskChatDrawer open/close + abort active fetch turn
      let abortedObserved = false;

      const mockFetch = ((url: string, init?: RequestInit) => {
        if (String(url).includes('/api/chat/status')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ ok: true, enabled: true, mode: 'direct', provider: 'anthropic' }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            abortedObserved = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }) as typeof fetch;

      const drawer = new AskChatDrawer({
        getContext: () => ({
          scale: 'CGM',
          galaxyName: 'Subhalo 488530',
          suite: 'TNG50-1',
          redshift: 0,
          bKpc: 69,
          activeTab: 'spectra',
          topIons: [{ name: 'OVI', logN: 14.3 }],
        }),
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: mockFetch,
      });
      document.body.appendChild(drawer.el);

      try {
        drawer.open();
        assert.equal(drawer.isOpen(), true);
        assert.equal(drawer.el.getAttribute('aria-hidden'), 'false');

        // Let the initial /api/chat/status probe settle so remoteAvailable = true
        await new Promise((r) => setTimeout(r, 20));

        const starterBtns = drawer.el.querySelectorAll<HTMLButtonElement>('.ask-chips button');
        assert.equal(starterBtns.length, 3, 'Expected 3 context-aware starter prompt buttons');

        const input = drawer.el.querySelector<HTMLTextAreaElement>('[data-ask-input]');
        const form = drawer.el.querySelector<HTMLFormElement>('form');
        assert.ok(input && form);
        input.value = 'Explain O VI absorption';
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

        await new Promise((r) => setTimeout(r, 25));
        drawer.close();
        assert.equal(drawer.isOpen(), false);
        assert.equal(abortedObserved, true, 'close() must abort the in-flight remote fetch signal');
      } finally {
        drawer.destroy();
      }
    });
  });

  it('SettingsModal switches section tabs and updates ARIA state in DOM', async () => {
    await withDom(({ document }) => {
      const modal = new SettingsModal({});
      document.body.appendChild(modal.el);
      try {
        modal.open('appearance');
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        const spectraTab = modal.el.querySelector<HTMLButtonElement>('[data-settings-nav="spectra"]');
        const appearanceTab = modal.el.querySelector<HTMLButtonElement>('[data-settings-nav="appearance"]');
        assert.ok(spectraTab && appearanceTab);
        assert.equal(appearanceTab.getAttribute('aria-selected'), 'true');

        spectraTab.click();
        assert.equal(spectraTab.getAttribute('aria-selected'), 'true');
        assert.equal(appearanceTab.getAttribute('aria-selected'), 'false');

        const spectraPanel = modal.el.querySelector<HTMLElement>('#cgs-settings-panel-spectra');
        assert.ok(spectraPanel);
        assert.equal(spectraPanel.hidden, false);

        modal.close();
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
      } finally {
        modal.destroy();
      }
    });
  });

  it('LabsHubModal filters catalog cards by category tab and search query in DOM', async () => {
    await withDom(({ document }) => {
      const modal = new LabsHubModal({});
      document.body.appendChild(modal.el);
      try {
        modal.open();
        assert.equal(modal.isOpen(), true);

        const allCardsCount = modal.el.querySelectorAll('.labs-hub-card').length;
        assert.ok(allCardsCount > 10, `Expected > 10 lab cards, got ${allCardsCount}`);

        const searchInput = modal.el.querySelector<HTMLInputElement>('[data-slot="search"]');
        assert.ok(searchInput);
        searchInput.value = 'Voigt';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));

        const filteredCount = modal.el.querySelectorAll('.labs-hub-card').length;
        assert.ok(filteredCount >= 1 && filteredCount < allCardsCount);

        searchInput.value = 'zzznonexistentxyz123';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(modal.el.querySelectorAll('.labs-hub-card').length, 0);

        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(modal.el.querySelectorAll('.labs-hub-card').length, allCardsCount);

        // Category tab switching
        const specTab = modal.el.querySelector<HTMLButtonElement>('button[role="tab"][data-category="cgm-spectroscopy"]');
        assert.ok(specTab);
        specTab.click();
        assert.equal(specTab.getAttribute('aria-selected'), 'true');
        const specCount = modal.el.querySelectorAll('.labs-hub-card').length;
        assert.ok(specCount >= 1 && specCount < allCardsCount);
      } finally {
        modal.destroy();
      }
    });
  });

  it('ScaleLadderModal scrubs scales and launches ExoplanetSpecModal, and WorkflowWorkbenchModal filters 10 workflows', async () => {
    await withDom(({ window, document }) => {
      const launchedLabs: string[] = [];
      const jumpedScales: string[] = [];
      const notifications: Array<{ msg: string; sub?: string }> = [];
      const ladder = new ScaleLadderModal({
        onLaunchLab: (action) => launchedLabs.push(action),
        onJumpScale: (scale) => jumpedScales.push(scale),
        onNotify: (msg, sub) => notifications.push({ msg, sub }),
      });
      document.body.appendChild(ladder.el);

      const launchedSteps: string[] = [];
      const workbench = new WorkflowWorkbenchModal({
        getContext: () => ({
          objectId: 'tng50-488530',
          objectName: 'Subhalo 488530',
          scale: 'CGM',
          suite: 'TNG50-1',
          redshift: 0,
          bKpc: 69,
          activeField: 'nH',
        }),
        onLaunchWorkflowStep: (wf, stepIdx) => launchedSteps.push(`${wf.id}:${stepIdx}`),
        onCopyText: async () => true,
      });
      document.body.appendChild(workbench.el);

      try {
        ladder.open();
        assert.equal(ladder.isOpen(), true);
        const rungs = Array.from(ladder.el.querySelectorAll<HTMLButtonElement>('[data-rung-id]'));
        assert.equal(rungs.length, 8);
        for (const r of rungs) {
          assert.equal(r.getAttribute('role'), 'tab');
          assert.ok(r.getAttribute('tabindex') === '0' || r.getAttribute('tabindex') === '-1');
        }

        // ArrowRight / ArrowLeft / Home / End roving tablist navigation on .sl-nodes-bar
        const cgmTab = ladder.el.querySelector<HTMLButtonElement>('button[data-rung-id="cgm"]')!;
        const icmTab = ladder.el.querySelector<HTMLButtonElement>('button[data-rung-id="icm"]')!;
        const exoTab = ladder.el.querySelector<HTMLButtonElement>('button[data-rung-id="exoplanets"]')!;
        const webTab = ladder.el.querySelector<HTMLButtonElement>('button[data-rung-id="cosmicweb"]')!;
        assert.equal(cgmTab.getAttribute('aria-selected'), 'true');
        assert.equal(cgmTab.tabIndex, 0);

        cgmTab.focus();
        cgmTab.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, icmTab);
        assert.equal(icmTab.getAttribute('aria-selected'), 'true');
        assert.equal(icmTab.tabIndex, 0);
        assert.equal(cgmTab.tabIndex, -1);

        icmTab.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, cgmTab);

        cgmTab.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, webTab);
        assert.equal(webTab.getAttribute('aria-selected'), 'true');

        webTab.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, exoTab);
        assert.equal(exoTab.getAttribute('aria-selected'), 'true');

        // Scrubbing within the same rung must NOT rebuild detailColEl (avoids aria-live spam)
        const detailCol = ladder.el.querySelector<HTMLElement>('[data-slot="detail-col"]')!;
        const detailChildBefore = detailCol.firstElementChild;
        const primaryBefore = ladder.el.querySelector('[data-slot="readout-primary"]')?.textContent ?? '';
        const scrubber = ladder.el.querySelector<HTMLInputElement>('input[data-slot="scrubber"]');
        assert.ok(scrubber);
        scrubber.value = '-8.5';
        scrubber.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(
          detailCol.firstElementChild,
          detailChildBefore,
          'Scrubbing within the same rung must not rebuild detailColEl',
        );

        // Scrubbing into a different rung updates readout and detailColEl
        scrubber.value = '-3.5';
        scrubber.dispatchEvent(new Event('input', { bubbles: true }));
        const primaryAfter = ladder.el.querySelector('[data-slot="readout-primary"]')?.textContent ?? '';
        assert.notEqual(primaryAfter, primaryBefore);
        assert.notEqual(detailCol.firstElementChild, detailChildBefore);

        // Jumping to a 3D workbench scale fires onJumpScale and onNotify
        const cgmRung = ladder.el.querySelector<HTMLButtonElement>('button[data-rung-id="cgm"]')!;
        cgmRung.click();
        const jumpBtn = ladder.el.querySelector<HTMLButtonElement>('button[data-jump-scale="CGM"]');
        assert.ok(jumpBtn);
        jumpBtn.click();
        assert.deepEqual(jumpedScales, ['CGM']);
        assert.equal(notifications.length, 1);
        assert.match(notifications[0].msg, /CGM/);
        assert.equal(ladder.isOpen(), false);

        // Re-open, select exoplanets, and launch ExoplanetSpecModal
        ladder.open();
        const exoRung = ladder.el.querySelector<HTMLButtonElement>('button[data-rung-id="exoplanets"]');
        assert.ok(exoRung);
        exoRung.click();
        const exoLaunchBtn = ladder.el.querySelector<HTMLButtonElement>('button[data-launch-action="exoplanetSpec"]');
        assert.ok(exoLaunchBtn);
        exoLaunchBtn.click();
        assert.deepEqual(launchedLabs, ['exoplanetSpec']);
        ladder.close();

        workbench.open();
        assert.equal(workbench.isOpen(), true);
        assert.equal(workbench.el.querySelectorAll('[data-wf-cat]').length, 5);
        assert.equal(workbench.el.querySelectorAll('[data-wf-card]').length, 10);

        const launchBtn = workbench.el.querySelector<HTMLButtonElement>('button[data-wf-action="launch"]');
        assert.ok(launchBtn);
        launchBtn.click();
        assert.equal(launchedSteps.length, 1);
        workbench.close();
      } finally {
        ladder.destroy();
        workbench.destroy();
      }
    });
  });

  it('ScaleLadderModal skips continuous requestAnimationFrame loop when prefers-reduced-motion: reduce is active', async () => {
    await withDom(({ window, document }) => {
      const origMatchMedia = window.matchMedia.bind(window);
      const origRaf = globalThis.requestAnimationFrame;
      const queuedCbs: FrameRequestCallback[] = [];
      (window as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia = ((q: string) => ({
        matches: q.includes('prefers-reduced-motion'),
        media: q,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as (q: string) => MediaQueryList;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        queuedCbs.push(cb);
        return queuedCbs.length;
      }) as typeof requestAnimationFrame;

      const ladder = new ScaleLadderModal({ onLaunchLab: () => {} });
      document.body.appendChild(ladder.el);
      try {
        ladder.open();
        assert.equal(
          (ladder as unknown as { rafId: number | null }).rafId,
          null,
          'Reduced-motion mode must not schedule a continuous ScaleLadderModal RAF handle',
        );
        // Drain any one-shot focus-trap RAF and verify no animation loop re-queues RAF frames
        const initialCount = queuedCbs.length;
        for (let i = 0; i < initialCount; i++) {
          queuedCbs[i](16);
        }
        assert.equal(
          queuedCbs.length,
          initialCount,
          'Reduced-motion mode must not reschedule animation RAF frames',
        );
        ladder.close();
      } finally {
        ladder.destroy();
        (window as unknown as { matchMedia: typeof window.matchMedia }).matchMedia = origMatchMedia;
        globalThis.requestAnimationFrame = origRaf;
      }
    });
  });

  it('GalapyToolkitModal, BlindFinderModal, and ProjectBundleModal switch tabs and manage ARIA states in DOM', async () => {
    await withDom(async ({ document }) => {
      const g = globalThis as Record<string, unknown>;
      const origFetch = g.fetch;
      g.fetch = (() =>
        Promise.resolve(
          new Response(JSON.stringify({ ok: false }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          }),
        )) as typeof fetch;

      const galapy = new GalapyToolkitModal({});
      const blindFinder = new BlindFinderModal({});
      const projectBundle = new ProjectBundleModal({
        captureCurrentBundle: () => sanitizeProjectBundle({}).bundle,
        applyProjectBundle: () => {},
        onCopyText: async () => true,
      });
      document.body.appendChild(blindFinder.el);
      document.body.appendChild(projectBundle.el);

      try {
        // 1. GalapyToolkitModal opens, injects style tag, switches tabs via aria-selected
        galapy.open();
        assert.ok(document.getElementById('galapy-toolkit-modal-styles'));
        assert.equal(galapy.el.getAttribute('aria-hidden'), 'false');
        const gpPhotoTab = galapy.el.querySelector<HTMLButtonElement>('[role="tab"][data-tab="photometry"]');
        const gpSedTab = galapy.el.querySelector<HTMLButtonElement>('[role="tab"][data-tab="sed"]');
        assert.ok(gpPhotoTab && gpSedTab);
        gpPhotoTab.click();
        assert.equal(gpPhotoTab.getAttribute('aria-selected'), 'true');
        assert.equal(gpSedTab.getAttribute('aria-selected'), 'false');
        galapy.close();
        assert.equal(galapy.el.getAttribute('aria-hidden'), 'true');

        // 2. BlindFinderModal opens, switches tabs, closes cleanly
        blindFinder.open();
        assert.equal(blindFinder.isOpen(), true);
        assert.equal(blindFinder.el.getAttribute('aria-hidden'), 'false');
        const bfRankerTab = blindFinder.el.querySelector<HTMLButtonElement>('[role="tab"][data-tab="ranker"]');
        assert.ok(bfRankerTab);
        bfRankerTab.click();
        assert.equal(bfRankerTab.getAttribute('aria-selected'), 'true');
        blindFinder.close();
        assert.equal(blindFinder.isOpen(), false);
        assert.equal(blindFinder.el.getAttribute('aria-hidden'), 'true');

        // 3. ProjectBundleModal opens, switches tabs, closes cleanly
        projectBundle.open('save-restore');
        assert.equal(projectBundle.isOpen(), true);
        const pbReproTab = projectBundle.el.querySelector<HTMLButtonElement>('[role="tab"][data-pb-tab="reproducibility"]');
        assert.ok(pbReproTab);
        pbReproTab.click();
        assert.equal(pbReproTab.getAttribute('aria-selected'), 'true');
        projectBundle.close();
        assert.equal(projectBundle.isOpen(), false);
      } finally {
        galapy.destroy();
        blindFinder.destroy();
        projectBundle.destroy();
        g.fetch = origFetch;
      }
    });
  });

  it('WorkflowWorkbenchModal preserves category tab focus and roving tabindex on ArrowRight/ArrowLeft/Home/End, enforces role="listitem", and exercises copy/reset/resume flows', async () => {
    await withDom(async ({ window, document }) => {
      const copied: string[] = [];
      const launched: string[] = [];
      const notices: Array<{ msg: string; sub?: string }> = [];
      workflowEngine.closeActiveWorkflow();
      workflowEngine.resetWorkflowProgress('cgm-absorber-paper');

      const workbench = new WorkflowWorkbenchModal({
        getContext: () => ({
          objectId: 'tng50-488530',
          objectName: 'TNG50-1 #488530',
          scale: 'CGM',
          suite: 'IllustrisTNG',
          redshift: 0.2,
          bKpc: 45,
          activeField: 'nH',
          apiBase: 'http://127.0.0.1:8795',
        }),
        onLaunchWorkflowStep: (wf, stepIdx) => launched.push(`${wf.id}:${stepIdx}`),
        onCopyText: async (text) => {
          copied.push(text);
          return true;
        },
        onNotify: (msg, sub) => notices.push({ msg, sub }),
      });
      document.body.appendChild(workbench.el);

      try {
        assert.equal(workbench.el.getAttribute('aria-hidden'), 'true');
        workbench.open();
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(workbench.isOpen(), true);
        assert.equal(workbench.el.getAttribute('aria-hidden'), 'false');
        assert.ok(
          workbench.el.contains(document.activeElement),
          'WorkflowWorkbenchModal.open() must focus an element inside the dialog after rendering',
        );

        // 1. Category tablist roving tabindex + DOM preservation on ArrowRight / ArrowLeft / End / Home
        const getTabs = () =>
          Array.from(workbench.el.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]'));
        const initialTabs = getTabs();
        assert.equal(initialTabs.length, 5);
        assert.equal(initialTabs[0].getAttribute('tabindex'), '0');
        assert.equal(initialTabs[1].getAttribute('tabindex'), '-1');

        const allTab = initialTabs[0];
        const cgmTab = initialTabs[1];
        const cosmoTab = initialTabs[4];
        allTab.focus();
        allTab.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );

        assert.strictEqual(getTabs()[1], cgmTab, 'tab DOM nodes must be updated in-place, not recreated');
        assert.strictEqual(document.activeElement, cgmTab, 'focus must stay on newly selected category tab');
        assert.equal(cgmTab.getAttribute('aria-selected'), 'true');
        assert.equal(cgmTab.getAttribute('tabindex'), '0');
        assert.equal(allTab.getAttribute('tabindex'), '-1');
        assert.equal(
          getTabs().filter((t) => t.getAttribute('tabindex') === '0').length,
          1,
          'exactly one tab must have tabindex="0"',
        );
        assert.equal(workbench.el.querySelectorAll('[data-wf-card]').length, 4);

        cgmTab.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.strictEqual(document.activeElement, cosmoTab);
        assert.equal(cosmoTab.getAttribute('aria-selected'), 'true');
        assert.equal(workbench.el.querySelectorAll('[data-wf-card]').length, 2);

        cosmoTab.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.strictEqual(document.activeElement, allTab);
        assert.equal(workbench.el.querySelectorAll('[data-wf-card]').length, 10);

        // 2. role="list" containers contain role="listitem" children matching steps
        const flowLists = Array.from(workbench.el.querySelectorAll<HTMLElement>('.wf-flow-diagram[role="list"]'));
        assert.equal(flowLists.length, 10);
        for (const listEl of flowLists) {
          const directNonItem = Array.from(listEl.children).filter(
            (child) => child.getAttribute('role') !== 'listitem',
          );
          assert.equal(directNonItem.length, 0, 'all children of role="list" must have role="listitem"');
          assert.ok(listEl.querySelectorAll('[role="listitem"]').length >= 3);
        }

        // 3. copy-link and copy-python actions
        const copyLinkBtn = workbench.el.querySelector<HTMLButtonElement>(
          '[data-wf-id="cgm-absorber-paper"][data-wf-action="copy-link"]',
        );
        assert.ok(copyLinkBtn);
        copyLinkBtn.click();
        await new Promise((r) => setTimeout(r, 0));
        assert.ok(copied.some((c) => c.includes('workflow=cgm-absorber-paper')));

        const copyPyBtn = workbench.el.querySelector<HTMLButtonElement>(
          '[data-wf-id="cgm-absorber-paper"][data-wf-action="copy-python"]',
        );
        assert.ok(copyPyBtn);
        copyPyBtn.click();
        await new Promise((r) => setTimeout(r, 0));
        const pyScript = copied.find((c) => c.includes('from cgs_client import CgsClient'));
        assert.ok(pyScript, 'copy-python must export script importing CgsClient');
        assert.equal(pyScript.includes('StudioClient'), false);

        // 4. resume-active and reset progress
        workflowEngine.startWorkflow('cgm-absorber-paper', 1);
        workflowEngine.markStepCompleted('cgm-absorber-paper', 'cast-spectra');
        const resumeBtn = workbench.el.querySelector<HTMLButtonElement>('[data-action="resume-active"]');
        assert.ok(resumeBtn, 'resume-active pill must appear when a workflow is active');
        resumeBtn.click();
        assert.equal(launched.includes('cgm-absorber-paper:1'), true);
        assert.equal(workbench.isOpen(), false);

        workbench.open();
        const resetBtn = workbench.el.querySelector<HTMLButtonElement>(
          '[data-wf-id="cgm-absorber-paper"][data-wf-action="reset"]',
        );
        assert.ok(resetBtn);
        resetBtn.click();
        assert.equal(workflowEngine.getCompletedCount('cgm-absorber-paper'), 0);
        assert.ok(notices.some((n) => n.msg === 'Reset workflow progress'));

        // 5. Escape closes WorkflowWorkbenchModal standalone and restores aria-hidden="true"
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(workbench.isOpen(), false);
        assert.equal(workbench.el.getAttribute('aria-hidden'), 'true');
      } finally {
        workflowEngine.closeActiveWorkflow();
        workbench.destroy();
      }
    });
  });
});
