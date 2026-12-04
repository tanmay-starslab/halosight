import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  isMacPlatform,
  isTextEntryTarget,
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
  textEntry: false,
  cgm: true,
  paletteOpen: false,
  finderOpen: false,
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
});

describe('isTextEntryTarget', () => {
  it('counts text inputs, textareas and contenteditable only', () => {
    assert.equal(isTextEntryTarget({ tagName: 'INPUT', type: 'text' }), true);
    assert.equal(isTextEntryTarget({ tagName: 'INPUT', type: 'search' }), true);
    assert.equal(isTextEntryTarget({ tagName: 'INPUT', type: '' }), true);
    assert.equal(isTextEntryTarget({ tagName: 'INPUT', type: 'number' }), true);
    assert.equal(isTextEntryTarget({ tagName: 'TEXTAREA' }), true);
    assert.equal(isTextEntryTarget({ tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(isTextEntryTarget({ tagName: 'INPUT', type: 'range' }), false);
    assert.equal(isTextEntryTarget({ tagName: 'INPUT', type: 'checkbox' }), false);
    assert.equal(isTextEntryTarget({ tagName: 'SELECT' }), false);
    assert.equal(isTextEntryTarget({ tagName: 'BUTTON' }), false);
    assert.equal(isTextEntryTarget(null), false);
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
  const ed = ctx({ editable: true, textEntry: true });

  it('leaves K, O, J, B, Z and Y to the focused editor', () => {
    for (const [key, code] of [
      ['k', 'KeyK'],
      ['o', 'KeyO'],
      ['j', 'KeyJ'],
      ['b', 'KeyB'],
      ['z', 'KeyZ'],
      ['y', 'KeyY'],
    ]) {
      assert.equal(primaryShortcutAction(ev(key, code, { ctrlKey: true }), ed), null, `Ctrl+${key}`);
    }
    assert.equal(primaryShortcutAction(ev('Z', 'KeyZ', { ctrlKey: true, shiftKey: true }), ed), null);
  });

  it('still closes the palette or finder from their own search fields', () => {
    assert.equal(
      primaryShortcutAction(
        ev('k', 'KeyK', { ctrlKey: true }),
        ctx({ editable: true, textEntry: true, paletteOpen: true }),
      ),
      'palette',
    );
    assert.equal(
      primaryShortcutAction(
        ev('j', 'KeyJ', { metaKey: true }),
        ctx({ mac: true, editable: true, textEntry: true, finderOpen: true }),
      ),
      'sightlineFinder',
    );
  });

  it('keeps K, O and J on focused sliders, checkboxes and selects', () => {
    const control = ctx({ editable: true, textEntry: false });
    assert.equal(primaryShortcutAction(ev('k', 'KeyK', { ctrlKey: true }), control), 'palette');
    assert.equal(primaryShortcutAction(ev('o', 'KeyO', { ctrlKey: true }), control), 'openHdf5');
    assert.equal(primaryShortcutAction(ev('j', 'KeyJ', { ctrlKey: true }), control), 'sightlineFinder');
    // older rule unchanged: B, Z and Y are skipped in any form control
    assert.equal(primaryShortcutAction(ev('b', 'KeyB', { ctrlKey: true }), control), null);
    assert.equal(primaryShortcutAction(ev('z', 'KeyZ', { ctrlKey: true }), control), null);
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

  it('Help documents \\ (not [) as the rail toggle and renders the backslash', () => {
    const help = read('src/components/HelpModal.ts');
    assert.ok(!help.includes('toggleable with <kbd>[</kbd>'));
    assert.ok(help.includes('toggleable with <kbd>\\\\</kbd>'));
    assert.ok(!help.includes('<kbd>\\</kbd>'), 'a lone \\ in a template literal renders nothing');
  });
});
