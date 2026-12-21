/**
 * Behavioral HappyDOM tests for SettingsModal hardening:
 * 1. Vertical section nav keyboard navigation, roving tabindex, modifier guard, invalid tab fallback.
 * 2. Numeric input and range slider validation (empty, whitespace, NaN, Infinity, out-of-range, focused).
 * 3. Escape handling (search-first, body-focus fallback, focus return to active opener, no trapped focus).
 * 4. Listener, subscription, timer, and post-destroy cleanup across repeated open/close cycles.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { SettingsModal, type SettingsTabId } from '../SettingsModal';
import { settingsStore } from '../../state/settingsStore';
import { store } from '../../state/store';

const CATEGORIES = [
  'appearance',
  'rendering',
  'spectra',
  'data_hpc',
  'scientific_backends',
  'ai_providers',
  'shortcuts',
] as const;

async function waitRaf(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20));
}

function keydown(
  target: EventTarget,
  key: string,
  opts: Partial<KeyboardEventInit> = {},
): KeyboardEvent {
  const ev = new window.KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...opts,
  }) as unknown as KeyboardEvent;
  target.dispatchEvent(ev);
  return ev;
}

function instrumentLifecycle(win: Window & typeof globalThis, tablist: HTMLElement) {
  const timers = new Set<number>();
  const listenerCounts = new Map<string, number>();
  const w = win as unknown as Record<string, (...args: unknown[]) => unknown>;
  const origSet = w.setTimeout.bind(win);
  const origClear = w.clearTimeout.bind(win);

  w.setTimeout = (fn: unknown, ms?: unknown, ...rest: unknown[]) => {
    const id = origSet(
      () => {
        timers.delete(id as number);
        (fn as () => void)();
      },
      ms,
      ...rest,
    ) as number;
    if (typeof ms === 'number' && ms >= 50) timers.add(id);
    return id;
  };
  w.clearTimeout = (id: unknown) => {
    timers.delete(id as number);
    return origClear(id);
  };

  const track = (target: EventTarget, tag: string) => {
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    target.addEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opt?: unknown) => {
      const k = `${tag}:${type}`;
      listenerCounts.set(k, (listenerCounts.get(k) ?? 0) + 1);
      return add(type, fn, opt as boolean);
    }) as typeof target.addEventListener;
    target.removeEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opt?: unknown) => {
      const k = `${tag}:${type}`;
      listenerCounts.set(k, (listenerCounts.get(k) ?? 0) - 1);
      return remove(type, fn, opt as boolean);
    }) as typeof target.removeEventListener;
  };

  track(win, 'window');
  track(win.document as unknown as EventTarget, 'document');
  track(tablist, 'tablist');

  return { timers, listenerCounts };
}

describe('SettingsModal hardening (happy-dom)', () => {
  it('supports vertical roving tabindex keyboard navigation, wraps, ignores modifiers, and handles invalid tab IDs', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
      settingsStore.reset();
      const modal = new SettingsModal();
      document.body.appendChild(modal.el);
      try {
        modal.open('appearance');

        const tab = (id: string) =>
          modal.el.querySelector<HTMLButtonElement>(`[data-settings-nav="${id}"]`)!;
        const pane = (id: string) =>
          modal.el.querySelector<HTMLElement>(`[data-settings-pane="${id}"]`)!;
        const assertOnlyTabActive = (expected: string) => {
          const allTabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[data-settings-nav]'));
          const zeroTabs = allTabs.filter((t) => t.getAttribute('tabindex') === '0');
          assert.equal(zeroTabs.length, 1, `expected exactly one tabindex=0 tab for ${expected}`);
          assert.equal(zeroTabs[0].dataset.settingsNav, expected);
          for (const cat of CATEGORIES) {
            assert.equal(tab(cat).getAttribute('aria-selected'), String(cat === expected), cat);
            assert.equal(pane(cat).hidden, cat !== expected, `pane ${cat}`);
          }
        };

        // Step down through every category and wrap back to appearance
        tab('appearance').focus();
        for (let i = 1; i <= CATEGORIES.length; i++) {
          const nextCat = CATEGORIES[i % CATEGORIES.length];
          const prevCat = CATEGORIES[i - 1];
          const ev = keydown(tab(prevCat), 'ArrowDown');
          assert.equal(ev.defaultPrevented, true);
          assert.equal(document.activeElement, tab(nextCat));
          assertOnlyTabActive(nextCat);
        }

        // ArrowUp wraps from appearance to shortcuts
        keydown(tab('appearance'), 'ArrowUp');
        assert.equal(document.activeElement, tab('shortcuts'));
        assertOnlyTabActive('shortcuts');

        // Home / End
        keydown(tab('shortcuts'), 'Home');
        assert.equal(document.activeElement, tab('appearance'));
        assertOnlyTabActive('appearance');

        keydown(tab('appearance'), 'End');
        assert.equal(document.activeElement, tab('shortcuts'));
        assertOnlyTabActive('shortcuts');

        // Modifier combinations must not hijack tab navigation
        for (const [key, mod] of [
          ['ArrowDown', { ctrlKey: true }],
          ['ArrowUp', { shiftKey: true }],
          ['Home', { altKey: true }],
          ['End', { metaKey: true }],
        ] as const) {
          const ev = keydown(tab('shortcuts'), key, mod);
          assert.equal(ev.defaultPrevented, false, `${key} with modifier must not be swallowed`);
          assertOnlyTabActive('shortcuts');
        }

        // Active search cleared by keyboard tab navigation
        const search = modal.el.querySelector<HTMLInputElement>('[data-slot="settings-search"]')!;
        search.value = 'theme';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        tab('shortcuts').focus();
        keydown(tab('shortcuts'), 'ArrowDown');
        assert.equal(search.value, '');
        assert.equal(document.activeElement, tab('appearance'));
        assertOnlyTabActive('appearance');

        // Invalid tab ID falls back safely to appearance
        modal.setTab('nonexistent-tab' as SettingsTabId);
        assertOnlyTabActive('appearance');
      } finally {
        modal.destroy();
        settingsStore.reset();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('validates numeric inputs and range sliders against empty, NaN, Infinity, and out-of-range values', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
      settingsStore.reset();
      const modal = new SettingsModal();
      document.body.appendChild(modal.el);
      try {
        modal.open('ai_providers');
        settingsStore.updateAiProviderProfile('anthropic', { modelId: 'claude-3-5-haiku-20241022' });
        settingsStore.update({
          aiProvider: 'anthropic',
          slurmCores: 16,
          aiMaxToolSteps: 3,
          aiTokenBudget: 16384,
          defaultSpectraSplitPct: 55,
          viewportExposure: 1.5,
          uiBrightness: 1.05,
          terminalFontSize: 13,
          terminalHeightPx: 320,
        });
        settingsStore.updateAiProviderProfile('anthropic', {
          temperature: 0.7,
          maxOutputTokens: 2048,
        });

        const checkNumberInput = (
          selector: string,
          validInitial: string,
          lowOut: string,
          expectedLow: string,
          highOut: string,
          expectedHigh: string,
          readStore: () => number,
        ) => {
          const inp = modal.el.querySelector<HTMLInputElement>(selector)!;
          assert.ok(inp, selector);
          assert.equal(inp.value, validInitial, `${selector} initial`);

          for (const bad of ['', '   ', 'NaN', 'Infinity', '-Infinity', '1e309', 'abc']) {
            inp.value = bad;
            inp.dispatchEvent(new Event('change', { bubbles: true }));
            assert.equal(String(readStore()), validInitial, `${selector} rejected ${JSON.stringify(bad)}`);
            assert.equal(inp.value, validInitial, `${selector} restored DOM for ${JSON.stringify(bad)}`);
          }

          inp.focus();
          inp.value = lowOut;
          inp.dispatchEvent(new Event('change', { bubbles: true }));
          assert.equal(String(readStore()), expectedLow, `${selector} low clamp`);
          assert.equal(inp.value, expectedLow, `${selector} low DOM`);

          // Repeat out-of-range while focused so store value does not change (changed.size === 0)
          inp.value = lowOut;
          inp.dispatchEvent(new Event('change', { bubbles: true }));
          assert.equal(inp.value, expectedLow, `${selector} repeat low DOM`);

          inp.value = highOut;
          inp.dispatchEvent(new Event('change', { bubbles: true }));
          assert.equal(String(readStore()), expectedHigh, `${selector} high clamp`);
          assert.equal(inp.value, expectedHigh, `${selector} high DOM`);
        };

        checkNumberInput(
          '[data-setting-number="slurmCores"]',
          '16',
          '-5',
          '1',
          '999',
          '128',
          () => settingsStore.get().slurmCores,
        );
        checkNumberInput(
          '[data-slot="ai-temperature"]',
          '0.7',
          '-1',
          '0',
          '9',
          '2',
          () => settingsStore.get().aiProfiles.anthropic.temperature,
        );
        checkNumberInput(
          '[data-slot="ai-max-tokens"]',
          '2048',
          '10',
          '256',
          '999999',
          '32768',
          () => settingsStore.get().aiProfiles.anthropic.maxOutputTokens,
        );
        checkNumberInput(
          '[data-slot="ai-max-steps"]',
          '3',
          '0',
          '1',
          '99',
          '5',
          () => settingsStore.get().aiMaxToolSteps,
        );
        checkNumberInput(
          '[data-slot="ai-token-budget"]',
          '16384',
          '100',
          '2048',
          '9999999',
          '200000',
          () => settingsStore.get().aiTokenBudget,
        );

        // Fixed-temperature models must ignore edits
        settingsStore.updateAiProviderProfile('anthropic', { modelId: 'claude-sonnet-4-20250514' });
        const fixedTemp = modal.el.querySelector<HTMLInputElement>('[data-slot="ai-temperature"]')!;
        const tempBeforeFixedEdit = settingsStore.get().aiProfiles.anthropic.temperature;
        const fixedDomBefore = fixedTemp.value;
        fixedTemp.value = '0.1';
        fixedTemp.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(fixedTemp.readOnly, true);
        assert.equal(fixedTemp.getAttribute('aria-disabled'), 'true');
        assert.equal(settingsStore.get().aiProfiles.anthropic.temperature, tempBeforeFixedEdit);
        assert.notEqual(settingsStore.get().aiProfiles.anthropic.temperature, 0.1);
        assert.equal(fixedTemp.value, fixedDomBefore);

        // Range sliders reject raw empty/NaN/Infinity values (bypassing HTML range midpoint sanitization)
        // and clamp out-of-range values strictly to declared [min, max]
        const checkRange = (
          key: string,
          validInitial: string,
          lowOut: string,
          expectedLow: string,
          highOut: string,
          expectedHigh: string,
          readStore: () => string,
        ) => {
          const inp = modal.el.querySelector<HTMLInputElement>(`[data-setting-range="${key}"]`)!;
          assert.ok(inp, key);
          for (const bad of ['', '   ', 'NaN', 'Infinity']) {
            let written: string | null = null;
            Object.defineProperty(inp, 'value', {
              configurable: true,
              get: () => bad,
              set: (v: string) => {
                written = v;
              },
            });
            try {
              inp.dispatchEvent(new Event('input', { bubbles: true }));
            } finally {
              delete (inp as { value?: string }).value;
            }
            assert.equal(readStore(), validInitial, `range ${key} rejects ${JSON.stringify(bad)}`);
            assert.equal(written, validInitial, `range ${key} restores DOM for ${JSON.stringify(bad)}`);
          }
          inp.value = lowOut;
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          assert.equal(readStore(), expectedLow, `range ${key} low clamp`);
          assert.equal(inp.value, expectedLow, `range ${key} low DOM`);

          inp.value = highOut;
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          assert.equal(readStore(), expectedHigh, `range ${key} high clamp`);
          assert.equal(inp.value, expectedHigh, `range ${key} high DOM`);
        };

        checkRange(
          'defaultSpectraSplitPct',
          '55',
          '10',
          '30',
          '95',
          '75',
          () => String(settingsStore.get().defaultSpectraSplitPct),
        );
        checkRange(
          'viewportExposure',
          '1.5',
          '0.1',
          '0.5',
          '10',
          '3.5',
          () => String(settingsStore.get().viewportExposure),
        );
        checkRange(
          'uiBrightness',
          '105',
          '10',
          '80',
          '200',
          '135',
          () => String(Math.round(settingsStore.get().uiBrightness * 100)),
        );
        checkRange(
          'terminalFontSize',
          '13',
          '4',
          '11',
          '40',
          '16',
          () => String(settingsStore.get().terminalFontSize),
        );
        checkRange(
          'terminalHeightPx',
          '320',
          '50',
          '180',
          '900',
          '520',
          () => String(settingsStore.get().terminalHeightPx),
        );
      } finally {
        modal.destroy();
        settingsStore.reset();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('handles Escape search-first, body-focus Escape, opener focus return across reopen, and disconnected opener cleanup', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
      const openerA = document.createElement('button');
      openerA.textContent = 'Open A';
      const openerB = document.createElement('button');
      openerB.textContent = 'Open B';
      document.body.append(openerA, openerB);

      const modal = new SettingsModal();
      document.body.appendChild(modal.el);
      try {
        // Open from openerA, type search, Escape clears search first while keeping modal open
        openerA.focus();
        modal.open();
        const search = modal.el.querySelector<HTMLInputElement>('[data-slot="settings-search"]')!;
        search.value = 'theme';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        search.focus();

        keydown(search, 'Escape');
        assert.equal(modal.isOpen(), true, 'first Escape clears active search instead of closing');
        assert.equal(search.value, '');

        // Second Escape (even from document.body after a re-render) closes and restores focus to openerA
        keydown(document.body, 'Escape');
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        await waitRaf();
        assert.equal(document.activeElement, openerA);

        // Reopen from openerB: Escape restores focus to openerB, not stale openerA
        openerB.focus();
        modal.open();
        assert.equal(modal.isOpen(), true);
        keydown(document.body, 'Escape');
        assert.equal(modal.isOpen(), false);
        await waitRaf();
        assert.equal(document.activeElement, openerB);

        // If opener is disconnected before close, focus must not remain stranded inside aria-hidden modal
        const tempOpener = document.createElement('button');
        document.body.appendChild(tempOpener);
        tempOpener.focus();
        modal.open();
        const closeBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="close-settings"]')!;
        closeBtn.focus();
        tempOpener.remove();
        modal.close();
        await waitRaf();
        assert.equal(
          modal.el.contains(document.activeElement),
          false,
          'focus must not remain inside aria-hidden modal after close',
        );
      } finally {
        modal.destroy();
        openerA.remove();
        openerB.remove();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('cleans up listeners, timers, and store subscriptions across repeated open/close cycles and destroy()', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origClipboardDesc = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async () => {} },
        configurable: true,
      });

      const notified: string[] = [];
      const modal = new SettingsModal({
        onNotify: (msg) => notified.push(msg),
      });
      const tablist = modal.el.querySelector<HTMLElement>('[role="tablist"]')!;
      const probe = instrumentLifecycle(window as unknown as Window & typeof globalThis, tablist);
      const baseline = new Map(probe.listenerCounts);
      document.body.appendChild(modal.el);

      try {
        // 3 full open/close cycles must not accumulate document or tablist listeners
        for (let cycle = 0; cycle < 3; cycle++) {
          modal.open('appearance');
          const copyBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="copy-mcp-config"]')!;
          copyBtn.click();
          await new Promise((r) => setTimeout(r, 10));
          assert.equal(copyBtn.textContent, 'Copied!');
          const resetBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="reset-settings"]')!;
          resetBtn.click();
          assert.equal(resetBtn.dataset.resetArmed, 'true');

          // Keyboard nav advances strictly one tab per press (no duplicate listeners)
          const appearanceTab = modal.el.querySelector<HTMLButtonElement>('[data-settings-nav="appearance"]')!;
          appearanceTab.focus();
          keydown(appearanceTab, 'ArrowDown');
          assert.equal(
            modal.el.querySelector('[data-settings-nav="rendering"]')?.getAttribute('aria-selected'),
            'true',
          );

          modal.close({ silent: true });
          assert.equal(probe.timers.size, 0, `cycle ${cycle}: timers must be cleared on close()`);
          assert.equal(copyBtn.textContent, 'Copy Config', 'copy button label restored on close()');
          assert.equal(resetBtn.dataset.resetArmed, undefined, 'reset button disarmed on close()');
          for (const [k, count] of probe.listenerCounts) {
            assert.equal(count, baseline.get(k) ?? 0, `cycle ${cycle}: listener ${k} leaked`);
          }
        }

        // In-flight clipboard write resolved after close() must not spawn timers or mutate copy button
        modal.open('ai_providers');
        let releaseAfterClose!: () => void;
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: () =>
              new Promise<void>((res) => {
                releaseAfterClose = res;
              }),
          },
          configurable: true,
        });
        const mcpCopyBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="copy-mcp-config"]')!;
        mcpCopyBtn.click();
        modal.close({ silent: true });
        releaseAfterClose();
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(probe.timers.size, 0, 'post-close clipboard resolution must not spawn timer');
        assert.equal(mcpCopyBtn.textContent, 'Copy Config', 'post-close clipboard resolution must not mutate label');

        // In-flight clipboard write resolved after destroy() must not spawn timers, mutate DOM, or notify
        modal.open('ai_providers');
        let releaseAfterDestroy!: () => void;
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: () =>
              new Promise<void>((res) => {
                releaseAfterDestroy = res;
              }),
          },
          configurable: true,
        });
        mcpCopyBtn.click();

        // Destroy detaches element, stops store subscriptions, and removes all element listeners
        const retainedEl = modal.el;
        const notificationsBeforeDestroy = notified.length;
        modal.destroy();
        // Idempotent second destroy
        modal.destroy();
        releaseAfterDestroy();
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(mcpCopyBtn.textContent, 'Copy Config', 'post-destroy clipboard resolution must not mutate label');
        assert.equal(notified.length, notificationsBeforeDestroy, 'post-destroy clipboard resolution must not notify');

        assert.equal(retainedEl.isConnected, false);
        assert.equal(probe.timers.size, 0);
        for (const [k, count] of probe.listenerCounts) {
          assert.ok(count <= (baseline.get(k) ?? 0), `destroy: listener ${k} leaked`);
        }

        // Post-destroy open/setTab/toggle are safe no-ops
        modal.open('spectra');
        modal.toggle('rendering');
        modal.setTab('data_hpc');
        assert.equal(modal.isOpen(), false);
        for (const [k, count] of probe.listenerCounts) {
          assert.ok(count <= (baseline.get(k) ?? 0), `post-destroy open: listener ${k} leaked`);
        }

        // Store updates after destroy must not mutate detached modal DOM
        const prevDensity = settingsStore.get().uiDensity;
        settingsStore.update({ uiDensity: prevDensity === 'compact' ? 'standard' : 'compact' });
        const prevSwap = store.get().swapPanes;
        store.toggleSwapPanes();
        const swapBtn = retainedEl.querySelector<HTMLButtonElement>('[data-workspace-setting="swapPanes"]')!;
        assert.equal(swapBtn.getAttribute('aria-checked'), String(prevSwap));

        // Clicking retained DOM controls after destroy must not mutate stores or notify
        const densityBefore = settingsStore.get().uiDensity;
        const targetDensity = densityBefore === 'compact' ? 'standard' : 'compact';
        retainedEl
          .querySelector<HTMLButtonElement>(`[data-setting-seg="uiDensity"][data-value="${targetDensity}"]`)!
          .click();
        retainedEl.querySelector<HTMLButtonElement>('[data-action="clear-browser-dataset-cache"]')!.click();
        assert.equal(settingsStore.get().uiDensity, densityBefore);
        assert.equal(notified.length, notificationsBeforeDestroy);
      } finally {
        modal.destroy();
        settingsStore.reset();
        store.patch({ swapPanes: false });
        globalThis.fetch = origFetch;
        if (origClipboardDesc) {
          Object.defineProperty(navigator, 'clipboard', origClipboardDesc);
        } else {
          delete (navigator as unknown as { clipboard?: unknown }).clipboard;
        }
      }
    });
  });

  it('preserves Calm Graphite DOM hygiene invariants (no raw title, no legacy data-tip, no dots/pipes/emojis)', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
      const modal = new SettingsModal();
      document.body.appendChild(modal.el);
      try {
        modal.open();
        const dialog = modal.el.querySelector('[role="dialog"]');
        assert.ok(dialog);
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(modal.el.querySelectorAll('[title]').length, 0);
        assert.equal(modal.el.querySelectorAll('[data-tip]').length, 0);
        const text = modal.el.textContent ?? '';
        assert.equal(/[\u00b7\u2022]/.test(text), false);
        assert.equal(/ \| /.test(text), false);
        assert.equal(/\p{Extended_Pictographic}/u.test(text), false);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });
});
