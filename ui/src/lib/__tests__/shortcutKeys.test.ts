import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  formatShortcutLabel,
  isMacPlatform,
  isPtyShellTarget,
  isTerminalShortcutTarget,
  isTypedCharChord,
  primaryShortcutAction,
  shortcutKey,
  type PrimaryShortcutContext,
  type ShortcutKeyLike,
} from '../shortcutKeys';

const ev = (key: string, code: string, mods: Partial<ShortcutKeyLike> = {}): ShortcutKeyLike => ({
  key,
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

const ctx = (over: Partial<PrimaryShortcutContext> = {}): PrimaryShortcutContext => ({
  mac: false,
  editable: false,
  cgm: true,
  ...over,
});

const MAC = ctx({ mac: true });

describe('isMacPlatform', () => {
  it('detects macOS and iOS from navigator.platform or userAgentData', () => {
    assert.equal(isMacPlatform({ platform: 'MacIntel' }), true);
    assert.equal(isMacPlatform({ platform: 'iPad' }), true);
    assert.equal(isMacPlatform({ userAgentData: { platform: 'macOS' } }), true);
    assert.equal(isMacPlatform({ platform: 'Win32' }), false);
    assert.equal(isMacPlatform({ platform: 'Linux x86_64' }), false);
    assert.equal(isMacPlatform(undefined), false);
  });

  it('handles null, blank userAgentData, non-string values, and throwing getters', () => {
    assert.equal(isMacPlatform(null as unknown as undefined), false);
    assert.equal(isMacPlatform({ userAgentData: { platform: '   ' }, platform: 'MacIntel' }), true);
    assert.equal(
      isMacPlatform({ userAgentData: { platform: 123 as unknown as string }, platform: 'MacIntel' }),
      true,
    );
    assert.equal(isMacPlatform({ userAgentData: { platform: 'Windows' }, platform: 'MacIntel' }), false);
    assert.equal(
      isMacPlatform({
        get userAgentData(): { platform?: string } {
          throw new Error('blocked');
        },
        platform: 'iPhone',
      }),
      true,
    );
    assert.equal(
      isMacPlatform({
        get userAgentData(): { platform?: string } {
          throw new Error('blocked');
        },
        get platform(): string {
          throw new Error('blocked');
        },
      }),
      false,
    );
  });
});

describe('shortcutKey layout fallback', () => {
  it('keeps ASCII and Latin characters as typed', () => {
    assert.equal(shortcutKey(ev('K', 'KeyK')), 'k');
    assert.equal(shortcutKey(ev('a', 'KeyQ')), 'a'); // AZERTY: physical Q types a
    assert.equal(shortcutKey(ev('#', 'Backslash')), '#'); // QWERTZ # key is not backslash
    assert.equal(shortcutKey(ev('ü', 'BracketLeft')), 'ü'); // QWERTZ ü key is not [
    assert.equal(shortcutKey(ev('+', 'BracketRight')), '+');
    assert.equal(shortcutKey(ev('Escape', 'Escape')), 'escape');
  });

  it('falls back to the physical code only for non-Latin letters', () => {
    assert.equal(shortcutKey(ev('л', 'KeyK')), 'k'); // Russian
    assert.equal(shortcutKey(ev('ο', 'KeyO')), 'o'); // Greek
    assert.equal(shortcutKey(ev('х', 'BracketLeft')), '[');
    assert.equal(shortcutKey(ev('ъ', 'BracketRight')), ']');
    assert.equal(shortcutKey(ev('б', 'Comma')), ',');
  });

  it('does not turn dead keys into punctuation shortcuts', () => {
    assert.equal(shortcutKey(ev('Dead', 'BracketLeft')), 'dead'); // AZERTY ^ key
    assert.equal(shortcutKey(ev('Dead', 'Backquote')), 'dead');
  });

  it('handles null, malformed, throwing, and prototype-key event inputs safely', () => {
    assert.equal(shortcutKey(null as unknown as ShortcutKeyLike), '');
    assert.equal(shortcutKey(undefined as unknown as ShortcutKeyLike), '');
    assert.equal(shortcutKey('k' as unknown as ShortcutKeyLike), '');
    assert.equal(shortcutKey({ key: 42 as unknown as string, code: null as unknown as string }), '');
    assert.equal(
      shortcutKey({
        get key(): string {
          throw new Error('key boom');
        },
        code: 'KeyK',
      }),
      '',
    );
    // Prototype properties must never be returned as fallback characters for non-Latin letters
    assert.equal(shortcutKey(ev('л', 'constructor')), 'л');
    assert.equal(shortcutKey(ev('л', 'toString')), 'л');
    assert.equal(shortcutKey(ev('л', '__proto__')), 'л');
  });
});

describe('isTypedCharChord (AltGr / Option punctuation)', () => {
  it('accepts plain, Option and AltGr chords and rejects command chords', () => {
    assert.equal(isTypedCharChord(ev('[', 'BracketLeft'), false), true);
    assert.equal(isTypedCharChord(ev('[', 'Digit5', { altKey: true }), true), true); // mac DE Option+5
    assert.equal(isTypedCharChord(ev('\\', 'Digit7', { altKey: true, shiftKey: true }), true), true);
    assert.equal(isTypedCharChord(ev('[', 'Digit8', { ctrlKey: true, altKey: true }), false), true); // Windows AltGr+8
    assert.equal(isTypedCharChord(ev('[', 'Digit8', { ctrlKey: true, altKey: true }), true), false);
    assert.equal(isTypedCharChord(ev('[', 'BracketLeft', { ctrlKey: true }), false), false);
    assert.equal(isTypedCharChord(ev('[', 'BracketLeft', { metaKey: true }), true), false);
  });

  it('fails closed on null, malformed, duplicate, or throwing modifier events', () => {
    assert.equal(isTypedCharChord(null as unknown as ShortcutKeyLike, false), false);
    assert.equal(isTypedCharChord(undefined as unknown as ShortcutKeyLike, true), false);
    assert.equal(
      isTypedCharChord(ev('[', 'BracketLeft', { metaKey: 'false' as unknown as boolean }), false),
      false,
    );
    assert.equal(
      isTypedCharChord(ev('[', 'BracketLeft', { ctrlKey: 1 as unknown as boolean }), false),
      false,
    );
    assert.equal(
      isTypedCharChord(ev('[', 'BracketLeft', { altKey: 'yes' as unknown as boolean }), false),
      false,
    );
    assert.equal(
      isTypedCharChord(
        {
          key: '[',
          code: 'BracketLeft',
          get metaKey(): boolean {
            throw new Error('boom');
          },
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        false,
      ),
      false,
    );
    assert.equal(
      isTypedCharChord(ev('[', 'Digit8', { metaKey: true, ctrlKey: true, altKey: true }), false),
      false,
    );
    // Partial objects omitting optional modifier booleans remain accepted
    assert.equal(isTypedCharChord({ key: '[', code: 'BracketLeft' } as ShortcutKeyLike, false), true);
    assert.equal(isTypedCharChord(ev('[', 'Digit8', { ctrlKey: true, altKey: true }), 'false' as unknown as boolean), true);
  });
});

describe('primaryShortcutAction platform modifier', () => {
  it('uses Cmd only on macOS and Ctrl only elsewhere', () => {
    assert.equal(primaryShortcutAction(ev('k', 'KeyK', { metaKey: true }), MAC), 'palette');
    assert.equal(primaryShortcutAction(ev('k', 'KeyK', { ctrlKey: true }), MAC), null); // Cocoa kill-line
    assert.equal(primaryShortcutAction(ev('o', 'KeyO', { ctrlKey: true }), MAC), null); // Cocoa open-line
    assert.equal(primaryShortcutAction(ev('k', 'KeyK', { ctrlKey: true }), ctx()), 'palette');
    assert.equal(primaryShortcutAction(ev('k', 'KeyK', { metaKey: true }), ctx()), null);
    assert.equal(primaryShortcutAction(ev('k', 'KeyK', { metaKey: true, ctrlKey: true }), MAC), null);
  });

  it('never treats AltGr (Ctrl+Alt) as a command chord', () => {
    assert.equal(primaryShortcutAction(ev('k', 'KeyK', { ctrlKey: true, altKey: true }), ctx()), null);
    assert.equal(primaryShortcutAction(ev('@', 'KeyQ', { ctrlKey: true, altKey: true }), ctx()), null);
  });

  it('maps every documented chord', () => {
    const c = ctx();
    const ctrl = { ctrlKey: true };
    const ctrlShift = { ctrlKey: true, shiftKey: true };
    assert.equal(primaryShortcutAction(ev(',', 'Comma', ctrl), c), 'settings');
    assert.equal(primaryShortcutAction(ev('z', 'KeyZ', ctrl), c), 'undo');
    assert.equal(primaryShortcutAction(ev('Z', 'KeyZ', ctrlShift), c), 'redo');
    assert.equal(primaryShortcutAction(ev('y', 'KeyY', ctrl), c), 'redo');
    assert.equal(primaryShortcutAction(ev('L', 'KeyL', ctrlShift), c), 'labs');
    assert.equal(primaryShortcutAction(ev('j', 'KeyJ', ctrl), c), 'sightlineFinder');
    assert.equal(primaryShortcutAction(ev('J', 'KeyJ', ctrlShift), c), 'notebook');
    assert.equal(primaryShortcutAction(ev('b', 'KeyB', ctrl), c), 'rail');
    assert.equal(primaryShortcutAction(ev('E', 'KeyE', ctrlShift), c), 'exportFigure');
    assert.equal(primaryShortcutAction(ev('s', 'KeyS', ctrl), c), 'exportSession');
    assert.equal(primaryShortcutAction(ev('o', 'KeyO', ctrl), c), 'openHdf5');
    assert.equal(primaryShortcutAction(ev('`', 'Backquote', ctrl), c), 'terminal');
    assert.equal(primaryShortcutAction(ev('l', 'KeyL', ctrl), c), null);
    assert.equal(primaryShortcutAction(ev('x', 'KeyX', ctrl), c), null);
  });

  it('keeps Ctrl+` for the terminal on macOS (Ctrl, not Cmd)', () => {
    assert.equal(primaryShortcutAction(ev('`', 'Backquote', { ctrlKey: true }), MAC), 'terminal');
    assert.equal(primaryShortcutAction(ev('`', 'Backquote', { metaKey: true }), MAC), null);
    // DE layout: Backquote is a dead ^ key
    assert.equal(primaryShortcutAction(ev('Dead', 'Backquote', { ctrlKey: true }), ctx()), 'terminal');
  });

  it('matches letter chords on Cyrillic layouts through the physical key', () => {
    assert.equal(primaryShortcutAction(ev('л', 'KeyK', { ctrlKey: true }), ctx()), 'palette');
    assert.equal(primaryShortcutAction(ev('ы', 'KeyS', { metaKey: true }), MAC), 'exportSession');
  });
});

describe('primaryShortcutAction in editable targets', () => {
  const ed = ctx({ editable: true });

  it('leaves B, Z and Y to the focused form control', () => {
    for (const [key, code] of [
      ['b', 'KeyB'],
      ['z', 'KeyZ'],
      ['y', 'KeyY'],
    ]) {
      assert.equal(primaryShortcutAction(ev(key, code, { ctrlKey: true }), ed), null, `Ctrl+${key}`);
    }
    assert.equal(primaryShortcutAction(ev('Z', 'KeyZ', { ctrlKey: true, shiftKey: true }), ed), null);
  });

  it('keeps K, O and J in text fields so the browser never gets them (palette, finder close, open)', () => {
    assert.equal(primaryShortcutAction(ev('k', 'KeyK', { ctrlKey: true }), ed), 'palette');
    assert.equal(primaryShortcutAction(ev('o', 'KeyO', { ctrlKey: true }), ed), 'openHdf5');
    assert.equal(primaryShortcutAction(ev('j', 'KeyJ', { ctrlKey: true }), ed), 'sightlineFinder');
    assert.equal(primaryShortcutAction(ev('k', 'KeyK', { metaKey: true }), ctx({ mac: true, editable: true })), 'palette');
    // Cocoa kill-line / open-line stay with the macOS text field
    assert.equal(primaryShortcutAction(ev('k', 'KeyK', { ctrlKey: true }), ctx({ mac: true, editable: true })), null);
    assert.equal(primaryShortcutAction(ev('o', 'KeyO', { ctrlKey: true }), ctx({ mac: true, editable: true })), null);
  });

  it('keeps app-level chords that do not clash with editing', () => {
    assert.equal(primaryShortcutAction(ev(',', 'Comma', { ctrlKey: true }), ed), 'settings');
    assert.equal(primaryShortcutAction(ev('J', 'KeyJ', { ctrlKey: true, shiftKey: true }), ed), 'notebook');
    assert.equal(primaryShortcutAction(ev('L', 'KeyL', { ctrlKey: true, shiftKey: true }), ed), 'labs');
    assert.equal(primaryShortcutAction(ev('`', 'Backquote', { ctrlKey: true }), ed), 'terminal');
  });

  it('only runs undo/redo and the sightline finder in the CGM workspace', () => {
    const other = ctx({ cgm: false });
    assert.equal(primaryShortcutAction(ev('z', 'KeyZ', { ctrlKey: true }), other), null);
    assert.equal(primaryShortcutAction(ev('y', 'KeyY', { ctrlKey: true }), other), null);
    assert.equal(primaryShortcutAction(ev('j', 'KeyJ', { ctrlKey: true }), other), null);
    assert.equal(primaryShortcutAction(ev('k', 'KeyK', { ctrlKey: true }), other), 'palette');
  });

  it('suppresses all global command chords inside terminal/PTY targets', () => {
    const term = ctx({ editable: true, terminal: true });
    for (const [key, code, shift] of [
      ['k', 'KeyK', false],
      ['o', 'KeyO', false],
      ['s', 'KeyS', false],
      [',', 'Comma', false],
      ['E', 'KeyE', true],
      ['L', 'KeyL', true],
      ['J', 'KeyJ', true],
      ['`', 'Backquote', false],
      ['z', 'KeyZ', false],
      ['b', 'KeyB', false],
    ] as const) {
      assert.equal(
        primaryShortcutAction(ev(key, code, { ctrlKey: true, shiftKey: shift }), term),
        null,
        `Ctrl+${shift ? 'Shift+' : ''}${key} must reach terminal/PTY`,
      );
    }

    const fakeClosest = (match: string | null) =>
      ({
        closest: (sel: string) => (match && sel.includes(match) ? {} : null),
      }) as unknown as EventTarget;
    assert.equal(isTerminalShortcutTarget(fakeClosest('.xterm')), true);
    assert.equal(isTerminalShortcutTarget(fakeClosest('.tw-panel')), true);
    assert.equal(isTerminalShortcutTarget(fakeClosest('.terminal-drawer')), true);
    assert.equal(isTerminalShortcutTarget(fakeClosest(null)), false);
    assert.equal(isTerminalShortcutTarget(null), false);
    assert.equal(
      isTerminalShortcutTarget({
        get closest() {
          throw new Error('denied');
        },
      } as unknown as EventTarget),
      false,
    );
    assert.equal(
      isPtyShellTarget({
        closest: () => {
          throw new Error('invalid selector');
        },
      } as unknown as EventTarget),
      false,
    );
    assert.equal(isPtyShellTarget(fakeClosest('.xterm')), true);
    assert.equal(isPtyShellTarget(fakeClosest('.tw-pty')), true);
    assert.equal(isPtyShellTarget(fakeClosest('.tw-panel')), false);
  });

  it('returns null for null/malformed events, malformed contexts, and throwing getters', () => {
    assert.equal(primaryShortcutAction(null as unknown as ShortcutKeyLike, ctx()), null);
    assert.equal(primaryShortcutAction(undefined as unknown as ShortcutKeyLike, ctx()), null);
    assert.equal(
      primaryShortcutAction(ev('k', 'KeyK', { ctrlKey: true }), null as unknown as PrimaryShortcutContext),
      null,
    );
    assert.equal(
      primaryShortcutAction(ev('k', 'KeyK', { ctrlKey: 1 as unknown as boolean }), ctx()),
      null,
    );
    assert.equal(
      primaryShortcutAction(ev('k', 'KeyK', { ctrlKey: true, metaKey: 'false' as unknown as boolean }), ctx()),
      null,
    );
    assert.equal(
      primaryShortcutAction(ev('k', 'KeyK', { ctrlKey: true }), {
        ...ctx(),
        mac: 'true' as unknown as boolean,
      }),
      null,
    );
    assert.equal(
      primaryShortcutAction(ev('k', 'KeyK', { ctrlKey: true, metaKey: true }), ctx()),
      null,
    );
    assert.equal(
      primaryShortcutAction(
        {
          key: 'k',
          code: 'KeyK',
          metaKey: false,
          get ctrlKey(): boolean {
            throw new Error('boom');
          },
          altKey: false,
          shiftKey: false,
        },
        ctx(),
      ),
      null,
    );
    // Partial objects omitting unset modifier booleans still match
    assert.equal(
      primaryShortcutAction({ key: 'k', code: 'KeyK', ctrlKey: true } as ShortcutKeyLike, ctx()),
      'palette',
    );
  });
});

describe('formatShortcutLabel edge cases', () => {
  it('handles non-string input, duplicate modifiers, dangling modifiers, and strict mac flag', () => {
    assert.equal(formatShortcutLabel(null as unknown as string, true), '');
    assert.equal(formatShortcutLabel(undefined as unknown as string, false), '');
    assert.equal(formatShortcutLabel(123 as unknown as string, false), '');
    assert.equal(formatShortcutLabel('Mod+Mod+K', true), '⌘K');
    assert.equal(formatShortcutLabel('Mod+Mod+K', false), 'Ctrl+K');
    assert.equal(formatShortcutLabel('Mod+Shift+Shift+Z', true), '⌘⇧Z');
    assert.equal(formatShortcutLabel('Mod+Shift+Shift+Z', false), 'Ctrl+Shift+Z');
    assert.equal(formatShortcutLabel('Mod+Shift+Mod+K', true), '⌘⇧K');
    assert.equal(formatShortcutLabel('Mod+Shift+Mod+K', false), 'Ctrl+Shift+K');
    assert.equal(formatShortcutLabel('⌘⇧⌘J', false), 'Ctrl+Shift+J');
    assert.equal(formatShortcutLabel('⌘⌘K', false), 'Ctrl+K');
    assert.equal(formatShortcutLabel('⌘⌘K', true), '⌘K');
    assert.equal(formatShortcutLabel('Mod+M', true), '⌘M');
    assert.equal(formatShortcutLabel('Mod+S', false), 'Ctrl+S');
    assert.equal(formatShortcutLabel('Mod+Shift+', false), 'Mod+Shift+');
    assert.equal(formatShortcutLabel('Mod+Mod+', true), 'Mod+Mod+');
    assert.equal(formatShortcutLabel('⌘⇧', false), '⌘⇧');
    assert.equal(formatShortcutLabel('⌘⌘', true), '⌘⌘');
    assert.equal(formatShortcutLabel('Mod+K', 'false' as unknown as boolean), 'Ctrl+K');
  });
});

describe('wiring', () => {
  const read = (rel: string): string => readFileSync(resolve(process.cwd(), rel), 'utf8');

  it('main.ts dispatches command chords through primaryShortcutAction only', () => {
    const main = read('src/main.ts');
    const start = main.indexOf('const handleGlobalShortcut = (e: ShortcutKeyInput): void => {');
    const end = main.indexOf("window.addEventListener('keydown', (e) => {", start);
    assert.ok(start > 0 && end > start);
    const body = main.slice(start, end);
    assert.ok(body.includes('primaryShortcutAction(e, {'));
    assert.ok(body.includes('mac: IS_MAC_PLATFORM'));
    assert.ok(!body.includes('e.metaKey || e.ctrlKey'), 'no Cmd-or-Ctrl checks outside the helper');
    assert.ok(!body.includes("e.code === 'Backslash'"), 'Backslash code must not fire on the QWERTZ # key');
    assert.ok(body.includes('isTypedCharChord(e, IS_MAC_PLATFORM)'));
    // [ ] \ must be matched before the Alt-only block, which returns unconditionally.
    const bracketIdx = body.indexOf('isTypedCharChord(e, IS_MAC_PLATFORM)');
    const altIdx = body.indexOf('if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey)');
    const gateIdx = body.indexOf('const hasOpenOverlay = getOpenModalBackdrops().length > 0;');
    assert.ok(gateIdx < bracketIdx && bracketIdx < altIdx);
  });

  it('3D iframe forwards Option/AltGr brackets and non-Latin letters to the host', () => {
    const html = read('../portals/unified3d/index.html');
    assert.ok(
      html.includes('if ((key === "[" || key === "]" || key === "\\\\") && !e.metaKey && (e.altKey || e.shiftKey)) {'),
    );
    assert.ok(html.includes('/^(?!\\p{Script=Latin})\\p{L}$/u.test(key) && /^Key[A-Z]$/.test(code)'));
    const codeIdx = html.indexOf('const code = typeof e.code === "string" ? e.code : "";');
    const lowerIdx = html.indexOf('const lower =', codeIdx - 200);
    assert.ok(codeIdx > 0 && lowerIdx > codeIdx, 'code must be declared before lower uses it');
  });

  it('macOS native menu has an Edit submenu with the predefined clipboard items', () => {
    const rs = read('../src-tauri/src/main.rs');
    const edit = rs.slice(rs.indexOf('SubmenuBuilder::new(handle, "Edit")'));
    assert.ok(rs.includes('SubmenuBuilder::new(handle, "Edit")'));
    for (const item of ['.undo()', '.redo()', '.cut()', '.copy()', '.paste()', '.select_all()']) {
      assert.ok(edit.slice(0, 300).includes(item), `Edit submenu must include ${item}`);
    }
    assert.ok(rs.includes('builder.item(&edit_menu)'));
  });
});
