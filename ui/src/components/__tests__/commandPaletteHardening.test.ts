/**
 * Behavioral HappyDOM tests for CommandPalette hardening:
 * fuzzy-match edge cases, disabled commands, keyboard navigation
 * (ArrowUp/ArrowDown wrap skipping disabled, Home/End, Enter guards,
 * Escape close + focus restoration), and listener/timer/RAF cleanup.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Window as HappyWindow } from 'happy-dom';
import { CATALOG_OBJECTS, EMISSION_LINES_12, FIELDS } from '../../data/catalog';
import { store } from '../../state/store';
import { withDom } from '../../test/domHarness';
import { CommandPalette, paletteQueryTerms, type CommandPaletteActions } from '../CommandPalette';

interface PaletteInternalItem {
  group: string;
  title: string;
  subtitle: string;
  titleLower: string;
  subtitleLower: string;
  haystack: string;
  priority: number;
  run: () => void;
  explorerSafe: boolean;
  visible?: () => boolean;
  disabled?: () => boolean;
}

type PaletteInternals = {
  items: PaletteInternalItem[];
  filtered: PaletteInternalItem[];
  selectedIndex: number;
  filterAndRender: (query: string) => void;
};

const flushRaf = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function createOpener(document: Document, label = 'Open Palette'): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = label;
  document.body.appendChild(btn);
  return btn;
}

function searchPalette(
  window: HappyWindow,
  palette: CommandPalette,
  query: string,
): { input: HTMLInputElement; meta: HTMLElement; rows: HTMLButtonElement[] } {
  const input = palette.el.querySelector<HTMLInputElement>('.palette-input')!;
  const meta = palette.el.querySelector<HTMLElement>('[data-slot="meta"]')!;
  input.value = query;
  input.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
  const rows = Array.from(palette.el.querySelectorAll<HTMLButtonElement>('.palette-row'));
  return { input, meta, rows };
}

function keydown(
  window: HappyWindow,
  target: EventTarget,
  key: string,
  init: {
    keyCode?: number;
    shiftKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    isComposing?: boolean;
    repeat?: boolean;
  } = {},
): KeyboardEvent {
  const { keyCode, ...rest } = init;
  const ev = new window.KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...rest,
  });
  if (typeof keyCode === 'number') {
    Object.defineProperty(ev, 'keyCode', { value: keyCode });
  }
  target.dispatchEvent(ev as unknown as Event);
  return ev as unknown as KeyboardEvent;
}

function injectItems(palette: CommandPalette, items: PaletteInternalItem[]): void {
  const internals = palette as unknown as PaletteInternals;
  internals.items = items;
  internals.selectedIndex = 0;
  internals.filterAndRender('');
}

function makeItem(
  title: string,
  run: () => void,
  opts: Partial<PaletteInternalItem> = {},
): PaletteInternalItem {
  const subtitle = opts.subtitle ?? `${title} subtitle`;
  const lower = title.toLowerCase();
  return {
    group: opts.group ?? 'Actions',
    title,
    subtitle,
    titleLower: lower,
    subtitleLower: subtitle.toLowerCase(),
    haystack: `${lower} ${subtitle.toLowerCase()}`,
    priority: opts.priority ?? 20,
    run,
    explorerSafe: opts.explorerSafe ?? true,
    visible: opts.visible,
    disabled: opts.disabled,
  };
}

function mountPalette(
  document: Document,
  onCastRay: () => void = () => {},
  actions: CommandPaletteActions = {},
): CommandPalette {
  store.patch({ paletteOpen: false, uiMode: 'research', experienceMode: 'advanced', nativeSnapshots: [] });
  const palette = new CommandPalette(onCastRay, actions);
  document.body.appendChild(palette.el);
  return palette;
}

describe('CommandPalette hardening (happy-dom)', () => {
  it('handles empty, whitespace, NBSP, extra-spaced, and zero-match queries safely', async () => {
    assert.deepEqual(paletteQueryTerms(''), []);
    assert.deepEqual(paletteQueryTerms('   \t\n\u00a0  '), []);

    await withDom(async ({ window, document }) => {
      const palette = mountPalette(document);
      try {
        store.patch({ paletteOpen: true });
        await flushRaf();

        const expectedDefaultMeta = `${CATALOG_OBJECTS.length + store.get().nativeSnapshots.length} objects, ${FIELDS.length} fields, ${EMISSION_LINES_12.length} lines`;
        for (const q of ['', '   ', '\t\n  ', '\u00a0']) {
          const { input, meta, rows } = searchPalette(window, palette, q);
          assert.equal(rows.length, 20, `whitespace query ${JSON.stringify(q)} should list top 20`);
          assert.equal(meta.textContent, expectedDefaultMeta);
          assert.equal(input.getAttribute('aria-activedescendant'), 'cgs-palette-opt-0');
        }

        const spaced = searchPalette(window, palette, '   o    vi   ').rows.map(
          (r) => r.querySelector('.palette-row-title')?.textContent,
        );
        const compact = searchPalette(window, palette, 'o vi').rows.map(
          (r) => r.querySelector('.palette-row-title')?.textContent,
        );
        assert.deepEqual(spaced, compact);
        assert.equal(spaced[0], 'Oxygen VI (OVI)');

        const empty = searchPalette(window, palette, 'zzqqxxv_no_match_999');
        assert.equal(empty.rows.length, 0);
        assert.equal(empty.meta.textContent, '0 results');
        assert.equal(empty.input.getAttribute('aria-activedescendant'), null);
        assert.equal(palette.el.querySelector('.palette-empty')?.textContent, 'No results');

        for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter']) {
          keydown(window, empty.input, key);
        }
        assert.equal(store.get().paletteOpen, true);
        assert.equal(empty.input.getAttribute('aria-activedescendant'), null);
      } finally {
        store.patch({ paletteOpen: false });
        palette.dispose();
      }
    });
  });

  it('handles regex metacharacter queries without throwing or ReDoS', async () => {
    await withDom(async ({ window, document }) => {
      const palette = mountPalette(document);
      try {
        store.patch({ paletteOpen: true });
        await flushRaf();

        const metaQueries = [
          '.*+?^${}()|[]\\',
          '[a-z]+',
          'foo\\bar',
          '$$$',
          '???',
          '^$',
          '***',
          '(hi)',
          'a+b',
          '(((',
          ')]]',
          'o vi?',
          'a'.repeat(500),
        ];
        for (const q of metaQueries) {
          const { meta, rows, input } = searchPalette(window, palette, q);
          assert.match(meta.textContent ?? '', /^\d+ results?$/);
          if (rows.length === 0) {
            assert.equal(input.getAttribute('aria-activedescendant'), null);
            assert.equal(palette.el.querySelector('.palette-empty')?.textContent, 'No results');
          } else {
            assert.equal(input.getAttribute('aria-activedescendant'), rows[0].id);
          }
        }

        const parens = searchPalette(window, palette, '(hi)').rows.map(
          (r) => r.querySelector('.palette-row-title')?.textContent,
        );
        assert.ok(parens.includes('Neutral Hydrogen (HI)'), `expected HI match, got ${parens.join(' | ')}`);
      } finally {
        store.patch({ paletteOpen: false });
        palette.dispose();
      }
    });
  });

  it('handles disabled commands across filtering, mouse/focus, keyboard wrap, Home/End, and Enter', async () => {
    await withDom(async ({ window, document }) => {
      const calls: string[] = [];
      let dynamicDisable = false;
      const palette = mountPalette(document);
      try {
        store.patch({ paletteOpen: true });
        await flushRaf();

        injectItems(palette, [
          makeItem('Alpha Disabled', () => calls.push('alpha'), { disabled: () => true }),
          makeItem('Beta Enabled', () => calls.push('beta'), { disabled: () => dynamicDisable }),
          makeItem('Gamma Disabled', () => calls.push('gamma'), { disabled: () => true }),
          makeItem('Delta Enabled', () => calls.push('delta')),
          makeItem('Epsilon Disabled', () => calls.push('epsilon'), { disabled: () => true }),
        ]);

        const input = palette.el.querySelector<HTMLInputElement>('.palette-input')!;
        const rows = Array.from(palette.el.querySelectorAll<HTMLButtonElement>('.palette-row'));
        assert.equal(rows.length, 5);

        // Initial selection skips disabled index 0 and lands on index 1
        assert.equal(rows[0].disabled, true);
        assert.equal(rows[0].getAttribute('aria-disabled'), 'true');
        assert.equal(rows[0].getAttribute('aria-selected'), 'false');
        assert.equal(rows[0].classList.contains('selected'), false);
        assert.equal(input.getAttribute('aria-activedescendant'), rows[1].id);
        assert.equal(rows[1].getAttribute('aria-selected'), 'true');

        // Mouse hover / focus / click on disabled row do nothing
        rows[0].dispatchEvent(new window.MouseEvent('mousemove', { movementX: 4 }) as unknown as Event);
        rows[0].dispatchEvent(new window.FocusEvent('focus', { bubbles: false }) as unknown as Event);
        rows[0].click();
        assert.equal(input.getAttribute('aria-activedescendant'), rows[1].id);
        assert.deepEqual(calls, []);
        assert.equal(store.get().paletteOpen, true);

        // ArrowDown skips disabled index 2 -> lands on index 3
        keydown(window, input, 'ArrowDown');
        assert.equal(input.getAttribute('aria-activedescendant'), rows[3].id);

        // ArrowDown wraps past disabled indices 4 and 0 -> lands on index 1
        keydown(window, input, 'ArrowDown');
        assert.equal(input.getAttribute('aria-activedescendant'), rows[1].id);

        // ArrowUp wraps past disabled indices 0 and 4 -> lands on index 3
        keydown(window, input, 'ArrowUp');
        assert.equal(input.getAttribute('aria-activedescendant'), rows[3].id);

        // ArrowUp skips disabled index 2 -> lands on index 1
        keydown(window, input, 'ArrowUp');
        assert.equal(input.getAttribute('aria-activedescendant'), rows[1].id);

        // End skips disabled index 4 -> lands on index 3; Home skips disabled index 0 -> lands on index 1
        keydown(window, input, 'End');
        assert.equal(input.getAttribute('aria-activedescendant'), rows[3].id);
        keydown(window, input, 'Home');
        assert.equal(input.getAttribute('aria-activedescendant'), rows[1].id);

        // Modified Home/End keys do not hijack selection
        keydown(window, input, 'End', { shiftKey: true });
        keydown(window, input, 'End', { ctrlKey: true });
        keydown(window, input, 'End', { metaKey: true });
        keydown(window, input, 'End', { altKey: true });
        assert.equal(input.getAttribute('aria-activedescendant'), rows[1].id);

        // Home/End ignored while IME composing
        keydown(window, input, 'End', { isComposing: true });
        keydown(window, input, 'End', { keyCode: 229 });
        assert.equal(input.getAttribute('aria-activedescendant'), rows[1].id);

        // Arrow/Home/End from a focused row also skip disabled rows and wrap
        rows[1].focus();
        assert.equal(document.activeElement, rows[1]);
        keydown(window, rows[1], 'ArrowDown');
        assert.equal(document.activeElement, rows[3]);
        keydown(window, rows[3], 'ArrowDown');
        assert.equal(document.activeElement, rows[1]);
        keydown(window, rows[1], 'End');
        assert.equal(document.activeElement, rows[3]);
        keydown(window, rows[3], 'Home');
        assert.equal(document.activeElement, rows[1]);

        // Enter on dynamically disabled item is blocked (does not run or close)
        input.focus();
        dynamicDisable = true;
        keydown(window, input, 'Enter');
        assert.deepEqual(calls, []);
        assert.equal(store.get().paletteOpen, true);

        // Marking a DOM row aria-disabled="true" also blocks selection and Enter on the row itself
        dynamicDisable = false;
        rows[3].setAttribute('aria-disabled', 'true');
        keydown(window, input, 'ArrowDown');
        // Index 3 is now aria-disabled, so wrap skips 2, 3, 4, 0 and lands back on index 1
        assert.equal(input.getAttribute('aria-activedescendant'), rows[1].id);
        rows[3].focus();
        const enterOnDisabled = keydown(window, rows[3], 'Enter');
        assert.equal(enterOnDisabled.defaultPrevented, true);
        assert.deepEqual(calls, []);
        assert.equal(store.get().paletteOpen, true);

        // Enter with repeat=true is guarded
        input.focus();
        keydown(window, input, 'Enter', { repeat: true });
        assert.deepEqual(calls, []);
        assert.equal(store.get().paletteOpen, true);

        // Normal Enter on enabled item closes palette and runs item
        keydown(window, input, 'Enter');
        assert.deepEqual(calls, ['beta']);
        assert.equal(store.get().paletteOpen, false);
      } finally {
        store.patch({ paletteOpen: false });
        palette.dispose();
      }
    });
  });

  it('keeps the best match selected when rows appear under a resting pointer', async () => {
    await withDom(async ({ window, document }) => {
      const palette = mountPalette(document);
      try {
        store.patch({ paletteOpen: true });
        await flushRaf();
        injectItems(palette, [makeItem('Alpha', () => {}), makeItem('Beta', () => {})]);
        const input = palette.el.querySelector<HTMLInputElement>('.palette-input')!;
        const rows = Array.from(palette.el.querySelectorAll<HTMLButtonElement>('.palette-row'));
        const mouse = (type: string, movementX = 0) =>
          rows[1].dispatchEvent(new window.MouseEvent(type, { movementX }) as unknown as Event);

        // What the browser sends when a row is drawn under a pointer that has not moved.
        mouse('mouseover');
        mouse('mouseenter');
        mouse('mousemove');
        assert.equal(input.getAttribute('aria-activedescendant'), rows[0].id);

        mouse('mousemove', 3);
        assert.equal(input.getAttribute('aria-activedescendant'), rows[1].id);
      } finally {
        palette.dispose();
      }
    });
  });

  it('unsets aria-activedescendant and guards navigation when every matching item is disabled', async () => {
    await withDom(async ({ window, document }) => {
      const calls: string[] = [];
      const palette = mountPalette(document);
      try {
        store.patch({ paletteOpen: true });
        await flushRaf();

        injectItems(palette, [
          makeItem('Disabled One', () => calls.push('one'), { disabled: () => true }),
          makeItem('Disabled Two', () => calls.push('two'), { disabled: () => true }),
        ]);

        const input = palette.el.querySelector<HTMLInputElement>('.palette-input')!;
        const rows = Array.from(palette.el.querySelectorAll<HTMLButtonElement>('.palette-row'));
        assert.equal(rows.length, 2);
        assert.equal(input.getAttribute('aria-activedescendant'), null);
        assert.equal(rows.every((r) => !r.classList.contains('selected')), true);

        for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter']) {
          keydown(window, input, key);
        }
        assert.equal(input.getAttribute('aria-activedescendant'), null);
        assert.deepEqual(calls, []);
        assert.equal(store.get().paletteOpen, true);
      } finally {
        store.patch({ paletteOpen: false });
        palette.dispose();
      }
    });
  });

  it('restores focus to opener on Escape across open/close cycles and handles detached opener', async () => {
    await withDom(async ({ window, document }) => {
      const openerA = createOpener(document, 'Opener A');
      const openerB = createOpener(document, 'Opener B');
      const palette = mountPalette(document);
      try {
        // Cycle 1: from input
        openerA.focus();
        store.patch({ paletteOpen: true });
        await flushRaf();
        const input = palette.el.querySelector<HTMLInputElement>('.palette-input')!;
        assert.equal(document.activeElement, input);
        const escEv = keydown(window, input, 'Escape');
        assert.equal(escEv.defaultPrevented, true);
        await flushRaf();
        assert.equal(store.get().paletteOpen, false);
        assert.equal(document.activeElement, openerA);

        // Escape while closed must not be intercepted
        const closedEsc = keydown(window, input, 'Escape');
        assert.equal(closedEsc.defaultPrevented, false);

        // Cycle 2: from focused row with a different opener
        openerB.focus();
        store.patch({ paletteOpen: true });
        await flushRaf();
        const row = palette.el.querySelector<HTMLButtonElement>('.palette-row')!;
        row.focus();
        keydown(window, row, 'Escape');
        await flushRaf();
        assert.equal(store.get().paletteOpen, false);
        assert.equal(document.activeElement, openerB);

        // Cycle 3: opener removed before Escape must not throw
        openerB.focus();
        store.patch({ paletteOpen: true });
        await flushRaf();
        openerB.remove();
        keydown(window, input, 'Escape');
        await flushRaf();
        assert.equal(store.get().paletteOpen, false);
      } finally {
        store.patch({ paletteOpen: false });
        palette.dispose();
        openerA.remove();
        openerB.remove();
      }
    });
  });

  it('cancels pending focus RAF on immediate close or dispose so closed input never steals focus', async () => {
    await withDom(async ({ document }) => {
      const opener = createOpener(document, 'Trigger');
      const origRaf = globalThis.requestAnimationFrame;
      const origCancel = globalThis.cancelAnimationFrame;

      let nextId = 1;
      const queued = new Map<number, FrameRequestCallback>();
      const cancelled: number[] = [];
      globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
        const id = nextId++;
        queued.set(id, cb);
        return id;
      };
      globalThis.cancelAnimationFrame = (id: number) => {
        cancelled.push(id);
        queued.delete(id);
      };

      const flushQueuedRaf = () => {
        const entries = Array.from(queued.entries());
        queued.clear();
        for (const [, cb] of entries) cb(0);
      };

      const palette = mountPalette(document);
      try {
        opener.focus();
        store.patch({ paletteOpen: true });
        assert.equal(queued.size, 1, 'open should schedule input focus RAF');

        // Close before RAF executes -> focus RAF must be cancelled
        store.patch({ paletteOpen: false });
        assert.ok(cancelled.length >= 1, 'close should cancel pending focus RAF');
        flushQueuedRaf();
        assert.equal(document.activeElement, opener, 'closed palette input must not steal focus');

        // Open again and dispose before RAF executes -> focus RAF must be cancelled
        opener.focus();
        const prevCancelled = cancelled.length;
        store.patch({ paletteOpen: true });
        assert.ok(queued.size >= 1);
        palette.dispose();
        assert.ok(cancelled.length > prevCancelled, 'dispose should cancel pending focus RAF');
        flushQueuedRaf();
        assert.equal(document.activeElement, opener, 'disposed palette input must not steal focus');
      } finally {
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancel;
        store.patch({ paletteOpen: false });
        palette.dispose();
        opener.remove();
      }
    });
  });

  it('cancels pending workspace action RAF and polling timer on dispose', async () => {
    await withDom(async ({ window, document }) => {
      const origRaf = globalThis.requestAnimationFrame;
      const origCancel = globalThis.cancelAnimationFrame;
      let nextId = 1;
      const queued = new Map<number, FrameRequestCallback>();
      const cancelled: number[] = [];
      globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
        const id = nextId++;
        queued.set(id, cb);
        return id;
      };
      globalThis.cancelAnimationFrame = (id: number) => {
        cancelled.push(id);
        queued.delete(id);
      };

      let clicked = 0;
      const palette = mountPalette(document, () => {}, {
        onSelectWorkspace: () => {},
      });
      try {
        store.patch({ paletteOpen: true });
        const { input } = searchPalette(window, palette, '2D Maps: Aperture Undo');
        keydown(window, input, 'Enter');
        // Workspace switch queued a RAF before polling for [data-obs2d-undo]
        assert.ok(queued.size >= 1, 'expected pending workspace action RAF');
        const cancelledBefore = cancelled.length;
        palette.dispose();
        assert.ok(cancelled.length > cancelledBefore, 'dispose must cancel pending workspace action RAF');

        // Flush any surviving RAFs and mount target late -> must never click
        const delayedBtn = document.createElement('button');
        delayedBtn.setAttribute('data-obs2d-undo', '');
        delayedBtn.addEventListener('click', () => {
          clicked += 1;
        });
        document.body.appendChild(delayedBtn);
        for (const [, cb] of Array.from(queued.entries())) cb(0);
        queued.clear();
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(clicked, 0, 'disposed palette must not activate late-mounted workspace button');
        delayedBtn.remove();
      } finally {
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancel;
        store.patch({ paletteOpen: false });
        palette.dispose();
      }
    });
  });

  it('removes listeners, unsubscribes store, clears DOM, and ignores closed/post-dispose events', async () => {
    await withDom(async ({ window, document }) => {
      let castRayCalls = 0;
      const palette = mountPalette(document, () => {
        castRayCalls += 1;
      });
      const input = palette.el.querySelector<HTMLInputElement>('.palette-input')!;

      // Verify closed-state guards on a mounted palette first
      store.patch({ paletteOpen: true });
      await flushRaf();
      searchPalette(window, palette, 'cast sightline');
      store.patch({ paletteOpen: false });
      await flushRaf();

      keydown(window, input, 'Enter');
      assert.equal(castRayCalls, 0, 'Enter while closed must not run stale selected command');
      palette.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }) as unknown as Event);
      assert.equal(store.get().paletteOpen, false);

      // Re-mount with add/remove listener instrumentation to assert 1:1 teardown
      palette.dispose();
      const origCreate = document.createElement.bind(document);
      let rootTracked: HTMLElement | null = null;
      const origAddRoot = window.HTMLElement.prototype.addEventListener;
      const origRemRoot = window.HTMLElement.prototype.removeEventListener;
      const addCalls: Array<{ target: unknown; type: string }> = [];
      const remCalls: Array<{ target: unknown; type: string }> = [];
      window.HTMLElement.prototype.addEventListener = function (
        this: unknown,
        type: string,
        listener: Parameters<typeof origAddRoot>[1],
        options?: Parameters<typeof origAddRoot>[2],
      ) {
        const el = this as HTMLElement;
        if (el === rootTracked || el.classList?.contains('palette-card') || el.classList?.contains('palette-input')) {
          addCalls.push({ target: el, type });
        }
        return origAddRoot.call(el as never, type, listener, options);
      };
      window.HTMLElement.prototype.removeEventListener = function (
        this: unknown,
        type: string,
        listener: Parameters<typeof origRemRoot>[1],
      ) {
        const el = this as HTMLElement;
        if (el === rootTracked || el.classList?.contains('palette-card') || el.classList?.contains('palette-input')) {
          remCalls.push({ target: el, type });
        }
        return origRemRoot.call(el as never, type, listener);
      };
      document.createElement = ((tag: string) => {
        const el = origCreate(tag);
        if (!rootTracked && tag === 'div') rootTracked = el;
        return el;
      }) as typeof document.createElement;

      let trackedPalette: CommandPalette | null = null;
      try {
        trackedPalette = new CommandPalette(() => {
          castRayCalls += 1;
        });
        document.body.appendChild(trackedPalette.el);
        const tInput = trackedPalette.el.querySelector<HTMLInputElement>('.palette-input')!;
        const tCard = trackedPalette.el.querySelector<HTMLElement>('.palette-card')!;
        const tResults = trackedPalette.el.querySelector<HTMLElement>('[data-slot="results"]')!;
        store.patch({ paletteOpen: true });
        await flushRaf();
        assert.ok(tResults.children.length > 0);
        assert.ok(addCalls.length >= 4, `expected listeners on root/card/input, got ${addCalls.length}`);

        trackedPalette.dispose();
        // Idempotent second dispose
        trackedPalette.dispose();

        assert.equal(trackedPalette.el.isConnected, false);
        assert.equal(tResults.innerHTML, '');
        assert.equal(remCalls.length, addCalls.length, 'every registered root/card/input listener must be removed on dispose');

        // Post-dispose store changes, refreshPresets, and DOM events must be no-ops
        store.patch({ paletteOpen: true, nativeSnapshots: [], engineMode: 'rust-local' });
        trackedPalette.refreshPresets();
        keydown(window, tCard, 'Escape');
        keydown(window, tInput, 'Enter');
        tInput.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.equal(castRayCalls, 0);
        assert.equal(tResults.innerHTML, '');
      } finally {
        window.HTMLElement.prototype.addEventListener = origAddRoot;
        window.HTMLElement.prototype.removeEventListener = origRemRoot;
        document.createElement = origCreate;
        store.patch({ paletteOpen: false, engineMode: 'hf-cloud' });
        trackedPalette?.dispose();
      }
    });
  });

  it('cancels pending setTimeout polling timer created after workspace RAF fires on dispose', async () => {
    await withDom(async ({ window, document }) => {
      let clicked = 0;
      const palette = mountPalette(document, () => {}, {
        onSelectWorkspace: () => {},
      });
      try {
        store.patch({ paletteOpen: true });
        await flushRaf();
        const { input } = searchPalette(window, palette, '2D Maps: Aperture Undo');
        keydown(window, input, 'Enter');
        // Wait for RAF to kick off the 50ms setTimeout polling loop
        await flushRaf(25);
        palette.dispose();

        // Mount button after dispose — timer must already be cancelled so it never clicks
        const delayedBtn = document.createElement('button');
        delayedBtn.setAttribute('data-obs2d-undo', '');
        delayedBtn.addEventListener('click', () => {
          clicked += 1;
        });
        document.body.appendChild(delayedBtn);
        await new Promise((r) => setTimeout(r, 90));
        assert.equal(clicked, 0, 'disposed palette must cancel pending setTimeout polling timer');
        delayedBtn.remove();
      } finally {
        store.patch({ paletteOpen: false });
        palette.dispose();
      }
    });
  });
});
