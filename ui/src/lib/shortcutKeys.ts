/**
 * Pure key-matching rules for the global shortcut dispatcher in `main.ts`.
 * Kept free of DOM and store access so every rule can be unit-tested with plain objects.
 */

export interface ShortcutKeyLike {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

interface PlatformNavigator {
  platform?: string;
  userAgentData?: { platform?: string };
}

/** macOS and iOS use Cmd as the command key; Ctrl stays with Cocoa text editing (Ctrl+K, Ctrl+O). */
export function isMacPlatform(nav: PlatformNavigator | undefined = globalThis.navigator): boolean {
  const platform = nav?.userAgentData?.platform || nav?.platform || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

const NON_LATIN_LETTER = /^(?!\p{Script=Latin})\p{L}$/u;
const CODE_CHARS: Record<string, string> = {
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Comma: ',',
};

/**
 * Lower-case key used for matching. Falls back to the physical `e.code` only when the layout
 * types a non-Latin letter (Cyrillic, Greek, ...), so Ctrl+K works on a Russian layout while
 * QWERTZ keeps `#` on the Backslash key and `ü` on BracketLeft, and a dead key (the AZERTY `^`
 * on BracketLeft) is not mistaken for `[`.
 */
export function shortcutKey(e: Pick<ShortcutKeyLike, 'key' | 'code'>): string {
  const key = typeof e.key === 'string' ? e.key : '';
  const code = typeof e.code === 'string' ? e.code : '';
  if (!NON_LATIN_LETTER.test(key)) return key.toLowerCase();
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1].toLowerCase();
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1];
  return CODE_CHARS[code] ?? key.toLowerCase();
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

/** Text entry only: sliders, checkboxes and selects keep focus after a click but do not edit text. */
export function isTextEntryTarget(
  target: { tagName?: string; type?: string; isContentEditable?: boolean } | null | undefined,
): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === 'TEXTAREA') return true;
  if (target.tagName !== 'INPUT') return false;
  return !NON_TEXT_INPUT_TYPES.has(String(target.type || 'text').toLowerCase());
}

/**
 * True when a punctuation shortcut (`[`, `]`, `\`) was typed with only the modifiers the layout
 * needs to produce it: Option on macOS, AltGr (Ctrl+Alt on Windows) or Alt elsewhere. Cmd, or Ctrl
 * without Alt, means a command chord instead.
 */
export function isTypedCharChord(e: ShortcutKeyLike, mac: boolean): boolean {
  if (e.metaKey) return false;
  if (!e.ctrlKey) return true;
  return !mac && e.altKey;
}

export type PrimaryShortcutAction =
  | 'settings'
  | 'undo'
  | 'redo'
  | 'palette'
  | 'labs'
  | 'sightlineFinder'
  | 'notebook'
  | 'rail'
  | 'exportFigure'
  | 'exportSession'
  | 'openHdf5'
  | 'terminal';

export interface PrimaryShortcutContext {
  /** macOS: only Cmd is the command modifier. Elsewhere only Ctrl. */
  mac: boolean;
  /** Focus is in any input, textarea, select or contenteditable host-page element. */
  editable: boolean;
  /** Focus is in a text-entry element (see isTextEntryTarget). */
  textEntry: boolean;
  /** CGM (3D View) workspace is active. */
  cgm: boolean;
  paletteOpen: boolean;
  finderOpen: boolean;
}

/**
 * Command-modifier chords (Cmd on macOS, Ctrl elsewhere). Returns null when the chord is not a
 * shortcut in this context so the browser or the focused editor keeps the key. In text fields
 * K, O and J are left to the editor (kill-line, open-line, newline) unless they close the palette
 * or finder that owns the field. B, Z and Y keep their older rule: skipped in any form control.
 */
export function primaryShortcutAction(
  e: ShortcutKeyLike,
  ctx: PrimaryShortcutContext,
): PrimaryShortcutAction | null {
  if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && (e.key === '`' || e.code === 'Backquote')) {
    return 'terminal';
  }
  const primary = ctx.mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!primary || e.altKey) return null;
  const shift = e.shiftKey;
  switch (shortcutKey(e)) {
    case ',':
      return shift ? null : 'settings';
    case 'z':
      return ctx.cgm && !ctx.editable ? (shift ? 'redo' : 'undo') : null;
    case 'y':
      return !shift && ctx.cgm && !ctx.editable ? 'redo' : null;
    case 'k':
      return shift || (ctx.textEntry && !ctx.paletteOpen) ? null : 'palette';
    case 'l':
      return shift ? 'labs' : null;
    case 'j':
      if (shift) return 'notebook';
      return ctx.cgm && (!ctx.textEntry || ctx.finderOpen) ? 'sightlineFinder' : null;
    case 'b':
      return shift || ctx.editable ? null : 'rail';
    case 'e':
      return shift ? 'exportFigure' : null;
    case 's':
      return shift ? null : 'exportSession';
    case 'o':
      return shift || ctx.textEntry ? null : 'openHdf5';
    default:
      return null;
  }
}
