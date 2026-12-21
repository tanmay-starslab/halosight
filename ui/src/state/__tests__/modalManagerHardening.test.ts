import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { ModalManager } from '../modalManager';

const flushRaf = () => new Promise((r) => setTimeout(r, 25));

function makeToggleModal(id: string, opts: { el?: HTMLElement; nonExclusive?: boolean; suppressShortcuts?: boolean; dismissOnEscape?: boolean } = {}) {
  let open = false;
  let closeCalls = 0;
  return {
    get open() {
      return open;
    },
    set open(v: boolean) {
      open = v;
    },
    get closeCalls() {
      return closeCalls;
    },
    modal: {
      id,
      el: opts.el,
      nonExclusive: opts.nonExclusive,
      suppressShortcuts: opts.suppressShortcuts,
      dismissOnEscape: opts.dismissOnEscape,
      isOpen: () => open,
      close: () => {
        closeCalls += 1;
        open = false;
      },
    },
  };
}

describe('state/modalManager hardening', () => {
  it('closes nested modals in LIFO order via dismissTopOnEscape and closeAll, honoring re-entrant unregister', async () => {
    await withDom(async ({ document }) => {
      const outsideBtn = document.createElement('button');
      document.body.appendChild(outsideBtn);

      const elA = document.createElement('div');
      elA.innerHTML = '<button id="a-trig">Open B</button>';
      document.body.appendChild(elA);

      const elB = document.createElement('div');
      elB.innerHTML = '<button id="b-trig">Open C</button>';
      document.body.appendChild(elB);

      const elC = document.createElement('div');
      elC.innerHTML = '<button id="c-btn">In C</button>';
      document.body.appendChild(elC);

      const aTrig = elA.querySelector<HTMLButtonElement>('#a-trig')!;
      const bTrig = elB.querySelector<HTMLButtonElement>('#b-trig')!;
      const cBtn = elC.querySelector<HTMLButtonElement>('#c-btn')!;

      const order: string[] = [];
      const mm = new ModalManager();
      const a = makeToggleModal('A', { el: elA });
      const b = makeToggleModal('B', { el: elB, nonExclusive: true });
      const c = makeToggleModal('C', { el: elC, nonExclusive: true });
      mm.register({ ...a.modal, close: () => { order.push('A'); a.modal.close(); } });
      mm.register({ ...b.modal, close: () => { order.push('B'); b.modal.close(); } });
      mm.register({ ...c.modal, close: () => { order.push('C'); c.modal.close(); } });

      outsideBtn.focus();
      mm.open('A', () => { a.open = true; aTrig.focus(); });
      mm.open('B', () => { b.open = true; bTrig.focus(); });
      mm.open('C', () => { c.open = true; cBtn.focus(); });

      assert.deepEqual(mm.getOpenIds(), ['A', 'B', 'C']);

      assert.equal(mm.dismissTopOnEscape(), true);
      await flushRaf();
      assert.equal(document.activeElement, bTrig);

      assert.equal(mm.dismissTopOnEscape(), true);
      await flushRaf();
      assert.equal(document.activeElement, aTrig);

      assert.equal(mm.dismissTopOnEscape(), true);
      await flushRaf();
      assert.equal(document.activeElement, outsideBtn);
      assert.deepEqual(order, ['C', 'B', 'A']);

      // Re-open registered in A, B, C order; closeAll(includeNonExclusive) closes C -> B -> A
      order.length = 0;
      const staleD = makeToggleModal('D', { nonExclusive: true });
      mm.register({
        ...c.modal,
        close: () => {
          order.push('C');
          c.modal.close();
          mm.unregister('D'); // re-entrant unregister during closeAll
        },
      });
      mm.register(staleD.modal);

      mm.open('A', () => { a.open = true; });
      mm.open('B', () => { b.open = true; });
      mm.open('D', () => { staleD.open = true; });
      mm.open('C', () => { c.open = true; });

      const closed = mm.closeAll({ includeNonExclusive: true });
      assert.equal(closed, 3);
      assert.equal(staleD.closeCalls, 0);
      assert.deepEqual(order, ['C', 'B', 'A']);
      assert.deepEqual(mm.getOpenIds(), []);
    });
  });

  it('propagates outer focus target across stale closed middle entries on close, unregister, and closeAll({ except })', async () => {
    await withDom(async ({ document }) => {
      const outsideBtn = document.createElement('button');
      document.body.appendChild(outsideBtn);

      const elA = document.createElement('div');
      elA.innerHTML = '<button id="a-btn">A</button>';
      document.body.appendChild(elA);
      const elB = document.createElement('div');
      elB.innerHTML = '<button id="b-btn">B</button>';
      document.body.appendChild(elB);
      const elC = document.createElement('div');
      elC.innerHTML = '<button id="c-btn">C</button>';
      document.body.appendChild(elC);

      const aBtn = elA.querySelector<HTMLButtonElement>('#a-btn')!;
      const bBtn = elB.querySelector<HTMLButtonElement>('#b-btn')!;
      const cBtn = elC.querySelector<HTMLButtonElement>('#c-btn')!;

      const mm = new ModalManager();
      const a = makeToggleModal('A', { el: elA });
      const b = makeToggleModal('B', { el: elB, nonExclusive: true });
      const c = makeToggleModal('C', { el: elC, nonExclusive: true });
      mm.register(a.modal);
      mm.register(b.modal);
      mm.register(c.modal);

      // A -> B (target inside A) -> externally close B -> C (target inside A); close A -> C inherits outsideBtn
      outsideBtn.focus();
      mm.open('A', () => { a.open = true; aBtn.focus(); });
      mm.open('B', () => { b.open = true; bBtn.focus(); });
      b.open = false; // externally closed, still stale on openStack
      aBtn.focus();
      mm.open('C', () => { c.open = true; cBtn.focus(); });
      mm.close('A');
      await flushRaf();
      mm.close('C');
      await flushRaf();
      assert.equal(document.activeElement, outsideBtn);

      // Unregister lower modal A while C stays open with target inside A
      outsideBtn.focus();
      mm.register(a.modal);
      mm.open('A', () => { a.open = true; aBtn.focus(); });
      mm.open('C', () => { c.open = true; cBtn.focus(); });
      mm.unregister('A');
      a.open = false;
      mm.close('C');
      await flushRaf();
      assert.equal(document.activeElement, outsideBtn);

      // closeAll({ except: 'C' }) inherits outsideBtn from A
      mm.register(a.modal);
      outsideBtn.focus();
      mm.open('A', () => { a.open = true; aBtn.focus(); });
      mm.open('C', () => { c.open = true; cBtn.focus(); });
      mm.closeAll({ except: 'C', silent: true });
      mm.close('C');
      await flushRaf();
      assert.equal(document.activeElement, outsideBtn);

      // Re-registering closed replacement for open A propagates outsideBtn to C
      mm.register(a.modal);
      outsideBtn.focus();
      mm.open('A', () => { a.open = true; aBtn.focus(); });
      mm.open('C', () => { c.open = true; cBtn.focus(); });
      const closedReplacementA = makeToggleModal('A', { el: elA });
      mm.register(closedReplacementA.modal);
      a.open = false;
      mm.close('C');
      await flushRaf();
      assert.equal(document.activeElement, outsideBtn);
    });
  });

  it('guards duplicate opens, refreshes stale openers after external close, and suppresses duplicate cgs:modal-opened', async () => {
    await withDom(async ({ window, document }) => {
      const opener1 = document.createElement('button');
      const opener2 = document.createElement('button');
      const innerBtn = document.createElement('button');
      document.body.append(opener1, opener2, innerBtn);

      const events: string[] = [];
      const onOpened = (ev: unknown) => {
        events.push((ev as CustomEvent<{ id: string }>).detail.id);
      };
      window.addEventListener('cgs:modal-opened', onOpened as never);

      try {
        const mm = new ModalManager();
        // Modal without `el` to verify duplicate open preserves opener1 even when focus is on innerBtn
        const m = makeToggleModal('no-el');
        mm.register(m.modal);

        opener1.focus();
        mm.open('no-el', () => {
          m.open = true;
          innerBtn.focus();
        });
        assert.deepEqual(events, ['no-el']);

        // Duplicate open while already open & on top: keeps opener1, no duplicate event, no dup stack entry
        let rerunCount = 0;
        mm.open('no-el', () => { rerunCount += 1; });
        mm.noteOpened('no-el');
        assert.equal(rerunCount, 1);
        assert.deepEqual(events, ['no-el']);
        assert.deepEqual(mm.getOpenIds(), ['no-el']);

        // Clear focus (no `el` on modal, so focus leaving innerBtn mimics losing focus from a closed container)
        innerBtn.blur();
        document.body.focus();
        mm.close('no-el');
        await flushRaf();
        assert.equal(document.activeElement === opener1, true, 'expected focus restored to opener1');

        // External close + reopen from document.body must NOT restore stale opener1
        opener2.focus();
        mm.open('no-el', () => { m.open = true; innerBtn.focus(); });
        m.open = false; // closed externally without mm.close()
        innerBtn.blur();
        document.body.focus();
        mm.open('no-el', () => { m.open = true; });
        assert.deepEqual(mm.getOpenIds(), ['no-el']);
        mm.close('no-el');
        await flushRaf();
        assert.equal(document.activeElement === opener2, false, 'expected stale opener2 not restored');

        // Re-verify stale target pruned by syncOpenStack
        opener1.focus();
        mm.open('no-el', () => { m.open = true; });
        m.open = false;
        mm.syncOpenStack();
        assert.deepEqual(mm.getOpenIds(), []);
      } finally {
        window.removeEventListener('cgs:modal-opened', onOpened as never);
      }
    });
  });

  it('prevents stale unregister closures and stale rAF callbacks from affecting replacement modals or reopened dialogs', async () => {
    await withDom(async ({ document }) => {
      const outsideBtn = document.createElement('button');
      const otherBtn = document.createElement('button');
      document.body.append(outsideBtn, otherBtn);

      const parentEl1 = document.createElement('div');
      parentEl1.innerHTML = '<button id="p1">P1</button>';
      const parentEl2 = document.createElement('div');
      parentEl2.innerHTML = '<button id="p2">P2</button>';
      const childEl = document.createElement('div');
      childEl.innerHTML = '<button id="c1">C1</button>';
      document.body.append(parentEl1, parentEl2, childEl);

      const mm = new ModalManager();
      const pV1 = makeToggleModal('shared', { el: parentEl1 });
      const unregV1 = mm.register(pV1.modal);

      const pV2 = makeToggleModal('shared', { el: parentEl2 });
      const unregV2 = mm.register(pV2.modal);

      // Stale unregV1 must NOT remove pV2
      unregV1();
      assert.deepEqual(mm.getRegisteredIds(), ['shared']);

      // Re-registering closed modal clears stale open entry
      pV2.open = true;
      mm.syncOpenStack();
      assert.deepEqual(mm.getOpenIds(), ['shared']);
      const pV3 = makeToggleModal('shared', { el: parentEl2 });
      const unregV3 = mm.register(pV3.modal);
      assert.deepEqual(mm.getOpenIds(), []);
      unregV2(); // stale relative to pV3
      assert.deepEqual(mm.getRegisteredIds(), ['shared']);

      // Stale rAF from closing child must not focus replaced parent instance
      const child = makeToggleModal('child', { el: childEl, nonExclusive: true });
      mm.register(child.modal);
      mm.open('shared', () => { pV3.open = true; });
      mm.open('child', () => { child.open = true; childEl.querySelector<HTMLButtonElement>('#c1')!.focus(); });
      mm.close('child');
      // Immediately replace 'shared' with a new instance before rAF runs
      const pV4 = makeToggleModal('shared', { el: parentEl1 });
      pV4.open = true;
      mm.register(pV4.modal);
      otherBtn.focus();
      await flushRaf();
      assert.equal(document.activeElement, otherBtn);

      // Non-shortcut-suppressing modal reopened before rAF must not lose focus back to outsideBtn
      const panel = makeToggleModal('panel', { suppressShortcuts: false });
      mm.close('shared');
      mm.register(panel.modal);
      outsideBtn.focus();
      mm.open('panel', () => { panel.open = true; });
      mm.close('panel');
      mm.open('panel', () => { panel.open = true; });
      otherBtn.focus();
      await flushRaf();
      assert.equal(document.activeElement, otherBtn);

      unregV3(); // stale relative to pV4
      assert.equal(mm.getRegisteredIds().includes('shared'), true);
      mm.unregister('shared');
      assert.equal(mm.getRegisteredIds().includes('shared'), false);
    });
  });

  it('handles prototype-special modal IDs safely without touching Object.prototype', () => {
    const mm = new ModalManager();
    const specialIds = ['__proto__', 'constructor', 'toString', 'hasOwnProperty'];
    const unsubs: Array<() => void> = [];
    const flags = new Map<string, boolean>();

    for (const id of specialIds) {
      flags.set(id, false);
      unsubs.push(
        mm.register({
          id,
          nonExclusive: true,
          isOpen: () => flags.get(id) === true,
          close: () => {
            flags.set(id, false);
          },
        }),
      );
    }

    assert.deepEqual(mm.getRegisteredIds(), specialIds);
    assert.equal(mm.hasOpenModal(), false);

    // Unregistered prototype key operations are safe no-ops
    assert.equal(mm.close('valueOf'), false);
    mm.unregister('prototype');

    for (const id of specialIds) {
      mm.open(id, () => flags.set(id, true));
    }
    assert.deepEqual(mm.getOpenIds(), specialIds);
    assert.equal(mm.shouldSuppressGlobalShortcuts(), true);
    assert.equal(mm.dismissTopOnEscape(), true);
    assert.deepEqual(mm.getOpenIds(), ['__proto__', 'constructor', 'toString']);
    assert.equal(mm.closeAll({ includeNonExclusive: true }), 3);
    assert.deepEqual(mm.getOpenIds(), []);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    for (const u of unsubs) u();
    assert.deepEqual(mm.getRegisteredIds(), []);
  });
});
