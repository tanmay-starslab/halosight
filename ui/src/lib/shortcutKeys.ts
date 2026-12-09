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
  /** CGM (3D View) workspace is active. */
  cgm: boolean;
  /** Focus is inside a terminal drawer, workbench panel, or xterm.js PTY shell. */
  terminal?: boolean;
}

const TERMINAL_SHORTCUT_SELECTOR = '.terminal-drawer, .tw-panel, .xterm, .tw-pty';
const PTY_SHELL_SELECTOR = '.xterm, .tw-pty';

function matchesSelectorTarget(target: EventTarget | null, selector: string): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { closest?: (sel: string) => unknown };
  if (typeof el.closest === 'function') {
    try {
      return Boolean(el.closest(selector));
    } catch {
      return false;
    }
  }
  return false;
}

/** True when keyboard focus is inside any terminal drawer, workbench panel, or PTY shell. */
export function isTerminalShortcutTarget(target: EventTarget | null): boolean {
  return matchesSelectorTarget(target, TERMINAL_SHORTCUT_SELECTOR);
}

/** True when keyboard focus is inside the xterm.js interactive PTY shell host. */
export function isPtyShellTarget(target: EventTarget | null): boolean {
  return matchesSelectorTarget(target, PTY_SHELL_SELECTOR);
}

/**
 * Command-modifier chords (Cmd on macOS, Ctrl elsewhere). Returns null when the chord is not a
 * shortcut in this context so the browser or the focused editor keeps the key. B, Z and Y are
 * skipped in any form control (native bold/undo/redo). K, O and J still fire there: with Cmd as the
 * macOS command key they no longer clash with Cocoa's Ctrl+K/Ctrl+O, and no text field in the
 * app binds them, so skipping them would only hand the key to the browser.
 */
export function primaryShortcutAction(
  e: ShortcutKeyLike,
  ctx: PrimaryShortcutContext,
): PrimaryShortcutAction | null {
  if (ctx.terminal) {
    return null;
  }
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
      return shift ? null : 'palette';
    case 'l':
      return shift ? 'labs' : null;
    case 'j':
      if (shift) return 'notebook';
      return ctx.cgm ? 'sightlineFinder' : null;
    case 'b':
      return shift || ctx.editable ? null : 'rail';
    case 'e':
      return shift ? 'exportFigure' : null;
    case 's':
      return shift ? null : 'exportSession';
    case 'o':
      return shift ? null : 'openHdf5';
    default:
      return null;
  }
}

const MOD_CHORD = /Mod\+(Shift\+)?(\S)|([⇧⌘]*⌘[⇧⌘]*)(\S)/g;

/**
 * Render a shortcut label for this platform. `Mod+K` / `Mod+Shift+Z` (and legacy `⌘K`, `⌘⇧Z`,
 * `⇧⌘J` glyph labels) become `⌘K` / `⌘⇧Z` on macOS and `Ctrl+K` / `Ctrl+Shift+Z` elsewhere,
 * matching the Cmd-only (macOS) and Ctrl-only (other) rule in `primaryShortcutAction`.
 */
export function formatShortcutLabel(label: string, mac: boolean = isMacPlatform()): string {
  return label.replace(MOD_CHORD, (_m, modShift: string | undefined, modKey: string | undefined, glyphs: string | undefined, glyphKey: string | undefined) => {
    const shift = Boolean(modShift) || Boolean(glyphs?.includes('⇧'));
    const key = modKey ?? glyphKey ?? '';
    return mac ? `⌘${shift ? '⇧' : ''}${key}` : `Ctrl+${shift ? 'Shift+' : ''}${key}`;
  });
}
