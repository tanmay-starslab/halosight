import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type DomTestContext, withDom } from '../../test/domHarness';
import {
  bindRovingTablist,
  handleRovingTablistKeydown,
  installDelegatedRovingTablist,
  isRovingTabAvailable,
  resolveRovingTabIndex,
  syncRovingTablistState,
  type TabElementLike,
} from '../rovingTablist';

function dispatchKey(
  win: DomTestContext['window'],
  target: Element,
  key: string,
  init: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {},
): { defaultPrevented: boolean } {
  const ev = new win.KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(ev as unknown as Event);
  return ev;
}

function makeFakeTab(id: string): TabElementLike & {
  id: string;
  attrs: Map<string, string>;
  classes: Set<string>;
  focused: number;
  clicked: number;
} {
  const attrs = new Map<string, string>();
  const classes = new Set<string>();
  const tab = {
    id,
    attrs,
    classes,
    tabIndex: -1,
    focused: 0,
    clicked: 0,
    classList: {
      toggle(token: string, force?: boolean): boolean {
        const next = force ?? !classes.has(token);
        if (next) classes.add(token);
        else classes.delete(token);
        return next;
      },
      contains(token: string): boolean {
        return classes.has(token);
      },
    },
    setAttribute(name: string, value: string): void {
      attrs.set(name, value);
    },
    getAttribute(name: string): string | null {
      return attrs.get(name) ?? null;
    },
    hasAttribute(name: string): boolean {
      return attrs.has(name);
    },
    focus(): void {
      tab.focused += 1;
    },
    click(): void {
      tab.clicked += 1;
    },
  };
  return tab;
}

