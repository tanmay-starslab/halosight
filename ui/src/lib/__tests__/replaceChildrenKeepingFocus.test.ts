import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setupDom } from '../../test/domHarness';
import { replaceChildrenKeepingFocus } from '../replaceChildrenKeepingFocus';

describe('replaceChildrenKeepingFocus hardening', () => {
  it('guards null container, null/undefined next node, and empty or invalid attribute selectors', () => {
    assert.doesNotThrow(() =>
      replaceChildrenKeepingFocus(null as unknown as HTMLElement, null as unknown as Node, 'data-id'),
    );

    const dom = setupDom();
    try {
      const container = document.createElement('div');
      const existing = document.createElement('button');
      existing.setAttribute('data-id', 'a');
      container.appendChild(existing);
      document.body.appendChild(container);
      existing.focus();

      // null / undefined clears container instead of inserting literal "null" or "undefined" text.
      replaceChildrenKeepingFocus(container, null as unknown as Node, 'data-id');
      assert.equal(container.textContent, '');
      assert.equal(container.childNodes.length, 0);

      const frag = document.createDocumentFragment();
      const replacement = document.createElement('button');
      replacement.setAttribute('data-id', 'a');
      frag.appendChild(replacement);
      container.appendChild(existing);
      existing.focus();

      replaceChildrenKeepingFocus(container, frag, '   ');
      assert.equal(container.children.length, 1);
      assert.equal(document.activeElement, document.body);

      const frag2 = document.createDocumentFragment();
      const replacement2 = document.createElement('button');
      replacement2.setAttribute('data-id', 'a');
      frag2.appendChild(replacement2);
      replacement.focus();
      assert.doesNotThrow(() => replaceChildrenKeepingFocus(container, frag2, 'data-bad]attr'));
      assert.equal(container.children.length, 1);
    } finally {
      dom.teardown();
    }
  });

  it('ignores detached activeElement and detached matched element', () => {
    let focused = 0;
    const detachedActive = {
      isConnected: false,
      getAttribute: () => 'row-1',
    };
    const nextRow = {
      isConnected: true,
      getAttribute: () => 'row-1',
      focus: () => {
        focused += 1;
      },
    };
    const container = {
      isConnected: true,
      ownerDocument: { activeElement: detachedActive },
      contains: () => true,
      replaceChildren: () => {},
      querySelectorAll: () => [nextRow],
    } as unknown as HTMLElement;

    replaceChildrenKeepingFocus(container, {} as Node, 'data-id');
    assert.equal(focused, 0);

    let detachedMatchFocused = 0;
    const liveActive = {
      isConnected: true,
      getAttribute: () => 'row-1',
    };
    const detachedMatch = {
      isConnected: false,
      getAttribute: () => 'row-1',
      focus: () => {
        detachedMatchFocused += 1;
      },
    };
    const container2 = {
      isConnected: true,
      ownerDocument: { activeElement: liveActive },
      contains: () => true,
      replaceChildren: () => {},
      querySelectorAll: () => [detachedMatch],
    } as unknown as HTMLElement;

    replaceChildrenKeepingFocus(container2, {} as Node, 'data-id');
    assert.equal(detachedMatchFocused, 0);
  });

  it('restores text selection clamped to value length and preserves scrollTop/scrollLeft on re-render', () => {
    const dom = setupDom();
    try {
      const container = document.createElement('div');
      const input = document.createElement('input');
      input.type = 'text';
      input.setAttribute('data-field', 'name');
      input.value = 'abcdef';
      container.appendChild(input);
      document.body.appendChild(container);
      container.scrollTop = 120;
      container.scrollLeft = 24;
      input.focus();
      input.setSelectionRange(2, 5, 'backward');

      const frag = document.createDocumentFragment();
      const nextInput = document.createElement('input');
      nextInput.type = 'text';
      nextInput.setAttribute('data-field', 'name');
      nextInput.value = 'abc'; // shorter than previous selectionEnd=5
      frag.appendChild(nextInput);

      replaceChildrenKeepingFocus(container, frag, 'data-field');
      assert.equal(document.activeElement, nextInput);
      assert.equal(nextInput.selectionStart, 2);
      assert.equal(nextInput.selectionEnd, 3);
      assert.equal(nextInput.selectionDirection, 'backward');
      assert.equal(container.scrollTop, 120);
      assert.equal(container.scrollLeft, 24);
    } finally {
      dom.teardown();
    }
  });

  it('survives selectionStart/setSelectionRange errors, throwing focus/activeElement, and innerHTML fallback', () => {
    const dom = setupDom();
    try {
      const container = document.createElement('div');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.setAttribute('data-field', 'flag');
      container.appendChild(checkbox);
      document.body.appendChild(container);
      checkbox.focus();

      const frag = document.createDocumentFragment();
      const nextCheckbox = document.createElement('input');
      nextCheckbox.type = 'checkbox';
      nextCheckbox.setAttribute('data-field', 'flag');
      frag.appendChild(nextCheckbox);

      assert.doesNotThrow(() => replaceChildrenKeepingFocus(container, frag, 'data-field'));
      assert.equal(document.activeElement, nextCheckbox);
    } finally {
      dom.teardown();
    }

    let appended = false;
    const mockScroll = { top: 64, left: 12 };
    const fallbackEl = {
      ownerDocument: {
        get activeElement() {
          return {
            getAttribute: () => 'x',
          };
        },
      },
      contains: () => true,
      innerHTML: '<p>old</p>',
      get scrollTop() {
        return mockScroll.top;
      },
      set scrollTop(v: number) {
        mockScroll.top = v;
      },
      get scrollLeft() {
        return mockScroll.left;
      },
      set scrollLeft(v: number) {
        mockScroll.left = v;
      },
      appendChild: () => {
        appended = true;
        mockScroll.top = 0;
        mockScroll.left = 0;
      },
      querySelectorAll: () => [
        {
          getAttribute: () => 'x',
          focus: () => {
            throw new Error('focus boom');
          },
        },
      ],
    } as unknown as HTMLElement;

    assert.doesNotThrow(() => replaceChildrenKeepingFocus(fallbackEl, {} as Node, 'data-id'));
    assert.equal(appended, true);
    assert.equal(mockScroll.top, 64);
    assert.equal(mockScroll.left, 12);

    const throwingDoc = {
      ownerDocument: {
        get activeElement() {
          throw new Error('cross-origin');
        },
      },
      replaceChildren: () => {},
    } as unknown as HTMLElement;
    assert.doesNotThrow(() => replaceChildrenKeepingFocus(throwingDoc, {} as Node, 'data-id'));

    let setSelCalls = 0;
    const throwingScrollAndNonFiniteSelection = {
      ownerDocument: {
        activeElement: {
          isConnected: true,
          getAttribute: () => 'x',
          selectionStart: Number.NaN,
          selectionEnd: Number.POSITIVE_INFINITY,
        },
      },
      contains: () => true,
      get scrollTop() {
        throw new Error('scrollTop blocked');
      },
      get scrollLeft() {
        throw new Error('scrollLeft blocked');
      },
      replaceChildren: () => {},
      querySelectorAll: () => [
        {
          isConnected: true,
          getAttribute: () => 'x',
          focus: () => {},
          setSelectionRange: () => {
            setSelCalls += 1;
          },
        },
      ],
    } as unknown as HTMLElement;
    assert.doesNotThrow(() =>
      replaceChildrenKeepingFocus(throwingScrollAndNonFiniteSelection, {} as Node, 'data-id'),
    );
    assert.equal(setSelCalls, 0);
  });
});
