/**
 * Behavioral HappyDOM unit tests hardening `LabsHubModal.ts` and `labsHubCatalog.ts`.
 *
 * Uses HaloSight's built-in `node:test` + `esbuild` runner (`ui/scripts/run-tests.mjs`;
 * this package does not install Vitest).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  LABS_HUB_CATALOG,
  filterLabsHubEntries,
  resolveFocusTrapTarget,
  type LabHubEntry,
  type LabsHubCategoryId,
} from '../../data/labsHubCatalog';
import { resetBackendsStatusCacheForTests, setCachedBackendsStatus } from '../../lib/backendProvenance';
import { resetLabsListCacheForTests, setCachedLabsList } from '../../lib/labClient';
import { toggleShowExplanationsPreference } from '../../lib/scienceExplainer';
import { BUILTIN_TOOLKIT_IDS } from '../../lib/toolkitIds';
import { clearLabFavorites, resetLabFavoritesCacheForTests, toggleLabFavorite } from '../../state/labFavorites';
import { settingsStore } from '../../state/settings';
import { store } from '../../state/store';
import { withDom } from '../../test/domHarness';
import {
  LabsHubModal,
  resolveLabsHubRestoreFocusTarget,
  type LabsHubActions,
} from '../LabsHubModal';

function createStubActions(): LabsHubActions {
  const actions: Record<string, () => void> = {};
  for (const entry of LABS_HUB_CATALOG) {
    actions[entry.actionKey] = () => {};
  }
  return actions as unknown as LabsHubActions;
}

const flushRaf = () => new Promise((r) => setTimeout(r, 25));

function trackEventListeners(target: {
  addEventListener: (...args: unknown[]) => void;
  removeEventListener: (...args: unknown[]) => void;
}) {
  const active = new Map<string, Set<unknown>>();
  const origAdd = target.addEventListener.bind(target);
  const origRemove = target.removeEventListener.bind(target);

  const keyFor = (type: string, capture: unknown) =>
    `${type}:${capture === true || (typeof capture === 'object' && capture !== null && (capture as AddEventListenerOptions).capture) ? 'cap' : 'bub'}`;

  target.addEventListener = (type: unknown, listener: unknown, options?: unknown) => {
    const k = keyFor(String(type), options);
    if (!active.has(k)) active.set(k, new Set());
    active.get(k)!.add(listener);
    origAdd(type, listener, options);
  };
  target.removeEventListener = (type: unknown, listener: unknown, options?: unknown) => {
    const k = keyFor(String(type), options);
    active.get(k)?.delete(listener);
    if (active.get(k)?.size === 0) active.delete(k);
    origRemove(type, listener, options);
  };

  return {
    snapshot: () =>
      new Map(Array.from(active.entries()).map(([k, s]) => [k, new Set(s)])),
    diffCount(baseline: Map<string, Set<unknown>>): Record<string, number> {
      const leaks: Record<string, number> = {};
      for (const [k, s] of active.entries()) {
        const before = baseline.get(k);
        let extra = 0;
        for (const fn of s) {
          if (!before?.has(fn)) extra += 1;
        }
        if (extra > 0) leaks[k] = extra;
      }
      return leaks;
    },
    restore() {
      target.addEventListener = origAdd;
      target.removeEventListener = origRemove;
    },
  };
}

describe('LabsHubModal empty search/filter reset, keyboard nav, Escape focus return, and listener cleanup', () => {
  it('resets empty search, Toolkits filter, Starred filter, native search clear event, and scrollTop cleanly', async () => {
    await withDom(async ({ window, document }) => {
      resetBackendsStatusCacheForTests();
      resetLabsListCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();

      const hub = new LabsHubModal(createStubActions());
      document.body.appendChild(hub.el);

      try {
        hub.open();
        await flushRaf();

        const searchInput = hub.el.querySelector<HTMLInputElement>('[data-slot="search"]')!;
        const bodyEl = hub.el.querySelector<HTMLElement>('[data-slot="body"]')!;
        const emptyEl = hub.el.querySelector<HTMLElement>('[data-slot="empty"]')!;
        const emptyMsg = emptyEl.querySelector<HTMLElement>('.labs-hub-empty-msg')!;
        const clearBtn = hub.el.querySelector<HTMLButtonElement>('[data-action="clear-filter"]')!;
        const missionsEl = hub.el.querySelector<HTMLElement>('[data-slot="starter-missions"]')!;
        const toolkitsBtn = hub.el.querySelector<HTMLButtonElement>('[data-action="toggle-toolkits-filter"]')!;
        const starredBtn = hub.el.querySelector<HTMLButtonElement>('[data-action="toggle-starred-filter"]')!;
        const countEl = hub.el.querySelector<HTMLElement>('[data-slot="count"]')!;
        const cgmTab = hub.el.querySelector<HTMLButtonElement>('[data-category="cgm-spectroscopy"]')!;

        // 1. Non-matching search on a category tab -> empty state -> Show all labs resets all state & focuses search
        cgmTab.click();
        bodyEl.scrollTop = 240;
        searchInput.value = 'zzzz-definitely-no-match';
        searchInput.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(emptyEl.hidden, false);
        assert.equal(emptyMsg.textContent, 'No labs match your filter.');
        assert.equal(missionsEl.hidden, true);

        clearBtn.focus();
        clearBtn.click();
        assert.equal(searchInput.value, '');
        assert.equal(emptyEl.hidden, true);
        assert.equal(missionsEl.hidden, false);
        assert.equal(countEl.textContent, '');
        assert.equal(bodyEl.scrollTop, 0);
        assert.equal(cgmTab.getAttribute('aria-selected'), 'false');
        assert.equal(
          hub.el.querySelector('[data-category="all"]')?.getAttribute('aria-selected'),
          'true',
        );
        assert.equal(document.activeElement, searchInput);

        // 2. Toolkits-only filter with no match -> Toolkits empty message -> Show all labs resets toolkitsOnly
        toolkitsBtn.click();
        searchInput.value = 'zzzz-no-toolkit';
        searchInput.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(emptyEl.hidden, false);
        assert.equal(emptyMsg.textContent, 'No toolkits match your filter.');
        assert.equal(countEl.textContent, `0 of ${BUILTIN_TOOLKIT_IDS.length} toolkits`);

        clearBtn.click();
        assert.equal(toolkitsBtn.getAttribute('aria-pressed'), 'false');
        assert.equal(emptyEl.hidden, true);
        assert.equal(searchInput.value, '');
        assert.equal(document.activeElement, searchInput);

        // 3. Starred-only filter with 0 starred -> Starred empty message -> Show all labs resets starredOnly
        starredBtn.click();
        assert.equal(emptyEl.hidden, false);
        assert.match(emptyMsg.textContent ?? '', /No starred labs or toolkits yet/);
        assert.equal(countEl.textContent, '0 starred');

        clearBtn.click();
        assert.equal(starredBtn.getAttribute('aria-pressed'), 'false');
        assert.equal(emptyEl.hidden, true);
        assert.equal(countEl.textContent, '');
        assert.equal(document.activeElement, searchInput);

        // 4. Native <input type="search"> clear fires 'search' event without 'input'
        searchInput.value = 'voigt';
        searchInput.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.notEqual(countEl.textContent, '');
        searchInput.value = '';
        searchInput.dispatchEvent(new window.Event('search', { bubbles: true }) as unknown as Event);
        assert.equal(countEl.textContent, '');
        assert.equal(missionsEl.hidden, false);

        // 5. Close and reopen resets filters and scrollTop
        cgmTab.click();
        bodyEl.scrollTop = 180;
        searchInput.value = 'cloudy';
        searchInput.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        hub.close({ silent: true, restoreFocus: false });
        hub.open();
        assert.equal(searchInput.value, '');
        assert.equal(bodyEl.scrollTop, 0);
        assert.equal(toolkitsBtn.getAttribute('aria-pressed'), 'false');
        assert.equal(starredBtn.getAttribute('aria-pressed'), 'false');
        assert.equal(
          hub.el.querySelector('[data-category="all"]')?.getAttribute('aria-selected'),
          'true',
        );
      } finally {
        hub.destroy();
      }
    });
  });

  it('writes the lists only when they change, keeps focus, and always shows what a full rebuild would', async () => {
    await withDom(async ({ window, document }) => {
      resetBackendsStatusCacheForTests();
      resetLabsListCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();
      const labs = (version: string | null) => ({
        labs: [{ id: 'mesa', name: 'MESA', summary: '', engine: { available: version !== null, version, python: 'python3' } }],
      });
      const backends = (available: boolean) =>
        ({ packages: [{ id: 'trident', name: 'Trident', available, version: available ? '1' : null }] }) as unknown as Parameters<
          typeof setCachedBackendsStatus
        >[0];
      setCachedBackendsStatus(backends(false));
      setCachedLabsList(labs(null));

      const hub = new LabsHubModal(createStubActions());
      document.body.appendChild(hub.el);
      const inner = hub as unknown as { gridHtml: Map<unknown, string>; renderGrid(): void };
      const grid = hub.el.querySelector<HTMLElement>('[data-slot="grid"]')!;
      const toolkits = hub.el.querySelector<HTMLElement>('[data-slot="toolkits-grid"]')!;
      const body = hub.el.querySelector<HTMLElement>('[data-slot="body"]')!;
      // rows written or moved: any child added to or removed from a list, or the list itself moved in the body
      let writes = 0;
      const observer = new window.MutationObserver((records) => {
        for (const r of records) if ([grid, toolkits, body].includes(r.target as unknown as HTMLElement)) writes += 1;
      });
      observer.observe(body as never, { childList: true, subtree: true });
      const settle = async () => {
        await flushRaf();
        const n = writes;
        writes = 0;
        return n;
      };
      // icon gradients get new numbers on every render
      const html = (el: HTMLElement) => el.outerHTML.replace(/((?:id="|url\(#)[\w-]+-i)\d+/g, '$1');
      const look = () => [html(grid), html(toolkits), Array.from(body.children).indexOf(grid)];
      const sameAsRebuild = async (after: string) => {
        const shown = look();
        inner.gridHtml.clear();
        inner.renderGrid();
        assert.deepEqual(shown, look(), `after ${after}`);
        const rows = grid.childElementCount + toolkits.childElementCount;
        assert.equal((await settle()) > 0, rows > 0, 'the forced rebuild was a real one');
      };

      try {
        hub.open();
        await settle();
        hub.close();
        hub.open();
        assert.equal(await settle(), 0, 'reopening an unchanged hub writes no rows');
        await sameAsRebuild('reopening');

        const star = grid.querySelector<HTMLButtonElement>('[data-action="toggle-star"]')!;
        star.focus();
        setCachedLabsList(labs(null));
        setCachedBackendsStatus(backends(false));
        assert.equal(await settle(), 0, 'an unchanged status writes no rows');
        assert.equal(document.activeElement, star, 'and leaves the focus where it was');

        const menu = toolkits.querySelector<HTMLButtonElement>('[data-action="open-window-mode-menu"]')!;
        const before = look();
        menu.click();
        assert.notDeepEqual(look(), before, 'the open menu marks its button');
        setCachedLabsList(labs(null));
        assert.deepEqual(look(), before, 'a refresh closes it without a trace');
        assert.equal(document.activeElement, menu);

        const search = hub.el.querySelector<HTMLInputElement>('[data-slot="search"]')!;
        const type = (text: string) => {
          search.value = text;
          search.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        };
        const press = (selector: string) => hub.el.querySelector<HTMLButtonElement>(selector)!.click();
        const actions: Array<[string, () => void]> = [
          ['a new lab status', () => setCachedLabsList(labs('1-i4'))],
          ['a version that differs only in a number like the icons have', () => setCachedLabsList(labs('1-i5'))],
          ['a new backend status', () => setCachedBackendsStatus(backends(true))],
          ['starring', () => press('[data-slot="grid"] [data-action="toggle-star"]')],
          ['a search', () => type('voigt')],
          ['a search with a best match among the labs', () => type(LABS_HUB_CATALOG[0].title)],
          ['a search without a match', () => type('zzzz-no-match')],
          ['clearing the search', () => type('')],
          ['a search without a match, cleared again', () => (type('zzzz-no-match'), type(''))],
          ['toolkits only, and back to the same list', () => (press('[data-action="toggle-toolkits-filter"]'), press('[data-action="toggle-toolkits-filter"]'))],
          ['a category', () => press('[data-category="cgm-spectroscopy"]')],
          ['toolkits only', () => press('[data-action="toggle-toolkits-filter"]')],
          ['starred only', () => press('[data-action="toggle-starred-filter"]')],
          ['all labs', () => press('[data-category="all"]')],
          ['a backend setting', () => settingsStore.setBackendMode('prospector', 'preview')],
        ];
        for (const [name, act] of actions) {
          act();
          await settle();
          await sameAsRebuild(name);
        }
      } finally {
        observer.disconnect();
        settingsStore.setBackendMode('prospector', 'auto');
        clearLabFavorites();
        hub.destroy();
      }
    });
  });

  it('guards IME composition and modifier keys, walks arrow nav bounds, and handles backdrop drag safely', async () => {
    await withDom(async ({ window, document }) => {
      resetBackendsStatusCacheForTests();
      resetLabsListCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();

      let launched = 0;
      const opener = document.createElement('button');
      opener.textContent = 'Labs';
      document.body.appendChild(opener);

      const hub = new LabsHubModal({
        ...createStubActions(),
        onOpenToolkit: () => {
          launched += 1;
        },
        onOpenVoigtLab: () => {
          launched += 1;
        },
      });
      document.body.appendChild(hub.el);

      try {
        opener.focus();
        hub.open();
        await flushRaf();

        const searchInput = hub.el.querySelector<HTMLInputElement>('[data-slot="search"]')!;
        const winEl = hub.el.querySelector<HTMLElement>('.labs-hub-window')!;

        // IME composition Enter/Escape must NOT launch a lab or close the modal
        searchInput.focus();
        const imeEnter = new window.KeyboardEvent('keydown', {
          key: 'Enter',
          isComposing: true,
          bubbles: true,
          cancelable: true,
        });
        searchInput.dispatchEvent(imeEnter as unknown as Event);
        assert.equal(launched, 0);
        assert.equal(hub.isOpen(), true);

        const imeEsc = new window.KeyboardEvent('keydown', {
          key: 'Escape',
          isComposing: true,
          bubbles: true,
          cancelable: true,
        });
        document.dispatchEvent(imeEsc as unknown as Event);
        assert.equal(hub.isOpen(), true);

        const keyCode229Esc = new window.KeyboardEvent('keydown', {
          key: 'Escape',
          keyCode: 229,
          bubbles: true,
          cancelable: true,
        });
        document.dispatchEvent(keyCode229Esc as unknown as Event);
        assert.equal(hub.isOpen(), true);

        // Modified ArrowDown on a card must not hijack focus
        const rows = Array.from(
          hub.el.querySelectorAll<HTMLElement>('.labs-hub-toolkit-open, .labs-hub-card'),
        );
        assert.ok(rows.length >= 2);
        rows[0].focus();
        rows[0].dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'ArrowDown',
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }) as unknown as Event,
        );
        assert.equal(document.activeElement, rows[0]);

        // ArrowDown at last row stays pinned on last row
        const lastRow = rows[rows.length - 1];
        lastRow.focus();
        lastRow.dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'ArrowDown',
            bubbles: true,
            cancelable: true,
          }) as unknown as Event,
        );
        assert.equal(document.activeElement, lastRow);

        // Drag starting inside dialog and releasing on backdrop must NOT close modal
        winEl.dispatchEvent(new window.PointerEvent('pointerdown', { button: 0, bubbles: true }) as unknown as Event);
        hub.el.dispatchEvent(new window.PointerEvent('pointerup', { button: 0, bubbles: true }) as unknown as Event);
        hub.el.dispatchEvent(new window.MouseEvent('click', { button: 0, bubbles: true }) as unknown as Event);
        assert.equal(hub.isOpen(), true, 'drag from dialog to backdrop must not dismiss modal');

        // Direct backdrop click closes modal and restores focus to opener
        hub.el.dispatchEvent(new window.PointerEvent('pointerdown', { button: 0, bubbles: true }) as unknown as Event);
        hub.el.dispatchEvent(new window.PointerEvent('pointerup', { button: 0, bubbles: true }) as unknown as Event);
        hub.el.dispatchEvent(new window.MouseEvent('click', { button: 0, bubbles: true }) as unknown as Event);
        assert.equal(hub.isOpen(), false);
        assert.equal(document.activeElement, opener);
      } finally {
        hub.destroy();
        opener.remove();
      }
    });
  });

  it('restores Escape focus cleanly through menu-dropdown triggers, disabled/hidden openers, and hidden window-menu triggers', async () => {
    await withDom(async ({ window, document }) => {
      resetBackendsStatusCacheForTests();
      resetLabsListCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();

      // Header fallback trigger
      const headerTrigger = document.createElement('button');
      headerTrigger.className = 'menu-trigger';
      headerTrigger.setAttribute('data-cmd', 'open-labs-hub');
      headerTrigger.textContent = 'Labs';
      document.body.appendChild(headerTrigger);

      // Dropdown menu item inside .menu-item-wrap
      const menuWrap = document.createElement('div');
      menuWrap.className = 'menu-item-wrap';
      const menuBtn = document.createElement('button');
      menuBtn.className = 'menu-trigger';
      menuBtn.textContent = 'Tools';
      const dropdown = document.createElement('div');
      dropdown.className = 'menu-dropdown';
      const menuItem = document.createElement('button');
      menuItem.textContent = 'Labs Hub';
      dropdown.appendChild(menuItem);
      menuWrap.append(menuBtn, dropdown);
      document.body.appendChild(menuWrap);

      // Hidden/disabled ancestor opener
      const wrapper = document.createElement('div');
      const altTrigger = document.createElement('button');
      altTrigger.textContent = 'Alt';
      wrapper.appendChild(altTrigger);
      document.body.appendChild(wrapper);

      const hub = new LabsHubModal(createStubActions());
      document.body.appendChild(hub.el);

      try {
        // 1. Opening from a .menu-dropdown item resolves restore target back to its .menu-trigger
        menuItem.focus();
        hub.open();
        await flushRaf();
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(hub.isOpen(), false);
        assert.equal(document.activeElement, menuBtn);

        // 2. If opener becomes inside display:none ancestor while modal is open, Escape falls back to header trigger
        altTrigger.focus();
        hub.open();
        await flushRaf();
        wrapper.style.display = 'none';
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(hub.isOpen(), false);
        assert.equal(document.activeElement, headerTrigger);

        // 3. If opener becomes disabled while open, Escape falls back to header trigger
        wrapper.style.display = '';
        altTrigger.focus();
        hub.open();
        await flushRaf();
        altTrigger.disabled = true;
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(hub.isOpen(), false);
        assert.equal(document.activeElement, headerTrigger);

        // 4. resolveLabsHubRestoreFocusTarget rejects disabled, inert, and aria-hidden candidates
        const disabledStub = { isConnected: true, disabled: true, focus() {} };
        const inertStub = {
          isConnected: true,
          closest: (sel: string) => (sel.includes('[inert]') ? {} : null),
          focus() {},
        };
        const fallbackStub = { isConnected: true, focus() {} };
        assert.equal(resolveLabsHubRestoreFocusTarget(disabledStub, fallbackStub), fallbackStub);
        assert.equal(resolveLabsHubRestoreFocusTarget(inertStub, fallbackStub), fallbackStub);

        // 5. Window-menu Escape falls back to searchInput if active trigger became hidden
        hub.open();
        await flushRaf();
        const searchInput = hub.el.querySelector<HTMLInputElement>('[data-slot="search"]')!;
        const tkTrigger = hub.el.querySelector<HTMLButtonElement>(
          '[data-slot="toolkits-grid"] [data-action="open-window-mode-menu"]',
        )!;
        tkTrigger.click();
        tkTrigger.hidden = true;
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(hub.isOpen(), true);
        assert.equal(document.activeElement, searchInput);
      } finally {
        hub.destroy();
        headerTrigger.remove();
        menuWrap.remove();
        wrapper.remove();
      }
    });
  });

  it('removes window, document, and roving-tablist listeners and unsubscribes all stores on destroy()', async () => {
    await withDom(async ({ window, document }) => {
      resetBackendsStatusCacheForTests();
      resetLabsListCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();

      const winTracker = trackEventListeners(window as unknown as Parameters<typeof trackEventListeners>[0]);
      const docTracker = trackEventListeners(document as unknown as Parameters<typeof trackEventListeners>[0]);
      const winBase = winTracker.snapshot();
      const docBase = docTracker.snapshot();

      const hub = new LabsHubModal(createStubActions());
      document.body.appendChild(hub.el);
      const tabsWrap = hub.el.querySelector<HTMLElement>('[data-slot="tabs"]')!;
      const tabs = Array.from(tabsWrap.querySelectorAll<HTMLButtonElement>('[role="tab"]'));

      // Spy on renderGrid post-destroy
      let renderCalls = 0;
      const origRenderGrid = (hub as unknown as { renderGrid: () => void }).renderGrid.bind(hub);
      (hub as unknown as { renderGrid: () => void }).renderGrid = () => {
        renderCalls += 1;
        origRenderGrid();
      };

      hub.open();
      await flushRaf();

      // Confirm roving tablist responds while alive
      tabs[0].focus();
      const liveArrow = new window.KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true,
        cancelable: true,
      });
      tabs[0].dispatchEvent(liveArrow as unknown as Event);
      assert.equal(liveArrow.defaultPrevented, true, 'roving tablist should handle ArrowRight before destroy()');

      // Destroy must clean up window, document, roving tablist, and store subscriptions
      hub.destroy();
      const renderCallsAfterDestroy = renderCalls;

      assert.deepEqual(winTracker.diffCount(winBase), {}, 'window listeners leaked after destroy()');
      assert.deepEqual(docTracker.diffCount(docBase), {}, 'document listeners leaked after destroy()');
      assert.equal(hub.el.isConnected, false);

      const deadArrow = new window.KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true,
        cancelable: true,
      });
      tabs[0].dispatchEvent(deadArrow as unknown as Event);
      assert.equal(deadArrow.defaultPrevented, false, 'roving tablist listener must be removed on destroy()');

      // Post-destroy mutations across subscribed stores must not invoke renderGrid or throw
      toggleLabFavorite('voigt-lab');
      toggleShowExplanationsPreference(store.get().uiMode, store.get().experienceMode);
      settingsStore.setBackendMode('cloudy', 'preview');
      settingsStore.setBackendMode('cloudy', 'auto');
      assert.equal(renderCalls, renderCallsAfterDestroy);

      // Post-destroy resize and Escape dispatch must be complete no-ops
      assert.doesNotThrow(() => {
        window.dispatchEvent(new window.Event('resize'));
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
      });

      // Double destroy is safe
      assert.doesNotThrow(() => hub.destroy());

      winTracker.restore();
      docTracker.restore();
      clearLabFavorites();
      resetLabFavoritesCacheForTests();
    });
  });

  it('hardens resolveFocusTrapTarget and filterLabsHubEntries edge cases while keeping catalog clean', () => {
    const items = ['a', 'b', 'c'];
    assert.equal(resolveFocusTrapTarget(items, 'not-in-list', true, false), 'a');
    assert.equal(resolveFocusTrapTarget(items, 'not-in-list', true, true), 'c');

    const custom: LabHubEntry[] = [
      {
        id: 'Alpha-Lab',
        actionKey: 'onOpenVoigtLab',
        title: 'First',
        description: 'Desc',
        category: 'cgm-spectroscopy',
        icon: 'search',
        keywords: ['alpha'],
      },
      {
        id: 'alpha-lab',
        actionKey: 'onOpenVoigtLab',
        title: 'Case-Duplicate',
        description: 'Desc',
        category: 'cgm-spectroscopy',
        icon: 'search',
        keywords: ['alpha'],
      },
    ];
    assert.deepEqual(
      filterLabsHubEntries(custom, '  cgm-spectroscopy  ' as LabsHubCategoryId, 'alpha').map((e) => e.title),
      ['First'],
    );
    assert.deepEqual(
      filterLabsHubEntries(custom, 42 as unknown as LabsHubCategoryId, ''),
      [],
    );
    assert.equal(filterLabsHubEntries(custom, '   ' as LabsHubCategoryId, '').length, 1);

    // Check LabsHubModal.ts invariants: single data-tooltip system, no raw title, no dot/pipe UI copy, no emoji
    const modalSrc = readFileSync(resolve(process.cwd(), 'src/components/LabsHubModal.ts'), 'utf8');
    assert.equal(/\stitle="[^"]+"/.test(modalSrc), false, 'LabsHubModal must not use native title attributes');
    assert.equal(/\p{Extended_Pictographic}/u.test(modalSrc), false, 'LabsHubModal must contain no emojis');
    assert.equal(/[\u00b7\u2022]/.test(modalSrc), false, 'LabsHubModal must contain no dot separators');
    assert.ok(modalSrc.includes('this._unsubTablist?.()'), 'destroy() must unbind roving tablist listeners');
    assert.ok(modalSrc.includes('this._unsubBackdropGuard?.()'), 'destroy() must unbind backdrop click guard');
    assert.equal(BUILTIN_TOOLKIT_IDS.length, 47, 'All 47 built-in toolkits must remain intact');
    assert.equal(LABS_HUB_CATALOG.length, 120, 'All 120 LABS_HUB_CATALOG entries must remain intact');
  });
});