describe('rovingTablist edge cases and HappyDOM behavior', () => {
  it('handles empty, negative, non-finite counts and indices safely in resolveRovingTabIndex', () => {
    assert.equal(resolveRovingTabIndex(0, 0, 'ArrowRight'), null);
    assert.equal(resolveRovingTabIndex(0, -2, 'Home'), null);
    assert.equal(resolveRovingTabIndex(0, Number.NaN, 'ArrowRight'), null);
    assert.equal(resolveRovingTabIndex(0, Number.POSITIVE_INFINITY, 'End'), null);
    assert.equal(resolveRovingTabIndex(0, 0.5, 'ArrowRight'), null);

    // Non-finite currentIndex falls back safely to 0 rather than returning NaN
    assert.equal(resolveRovingTabIndex(Number.NaN, 3, 'ArrowRight'), 1);
    assert.equal(resolveRovingTabIndex(Number.POSITIVE_INFINITY, 3, 'ArrowLeft'), 2);
    assert.equal(resolveRovingTabIndex(Number.NaN, 3, 'Home'), 0);
    assert.equal(resolveRovingTabIndex(Number.NaN, 3, 'End'), 2);

    // Vertical & horizontal wrap
    assert.equal(resolveRovingTabIndex(2, 3, 'ArrowDown', 'vertical'), 0);
    assert.equal(resolveRovingTabIndex(0, 3, 'ArrowUp', 'vertical'), 2);
    assert.equal(resolveRovingTabIndex(0, 3, 'ArrowUp', 'horizontal'), null);
    assert.equal(resolveRovingTabIndex(0, 3, 'ArrowDown', 'horizontal'), null);
  });

  it('skips dynamically hidden, disabled, case-insensitive aria-disabled/aria-hidden, CSS-hidden, and removed tabs', async () => {
    await withDom(({ window, document }) => {
      const tablist = document.createElement('div');
      tablist.setAttribute('role', 'tablist');
      tablist.innerHTML = `
        <button type="button" role="tab" id="t0" aria-selected="true" tabindex="0">Zero</button>
        <button type="button" role="tab" id="t1" aria-selected="false" tabindex="-1">One</button>
        <button type="button" role="tab" id="t2" aria-selected="false" tabindex="-1">Two</button>
        <button type="button" role="tab" id="t3" aria-selected="false" tabindex="-1">Three</button>
        <button type="button" role="tab" id="t4" aria-selected="false" tabindex="-1">Four</button>
      `;
      document.body.appendChild(tablist);
      const clicked: string[] = [];
      tablist.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement | null)?.closest('button');
        if (btn) clicked.push(btn.id);
      });

      const dispose = bindRovingTablist(tablist);
      try {
        const [t0, t1, t2, t3, t4] = Array.from(
          tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
        );

        // Dynamically mutate states after bind
        t1.setAttribute('aria-disabled', ' TRUE ');
        t2.hidden = true;
        t3.style.display = 'none';
        t4.style.visibility = 'collapse';
        assert.equal(isRovingTabAvailable(t1), false);
        assert.equal(isRovingTabAvailable(t2), false);
        assert.equal(isRovingTabAvailable(t3), false);
        assert.equal(isRovingTabAvailable(t4), false);

        // Only t0 available -> arrows are no-ops
        t0.focus();
        const evOnlyOne = dispatchKey(window, t0, 'ArrowRight');
        assert.equal(evOnlyOne.defaultPrevented, false);
        assert.equal(document.activeElement, t0);
        assert.deepEqual(clicked, []);

        // Restore t3 and t4, remove t2 from DOM dynamically
        t3.style.display = '';
        t4.style.visibility = '';
        t2.remove();

        // ArrowRight wraps t0 -> t3 -> t4 -> t0, skipping aria-disabled t1 and removed t2
        dispatchKey(window, t0, 'ArrowRight');
        assert.equal(document.activeElement, t3);
        dispatchKey(window, t3, 'ArrowRight');
        assert.equal(document.activeElement, t4);
        dispatchKey(window, t4, 'ArrowRight');
        assert.equal(document.activeElement, t0);
        dispatchKey(window, t0, 'ArrowLeft');
        assert.equal(document.activeElement, t4);
        dispatchKey(window, t4, 'Home');
        assert.equal(document.activeElement, t0);
        dispatchKey(window, t0, 'End');
        assert.equal(document.activeElement, t4);

        assert.deepEqual(clicked, ['t3', 't4', 't0', 't4', 't0', 't4']);

        // Case-insensitive ancestor aria-hidden="TRUE" hides descendants
        const hiddenAncestor = document.createElement('div');
        hiddenAncestor.setAttribute('aria-hidden', 'TRUE');
        const hiddenDescendant = document.createElement('button');
        hiddenDescendant.setAttribute('role', 'tab');
        hiddenAncestor.appendChild(hiddenDescendant);
        document.body.appendChild(hiddenAncestor);
        assert.equal(isRovingTabAvailable(hiddenDescendant), false);

        // visibility:visible child overrides ancestor inline visibility:hidden even before layout/CSS
        const visParent = document.createElement('div');
        visParent.style.visibility = 'hidden';
        const visChild = document.createElement('button');
        visChild.setAttribute('role', 'tab');
        visChild.style.visibility = 'visible';
        visParent.appendChild(visChild);
        assert.equal(isRovingTabAvailable(visChild), true);
      } finally {
        dispose();
      }
    });
  });

  it('handles empty tablist, single-tab repair, removed stale tab arrays, null slots, and duplicate selection', async () => {
    await withDom(({ window, document }) => {
      // Empty tablist
      const emptyList = document.createElement('div');
      emptyList.setAttribute('role', 'tablist');
      document.body.appendChild(emptyList);
      const disposeEmpty = bindRovingTablist(emptyList);
      const disposeDelegated = installDelegatedRovingTablist(document);
      try {
        assert.equal(handleRovingTablistKeydown([], null, {
          key: 'ArrowRight',
          preventDefault: () => {
            throw new Error('should not preventDefault on empty tablist');
          },
          stopPropagation: () => {},
        }), null);

        // Dispatching on empty tablist does not throw
        dispatchKey(window, emptyList, 'Home');
        emptyList.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event);

        // Single-tab repair: disabled tab holding tabindex="0" loses tab stop on focusin
        const singleList = document.createElement('div');
        singleList.setAttribute('role', 'tablist');
        singleList.innerHTML =
          '<button type="button" role="tab" id="only" aria-selected="true" tabindex="0">Only</button>';
        document.body.appendChild(singleList);
        const only = singleList.querySelector<HTMLButtonElement>('#only')!;
        only.disabled = true;
        only.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event);
        assert.equal(only.getAttribute('tabindex'), '-1');

        // Single available tab missing tabindex="0" gets restored on focusin
        only.disabled = false;
        only.setAttribute('tabindex', '-1');
        only.tabIndex = -1;
        only.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event);
        assert.equal(only.getAttribute('tabindex'), '0');

        // Stale array passed to handleRovingTablistKeydown excludes removed DOM element
        const liveList = document.createElement('div');
        liveList.setAttribute('role', 'tablist');
        liveList.innerHTML = `
          <button type="button" role="tab" id="a">A</button>
          <button type="button" role="tab" id="b">B</button>
          <button type="button" role="tab" id="c">C</button>
        `;
        document.body.appendChild(liveList);
        const [a, b, c] = Array.from(liveList.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        b.remove();
        const nextIdx = handleRovingTablistKeydown(
          [a, b, c],
          a,
          { key: 'ArrowRight', preventDefault: () => {}, stopPropagation: () => {} },
        );
        assert.equal(nextIdx, 2, 'must skip removed element b and move to c');
        assert.equal(b.getAttribute('tabindex'), '-1');
        assert.equal(c.getAttribute('tabindex'), '0');

        // Removed currentTab while siblings remain connected returns null
        const staleCurrent = handleRovingTablistKeydown(
          [a, b, c],
          b,
          { key: 'ArrowRight', preventDefault: () => {}, stopPropagation: () => {} },
        );
        assert.equal(staleCurrent, null);
      } finally {
        disposeDelegated();
        disposeEmpty();
      }
    });

    // Sparse/null slots & duplicate isSelected matches guarantee at most one tabindex="0"
    const t0 = makeFakeTab('t0');
    const t1 = makeFakeTab('t1');
    const t2 = makeFakeTab('t2');
    syncRovingTablistState(
      [null as unknown as TabElementLike, t0, t1, t2],
      (t) => t === t1 || t === t2,
    );
    assert.equal(t0.tabIndex, -1);
    assert.equal(t1.tabIndex, 0);
    assert.equal(t1.attrs.get('aria-selected'), 'true');
    assert.equal(t2.tabIndex, -1);
    assert.equal(t2.attrs.get('aria-selected'), 'false');
  });

  it('reads aria-orientation dynamically, works on non-role=tablist containers, scopes delegated root, and cleans up listeners on destroy', async () => {
    await withDom(({ window, document }) => {
      // Plain container without role="tablist" + dynamic orientation change
      const container = document.createElement('div');
      container.setAttribute('aria-orientation', 'horizontal');
      container.innerHTML = `
        <button type="button" class="custom-tab" id="c0" aria-selected="true" tabindex="0">C0</button>
        <button type="button" class="custom-tab" id="c1" aria-selected="false" tabindex="-1">C1</button>
        <button type="button" class="custom-tab" id="c2" aria-selected="false" tabindex="-1">C2</button>
      `;
      document.body.appendChild(container);
      const [c0, c1, c2] = Array.from(container.querySelectorAll<HTMLButtonElement>('.custom-tab'));
      let clicks = 0;
      container.addEventListener('click', () => {
        clicks += 1;
      });

      const disposeContainer = bindRovingTablist(container, '.custom-tab');

      // Initially horizontal: ArrowDown ignored
      c0.focus();
      dispatchKey(window, c0, 'ArrowDown');
      assert.equal(document.activeElement, c0);
      assert.equal(clicks, 0);

      // Switch orientation dynamically to vertical: ArrowDown now moves c0 -> c1, ArrowUp wraps c0 -> c2
      container.setAttribute('aria-orientation', 'vertical');
      dispatchKey(window, c0, 'ArrowDown');
      assert.equal(document.activeElement, c1);
      dispatchKey(window, c1, 'ArrowUp');
      assert.equal(document.activeElement, c0);
      dispatchKey(window, c0, 'ArrowUp');
      assert.equal(document.activeElement, c2);
      assert.equal(clicks, 3);

      // focusin repair also runs on custom bindRovingTablist containers
      c2.hidden = true;
      c0.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event);
      assert.equal(c2.getAttribute('tabindex'), '-1');
      assert.equal(c0.getAttribute('tabindex'), '0');
      c2.hidden = false;

      // Destroy removes listeners (and double-destroy is idempotent)
      disposeContainer();
      disposeContainer();
      const clicksAfterDestroy = clicks;
      c0.focus();
      const afterEv = dispatchKey(window, c0, 'ArrowDown');
      assert.equal(afterEv.defaultPrevented, false);
      assert.equal(document.activeElement, c0);
      assert.equal(clicks, clicksAfterDestroy);

      // Delegated handler scoped to an HTMLElement root ignores tablists outside root
      const scopedRoot = document.createElement('div');
      const outside = document.createElement('div');
      outside.setAttribute('role', 'tablist');
      outside.innerHTML = `
        <button type="button" role="tab" id="out0" aria-selected="true" tabindex="0">O0</button>
        <button type="button" role="tab" id="out1" aria-selected="false" tabindex="-1">O1</button>
      `;
      const inside = document.createElement('div');
      inside.setAttribute('role', 'tablist');
      inside.innerHTML = `
        <button type="button" role="tab" id="in0" aria-selected="true" tabindex="0">I0</button>
        <button type="button" role="tab" id="in1" aria-selected="false" tabindex="-1">I1</button>
      `;
      scopedRoot.appendChild(inside);
      document.body.append(outside, scopedRoot);

      const disposeScoped = installDelegatedRovingTablist(scopedRoot);
      const out0 = document.getElementById('out0') as HTMLButtonElement;
      const in0 = document.getElementById('in0') as HTMLButtonElement;
      const in1 = document.getElementById('in1') as HTMLButtonElement;

      out0.focus();
      const outEv = dispatchKey(window, out0, 'ArrowRight');
      assert.equal(outEv.defaultPrevented, false);
      assert.equal(document.activeElement, out0);

      in0.focus();
      dispatchKey(window, in0, 'ArrowRight');
      assert.equal(document.activeElement, in1);

      // After disposeScoped, delegated handler no longer fires (idempotent double dispose)
      disposeScoped();
      disposeScoped();
      const afterDelegatedEv = dispatchKey(window, in1, 'ArrowLeft');
      assert.equal(afterDelegatedEv.defaultPrevented, false);
      assert.equal(document.activeElement, in1);
    });
  });

  it('null tablist and invalid delegated root return safe no-op disposers', () => {
    const noop1 = bindRovingTablist(null);
    noop1();
    const noop2 = installDelegatedRovingTablist(null as unknown as Document);
    noop2();
  });
});
