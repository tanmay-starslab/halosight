import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { createLazyModal, type ModalHandle } from '../../lib/lazyModal';
import {
  getModalFocusableElements,
  installDocumentModalFocusTrap,
  isElementFocusable,
  ModalFocusTrap,
} from '../../lib/modalFocusTrap';
import { installDelegatedRovingTablist } from '../../lib/rovingTablist';
import { ModalManager } from '../../state/modalManager';
import { settingsStore } from '../../state/settings';
import { TopHeader, type TopHeaderActions } from '../TopHeader';
import { LabsHubModal } from '../LabsHubModal';
import { ArchiveCollectorModal } from '../ArchiveCollectorModal';
import { AgamaToolkitModal } from '../AgamaToolkitModal';
import { ExportModal } from '../ExportModal';
import { BayesianAbsorberModal } from '../BayesianAbsorberModal';
import { DspsToolkitModal } from '../DspsToolkitModal';
import { UpstreamSedWorkbenchModal } from '../UpstreamSedWorkbenchModal';
import { Viewport3D } from '../Viewport3D';
import { ScaleRail } from '../ScaleRail';
import { BlindFinderModal } from '../BlindFinderModal';
import { ArepoSublinkToolkitModal } from '../ArepoSublinkToolkitModal';
import { AnalysisView } from '../AnalysisView';

const flushRaf = () => new Promise((r) => setTimeout(r, 25));

function makeHeaderActions(overrides: Partial<TopHeaderActions> = {}): TopHeaderActions {
  return {
    onRecenter: () => {},
    onExportCsv: () => {},
    onSavePng: () => {},
    onToggleHandsFree: () => {},
    ...overrides,
  };
}

