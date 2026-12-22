import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  IN_3D_VIEW_SCOPE,
  SHORTCUT_GROUPS,
  SPECTRA_PANE_SHORTCUT_SCOPE,
  shortcutScope,
} from '../ShortcutsModal';
import { matchSpectraHistoryShortcut } from '../../lib/spectraHistory';
import {
  formatShortcutLabel,
  primaryShortcutAction,
  type ShortcutKeyLike,
} from '../../lib/shortcutKeys';
import { replaceChildrenKeepingFocus } from '../../lib/replaceChildrenKeepingFocus';

const REPO_ROOT = resolve(process.cwd(), '..');
const readRepoFile = (rel: string): string => readFileSync(resolve(REPO_ROOT, rel), 'utf8');

const ALL_ITEMS = SHORTCUT_GROUPS.flatMap((g) => g.items.map((item) => ({ group: g, item })));
const ALL_KEYS = ALL_ITEMS.flatMap(({ item }) => item.keys);

/** Build the keydown a user presses for an abstract `Mod+[Shift+]X` label on one platform. */
function chordEvent(label: string, mac: boolean, swapModifier = false): ShortcutKeyLike {
  const m = /^Mod\+(Shift\+)?(.)$/.exec(label);
  assert.ok(m, `unexpected Mod label ${label}`);
  const ch = m[2];
  const code = /[a-z]/i.test(ch)
    ? `Key${ch.toUpperCase()}`
    : /[0-9]/.test(ch)
      ? `Digit${ch}`
      : ch === ','
        ? 'Comma'
        : '';
  const useMeta = mac !== swapModifier;
  return {
    key: m[1] ? ch.toUpperCase() : ch.toLowerCase(),
    code,
    metaKey: useMeta,
    ctrlKey: !useMeta,
    altKey: false,
    shiftKey: Boolean(m[1]),
  };
}

describe('formatShortcutLabel', () => {
  it('renders Mod chords as Cmd glyphs on macOS and Ctrl elsewhere', () => {
    assert.equal(formatShortcutLabel('Mod+K', true), '⌘K');
    assert.equal(formatShortcutLabel('Mod+K', false), 'Ctrl+K');
    assert.equal(formatShortcutLabel('Mod+Shift+Z', true), '⌘⇧Z');
    assert.equal(formatShortcutLabel('Mod+Shift+Z', false), 'Ctrl+Shift+Z');
    assert.equal(formatShortcutLabel('Mod+,', true), '⌘,');
    assert.equal(formatShortcutLabel('Mod+,', false), 'Ctrl+,');
    assert.equal(formatShortcutLabel('\\ / Mod+B', false), '\\ / Ctrl+B');
  });

  it('converts legacy glyph labels (data-tip-shortcut) on Windows and Linux', () => {
    assert.equal(formatShortcutLabel('⌘⇧L', false), 'Ctrl+Shift+L');
    assert.equal(formatShortcutLabel('⇧⌘J', false), 'Ctrl+Shift+J');
    assert.equal(formatShortcutLabel('⌘B', false), 'Ctrl+B');
    assert.equal(formatShortcutLabel('⌘⇧E', true), '⌘⇧E');
    assert.equal(formatShortcutLabel('⇧⌘J', true), '⌘⇧J');
  });

  it('leaves non-command keys alone', () => {
    for (const k of ['Shift+E', 'Alt+1', 'Alt+Shift+1..4', 'Ctrl+`', '?', '⇧Tab', 'Shift+Arrows', '+', '-']) {
      assert.equal(formatShortcutLabel(k, true), k);
      assert.equal(formatShortcutLabel(k, false), k);
    }
  });
});

