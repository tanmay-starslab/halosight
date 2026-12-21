/**
 * Behavioral HappyDOM tests for ShortcutsModal, modifier normalization,
 * conflict detection, shortcutsStore corrupt-localStorage recovery,
 * subscriber isolation, reset-to-defaults, and defaultShortcuts immutability.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_SHORTCUT_ENTRIES,
  LABS_HUB_CATEGORIES_LITE,
  LABS_HUB_COUNT,
  LABS_HUB_IDS,
} from '../../data/defaultShortcuts';
import {
  DEFAULT_SHORTCUT_IDS,
  SHORTCUTS_STORAGE_KEY,
  createShortcutsStore,
  getLabCatalogEntry,
  hasUnresolvedShortcutIds,
  loadPinnedShortcutIds,
  registerLabsHubCatalog,
  sanitizeShortcutIds,
  savePinnedShortcutIds,
  type ShortcutsStorageLike,
} from '../../state/shortcutsStore';
import { withDom } from '../../test/domHarness';
import {
  CGM_SHORTCUT_SCOPE,
  SHORTCUT_GROUPS,
  ShortcutsModal,
  findShortcutConflicts,
  normalizeShortcutChord,
  type ShortcutGroup,
} from '../ShortcutsModal';

const flushRaf = (ms = 25): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

class MemoryStorage implements ShortcutsStorageLike {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  raw(key: string): string | undefined {
    return this.map.get(key);
  }
}

describe('normalizeShortcutChord', () => {
  it('is case-, whitespace-, duplicate-, and order-invariant', () => {
    const baseline = normalizeShortcutChord('Mod+Alt+Shift+K');
    assert.equal(baseline, 'mod+alt+shift+k');
    assert.equal(normalizeShortcutChord('shift+mod+alt+k'), baseline);
    assert.equal(normalizeShortcutChord('  ALT + Shift + MOD + K  '), baseline);
    assert.equal(normalizeShortcutChord('Shift+shift+Mod+mod+alt+Alt+k'), baseline);
  });

  it('normalizes macOS glyphs and Linux/Windows modifier aliases consistently', () => {
    assert.equal(normalizeShortcutChord('⌘⇧Z'), 'meta+shift+z');
    assert.equal(normalizeShortcutChord('⇧⌘z'), 'meta+shift+z');
    assert.equal(normalizeShortcutChord('⌘⇧Z', { mac: true }), 'mod+shift+z');
    assert.equal(normalizeShortcutChord('Cmd+Shift+Z', { mac: true }), 'mod+shift+z');
    assert.equal(normalizeShortcutChord('Command+Shift+z', { mac: true }), 'mod+shift+z');
    assert.equal(normalizeShortcutChord('Super+Shift+z', { mac: true }), 'mod+shift+z');
    assert.equal(normalizeShortcutChord('Mod+Shift+Z', { mac: true }), 'mod+shift+z');

    assert.equal(normalizeShortcutChord('Control+Shift+Z', { mac: false }), 'mod+shift+z');
    assert.equal(normalizeShortcutChord('shift+ctl+z', { mac: false }), 'mod+shift+z');
    assert.equal(normalizeShortcutChord('⌃⇧Z', { mac: false }), 'mod+shift+z');
    assert.equal(normalizeShortcutChord('CmdOrCtrl+Shift+Z'), 'mod+shift+z');
    assert.equal(normalizeShortcutChord('CommandOrControl+Shift+Z'), 'mod+shift+z');
    assert.equal(normalizeShortcutChord('Primary+Shift+Z'), 'mod+shift+z');

    // Ctrl stays distinct from Mod on macOS; Meta/Cmd stays distinct from Mod on Linux/Windows.
    assert.equal(normalizeShortcutChord('Ctrl+`', { mac: true }), 'ctrl+`');
    assert.equal(normalizeShortcutChord('⌃`', { mac: true }), 'ctrl+`');
    assert.equal(normalizeShortcutChord('Ctrl+`', { mac: false }), 'mod+`');
    assert.equal(normalizeShortcutChord('⌘K', { mac: false }), 'meta+k');
    assert.equal(normalizeShortcutChord('Meta+K', { mac: false }), 'meta+k');

    assert.equal(normalizeShortcutChord('⌥⇧1'), 'alt+shift+1');
    assert.equal(normalizeShortcutChord('Option+Shift+1'), 'alt+shift+1');
    assert.equal(normalizeShortcutChord('Opt+Shift+1'), 'alt+shift+1');
    assert.equal(normalizeShortcutChord('⌘+Shift+K', { mac: true }), 'mod+shift+k');
  });

  it('normalizes key symbols, literal plus chords, single space, and invalid inputs', () => {
    assert.equal(normalizeShortcutChord('←'), 'arrowleft');
    assert.equal(normalizeShortcutChord('Left'), 'arrowleft');
    assert.equal(normalizeShortcutChord('ArrowLeft'), 'arrowleft');
    assert.equal(normalizeShortcutChord('→'), 'arrowright');
    assert.equal(normalizeShortcutChord('↑'), 'arrowup');
    assert.equal(normalizeShortcutChord('↓'), 'arrowdown');
    assert.equal(normalizeShortcutChord('Esc'), 'escape');
    assert.equal(normalizeShortcutChord('⎋'), 'escape');
    assert.equal(normalizeShortcutChord('⌫'), 'backspace');
    assert.equal(normalizeShortcutChord('⌦'), 'delete');
    assert.equal(normalizeShortcutChord('Del'), 'delete');
    assert.equal(normalizeShortcutChord('Return'), 'enter');
    assert.equal(normalizeShortcutChord('↩'), 'enter');
    assert.equal(normalizeShortcutChord('⇥'), 'tab');
    assert.equal(normalizeShortcutChord('Spacebar'), 'space');
    assert.equal(normalizeShortcutChord(' '), 'space');
    assert.equal(normalizeShortcutChord('−'), '-');
    assert.equal(normalizeShortcutChord('+'), '+');
    assert.equal(normalizeShortcutChord('Mod++'), 'mod++');
    assert.equal(normalizeShortcutChord('Ctrl+Shift+ +', { mac: false }), 'mod+shift++');
    assert.equal(normalizeShortcutChord('⌘+', { mac: true }), 'mod++');
    assert.equal(normalizeShortcutChord(''), '');
    assert.equal(normalizeShortcutChord('   '), '');
    assert.equal(normalizeShortcutChord(null as unknown as string), '');
  });

  it('ignores Object.prototype property names in glyph/modifier/key lookup tables', () => {
    assert.equal(normalizeShortcutChord('constructor'), 'constructor');
    assert.equal(normalizeShortcutChord('constructor+k'), 'constructor+k');
    assert.equal(normalizeShortcutChord('toString'), 'tostring');
    assert.equal(normalizeShortcutChord('valueOf'), 'valueof');
    assert.equal(normalizeShortcutChord('__proto__'), '__proto__');
    assert.equal(normalizeShortcutChord('hasOwnProperty'), 'hasownproperty');
    assert.equal(normalizeShortcutChord('Mod+constructor', { mac: true }), 'mod+constructor');
  });
});

describe('findShortcutConflicts', () => {
  it('detects same-scope conflicts across case, order, symbols, and numeric ranges', () => {
    const groups: readonly ShortcutGroup[] = [
      {
        id: 'navigation',
        title: 'Navigation',
        items: [
          { keys: ['Mod+K'], description: 'Open Palette' },
          { keys: ['Mod+Shift+K'], description: 'Mac Chained Palette' },
          { keys: ['Shift+1..4'], description: 'Switch Scale' },
          { keys: ['Mod+Z'], description: 'Undo A', scope: 'Pane A' },
        ],
      },
      {
        id: 'studio',
        title: 'Studio',
        items: [
          { keys: ['Control+k'], description: 'Duplicate Linux Palette' },
          { keys: ['⇧⌘K'], description: 'Duplicate Mac Palette' },
          { keys: ['Shift+2'], description: 'Scale Two' },
          { keys: ['Mod+Z'], description: 'Undo B', scope: 'Pane B' },
          { keys: ['Toolbar'], description: 'Button 1' },
          { keys: ['Toolbar'], description: 'Button 2' },
          { keys: ['Shift+Drag'], description: 'Brush' },
          { keys: ['Shift+Drag'], description: 'Marquee' },
        ],
      },
    ];

    const linuxConflicts = findShortcutConflicts(groups, { mac: false });
    assert.equal(linuxConflicts.length, 2);
    assert.deepEqual(
      linuxConflicts.map((c) => c.chord).sort(),
      ['mod+k', 'shift+2'],
    );

    const macConflicts = findShortcutConflicts(groups, { mac: true });
    assert.equal(macConflicts.length, 2);
    const macModShiftK = macConflicts.find((c) => c.chord === 'mod+shift+k');
    assert.equal(macModShiftK?.entries.length, 2);
    assert.ok(macModShiftK?.entries.some((e) => e.rawKey === '⇧⌘K'));
  });

  it('does not treat alternate chords on the same ShortcutItem as a self-conflict and preserves prototype-named keys', () => {
    const groups: readonly ShortcutGroup[] = [
      {
        id: 'navigation',
        title: 'Navigation',
        items: [
          { keys: ['Cmd+K', 'Mod+K'], description: 'Single Item Alias' },
          { keys: ['constructor'], description: 'Item A' },
        ],
      },
      {
        id: 'studio',
        title: 'Studio',
        items: [{ keys: ['constructor'], description: 'Item B' }],
      },
    ];
    const conflicts = findShortcutConflicts(groups, { mac: true });
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].chord, 'constructor');
    assert.equal(conflicts[0].entries.length, 2);
  });

  it('ignores non-keyboard UI labels in SHORTCUT_GROUPS and reports only real same-scope overlaps', () => {
    const conflicts = findShortcutConflicts(SHORTCUT_GROUPS, { mac: false });
    for (const c of conflicts) {
      assert.ok(!/toolbar|click|drag|scroll/i.test(c.chord), `unexpected UI label conflict: ${c.chord}`);
    }
    const cgmArrows = conflicts.filter(
      (c) => c.scope === CGM_SHORTCUT_SCOPE && (c.chord === 'arrowleft' || c.chord === 'arrowright'),
    );
    assert.equal(cgmArrows.length, 2);
  });
});

describe('ShortcutsModal behavioral lifecycle (happy-dom)', () => {
  it('renders clean accessible markup with zero raw titles, dot/pipe separators, or emoji', async () => {
    await withDom(async ({ document }) => {
      const modal = new ShortcutsModal();
      try {
        document.body.appendChild(modal.el);
        assert.equal(modal.el.querySelectorAll('[title]').length, 0);
        const text = modal.el.textContent ?? '';
        assert.ok(!/[\u00b7\u2022|]/.test(text), 'must not contain dot or pipe separators');
        assert.ok(!/\p{Extended_Pictographic}/u.test(text), 'must not contain emoji');
        const closeBtn = modal.el.querySelector<HTMLButtonElement>('[data-shortcuts-close]')!;
        assert.equal(closeBtn.getAttribute('data-tooltip'), 'Close (Esc)');
        assert.equal(modal.el.querySelector('[role="dialog"]')?.getAttribute('aria-modal'), 'true');
        assert.ok(modal.el.querySelectorAll('[data-shortcut-row]').length > 0);
      } finally {
        modal.dispose();
      }
    });
  });

  it('opens, focuses close button, closes on Escape with focus return, and handles toggle/onClose/silent', async () => {
    await withDom(async ({ document, window }) => {
      let closeCalls = 0;
      const opener = document.createElement('button');
      opener.type = 'button';
      opener.textContent = 'Shortcuts';
      document.body.appendChild(opener);
      opener.focus();

      const modal = new ShortcutsModal({ onClose: () => { closeCalls += 1; } });
      try {
        modal.open();
        modal.open(); // idempotent
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.isConnected, true);
        assert.equal(modal.el.classList.contains('open'), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        await flushRaf();
        const closeBtn = modal.el.querySelector<HTMLButtonElement>('[data-shortcuts-close]')!;
        assert.equal(document.activeElement === closeBtn, true, 'focus moves to close button on open');

        const esc = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        closeBtn.dispatchEvent(esc as unknown as Event);
        assert.equal(esc.defaultPrevented, true);
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.equal(closeCalls, 1);

        await flushRaf();
        assert.equal(document.activeElement === opener, true, 'Escape restores focus to opener');

        // Toggle open and silent close
        modal.toggle();
        assert.equal(modal.isOpen(), true);
        modal.close({ silent: true });
        modal.close(); // idempotent
        assert.equal(modal.isOpen(), false);
        assert.equal(closeCalls, 2);
      } finally {
        modal.dispose();
      }
    });
  });

  it('guards Escape against IME composition, modifier keys, PTY shells, and stacked modals', async () => {
    await withDom(async ({ document, window }) => {
      const modal = new ShortcutsModal();
      const xterm = document.createElement('div');
      xterm.className = 'xterm';
      document.body.appendChild(xterm);

      const topModal = document.createElement('div');
      topModal.className = 'modal-backdrop open';
      topModal.setAttribute('aria-hidden', 'false');

      try {
        modal.open();
        await flushRaf();

        const dispatchEsc = (
          target: EventTarget,
          init: {
            isComposing?: boolean;
            keyCode?: number;
            ctrlKey?: boolean;
            metaKey?: boolean;
            altKey?: boolean;
          } = {},
        ) => {
          const { keyCode, ...rest } = init;
          const ev = new window.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
            ...rest,
          });
          if (typeof keyCode === 'number') Object.defineProperty(ev, 'keyCode', { value: keyCode });
          target.dispatchEvent(ev as unknown as Event);
          return ev;
        };

        assert.equal(dispatchEsc(document.body, { isComposing: true }).defaultPrevented, false);
        assert.equal(modal.isOpen(), true);
        assert.equal(dispatchEsc(document.body, { keyCode: 229 }).defaultPrevented, false);
        assert.equal(modal.isOpen(), true);
        assert.equal(dispatchEsc(document.body, { ctrlKey: true }).defaultPrevented, false);
        assert.equal(modal.isOpen(), true);
        assert.equal(dispatchEsc(document.body, { metaKey: true }).defaultPrevented, false);
        assert.equal(modal.isOpen(), true);
        assert.equal(dispatchEsc(document.body, { altKey: true }).defaultPrevented, false);
        assert.equal(modal.isOpen(), true);
        assert.equal(dispatchEsc(xterm).defaultPrevented, false);
        assert.equal(modal.isOpen(), true);

        // Stacked modal above ShortcutsModal suppresses ShortcutsModal Escape
        document.body.appendChild(topModal);
        assert.equal(dispatchEsc(document.body).defaultPrevented, false);
        assert.equal(modal.isOpen(), true);
        topModal.remove();

        // Plain Escape now closes cleanly
        const okEsc = dispatchEsc(document.body);
        assert.equal(okEsc.defaultPrevented, true);
        assert.equal(modal.isOpen(), false);
      } finally {
        topModal.remove();
        xterm.remove();
        modal.dispose();
      }
    });
  });

  it('resolves menu-dropdown openers to the trigger and never steals focus on stale restore RAF', async () => {
    await withDom(async ({ document }) => {
      const menuWrap = document.createElement('div');
      menuWrap.className = 'menu-item-wrap';
      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'menu-trigger';
      trigger.textContent = 'Help';
      const dropdown = document.createElement('div');
      dropdown.className = 'menu-dropdown';
      const item = document.createElement('button');
      item.type = 'button';
      item.textContent = 'Keyboard Shortcuts';
      dropdown.appendChild(item);
      menuWrap.append(trigger, dropdown);
      document.body.appendChild(menuWrap);

      const otherInput = document.createElement('input');
      document.body.appendChild(otherInput);

      const modal = new ShortcutsModal();
      try {
        item.focus();
        modal.open();
        modal.close();
        await flushRaf();
        assert.equal(document.activeElement === trigger, true, 'menu opener restores focus to trigger');

        // If user moves focus elsewhere immediately after close, restore RAF must not steal it.
        trigger.focus();
        modal.open();
        await flushRaf();
        modal.close();
        otherInput.focus();
        await flushRaf();
        assert.equal(document.activeElement === otherInput, true, 'stale restore RAF must not steal focus from otherInput');

        // If another modal opens immediately after close, restore RAF must not steal focus.
        trigger.focus();
        modal.open();
        await flushRaf();
        modal.close();
        const otherBackdrop = document.createElement('div');
        otherBackdrop.className = 'modal-backdrop open';
        otherBackdrop.setAttribute('aria-hidden', 'false');
        document.body.appendChild(otherBackdrop);
        await flushRaf();
        assert.equal(document.activeElement === trigger, false, 'stale restore RAF must not restore behind another open modal');
        otherBackdrop.remove();
      } finally {
        modal.dispose();
      }
    });
  });

  it('handles backdrop/close clicks cleanly and removes listeners on idempotent dispose()', async () => {
    await withDom(async ({ document, window }) => {
      let closeCalls = 0;
      const modal = new ShortcutsModal({ onClose: () => { closeCalls += 1; } });
      modal.open();
      await flushRaf();

      // Clicking inside dialog card does not close
      const card = modal.el.querySelector<HTMLElement>('[data-shortcuts-dialog]')!;
      card.dispatchEvent(new window.MouseEvent('click', { bubbles: true }) as unknown as Event);
      assert.equal(modal.isOpen(), true);

      // Default-prevented backdrop click does not close
      const preventedClick = new window.MouseEvent('click', { bubbles: true, cancelable: true });
      preventedClick.preventDefault();
      modal.el.dispatchEvent(preventedClick as unknown as Event);
      assert.equal(modal.isOpen(), true);

      // Backdrop click closes
      modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }) as unknown as Event);
      assert.equal(modal.isOpen(), false);
      assert.equal(closeCalls, 1);

      // Close button closes
      modal.open();
      const closeBtn = modal.el.querySelector<HTMLButtonElement>('[data-shortcuts-close]')!;
      closeBtn.click();
      assert.equal(modal.isOpen(), false);
      assert.equal(closeCalls, 2);

      // Disposing while open clears state, cancels RAFs, removes DOM/listeners, and blocks reopen
      modal.open();
      modal.dispose();
      modal.dispose(); // idempotent
      assert.equal(modal.isOpen(), false);
      assert.equal(modal.el.isConnected, false);
      assert.equal(modal.el.classList.contains('open'), false);
      assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

      const escAfterDispose = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      document.body.dispatchEvent(escAfterDispose as unknown as Event);
      assert.equal(escAfterDispose.defaultPrevented, false);
      assert.equal(closeCalls, 2);

      modal.open();
      modal.toggle();
      assert.equal(modal.isOpen(), false);
      assert.equal(modal.el.isConnected, false);
      await flushRaf();
    });
  });
});

describe('shortcutsStore & defaultShortcuts hardening', () => {
  it('recovers from corrupt, oversized, non-string, and throwing storage without uncaught errors', () => {
    const throwingStorage: ShortcutsStorageLike = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
    };
    assert.deepEqual(loadPinnedShortcutIds(throwingStorage), [...DEFAULT_SHORTCUT_IDS]);
    assert.doesNotThrow(() => savePinnedShortcutIds(['voigt-lab'], throwingStorage));
    assert.doesNotThrow(() => savePinnedShortcutIds('bad' as unknown as string[], new MemoryStorage()));

    const malformedStorage = {} as ShortcutsStorageLike;
    assert.deepEqual(loadPinnedShortcutIds(malformedStorage), [...DEFAULT_SHORTCUT_IDS]);
    assert.doesNotThrow(() => savePinnedShortcutIds(['voigt-lab'], malformedStorage));

    const payloads = [
      '',
      '   ',
      '{broken',
      'null',
      'true',
      '123',
      '"voigt-lab"',
      '{"ids":["voigt-lab"]}',
      JSON.stringify([null, 42, {}]),
      JSON.stringify(['', '   ', '__proto__', 'constructor', 'nonexistent-lab']),
      '[' + '"voigt-lab",'.repeat(6000) + '"ion-zoom"]',
    ];
    for (const bad of payloads) {
      const s = new MemoryStorage();
      s.setItem(SHORTCUTS_STORAGE_KEY, bad);
      assert.deepEqual(
        loadPinnedShortcutIds(s),
        [...DEFAULT_SHORTCUT_IDS],
        `expected recovery for payload prefix ${bad.slice(0, 40)}`,
      );
    }

    const nonStringReturn = {
      getItem: () => 123 as unknown as string,
      setItem: () => {},
    };
    assert.deepEqual(loadPinnedShortcutIds(nonStringReturn), [...DEFAULT_SHORTCUT_IDS]);

    // Explicit empty list stays empty
    const emptyList = new MemoryStorage();
    emptyList.setItem(SHORTCUTS_STORAGE_KEY, '[]');
    assert.deepEqual(loadPinnedShortcutIds(emptyList), []);

    // Partial valid list trims, deduplicates, and drops invalid entries
    const partial = new MemoryStorage();
    partial.setItem(
      SHORTCUTS_STORAGE_KEY,
      JSON.stringify(['  voigt-lab ', 42, null, 'bad-id', 'voigt-lab', 'ion-zoom']),
    );
    assert.deepEqual(loadPinnedShortcutIds(partial), ['voigt-lab', 'ion-zoom']);

    // Multi-byte UTF-8 payload exceeding 64 KB even when UTF-16 length <= 64 * 1024 recovers to defaults
    const utf8Oversized = new MemoryStorage();
    utf8Oversized.setItem(
      SHORTCUTS_STORAGE_KEY,
      JSON.stringify(['voigt-lab', '\u{1F600}'.repeat(22000)]),
    );
    assert.deepEqual(loadPinnedShortcutIds(utf8Oversized), [...DEFAULT_SHORTCUT_IDS]);

    // savePinnedShortcutIds sanitizes before writing
    const target = new MemoryStorage();
    savePinnedShortcutIds(['  voigt-lab ', 'bad-id', 'voigt-lab', 99 as unknown as string], target);
    assert.equal(target.raw(SHORTCUTS_STORAGE_KEY), JSON.stringify(['voigt-lab']));
  });

  it('recovers when globalThis.localStorage getter throws and reads getter at most once per call', () => {
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('localStorage blocked');
      },
    });
    try {
      assert.deepEqual(loadPinnedShortcutIds(), [...DEFAULT_SHORTCUT_IDS]);
      assert.doesNotThrow(() => savePinnedShortcutIds(['voigt-lab']));
      const store = createShortcutsStore();
      assert.equal(store.isDefault(), true);
      assert.doesNotThrow(() => store.resetDefaults());
    } finally {
      if (desc) Object.defineProperty(globalThis, 'localStorage', desc);
      else delete (globalThis as Record<string, unknown>).localStorage;
    }

    let getterCalls = 0;
    const mem = new MemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        getterCalls += 1;
        return mem;
      },
    });
    try {
      loadPinnedShortcutIds();
      assert.equal(getterCalls, 1);
    } finally {
      if (desc) Object.defineProperty(globalThis, 'localStorage', desc);
      else delete (globalThis as Record<string, unknown>).localStorage;
    }
  });

  it('freezes defaults and store snapshots, isolates throwing subscribers, and resets over corrupt storage', () => {
    assert.equal(Object.isFrozen(DEFAULT_SHORTCUT_IDS), true);
    assert.equal(Object.isFrozen(LABS_HUB_IDS), true);
    assert.equal(Object.isFrozen(LABS_HUB_CATEGORIES_LITE), true);
    assert.equal(Object.isFrozen(DEFAULT_SHORTCUT_ENTRIES), true);
    assert.equal(LABS_HUB_COUNT, LABS_HUB_IDS.length);
    assert.deepEqual(
      [...DEFAULT_SHORTCUT_IDS],
      DEFAULT_SHORTCUT_ENTRIES.map((e) => e.id),
    );
    for (const entry of DEFAULT_SHORTCUT_ENTRIES) {
      assert.equal(Object.isFrozen(entry), true);
      assert.equal(Object.isFrozen(entry.keywords), true);
    }

    const storage = new MemoryStorage();
    storage.setItem(SHORTCUTS_STORAGE_KEY, '{corrupt');
    const s = createShortcutsStore(storage);
    assert.equal(s.isDefault(), true);
    assert.equal(Object.isFrozen(s.getIds()), true);
    assert.throws(() => (s.getIds() as string[]).push('xrism-sz'));

    // Trims and validates IDs safely across all methods
    assert.equal(s.isPinned('  voigt-lab '), true);
    assert.equal(s.isPinned(null as unknown as string), false);
    assert.equal(s.pin('  xrism-sz  '), true);
    assert.equal(s.isPinned('xrism-sz'), true);
    assert.equal(s.unpin('  xrism-sz '), true);
    assert.equal(s.toggle('  xrism-sz '), true);
    assert.equal(s.toggle('   '), false);
    assert.equal(getLabCatalogEntry(42 as unknown as string), undefined);
    assert.equal(hasUnresolvedShortcutIds('bad' as unknown as string[]), false);
    assert.doesNotThrow(() => registerLabsHubCatalog(null as unknown as []));
    registerLabsHubCatalog([
      {
        id: '  xrism-sz  ',
        actionKey: 'onOpenXrismSz',
        title: 'XRISM & SZ',
        description: 'Test normalized catalog entry',
        category: 'high-energy',
        icon: 'search',
        keywords: ['xrism'],
      },
    ]);
    assert.equal(getLabCatalogEntry('xrism-sz')?.id, 'xrism-sz');
    assert.doesNotThrow(() => sanitizeShortcutIds({ bad: true }));

    // Throwing subscriber must not block sibling listeners or resetDefaults()
    let siblingCalls = 0;
    const unsubNoop = s.subscribe('not-a-fn' as unknown as () => void);
    assert.doesNotThrow(() => unsubNoop());
    const unsubThrow = s.subscribe(() => {
      throw new Error('subscriber boom');
    });
    const unsubOk = s.subscribe(() => {
      siblingCalls += 1;
    });

    assert.doesNotThrow(() => s.resetDefaults());
    assert.equal(siblingCalls, 1);
    assert.equal(s.isDefault(), true);
    assert.equal(storage.raw(SHORTCUTS_STORAGE_KEY), JSON.stringify([...DEFAULT_SHORTCUT_IDS]));

    // External corruption followed by reloadFromStorage recovers to defaults and notifies
    storage.setItem(SHORTCUTS_STORAGE_KEY, '{"bad":true}');
    assert.doesNotThrow(() => s.reloadFromStorage());
    assert.equal(siblingCalls, 2);
    assert.equal(s.isDefault(), true);

    unsubThrow();
    unsubOk();
  });
});