describe('ui.a11y behavioral DOM & keyboard invariants (happy-dom)', () => {
  it('TopHeader menu -> createLazyModal restores focus to .menu-trigger on Escape', async () => {
    await withDom(async ({ window, document }) => {
      const mm = new ModalManager();
      let trap: ModalFocusTrap | null = null;
      let isOpenFlag = false;

      class FakeLazyModal implements ModalHandle {
        readonly el: HTMLElement;
        constructor() {
          this.el = document.createElement('div');
          this.el.className = 'modal-backdrop';
          this.el.setAttribute('role', 'dialog');
          this.el.setAttribute('aria-modal', 'true');
          this.el.innerHTML = '<button type="button" data-close>Close</button>';
        }
        open(): void {
          isOpenFlag = true;
          this.el.classList.add('open');
          trap = new ModalFocusTrap(this.el, {
            onEscape: () => mm.close('fakeLazy'),
          });
          trap.activate();
        }
        close(opts?: { silent?: boolean }): void {
          isOpenFlag = false;
          this.el.classList.remove('open');
          trap?.deactivate({ restoreFocus: !opts?.silent });
        }
        isOpen(): boolean {
          return isOpenFlag;
        }
      }

      const lazy = createLazyModal(
        'fakeLazy',
        async () => {
          await new Promise((r) => setTimeout(r, 10));
          return { FakeLazyModal };
        },
        (m) => new m.FakeLazyModal(),
        { modalManager: mm, mountRoot: document.body },
      );

      const header = new TopHeader(
        makeHeaderActions({
          onOpenSettings: () => {
            void lazy.open();
          },
        }),
      );
      document.body.appendChild(header.el);

      try {
        const fileTrigger = header.el.querySelector<HTMLButtonElement>('button.menu-trigger[data-menu="file"]')!;
        const settingsItem = header.el.querySelector<HTMLButtonElement>(
          '.menu-dropdown[data-dropdown="file"] button[data-cmd="open-settings"]',
        )!;
        fileTrigger.focus();
        fileTrigger.click();
        await flushRaf();
        settingsItem.focus();
        settingsItem.click();

        // Wait for async dynamic import + focusFirst rAF
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(lazy.isOpen(), true);
        const modalCloseBtn = lazy.getInstance()!.el.querySelector<HTMLButtonElement>('[data-close]')!;
        assert.equal(document.activeElement, modalCloseBtn);

        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        await flushRaf();
        assert.equal(lazy.isOpen(), false);
        assert.equal(document.activeElement, fileTrigger);
      } finally {
        (trap as ModalFocusTrap | null)?.destroy();
        lazy.dispose();
        header.destroy();
      }
    });
  });

  it('LabsHubModal -> child lazy modal handoff does not yank focus back via stale rAF', async () => {
    await withDom(async ({ document }) => {
      const mm = new ModalManager();
      const openerBtn = document.createElement('button');
      openerBtn.type = 'button';
      openerBtn.className = 'menu-trigger';
      openerBtn.setAttribute('data-cmd', 'open-labs-hub');
      openerBtn.textContent = 'Labs';
      document.body.appendChild(openerBtn);

      let childTrap: ModalFocusTrap | null = null;
      let childOpen = false;
      class ChildModal implements ModalHandle {
        readonly el: HTMLElement;
        constructor() {
          this.el = document.createElement('div');
          this.el.className = 'modal-backdrop';
          this.el.setAttribute('role', 'dialog');
          this.el.setAttribute('aria-modal', 'true');
          this.el.innerHTML = '<button type="button" data-child-btn>Child Action</button>';
        }
        open(): void {
          childOpen = true;
          this.el.classList.add('open');
          childTrap = new ModalFocusTrap(this.el);
          childTrap.activate();
        }
        close(opts?: { silent?: boolean }): void {
          childOpen = false;
          this.el.classList.remove('open');
          childTrap?.deactivate({ restoreFocus: !opts?.silent });
        }
        isOpen(): boolean {
          return childOpen;
        }
      }

      const childLazy = createLazyModal(
        'childModal',
        async () => ({ ChildModal }),
        (m) => new m.ChildModal(),
        { modalManager: mm, mountRoot: document.body },
      );

      const labsHub = new LabsHubModal({
        onOpenVoigtLab: () => {
          void childLazy.open();
        },
        onOpenBackendSettings: () => {
          void childLazy.open();
        },
      } as never);
      document.body.appendChild(labsHub.el);
      mm.register({
        id: 'labsHub',
        el: labsHub.el,
        isOpen: () => labsHub.isOpen(),
        close: (opts) => labsHub.close(opts),
      });

      try {
        openerBtn.focus();
        mm.open('labsHub', () => labsHub.open());
        await flushRaf();
        assert.equal(labsHub.isOpen(), true);

        const card = labsHub.el.querySelector<HTMLButtonElement>('[data-action-key="onOpenVoigtLab"]')!;
        card.click();
        await flushRaf();
        await flushRaf();

        assert.equal(labsHub.isOpen(), false);
        assert.equal(childLazy.isOpen(), true);
        const childBtn = childLazy.getInstance()!.el.querySelector<HTMLButtonElement>('[data-child-btn]')!;
        assert.equal(
          document.activeElement,
          childBtn,
          'stale LabsHubModal rAF must not yank focus back to Labs trigger',
        );
      } finally {
        (childTrap as ModalFocusTrap | null)?.destroy();
        childLazy.dispose();
        labsHub.destroy();
      }
    });
  });

  it('ModalManager silent handoff from DspsToolkitModal -> UpstreamSedWorkbenchModal suppresses stale restoreFocus', async () => {
    await withDom(async ({ document }) => {
      const mm = new ModalManager();
      const triggerBtn = document.createElement('button');
      triggerBtn.type = 'button';
      triggerBtn.textContent = 'Open DSPS';
      document.body.appendChild(triggerBtn);

      const prevFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ available: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

      const sedModal = new UpstreamSedWorkbenchModal({});
      document.body.appendChild(sedModal.el);
      const isSedOpen = () => sedModal.el.style.display !== 'none' && sedModal.el.getAttribute('aria-hidden') !== 'true';
      mm.register({
        id: 'upstreamSed',
        el: sedModal.el,
        isOpen: isSedOpen,
        close: (opts) => sedModal.close(opts),
      });

      const dspsModal = new DspsToolkitModal({
        onRunUpstream: () => {
          mm.open('upstreamSed', () => sedModal.open({ skipAutoRun: true }));
        },
      });
      document.body.appendChild(dspsModal.el);
      const isDspsOpen = () => dspsModal.el.classList.contains('open');
      mm.register({
        id: 'dsps',
        el: dspsModal.el,
        isOpen: isDspsOpen,
        close: (opts) => dspsModal.close(opts),
      });

      try {
        triggerBtn.focus();
        mm.open('dsps', () => dspsModal.open());
        await flushRaf();
        assert.equal(isDspsOpen(), true);

        // Trigger silent mutual-exclusion handoff
        mm.open('upstreamSed', () => sedModal.open({ skipAutoRun: true }));
        await flushRaf();
        await flushRaf();

        assert.equal(isDspsOpen(), false);
        assert.equal(isSedOpen(), true);
        assert.equal(
          sedModal.el.contains(document.activeElement),
          true,
          'focus must remain inside UpstreamSedWorkbenchModal after silent close of DspsToolkitModal',
        );
      } finally {
        globalThis.fetch = prevFetch;
        dspsModal.destroy();
        sedModal.destroy();
      }
    });
  });

  it('ModalFocusTrap handles <summary>, excludes [inert] descendants and hidden/inert openers, and respects defaultPrevented & focusFirst:false', async () => {
    await withDom(async ({ window, document }) => {
      const wrapper = document.createElement('div');
      const opener = document.createElement('button');
      opener.type = 'button';
      opener.textContent = 'Opener';
      wrapper.appendChild(opener);
      document.body.appendChild(wrapper);

      const dialog = document.createElement('div');
      dialog.className = 'modal-backdrop';
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.innerHTML = `
        <details>
          <summary>Advanced Summary</summary>
          <button type="button" id="inside-details">Detail Btn</button>
        </details>
        <div inert>
          <button type="button" id="inert-btn">Inert Btn</button>
        </div>
        <button type="button" id="last-btn">Last Btn</button>
      `;
      document.body.appendChild(dialog);

      const summaryEl = dialog.querySelector('summary')!;
      const inertBtn = dialog.querySelector<HTMLButtonElement>('#inert-btn')!;
      const lastBtn = dialog.querySelector<HTMLButtonElement>('#last-btn')!;

      const disposeMainTrap = installDocumentModalFocusTrap({
        getOpenModalBackdrops: () => (dialog.classList.contains('open') ? [dialog] : []),
        isElementVisible: (el) => isElementFocusable(el),
        openModalSelector: '.modal-backdrop.open',
        openModalDialogSelector: '[role="dialog"][aria-modal="true"]',
        modalWatchSelector: '.modal-backdrop, [role="dialog"]',
      });

      assert.equal(isElementFocusable(inertBtn, dialog), false);
      const focusables = getModalFocusableElements(dialog);
      assert.ok(focusables.includes(summaryEl), '<summary> must be focusable');
      assert.ok(!focusables.includes(inertBtn), '[inert] descendant must not be focusable');

      const trap = new ModalFocusTrap(dialog);
      try {
        opener.focus();
        dialog.classList.add('open');
        trap.activate({ focusFirst: false });
        await flushRaf();
        // installDocumentModalFocusTrap must NOT override { focusFirst: false }
        assert.equal(document.activeElement, opener);

        lastBtn.focus();
        const tabEv = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        document.dispatchEvent(tabEv as unknown as Event);
        assert.equal(tabEv.defaultPrevented, true);
        assert.equal(document.activeElement, summaryEl);

        // Already defaultPrevented Tab must be ignored
        summaryEl.focus();
        const preventedEv = new window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
        preventedEv.preventDefault();
        document.dispatchEvent(preventedEv as unknown as Event);
        assert.equal(document.activeElement, summaryEl);

        // Hidden/inert opener must not receive focus on deactivate
        wrapper.setAttribute('inert', '');
        trap.deactivate({ restoreFocus: true });
        await flushRaf();
        assert.notEqual(document.activeElement, opener);
      } finally {
        trap.destroy();
        disposeMainTrap();
      }
    });
  });

  it('Roving tablists update tabindex on click across ArchiveCollectorModal, AgamaToolkitModal, ExportModal, BayesianAbsorberModal, and delegated focusin', async () => {
    await withDom(async ({ document }) => {
      const disposeRoving = installDelegatedRovingTablist(document);
      const prevFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ detail: 'offline stub' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

      const arch = new ArchiveCollectorModal({});
      const agama = new AgamaToolkitModal({});
      const exp = new ExportModal({
        getContext: () => ({
          scale: 'cgm',
          galaxyLabel: 'TNG50-1',
          suite: 'TNG50',
          bKpc: 45,
          rVirKpc: 210,
          redshift: 0.25,
          activeTab: 'spectra',
          theme: 'dark',
          capture3dDataUrl: async () => null,
          captureRightCanvases: () => [],
          serializeSession: () => ({}),
        }),
        onImportSession: () => {},
      });
      const ba = new BayesianAbsorberModal({});

      document.body.append(arch.el, agama.el, exp.el, ba.el);
      arch.open();
      agama.open();
      exp.open();
      ba.open();
      try {
        // ArchiveCollectorModal
        const archTabs = Array.from(arch.el.querySelectorAll<HTMLButtonElement>('[data-arch-tab]'));
        assert.equal(archTabs[0].getAttribute('tabindex'), '0', 'archTabs[0] initial tabindex');
        assert.equal(archTabs[2].getAttribute('tabindex'), '-1', 'archTabs[2] initial tabindex');
        archTabs[2].click();
        assert.equal(archTabs[0].getAttribute('tabindex'), '-1', 'archTabs[0] after click tabindex');
        assert.equal(archTabs[0].getAttribute('aria-selected'), 'false', 'archTabs[0] aria-selected');
        assert.equal(archTabs[2].getAttribute('tabindex'), '0', 'archTabs[2] after click tabindex');
        assert.equal(archTabs[2].getAttribute('aria-selected'), 'true', 'archTabs[2] aria-selected');

        // AgamaToolkitModal
        const agamaTabs = Array.from(agama.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(agamaTabs[0].getAttribute('tabindex'), '0', 'agamaTabs[0] initial tabindex');
        agamaTabs[2].click();
        assert.equal(agamaTabs[0].getAttribute('tabindex'), '-1', 'agamaTabs[0] after click tabindex');
        assert.equal(agamaTabs[2].getAttribute('tabindex'), '0', 'agamaTabs[2] after click tabindex');
        assert.equal(agamaTabs[2].getAttribute('aria-selected'), 'true', 'agamaTabs[2] aria-selected');

        // ExportModal
        const expTabs = Array.from(exp.el.querySelectorAll<HTMLButtonElement>('[data-export-mode]'));
        assert.equal(expTabs[0].getAttribute('tabindex'), '0', 'expTabs[0] initial tabindex');
        expTabs[2].click();
        assert.equal(expTabs[0].getAttribute('tabindex'), '-1', 'expTabs[0] after click tabindex');
        assert.equal(expTabs[2].getAttribute('tabindex'), '0', 'expTabs[2] after click tabindex');
        assert.equal(expTabs[2].getAttribute('aria-selected'), 'true', 'expTabs[2] aria-selected');

        // BayesianAbsorberModal
        const baTabs = Array.from(ba.el.querySelectorAll<HTMLButtonElement>('[data-tab]'));
        assert.equal(baTabs[0].getAttribute('tabindex'), '0', 'baTabs[0] initial tabindex');
        baTabs[2].click();
        assert.equal(baTabs[0].getAttribute('tabindex'), '-1', 'baTabs[0] after click tabindex');
        assert.equal(baTabs[2].getAttribute('tabindex'), '0', 'baTabs[2] after click tabindex');
        assert.equal(baTabs[2].getAttribute('aria-selected'), 'true', 'baTabs[2] aria-selected');

        // Delegated focusin repair when aria-selected="true" tab lacks tabindex="0"
        const rawList = document.createElement('div');
        rawList.setAttribute('role', 'tablist');
        rawList.innerHTML = `
          <button type="button" role="tab" aria-selected="false" tabindex="0">One</button>
          <button type="button" role="tab" aria-selected="true" tabindex="-1">Two</button>
        `;
        document.body.appendChild(rawList);
        const rawTabs = Array.from(rawList.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        rawTabs[0].focus();
        assert.equal(rawTabs[0].getAttribute('tabindex'), '-1', 'rawTabs[0] after focusin repair');
        assert.equal(rawTabs[1].getAttribute('tabindex'), '0', 'rawTabs[1] after focusin repair');
        await flushRaf();
      } finally {
        globalThis.fetch = prevFetch;
        disposeRoving();
        arch.destroy();
        agama.dispose();
        exp.destroy();
        ba.destroy();
      }
    });
  });

  it('Viewport3D aligns DOM order, guards Brightness dialog popover, and ScaleRail gates smooth scroll on reducedMotion', async () => {
    await withDom(async ({ window, document }) => {
      const prevReduced = settingsStore.get().reducedMotion;
      const vp = new Viewport3D({
        onNotify: () => {},
      });
      document.body.appendChild(vp.el);

      const rail = new ScaleRail({});
      document.body.appendChild(rail.el);

      try {
        // 1. DOM order: .cgs-cam-preset-pill -> iframe -> .cgs-rs-root
        const children = Array.from(vp.el.children);
        const pillIdx = children.findIndex((c) => c.classList.contains('cgs-cam-preset-pill'));
        const iframeIdx = children.findIndex((c) => c.classList.contains('local3d-iframe'));
        const rsIdx = children.findIndex((c) => c.classList.contains('cgs-rs-root'));
        assert.ok(pillIdx >= 0 && iframeIdx > pillIdx && rsIdx > iframeIdx, 'Expected pill -> iframe -> rs-root DOM order');

        // 2. Brightness dialog popover attributes, Tab trap, and Escape return
        const brightBtn = vp.el.querySelector<HTMLButtonElement>('[data-brightness-toggle]')!;
        const pop = vp.el.querySelector<HTMLElement>('[data-brightness-popover]')!;
        assert.equal(brightBtn.getAttribute('aria-haspopup'), 'dialog');
        assert.equal(brightBtn.getAttribute('aria-controls'), pop.id);

        brightBtn.focus();
        brightBtn.click();
        assert.equal(pop.hidden, false);
        assert.equal(brightBtn.getAttribute('aria-expanded'), 'true');
        assert.ok(pop.contains(document.activeElement));

        const uiBrightnessRange = pop.querySelector<HTMLInputElement>('[data-brightness-range="uiBrightness"]')!;
        uiBrightnessRange.focus();
        pop.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }) as unknown as Event,
        );
        const resetBtn = pop.querySelector<HTMLButtonElement>('[data-brightness-reset]')!;
        assert.equal(document.activeElement, resetBtn, 'Tab at end of Brightness popover must wrap to Reset button');

        pop.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(pop.hidden, true);
        assert.equal(document.activeElement, brightBtn);

        // 3. ScaleRail scrollIntoView respects settingsStore.reducedMotion
        const behaviors: string[] = [];
        const shortcutsSec = (rail as unknown as { shortcutsSectionEl?: HTMLElement }).shortcutsSectionEl;
        if (shortcutsSec) {
          shortcutsSec.scrollIntoView = ((arg?: ScrollIntoViewOptions) => {
            behaviors.push(String(arg?.behavior ?? 'default'));
          }) as HTMLElement['scrollIntoView'];
        }
        settingsStore.update({ reducedMotion: true });
        const shortcutsRailBtn = rail.el.querySelector<HTMLButtonElement>('[data-activity="shortcuts"]');
        shortcutsRailBtn?.click();
        assert.deepEqual(behaviors, ['auto']);
      } finally {
        settingsStore.update({ reducedMotion: prevReduced });
        vp.dispose();
        rail.destroy();
      }
    });
  });

  it('BlindFinderModal, ArepoSublinkToolkitModal, and AnalysisView enforce aria-live and canvas text alternatives', async () => {
    await withDom(async ({ document }) => {
      const bf = new BlindFinderModal({});
      const arepo = new ArepoSublinkToolkitModal({});
      const av = new AnalysisView({ onSelectSightline: () => {} });
      document.body.append(bf.el, arepo.el, av.el);

      try {
        const bfMain = bf.el.querySelector('[data-slot="main"]')!;
        assert.equal(bfMain.hasAttribute('aria-live'), false);
        assert.equal(bf.el.querySelector('[data-slot="status"]')?.getAttribute('aria-live'), 'polite');

        const arepoSubtitle = arepo.el.querySelector('.arepo-subtitle')!;
        assert.equal(arepoSubtitle.hasAttribute('aria-live'), false);
        assert.equal(arepoSubtitle.hasAttribute('role'), false);
        const arepoStatus = arepo.el.querySelector('[data-role="engine-status"]')!;
        assert.equal(arepoStatus.getAttribute('role'), 'status');
        assert.equal(arepoStatus.getAttribute('aria-live'), 'polite');

        const radialCanvas = av.el.querySelector<HTMLCanvasElement>('[data-slot="radial-canvas"]')!;
        const phaseCanvas = av.el.querySelector<HTMLCanvasElement>('[data-slot="phase-canvas"]')!;
        assert.equal(radialCanvas.getAttribute('role'), 'img');
        assert.equal(phaseCanvas.getAttribute('role'), 'img');
        assert.ok(radialCanvas.getAttribute('aria-describedby'));
        assert.ok(phaseCanvas.getAttribute('aria-describedby'));
      } finally {
        bf.destroy();
        arepo.destroy();
        av.destroy();
      }
    });
  });
});