describe('SHORTCUT_GROUPS keys are platform-neutral and reach the dispatcher', () => {
  it('stores command chords as Mod+, never as a literal ⌘ or Ctrl', () => {
    for (const k of ALL_KEYS) {
      assert.ok(!k.includes('⌘') && !k.includes('⇧'), `${k} must use Mod+/Shift+ instead of glyphs`);
      // Ctrl+` really is Ctrl on every platform (primaryShortcutAction 'terminal').
      if (k !== 'Ctrl+`') assert.ok(!k.startsWith('Ctrl+'), `${k} must use Mod+ instead of Ctrl+`);
    }
  });

  const modKeys = ALL_KEYS.filter((k) => k.startsWith('Mod+'));
  const globalModKeys = ALL_ITEMS.filter(
    ({ group, item }) => shortcutScope(group, item) !== SPECTRA_PANE_SHORTCUT_SCOPE,
  )
    .flatMap(({ item }) => item.keys)
    .filter((k) => k.startsWith('Mod+'));

  it('documents every command chord the dispatcher accepts, including Mod+Y redo', () => {
    for (const k of ['Mod+K', 'Mod+B', 'Mod+J', 'Mod+Z', 'Mod+Shift+Z', 'Mod+Y', 'Mod+Shift+E', 'Mod+S', 'Mod+Shift+L', 'Mod+Shift+J', 'Mod+O', 'Mod+,']) {
      assert.ok(modKeys.includes(k), `SHORTCUT_GROUPS must list ${k}`);
    }
  });

  for (const mac of [true, false]) {
    const os = mac ? 'macOS' : 'Windows/Linux';
    it(`every documented Mod chord fires with the ${os} command key and not with the other one`, () => {
      const ctx = { mac, editable: false, cgm: true };
      for (const k of globalModKeys) {
        assert.notEqual(primaryShortcutAction(chordEvent(k, mac), ctx), null, `${os}: ${k} must reach a handler`);
        assert.equal(
          primaryShortcutAction(chordEvent(k, mac, true), ctx),
          null,
          `${os}: ${k} with the other modifier must not fire, so its label must not be shown`,
        );
      }
      assert.equal(
        matchSpectraHistoryShortcut(chordEvent('Mod+0', mac)),
        'reset-zoom',
        `${os}: Mod+0 must reach SpectraPane reset-zoom handler`,
      );
    });
  }

  it('Ctrl+` opens the terminal on every platform', () => {
    const e: ShortcutKeyLike = { key: '`', code: 'Backquote', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false };
    assert.equal(primaryShortcutAction(e, { mac: true, editable: false, cgm: true }), 'terminal');
    assert.equal(primaryShortcutAction(e, { mac: false, editable: false, cgm: true }), 'terminal');
  });

  it('modal, Settings and Help render labels through formatShortcutLabel', () => {
    assert.match(readRepoFile('ui/src/components/ShortcutsModal.ts'), /escapeHtml\(formatShortcutLabel\(k\)\)/);
    const settings = readRepoFile('ui/src/components/SettingsModal.ts');
    assert.match(settings, /escapeHtml\(formatShortcutLabel\(k\)\)/);
    assert.ok(!settings.includes('settings-shortcut-badge">⌘,'));
    const help = readRepoFile('ui/src/components/HelpModal.ts');
    assert.ok(!help.includes('<kbd>⌘'), 'HelpModal must not hard-code ⌘ labels');
    assert.ok(readRepoFile('ui/src/lib/unifiedTooltip.ts').includes('formatShortcutLabel(payload.shortcut)'));
    assert.ok(!readRepoFile('ui/src/components/CommandPalette.ts').includes('⌘'), 'CommandPalette descriptions must use formatShortcutLabel');
    for (const f of ['TopHeader.ts', 'SpectraPane.ts', 'SettingsModal.ts']) {
      assert.ok(!/>[^<]*⌘[^<]*</.test(readRepoFile(`ui/src/components/${f}`)), `${f} must not hard-code ⌘ in visible text`);
    }
  });
});

describe('3D view keyboard camera keys', () => {
  it('documents arrow orbit, Shift+arrow pan and +/- zoom with the 3D-focus scope', () => {
    const scoped = ALL_ITEMS.filter(({ group, item }) => shortcutScope(group, item) === IN_3D_VIEW_SCOPE);
    const keys = scoped.flatMap(({ item }) => item.keys);
    for (const k of ['←', '→', '↑', '↓', 'Shift+Arrows', '+', '-']) {
      assert.ok(keys.includes(k), `${k} must be documented for the focused 3D view`);
    }
  });

  it('keeps the iframe camera steps the docs describe', () => {
    const html = readRepoFile('portals/unified3d/index.html');
    for (const s of ['key === "ArrowUp"', 'key === "ArrowDown"', 'kind: "pan"', 'kind: "zoom"', 'applyCameraStep(step)']) {
      assert.ok(html.includes(s), `unified3d must handle ${s}`);
    }
  });
});

