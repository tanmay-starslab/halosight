import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom, type DomTestContext } from '../../test/domHarness';
import {
  getModalFocusableElements,
  installDocumentModalFocusTrap,
  isElementFocusable,
  ModalFocusTrap,
  resolveModalFocusTrapTarget,
} from '../modalFocusTrap';
import {
  bindBackdropClickGuard,
  createOverlayClickGuard,
  hasOpenModalOverlay,
} from '../modalOverlayGuard';
import { ModalManager } from '../../state/modalManager';

const flushRaf = () => new Promise((r) => setTimeout(r, 25));

function dispatchKey(
  win: DomTestContext['window'],
  target: EventTarget,
  key: string,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  const ev = new (win as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent(
    'keydown',
    { key, bubbles: true, cancelable: true, ...init },
  );
  target.dispatchEvent(ev as unknown as Event);
  return ev;
}

function dispatchPointerOrMouse(
  win: DomTestContext['window'],
  target: EventTarget,
  type: 'pointerdown' | 'pointerup' | 'pointercancel' | 'mousedown' | 'mouseup' | 'click',
  init: MouseEventInit = {},
): MouseEvent {
  const w = win as unknown as {
    PointerEvent?: typeof MouseEvent;
    MouseEvent: typeof MouseEvent;
  };
  const Ctor = type.startsWith('pointer') && w.PointerEvent ? w.PointerEvent : w.MouseEvent;
  const ev = new Ctor(type, { bubbles: true, cancelable: true, button: 0, ...init });
  target.dispatchEvent(ev as unknown as Event);
  return ev;
}

describe('modalFocusTrap: nested stacking, focusable filtering & Tab wrap edge cases', () => {
  it('restores focus to the triggering parent modal button across 3-level nested ModalFocusTrap stacking', async () => {
    await withDom(async ({ window, document }) => {
      const outsideBtn = document.createElement('button');
      outsideBtn.textContent = 'Open Parent';
      document.body.appendChild(outsideBtn);

      const parent = document.createElement('div');
      parent.setAttribute('role', 'dialog');
      parent.setAttribute('aria-modal', 'true');
      parent.innerHTML =
        '<button id="p-first">Parent First</button><button id="p-open-child">Open Child</button>';
      document.body.appendChild(parent);

      const child = document.createElement('div');
      child.setAttribute('role', 'dialog');
      child.setAttribute('aria-modal', 'true');
      child.innerHTML =
        '<button id="c-first">Child First</button><button id="c-open-grand">Open Grand</button>';
      document.body.appendChild(child);

      const grand = document.createElement('div');
      grand.setAttribute('role', 'dialog');
      grand.setAttribute('aria-modal', 'true');
      grand.innerHTML = '<button id="g-close">Close Grand</button>';
      document.body.appendChild(grand);

      const parentOpenChild = parent.querySelector<HTMLButtonElement>('#p-open-child')!;
      const childOpenGrand = child.querySelector<HTMLButtonElement>('#c-open-grand')!;
      const grandClose = grand.querySelector<HTMLButtonElement>('#g-close')!;

      const parentTrap = new ModalFocusTrap(parent, {
        onEscape: () => parentTrap.deactivate(),
      });
      const childTrap = new ModalFocusTrap(child, {
        onEscape: () => childTrap.deactivate(),
      });
      const grandTrap = new ModalFocusTrap(grand, {
        onEscape: () => grandTrap.deactivate(),
      });

      try {
        outsideBtn.focus();
        parentTrap.activate();
        await flushRaf();
        assert.equal(document.activeElement, parent.querySelector('#p-first'));

        parentOpenChild.focus();
        childTrap.activate();
        await flushRaf();
        assert.equal(document.activeElement, child.querySelector('#c-first'));

        childOpenGrand.focus();
        grandTrap.activate();
        await flushRaf();
        assert.equal(document.activeElement, grandClose);

        // IME composing Escape must not close the active modal
        const imeEv = dispatchKey(window, grandClose, 'Escape', { isComposing: true });
        assert.equal(imeEv.defaultPrevented, false);
        assert.equal(document.activeElement, grandClose);

        // Escape closes grandchild -> focus returns to child's triggering button (not body, not c-first)
        const esc1 = dispatchKey(window, grandClose, 'Escape');
        assert.equal(esc1.defaultPrevented, true);
        await flushRaf();
        assert.equal(document.activeElement, childOpenGrand);

        // Escape closes child -> focus returns to parent's triggering button (not body, not p-first)
        dispatchKey(window, childOpenGrand, 'Escape');
        await flushRaf();
        assert.equal(document.activeElement, parentOpenChild);

        // Escape closes parent -> focus returns to outside trigger
        dispatchKey(window, parentOpenChild, 'Escape');
        await flushRaf();
        assert.equal(document.activeElement, outsideBtn);
      } finally {
        grandTrap.destroy();
        childTrap.destroy();
        parentTrap.destroy();
      }
    });
  });

  it('falls back inside parent trap when nested child opener becomes disabled or removed, and handles nested DOM dialogs', async () => {
    await withDom(async ({ document }) => {
      const parent = document.createElement('div');
      parent.setAttribute('role', 'dialog');
      parent.innerHTML =
        '<button id="p-fallback">Fallback</button><button id="p-trigger">Trigger</button>';
      const child = document.createElement('div');
      child.setAttribute('role', 'dialog');
      child.innerHTML = '<button id="c-btn">Child Btn</button>';
      parent.appendChild(child);
      document.body.appendChild(parent);

      const fallbackBtn = parent.querySelector<HTMLButtonElement>('#p-fallback')!;
      const triggerBtn = parent.querySelector<HTMLButtonElement>('#p-trigger')!;
      const childBtn = child.querySelector<HTMLButtonElement>('#c-btn')!;

      const parentTrap = new ModalFocusTrap(parent);
      const childTrap = new ModalFocusTrap(child);

      try {
        parentTrap.activate({ focusFirst: false });
        triggerBtn.focus();
        childTrap.activate();
        await flushRaf();
        assert.equal(document.activeElement, childBtn);

        // Nested DOM child still holding focus restores to parent trigger when deactivated
        childTrap.deactivate();
        await flushRaf();
        assert.equal(document.activeElement, triggerBtn);

        // Re-open child, then disable triggerBtn before closing -> must fall back to p-fallback
        childTrap.activate();
        await flushRaf();
        triggerBtn.disabled = true;
        childTrap.deactivate();
        await flushRaf();
        assert.equal(document.activeElement, fallbackBtn);

        // Re-open child, then remove triggerBtn from DOM before closing -> must fall back to p-fallback
        triggerBtn.disabled = false;
        childTrap.activate();
        await flushRaf();
        triggerBtn.remove();
        childTrap.deactivate();
        await flushRaf();
        assert.equal(document.activeElement, fallbackBtn);

        // Closing a lower trap while a child trap is on top must not steal focus from child
        childTrap.activate();
        await flushRaf();
        parentTrap.deactivate();
        await flushRaf();
        assert.equal(document.activeElement, childBtn);
      } finally {
        childTrap.destroy();
        parentTrap.destroy();
      }
    });
  });

  it('skips hidden, disabled, fieldset-disabled, closed-details, invalid-tabindex, and detached elements cleanly', async () => {
    await withDom(async ({ document }) => {
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.innerHTML = `
        <button id="ok-first">First</button>
        <button id="disabled-btn" disabled>Disabled</button>
        <button id="hidden-btn" hidden>Hidden</button>
        <div inert><button id="inert-btn">Inert</button></div>
        <div aria-hidden="true"><button id="aria-hidden-btn">Aria Hidden</button></div>
        <div style="display:none"><button id="display-none-btn">Display None</button></div>
        <div style="visibility:hidden">
          <button id="vis-hidden-btn">Vis Hidden</button>
          <button id="vis-override-btn" style="visibility:visible">Vis Override</button>
        </div>
        <div style="visibility:collapse"><button id="vis-collapse-btn">Vis Collapse</button></div>
        <input id="hidden-input" type="hidden" tabindex="0" />
        <fieldset disabled>
          <legend><button id="legend1-btn">Legend 1</button></legend>
          <legend><button id="legend2-btn">Legend 2</button></legend>
          <button id="fieldset-btn">Fieldset Disabled</button>
        </fieldset>
        <details>
          <summary id="summary-first">Summary 1</summary>
          <summary id="summary-second">Summary 2</summary>
          <button id="details-closed-btn">Closed Details Btn</button>
        </details>
        <details open>
          <summary id="summary-open-first">Open Summary 1</summary>
          <summary id="summary-open-second">Open Summary 2</summary>
          <button id="details-open-btn">Open Details Btn</button>
        </details>
        <summary id="orphan-summary">Orphan Summary</summary>
        <div id="tab-neg1" tabindex="-1">Neg 1</div>
        <div id="tab-neg2" tabindex="-2">Neg 2</div>
        <div id="tab-bad" tabindex="abc">Bad Tabindex</div>
        <button id="aria-disabled-btn" aria-disabled="true">ARIA Disabled</button>
        <button id="ok-last">Last</button>
      `;
      document.body.appendChild(dialog);

      const focusables = getModalFocusableElements(dialog);
      const ids = focusables.map((el) => el.id);
      assert.deepEqual(ids, [
        'ok-first',
        'vis-override-btn',
        'legend1-btn',
        'summary-first',
        'summary-open-first',
        'details-open-btn',
        'aria-disabled-btn',
        'ok-last',
      ]);

      // Detached element must be reported non-focusable
      const detached = document.createElement('button');
      detached.textContent = 'Detached';
      assert.equal(isElementFocusable(detached), false);

      // Programmatically focusable container with tabindex="-1" remains focusable
      const neg1 = dialog.querySelector<HTMLElement>('#tab-neg1')!;
      assert.equal(isElementFocusable(neg1, dialog), true);
    });
  });

  it('traps Tab and Shift+Tab for 0 focusables, 1 focusable, and dynamically disabled active elements', async () => {
    await withDom(async ({ window, document }) => {
      // Pure helper edge cases
      assert.equal(resolveModalFocusTrapTarget([], null, false, false), 'container');
      assert.equal(resolveModalFocusTrapTarget(['a'], 'container', true, false), 'a');
      assert.equal(resolveModalFocusTrapTarget(['a'], 'container', true, true), 'a');
      assert.equal(resolveModalFocusTrapTarget(['a', 'b'], 'orphan', true, false), 'a');
      assert.equal(resolveModalFocusTrapTarget(['a', 'b'], 'orphan', true, true), 'b');

      // 0 focusable elements -> focus stays on dialog container
      const emptyDialog = document.createElement('div');
      emptyDialog.setAttribute('role', 'dialog');
      emptyDialog.innerHTML = '<p>Empty</p><button disabled>Only Disabled</button>';
      document.body.appendChild(emptyDialog);
      const emptyTrap = new ModalFocusTrap(emptyDialog);

      // 1 focusable element -> Tab and Shift+Tab stay on that element even from container
      const oneDialog = document.createElement('div');
      oneDialog.setAttribute('role', 'dialog');
      oneDialog.innerHTML = '<button id="solo">Solo</button>';
      document.body.appendChild(oneDialog);
      const soloBtn = oneDialog.querySelector<HTMLButtonElement>('#solo')!;
      const oneTrap = new ModalFocusTrap(oneDialog);

      // Multi focusable with active button turning disabled mid-session
      const multiDialog = document.createElement('div');
      multiDialog.setAttribute('role', 'dialog');
      multiDialog.innerHTML =
        '<button id="m1">1</button><button id="m2">2</button><button id="m3">3</button>';
      document.body.appendChild(multiDialog);
      const m1 = multiDialog.querySelector<HTMLButtonElement>('#m1')!;
      const m2 = multiDialog.querySelector<HTMLButtonElement>('#m2')!;
      const m3 = multiDialog.querySelector<HTMLButtonElement>('#m3')!;
      const multiTrap = new ModalFocusTrap(multiDialog);

      try {
        emptyTrap.activate();
        await flushRaf();
        assert.equal(document.activeElement, emptyDialog);
        assert.equal(emptyDialog.getAttribute('tabindex'), '-1');
        const t0 = dispatchKey(window, emptyDialog, 'Tab');
        assert.equal(t0.defaultPrevented, true, 't0 Tab prevented');
        assert.equal(document.activeElement, emptyDialog, 't0 active');
        const st0 = dispatchKey(window, emptyDialog, 'Tab', { shiftKey: true });
        assert.equal(st0.defaultPrevented, true, 'st0 Shift+Tab prevented');
        assert.equal(document.activeElement, emptyDialog, 'st0 active');
        emptyTrap.deactivate({ restoreFocus: false });

        oneTrap.activate({ focusFirst: false });
        oneDialog.setAttribute('tabindex', '-1');
        oneDialog.focus();
        const st1 = dispatchKey(window, oneDialog, 'Tab', { shiftKey: true });
        assert.equal(st1.defaultPrevented, true, 'st1 Shift+Tab prevented');
        assert.equal(document.activeElement, soloBtn, 'st1 active');
        const t1 = dispatchKey(window, soloBtn, 'Tab');
        assert.equal(t1.defaultPrevented, true, 't1 Tab prevented');
        assert.equal(document.activeElement, soloBtn, 't1 active');
        oneTrap.deactivate({ restoreFocus: false });

        multiTrap.activate();
        await flushRaf();
        m2.focus();
        m2.disabled = true;
        const tNext = dispatchKey(window, m2, 'Tab');
        assert.equal(tNext.defaultPrevented, true, 'tNext Tab prevented');
        assert.equal(document.activeElement, m3, 'tNext active');
        m2.disabled = false;
        m2.focus();
        m2.disabled = true;
        const tPrev = dispatchKey(window, m2, 'Tab', { shiftKey: true });
        assert.equal(tPrev.defaultPrevented, true, 'tPrev Shift+Tab prevented');
        assert.equal(document.activeElement, m1, 'tPrev active');
        // Shift+Tab on first wraps to last; Tab on last wraps to first
        const wrapBack = dispatchKey(window, m1, 'Tab', { shiftKey: true });
        assert.equal(wrapBack.defaultPrevented, true, 'wrapBack Shift+Tab prevented');
        assert.equal(document.activeElement, m3, 'wrapBack active');
        const wrapFwd = dispatchKey(window, m3, 'Tab');
        assert.equal(wrapFwd.defaultPrevented, true, 'wrapFwd Tab prevented');
        assert.equal(document.activeElement, m1, 'wrapFwd active');
        multiTrap.deactivate({ restoreFocus: false });
      } finally {
        multiTrap.destroy();
        oneTrap.destroy();
        emptyTrap.destroy();
      }
    });
  });

  it('installDocumentModalFocusTrap restores focus to exact parent trigger, inherits outer trigger if parent closes first, and wraps 1-element dialogs', async () => {
    await withDom(async ({ window, document }) => {
      const outsideBtn = document.createElement('button');
      outsideBtn.textContent = 'Outside';
      document.body.appendChild(outsideBtn);

      const parent = document.createElement('div');
      parent.className = 'modal-backdrop';
      parent.hidden = true;
      parent.innerHTML =
        '<div role="dialog" aria-modal="true"><button id="dp-first">First</button><button id="dp-open">Open Child</button></div>';
      document.body.appendChild(parent);

      const child = document.createElement('div');
      child.className = 'modal-backdrop';
      child.hidden = true;
      child.innerHTML =
        '<div role="dialog" aria-modal="true"><button id="dc-only">Only</button></div>';
      document.body.appendChild(child);

      const dpOpen = parent.querySelector<HTMLButtonElement>('#dp-open')!;
      const dcOnly = child.querySelector<HTMLButtonElement>('#dc-only')!;

      const isVisible = (el: HTMLElement) => isElementFocusable(el);
      const dispose = installDocumentModalFocusTrap({
        getOpenModalBackdrops: () =>
          Array.from(document.querySelectorAll<HTMLElement>('.modal-backdrop.open')).filter(
            (el) => !el.hidden,
          ),
        isElementVisible: isVisible,
        openModalSelector: '.modal-backdrop.open',
        openModalDialogSelector: '[role="dialog"][aria-modal="true"]',
        modalWatchSelector: '.modal-backdrop, [role="dialog"]',
      });

      try {
        outsideBtn.focus();
        parent.hidden = false;
        parent.classList.add('open');
        await flushRaf();
        await flushRaf();
        assert.equal(document.activeElement, parent.querySelector('#dp-first'));

        dpOpen.focus();
        child.hidden = false;
        child.classList.add('open');
        await flushRaf();
        await flushRaf();
        assert.equal(document.activeElement, dcOnly);

        // Shift+Tab from child dialog container wraps back to dcOnly
        const childDialog = child.querySelector<HTMLElement>('[role="dialog"]')!;
        childDialog.focus();
        const wrapEv = dispatchKey(window, childDialog, 'Tab', { shiftKey: true });
        assert.equal(wrapEv.defaultPrevented, true);
        assert.equal(document.activeElement, dcOnly);

        // Closing child restores focus specifically to dpOpen inside parent (not dp-first!)
        child.classList.remove('open');
        child.hidden = true;
        await flushRaf();
        await flushRaf();
        assert.equal(document.activeElement, dpOpen);

        // Re-open child, close parent first, then close child -> inherits outsideBtn
        child.hidden = false;
        child.classList.add('open');
        await flushRaf();
        await flushRaf();
        parent.classList.remove('open');
        parent.hidden = true;
        await flushRaf();
        await flushRaf();
        assert.equal(document.activeElement, dcOnly);

        child.classList.remove('open');
        child.hidden = true;
        await flushRaf();
        await flushRaf();
        assert.equal(document.activeElement, outsideBtn);

        // Simultaneous parent + child close in the same sync cycle -> must return focus to outsideBtn
        outsideBtn.focus();
        parent.hidden = false;
        parent.classList.add('open');
        await flushRaf();
        await flushRaf();
        dpOpen.focus();
        child.hidden = false;
        child.classList.add('open');
        await flushRaf();
        await flushRaf();
        assert.equal(document.activeElement, dcOnly);

        parent.classList.remove('open');
        parent.hidden = true;
        child.classList.remove('open');
        child.hidden = true;
        await flushRaf();
        await flushRaf();
        assert.equal(document.activeElement, outsideBtn);
      } finally {
        dispose();
      }
    });
  });

  it('ModalFocusTrap onKeyDown still handles Tab/Escape if a higher trap becomes hidden without deactivate', async () => {
    await withDom(async ({ window, document }) => {
      const lower = document.createElement('div');
      lower.setAttribute('role', 'dialog');
      lower.innerHTML = '<button id="l1">L1</button><button id="l2">L2</button>';
      document.body.appendChild(lower);

      const upper = document.createElement('div');
      upper.setAttribute('role', 'dialog');
      upper.innerHTML = '<button id="u1">U1</button>';
      document.body.appendChild(upper);

      const l1 = lower.querySelector<HTMLButtonElement>('#l1')!;
      const l2 = lower.querySelector<HTMLButtonElement>('#l2')!;
      const lowerTrap = new ModalFocusTrap(lower);
      const upperTrap = new ModalFocusTrap(upper);

      try {
        lowerTrap.activate();
        await flushRaf();
        upperTrap.activate();
        await flushRaf();

        // Upper container is hidden without deactivate()
        upper.hidden = true;
        l2.focus();
        const ev = dispatchKey(window, l2, 'Tab');
        assert.equal(ev.defaultPrevented, true);
        assert.equal(document.activeElement, l1);
      } finally {
        upperTrap.destroy();
        lowerTrap.destroy();
      }
    });
  });
});

describe('modalOverlayGuard: drag-start-inside/release-outside & inert/collapse visibility', () => {
  it('blocks drag-start-inside/release-outside, iframe presses, non-primary buttons, and preserves clean/programmatic clicks', async () => {
    await withDom(async ({ window, document }) => {
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop open';
      const card = document.createElement('div');
      card.setAttribute('role', 'dialog');
      const input = document.createElement('input');
      card.appendChild(input);
      backdrop.appendChild(card);
      document.body.appendChild(backdrop);

      let closeCount = 0;
      const unbind = bindBackdropClickGuard(backdrop, () => {
        closeCount += 1;
      });

      // Child widget stops propagation on pointerdown (e.g., slider / canvas drag)
      input.addEventListener('pointerdown', (e) => e.stopPropagation());

      try {
        // 1. Drag starts inside input (with stopPropagation), releases on backdrop -> blocked
        dispatchPointerOrMouse(window, input, 'pointerdown');
        dispatchPointerOrMouse(window, backdrop, 'pointerup');
        dispatchPointerOrMouse(window, backdrop, 'click');
        assert.equal(closeCount, 0);

        // 2. Mouse-only drag starts inside card, releases on backdrop -> blocked
        dispatchPointerOrMouse(window, card, 'mousedown');
        dispatchPointerOrMouse(window, backdrop, 'mouseup');
        dispatchPointerOrMouse(window, backdrop, 'click');
        assert.equal(closeCount, 0);

        // 3. Drag starts on backdrop, releases inside card, and browser dispatches click on backdrop -> blocked
        dispatchPointerOrMouse(window, backdrop, 'pointerdown');
        dispatchPointerOrMouse(window, card, 'pointerup');
        dispatchPointerOrMouse(window, backdrop, 'click');
        assert.equal(closeCount, 0);

        // 3b. Abandoned drag starting inside input and releasing outside modal on body clears state
        dispatchPointerOrMouse(window, input, 'pointerdown');
        dispatchPointerOrMouse(window, document.body, 'pointerup');
        dispatchPointerOrMouse(window, document.body, 'click');
        backdrop.click();
        assert.equal(closeCount, 1);
        closeCount = 0;

        // 4. Release on backdrop without matching down (iframe drag) -> blocked
        dispatchPointerOrMouse(window, backdrop, 'pointerup');
        dispatchPointerOrMouse(window, backdrop, 'click');
        assert.equal(closeCount, 0);

        // 5. Right-click on backdrop -> blocked
        dispatchPointerOrMouse(window, backdrop, 'pointerdown', { button: 2 });
        dispatchPointerOrMouse(window, backdrop, 'pointerup', { button: 2 });
        dispatchPointerOrMouse(window, backdrop, 'click', { button: 2 });
        assert.equal(closeCount, 0);

        // 6. Default-prevented click -> blocked
        dispatchPointerOrMouse(window, backdrop, 'pointerdown');
        dispatchPointerOrMouse(window, backdrop, 'pointerup');
        const prevented = new (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent(
          'click',
          { bubbles: true, cancelable: true, button: 0 },
        );
        prevented.preventDefault();
        backdrop.dispatchEvent(prevented as unknown as Event);
        assert.equal(closeCount, 0);

        // 7. Clean primary click on backdrop -> closes
        dispatchPointerOrMouse(window, backdrop, 'pointerdown');
        dispatchPointerOrMouse(window, backdrop, 'pointerup');
        dispatchPointerOrMouse(window, backdrop, 'click');
        assert.equal(closeCount, 1);

        // 8. Programmatic click after pointercancel / window blur -> closes
        dispatchPointerOrMouse(window, input, 'pointerdown');
        dispatchPointerOrMouse(window, input, 'pointercancel');
        backdrop.click();
        assert.equal(closeCount, 2);

        dispatchPointerOrMouse(window, input, 'pointerdown');
        window.dispatchEvent(new window.Event('blur'));
        backdrop.click();
        assert.equal(closeCount, 3);
      } finally {
        unbind();
      }

      // Direct unit check on pure guard state reset
      const guard = createOverlayClickGuard();
      guard.handlePointerDown({ target: input, button: 0 });
      guard.handlePointerUp({ target: backdrop, button: 0 });
      assert.equal(guard.shouldCloseOnClick(backdrop, { target: backdrop, button: 0 }), false);
      assert.equal(guard.shouldCloseOnClick(backdrop, { target: backdrop, button: 0 }), true);

      guard.handlePointerDown({ target: backdrop, button: 0 });
      guard.handlePointerUp({ target: card, button: 0 });
      assert.equal(guard.shouldCloseOnClick(backdrop, { target: backdrop, button: 0 }), false);
    });
  });

  it('document-level guard in installDocumentModalFocusTrap prevents modal bubble close on drag-release', async () => {
    await withDom(async ({ window, document }) => {
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop open';
      const card = document.createElement('div');
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-modal', 'true');
      const input = document.createElement('input');
      card.appendChild(input);
      backdrop.appendChild(card);
      document.body.appendChild(backdrop);

      let closed = 0;
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closed += 1;
      });

      const dispose = installDocumentModalFocusTrap({
        getOpenModalBackdrops: () => (backdrop.classList.contains('open') ? [backdrop] : []),
        isElementVisible: (el) => isElementFocusable(el),
        openModalSelector: '.modal-backdrop.open',
        openModalDialogSelector: '[role="dialog"][aria-modal="true"]',
        modalWatchSelector: '.modal-backdrop, [role="dialog"]',
      });

      try {
        // Drag from inside input and release on backdrop -> blocked before bubble listener
        dispatchPointerOrMouse(window, input, 'mousedown');
        dispatchPointerOrMouse(window, backdrop, 'mouseup');
        dispatchPointerOrMouse(window, backdrop, 'click');
        assert.equal(closed, 0);

        // Drag from backdrop and release inside card with click on backdrop -> blocked before bubble listener
        dispatchPointerOrMouse(window, backdrop, 'mousedown');
        dispatchPointerOrMouse(window, card, 'mouseup');
        dispatchPointerOrMouse(window, backdrop, 'click');
        assert.equal(closed, 0);

        // Clean click directly on backdrop -> allowed through to bubble listener
        dispatchPointerOrMouse(window, backdrop, 'mousedown');
        dispatchPointerOrMouse(window, backdrop, 'mouseup');
        dispatchPointerOrMouse(window, backdrop, 'click');
        assert.equal(closed, 1);

        // After dispose, listener is removed and direct drag click is no longer intercepted
        dispose();
        dispatchPointerOrMouse(window, input, 'mousedown');
        dispatchPointerOrMouse(window, backdrop, 'mouseup');
        dispatchPointerOrMouse(window, backdrop, 'click');
        assert.equal(closed, 2);
      } finally {
        dispose();
      }
    });
  });

  it('hasOpenModalOverlay excludes inert and visibility:collapse overlays', async () => {
    await withDom(async ({ document }) => {
      const wrapper = document.createElement('div');
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop open';
      wrapper.appendChild(backdrop);
      document.body.appendChild(wrapper);

      assert.equal(hasOpenModalOverlay(), true);

      wrapper.setAttribute('inert', '');
      assert.equal(hasOpenModalOverlay(), false);

      wrapper.removeAttribute('inert');
      backdrop.style.visibility = 'collapse';
      assert.equal(hasOpenModalOverlay(), false);

      backdrop.style.visibility = 'visible';
      assert.equal(hasOpenModalOverlay(), true);
    });
  });
});