describe('non-US layouts', () => {
  it('iframe forwards camera presets by physical Digit code (AZERTY types & é " à)', () => {
    const html = readRepoFile('portals/unified3d/index.html');
    const start = html.indexOf('const isUnshiftedGlobal =');
    const block = html.slice(start, html.indexOf(');', start));
    for (const d of ['0', '1', '2', '3']) {
      assert.ok(block.includes(`code === "Digit${d}"`), `Digit${d} must be forwarded by code`);
      assert.ok(block.includes(`key === "${d}"`), `numpad ${d} (code Numpad${d}) must still be forwarded`);
    }
  });

  it('matches ? by the typed key only, so QWERTZ Shift+- (_) does not open the shortcuts', () => {
    assert.ok(readRepoFile('portals/unified3d/index.html').includes('const isQuestion = key === "?";'));
    const main = readRepoFile('ui/src/main.ts');
    assert.ok(main.includes("const isQuestionKey = noCommandMods && e.key === '?';"));
    assert.ok(!main.includes("e.code === 'Slash'"));
  });
});

describe('focus is kept in the shortcuts UI', () => {
  interface FakeEl {
    attrs: Record<string, string>;
    focused: number;
    getAttribute(n: string): string | null;
    focus(): void;
  }
  const row = (id: string): FakeEl => ({
    attrs: { 'data-pin-lab': id },
    focused: 0,
    getAttribute(n) {
      return this.attrs[n] ?? null;
    },
    focus() {
      this.focused += 1;
    },
  });

  function fakeList(initial: FakeEl[], activeIdx: number | null) {
    const doc = { activeElement: null as FakeEl | null };
    let children = initial;
    doc.activeElement = activeIdx === null ? null : initial[activeIdx];
    const list = {
      ownerDocument: doc,
      contains: (el: unknown) => children.includes(el as FakeEl),
      replaceChildren: (frag: { rows: FakeEl[] }) => {
        children = frag.rows;
      },
      querySelectorAll: () => children,
    };
    return list as unknown as HTMLElement;
  }

  it('refocuses the toggled lab row after the picker re-renders', () => {
    const next = [row('voigt'), row('ion-zoom'), row('cooling')];
    const list = fakeList([row('voigt'), row('ion-zoom'), row('cooling')], 1);
    replaceChildrenKeepingFocus(list, { rows: next } as unknown as Node, 'data-pin-lab');
    assert.deepEqual(next.map((r) => r.focused), [0, 1, 0]);
  });

  it('does not steal focus when focus was outside the list', () => {
    const next = [row('voigt')];
    const list = fakeList([row('voigt')], null);
    replaceChildrenKeepingFocus(list, { rows: next } as unknown as Node, 'data-pin-lab');
    assert.equal(next[0].focused, 0);
  });

  it('Done returns focus to the Customize button', () => {
    const src = readRepoFile('ui/src/components/ScaleRail.ts');
    assert.ok(src.includes("replaceChildrenKeepingFocus(this.shortcutsPickerListEl, frag, 'data-pin-lab')"));
    const fn = src.slice(src.indexOf('private setCustomizeOpen('), src.indexOf('private launchLabEntry('));
    assert.ok(fn.includes('const focusInside = !open && this.customizerEl.contains(document.activeElement);'));
    assert.ok(fn.includes('this.customizeBtn.focus();'));
  });

  it('ShortcutsModal relies on ModalFocusTrap only and puts the scrollable body in the Tab cycle', () => {
    const src = readRepoFile('ui/src/components/ShortcutsModal.ts');
    assert.ok(src.includes('new ModalFocusTrap(this.el)'));
    assert.ok(!src.includes('getFocusableElements'), 'second hand-rolled Tab trap must stay removed');
    assert.ok(
      src.includes('<div class="shortcuts-body" role="region" tabindex="0" aria-label="Shortcut list">'),
    );
  });
});