describe('ModalManager: nested stacking, focus inheritance & stale-rAF safety', () => {
  it('restores focus to inner parent modal trigger on nested close, then outside trigger when parent closes', async () => {
    await withDom(async ({ document }) => {
      const outsideBtn = document.createElement('button');
      outsideBtn.textContent = 'Open Parent';
      document.body.appendChild(outsideBtn);

      const parentEl = document.createElement('div');
      parentEl.innerHTML =
        '<button id="p-first">First</button><button id="p-child">Open Child</button>';
      document.body.appendChild(parentEl);

      const childEl = document.createElement('div');
      childEl.innerHTML = '<button id="c-close">Close</button>';
      document.body.appendChild(childEl);

      const pChild = parentEl.querySelector<HTMLButtonElement>('#p-child')!;
      const cClose = childEl.querySelector<HTMLButtonElement>('#c-close')!;

      let parentOpen = false;
      let childOpen = false;
      const mm = new ModalManager();
      mm.register({
        id: 'parent',
        el: parentEl,
        isOpen: () => parentOpen,
        close: () => {
          parentOpen = false;
        },
      });
      mm.register({
        id: 'child',
        el: childEl,
        nonExclusive: true,
        isOpen: () => childOpen,
        close: () => {
          childOpen = false;
        },
      });

      outsideBtn.focus();
      mm.open('parent', () => {
        parentOpen = true;
      });
      pChild.focus();

      mm.open('child', () => {
        childOpen = true;
        cClose.focus();
      });

      assert.equal(mm.dismissTopOnEscape(), true);
      await flushRaf();
      assert.equal(childOpen, false);
      assert.equal(parentOpen, true);
      assert.equal(document.activeElement, pChild);

      // If parent trigger becomes disabled before child closes, fall back inside parent
      mm.open('child', () => {
        childOpen = true;
        cClose.focus();
      });
      pChild.disabled = true;
      assert.equal(mm.dismissTopOnEscape(), true);
      await flushRaf();
      assert.equal(document.activeElement, parentEl.querySelector('#p-first'));

      // Closing parent restores focus to outsideBtn
      assert.equal(mm.dismissTopOnEscape(), true);
      await flushRaf();
      assert.equal(document.activeElement, outsideBtn);
    });
  });

  it('inherits original outside trigger on exclusive handoff and on lower-modal close, and cleans stack on synchronous throw', async () => {
    await withDom(async ({ document }) => {
      const outsideBtn = document.createElement('button');
      document.body.appendChild(outsideBtn);

      const modalAEl = document.createElement('div');
      modalAEl.innerHTML = '<button id="a-btn">Open B</button>';
      document.body.appendChild(modalAEl);

      const modalBEl = document.createElement('div');
      modalBEl.innerHTML = '<button id="b-btn">In B</button>';
      document.body.appendChild(modalBEl);

      const otherBtn = document.createElement('button');
      document.body.appendChild(otherBtn);

      const aBtn = modalAEl.querySelector<HTMLButtonElement>('#a-btn')!;
      const bBtn = modalBEl.querySelector<HTMLButtonElement>('#b-btn')!;

      let openA = false;
      let openB = false;
      let openC = false;
      const mm = new ModalManager();
      mm.register({
        id: 'A',
        el: modalAEl,
        isOpen: () => openA,
        close: () => {
          openA = false;
        },
      });
      mm.register({
        id: 'B',
        el: modalBEl,
        isOpen: () => openB,
        close: () => {
          openB = false;
        },
      });
      mm.register({
        id: 'C',
        nonExclusive: true,
        isOpen: () => openC,
        close: () => {
          openC = false;
        },
      });

      // Exclusive A -> B handoff inherits outsideBtn
      outsideBtn.focus();
      mm.open('A', () => {
        openA = true;
        aBtn.focus();
      });
      mm.open('B', () => {
        openB = true;
        bBtn.focus();
      });
      assert.equal(openA, false);
      assert.equal(openB, true);
      mm.close('B');
      await flushRaf();
      assert.equal(document.activeElement, outsideBtn);

      // Multi-hop inheritance across stacked exclusive modals opened with { closeOthers: false }
      const modalCEl = document.createElement('div');
      modalCEl.innerHTML = '<button id="c-btn">In C</button>';
      document.body.appendChild(modalCEl);
      const cBtn = modalCEl.querySelector<HTMLButtonElement>('#c-btn')!;
      mm.register({
        id: 'C_EXCL',
        el: modalCEl,
        isOpen: () => openC,
        close: () => {
          openC = false;
        },
      });
      outsideBtn.focus();
      mm.open('A', () => {
        openA = true;
        aBtn.focus();
      });
      mm.open(
        'B',
        () => {
          openB = true;
          bBtn.focus();
        },
        { closeOthers: false },
      );
      mm.open('C_EXCL', () => {
        openC = true;
        cBtn.focus();
      });
      assert.equal(openA, false);
      assert.equal(openB, false);
      assert.equal(openC, true);
      mm.close('C_EXCL');
      await flushRaf();
      assert.equal(document.activeElement, outsideBtn);
      mm.unregister('C_EXCL');

      // Lower modal A closes while non-exclusive child B stays open (closeOthers: false)
      mm.open('A', () => {
        openA = true;
        aBtn.focus();
      });
      mm.open(
        'B',
        () => {
          openB = true;
          bBtn.focus();
        },
        { closeOthers: false },
      );
      mm.close('A');
      await flushRaf();
      assert.equal(document.activeElement, bBtn);
      mm.close('B');
      await flushRaf();
      assert.equal(document.activeElement, outsideBtn);

      // Deliberate focus move before rAF must not be overwritten
      mm.open('A', () => {
        openA = true;
        aBtn.focus();
      });
      mm.close('A');
      otherBtn.focus();
      await flushRaf();
      assert.equal(document.activeElement, otherBtn);

      // Synchronous throw during openAction must not leave modal stuck on openStack
      assert.throws(() => {
        mm.open('C', () => {
          throw new Error('open failed');
        });
      }, /open failed/);
      assert.deepEqual(mm.getOpenIds(), []);
    });
  });
});
