import '../styles/shortcuts-modal.css';
import { ModalFocusTrap, isElementFocusable, resolveModalOpenerElement } from '../lib/modalFocusTrap';
import {
  bindBackdropClickGuard,
  consumeEscapeEvent,
  hasOpenModalOverlay,
} from '../lib/modalOverlayGuard';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { formatShortcutLabel, isPtyShellTarget } from '../lib/shortcutKeys';
import { isShortcutLabelResearchOnly } from '../lib/controlRules';

import { escapeHtml } from '../utils/mathFormat';
export interface ShortcutItem {
  /** `Mod+` is Cmd on macOS and Ctrl elsewhere; render with `formatShortcutLabel`. */
  keys: readonly string[];
  description: string;
  /** Set when the key only works on some tabs (main.ts isCgmShortcutWorkspace). */
  scope?: string;
}

export interface ShortcutGroup {
  id: 'navigation' | 'camera' | 'maps2d' | 'spectra' | 'analysis' | 'studio';
  title: string;
  /** Applies to every item in the group. */
  scope?: string;
  items: readonly ShortcutItem[];
}

/** Keys after main.ts `if (!isCgmWorkspace) return;` only act on these tabs. */
export const CGM_SHORTCUT_SCOPE = '3D View and Spectra only';

/** portals/unified3d keyboard camera steps: only while the 3D iframe has focus (there ← → orbit instead of stepping sightlines). */
export const IN_3D_VIEW_SCOPE = 'While the 3D view has focus';

/** 2D Maps workspace (Observatory 2D Inspector / FITS viewer). */
export const MAPS_2D_SHORTCUT_SCOPE = '2D Maps workspace';

/** Spectra pane local history & zoom/pan shortcuts. */
export const SPECTRA_PANE_SHORTCUT_SCOPE = 'While Spectra pane has focus';

/** Analysis workspace local history & phase-diagram controls. */
export const ANALYSIS_PANE_SHORTCUT_SCOPE = 'While Analysis pane has focus';

export const RESEARCH_ONLY_SHORTCUT_NOTE = 'Research mode only';

export function shortcutScope(group: ShortcutGroup, item: ShortcutItem): string {
  return item.scope ?? group.scope ?? '';
}

/** Non-empty note when Explorer mode blocks this shortcut item (via controlRules.isResearchOnlyShortcut). */
export function shortcutExplorerNote(group: ShortcutGroup, item: ShortcutItem): string {
  // Keys scoped to the focused 3D iframe (camera arrows/+/-) act inside the 3D view, not via handleGlobalShortcut.
  if (shortcutScope(group, item) === IN_3D_VIEW_SCOPE) return '';
  return item.keys.some((k) => isShortcutLabelResearchOnly(k)) ? RESEARCH_ONLY_SHORTCUT_NOTE : '';
}

export interface NormalizeShortcutOptions {
  /** When set, collapses that platform's primary modifier (`⌘`/`meta` on macOS, `ctrl` elsewhere) to `mod`. */
  mac?: boolean;
}

export interface ShortcutConflictEntry {
  groupId: ShortcutGroup['id'];
  description: string;
  rawKey: string;
}

export interface ShortcutConflict {
  chord: string;
  scope: string;
  entries: readonly ShortcutConflictEntry[];
}

type CanonicalModifier = 'mod' | 'ctrl' | 'meta' | 'alt' | 'shift';

const MODIFIER_ORDER: readonly CanonicalModifier[] = ['mod', 'ctrl', 'meta', 'alt', 'shift'];

const MODIFIER_GLYPHS: ReadonlyMap<string, CanonicalModifier> = new Map([
  ['⌘', 'meta'],
  ['⌃', 'ctrl'],
  ['⌥', 'alt'],
  ['⇧', 'shift'],
]);

const MODIFIER_ALIASES: ReadonlyMap<string, CanonicalModifier> = new Map([
  ['mod', 'mod'],
  ['primary', 'mod'],
  ['cmdorctrl', 'mod'],
  ['commandorcontrol', 'mod'],
  ['ctrl', 'ctrl'],
  ['control', 'ctrl'],
  ['ctl', 'ctrl'],
  ['meta', 'meta'],
  ['cmd', 'meta'],
  ['command', 'meta'],
  ['super', 'meta'],
  ['alt', 'alt'],
  ['opt', 'alt'],
  ['option', 'alt'],
  ['shift', 'shift'],
]);

const KEY_ALIASES: ReadonlyMap<string, string> = new Map([
  ['←', 'arrowleft'],
  ['left', 'arrowleft'],
  ['arrowleft', 'arrowleft'],
  ['→', 'arrowright'],
  ['right', 'arrowright'],
  ['arrowright', 'arrowright'],
  ['↑', 'arrowup'],
  ['up', 'arrowup'],
  ['arrowup', 'arrowup'],
  ['↓', 'arrowdown'],
  ['down', 'arrowdown'],
  ['arrowdown', 'arrowdown'],
  ['esc', 'escape'],
  ['escape', 'escape'],
  ['⎋', 'escape'],
  ['space', 'space'],
  ['spacebar', 'space'],
  ['enter', 'enter'],
  ['return', 'enter'],
  ['↩', 'enter'],
  ['⏎', 'enter'],
  ['tab', 'tab'],
  ['⇥', 'tab'],
  ['backspace', 'backspace'],
  ['⌫', 'backspace'],
  ['delete', 'delete'],
  ['del', 'delete'],
  ['⌦', 'delete'],
  ['−', '-'],
  ['minus', '-'],
  ['plus', '+'],
  ['backquote', '`'],
  ['grave', '`'],
  ['backslash', '\\'],
  ['comma', ','],
  ['bracketleft', '['],
  ['bracketright', ']'],
]);

const NON_KEYBOARD_LABEL_RE = /\b(?:Click|Drag|Scroll|Toolbar)\b/i;

function canonicalizeModifier(mod: CanonicalModifier, mac: boolean | undefined): CanonicalModifier {
  if (mac === true && mod === 'meta') return 'mod';
  if (mac === false && mod === 'ctrl') return 'mod';
  return mod;
}

/**
 * Normalize a shortcut chord into a case- and order-invariant canonical form
 * across macOS glyphs (`⌘`, `⌥`, `⌃`, `⇧`, `⌫`, `⎋`) and Linux/Windows names.
 */
export function normalizeShortcutChord(
  raw: string,
  opts: NormalizeShortcutOptions = {},
): string {
  if (typeof raw !== 'string') return '';
  if (raw === ' ') return 'space';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === '+') return '+';

  let body = trimmed;
  let forcedPlusKey = false;
  if (/(?:\+|\s|[⌘⌃⌥⇧])\+$/.test(trimmed)) {
    forcedPlusKey = true;
    body = trimmed.slice(0, -1).trimEnd();
  }

  const rawParts = body
    .split('+')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const mods = new Set<CanonicalModifier>();
  const extraParts: string[] = [];
  let keyToken = forcedPlusKey ? '+' : '';

  for (let i = 0; i < rawParts.length; i += 1) {
    let seg = rawParts[i];
    const isLastKey = !forcedPlusKey && i === rawParts.length - 1;

    while (seg.length > 0) {
      const first = seg[0];
      const glyphMod = MODIFIER_GLYPHS.get(first);
      if (!glyphMod) break;
      if (isLastKey && seg.length === 1) break;
      mods.add(canonicalizeModifier(glyphMod, opts.mac));
      seg = seg.slice(1).trimStart();
    }

    if (!seg) continue;

    const lower = seg.toLowerCase();
    const aliasMod = MODIFIER_ALIASES.get(lower);
    if (aliasMod && (!isLastKey || forcedPlusKey)) {
      mods.add(canonicalizeModifier(aliasMod, opts.mac));
      continue;
    }

    if (isLastKey) {
      keyToken = KEY_ALIASES.get(seg) ?? KEY_ALIASES.get(lower) ?? lower;
    } else if (aliasMod) {
      mods.add(canonicalizeModifier(aliasMod, opts.mac));
    } else {
      extraParts.push(KEY_ALIASES.get(seg) ?? KEY_ALIASES.get(lower) ?? lower);
    }
  }

  const orderedMods = MODIFIER_ORDER.filter((m) => mods.has(m));
  const out = [...orderedMods, ...extraParts];
  if (keyToken) out.push(keyToken);
  return out.join('+');
}

function expandNormalizedChord(normalized: string): string[] {
  const m = /^(.*?)(\d)\.\.(\d)$/.exec(normalized);
  if (!m) return [normalized];
  const [, prefix, startChar, endChar] = m;
  const start = Number(startChar);
  const end = Number(endChar);
  if (start > end) return [normalized];
  const expanded: string[] = [];
  for (let d = start; d <= end; d += 1) {
    expanded.push(`${prefix}${d}`);
  }
  return expanded;
}

/**
 * Detect keyboard shortcuts whose normalized chord collides within the same scope.
 * Pointer/toolbar labels (`Click`, `Drag`, `Scroll`, `Toolbar`) are ignored.
 */
export function findShortcutConflicts(
  groups: readonly ShortcutGroup[],
  opts: NormalizeShortcutOptions = {},
): ShortcutConflict[] {
  const buckets = new Map<string, { chord: string; scope: string; entries: ShortcutConflictEntry[] }>();

  for (const group of groups) {
    for (const item of group.items) {
      const scope = shortcutScope(group, item);
      const itemChords = new Set<string>();
      for (const rawKey of item.keys) {
        if (NON_KEYBOARD_LABEL_RE.test(rawKey)) continue;
        const normalized = normalizeShortcutChord(rawKey, opts);
        if (!normalized) continue;
        for (const chord of expandNormalizedChord(normalized)) {
          if (itemChords.has(chord)) continue;
          itemChords.add(chord);
          const bucketKey = `${scope}\0${chord}`;
          let bucket = buckets.get(bucketKey);
          if (!bucket) {
            bucket = { chord, scope, entries: [] };
            buckets.set(bucketKey, bucket);
          }
          bucket.entries.push({
            groupId: group.id,
            description: item.description,
            rawKey,
          });
        }
      }
    }
  }

  return Array.from(buckets.values()).filter((bucket) => bucket.entries.length > 1);
}

export interface ShortcutsModalOptions {
  onClose?: () => void;
}

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    id: 'navigation',
    title: 'Navigation',
    items: [
      { keys: ['Mod+K'], description: 'Command Palette' },
      { keys: ['Alt+Shift+1..4'], description: 'Switch Workspace (3D / 2D Maps / Spectra / Studio)' },
      { keys: ['\\', 'Mod+B'], description: 'Toggle Object Sidebar' },
      { keys: ['Alt+1', 'Alt+2', 'Alt+3'], description: 'Split / 3D / Spectra Layout', scope: CGM_SHORTCUT_SCOPE },
      { keys: ['Alt+S'], description: 'Swap 3D / Spectra Sides', scope: CGM_SHORTCUT_SCOPE },
      { keys: ['Alt+0'], description: 'Reset Split Ratio (42 / 58)', scope: CGM_SHORTCUT_SCOPE },
      { keys: ['Alt+B'], description: 'Toggle Status Bar' },
      { keys: ['[', ']', '←', '→'], description: 'Prev / Next Sightline', scope: CGM_SHORTCUT_SCOPE },
      { keys: ['Mod+J'], description: 'Smart Sightline Finder & Filter', scope: CGM_SHORTCUT_SCOPE },
      { keys: ['Alt+←', 'Alt+→'], description: 'History Back / Forward', scope: CGM_SHORTCUT_SCOPE },
      { keys: ['Shift+1..4'], description: 'Switch Scale (ISM/CGM/ICM/IGM)', scope: CGM_SHORTCUT_SCOPE },
    ],
  },
  {
    id: 'camera',
    title: '3D Viewport & Camera',
    scope: CGM_SHORTCUT_SCOPE,
    items: [
      { keys: ['Space'], description: 'Cast Sightline Ray' },
      { keys: ['1', '2', '3', '0'], description: 'Canonical 3D Views (Face-on / Edge-on / Isometric / Reset)' },
      { keys: ['Mod+Z'], description: 'Camera Undo', scope: IN_3D_VIEW_SCOPE },
      { keys: ['Mod+Shift+Z', 'Mod+Y'], description: 'Camera Redo', scope: IN_3D_VIEW_SCOPE },
      { keys: ['R'], description: 'Re-center 3D Camera' },
      { keys: ['O'], description: 'Toggle Auto-Orbit' },
      { keys: ['H'], description: 'Hands-Free Head & Hand' },
      { keys: ['Shift+Click'], description: 'Aim 3D Sightline' },
      { keys: ['B', 'Alt+Drag'], description: '3D ROI Probe & n×n Bundle' },
      { keys: ['Drag', 'Scroll'], description: 'Orbit & Zoom' },
      { keys: ['←', '→', '↑', '↓'], description: 'Orbit 3D Camera', scope: IN_3D_VIEW_SCOPE },
      { keys: ['Shift+Arrows'], description: 'Pan 3D Camera', scope: IN_3D_VIEW_SCOPE },
      { keys: ['+', '-'], description: 'Zoom 3D Camera', scope: IN_3D_VIEW_SCOPE },
    ],
  },
  {
    id: 'maps2d',
    title: '2D Maps & Apertures',
    scope: MAPS_2D_SHORTCUT_SCOPE,
    items: [
      { keys: ['Mod+Z'], description: 'Aperture Undo' },
      { keys: ['Mod+Shift+Z', 'Mod+Y'], description: 'Aperture Redo' },
      { keys: ['Delete', 'Backspace'], description: 'Clear / Delete Active Aperture' },
      { keys: ['Toolbar'], description: 'Toggle Colormap Invert (_r)' },
      { keys: ['Toolbar'], description: 'Auto-Scale vmin / vmax (1st–99th pct)' },
      { keys: ['Toolbar'], description: 'Toggle Right Rail Collapse' },
    ],
  },
  {
    id: 'spectra',
    title: 'Spectra Pane',
    scope: CGM_SHORTCUT_SCOPE,
    items: [
      { keys: ['Mod+Z'], description: 'Spectrum Zoom / Pan Undo', scope: SPECTRA_PANE_SHORTCUT_SCOPE },
      { keys: ['Mod+Shift+Z', 'Mod+Y'], description: 'Spectrum Zoom / Pan Redo', scope: SPECTRA_PANE_SHORTCUT_SCOPE },
      { keys: ['Mod+0'], description: 'Reset Spectrum Zoom', scope: SPECTRA_PANE_SHORTCUT_SCOPE },
      { keys: ['Scroll'], description: 'Wheel Zoom-to-Cursor', scope: SPECTRA_PANE_SHORTCUT_SCOPE },
      { keys: ['Drag'], description: 'Drag-to-Pan Zoomed Spectrum', scope: SPECTRA_PANE_SHORTCUT_SCOPE },
      { keys: ['Shift+Drag'], description: 'Velocity Brush / EW Caliper' },
      { keys: ['V'], description: 'Grid / Stack Spectra' },
      { keys: ['Shift+C'], description: 'Toggle Spectra Controls Bar' },
      { keys: ['Shift+B'], description: 'Cycle Comparison Mode (Overlay / Diff / Blink)' },
      { keys: ['←', '→'], description: 'Blink Ions in Ion Zoom' },
      { keys: ['P'], description: 'Pin / Clear Comparison Ref' },
      { keys: ['F'], description: 'Bookmark Favorite Halo' },
      { keys: ['Click Ion'], description: 'Open High-Res Voigt Zoom' },
    ],
  },
  {
    id: 'analysis',
    title: 'Analysis Workspace',
    scope: ANALYSIS_PANE_SHORTCUT_SCOPE,
    items: [
      { keys: ['Mod+Z'], description: 'Analysis View / Filter Undo' },
      { keys: ['Mod+Shift+Z', 'Mod+Y'], description: 'Analysis View / Filter Redo' },
      { keys: ['Toolbar'], description: 'Phase-Diagram Colormap & Invert (_r)' },
      { keys: ['Toolbar'], description: 'Phase-Diagram Auto-Scale vmin / vmax' },
    ],
  },
  {
    id: 'studio',
    title: 'Studio & Export',
    items: [
      { keys: ['Shift+E'], description: 'Toggle Explorer / Research Mode' },
      { keys: ['Mod+Z'], description: 'Undo', scope: CGM_SHORTCUT_SCOPE },
      { keys: ['Mod+Shift+Z', 'Mod+Y'], description: 'Redo', scope: CGM_SHORTCUT_SCOPE },
      { keys: ['A'], description: 'Ask HaloSight (Chat)' },
      { keys: ['E', 'Mod+Shift+E'], description: 'Export Figure (Publication Studio)' },
      { keys: ['Mod+S'], description: 'Export Session Bundle' },
      { keys: ['Mod+Shift+L'], description: 'Open Labs Hub' },
      { keys: ['Mod+Shift+J'], description: 'Toggle Python Notebook Console' },
      { keys: ['Ctrl+`'], description: 'Toggle Terminal Drawer' },
      { keys: ['T'], description: 'Dark / Light Theme' },
      { keys: ['L'], description: 'Copy Shareable Link' },
      { keys: ['Mod+O'], description: 'Open Local HDF5 Snapshot' },
      { keys: ['Mod+,'], description: 'Open Studio Settings' },
      { keys: ['?'], description: 'Keyboard Shortcuts' },
      { keys: ['Esc'], description: 'Close Active Modal / Drawer' },
    ],
  },
] as const;

const STYLE_ELEMENT_ID = 'cgs-shortcuts-modal-styles';

function renderKeyCaps(keys: readonly string[]): string {
  return keys
    .map((k) => `<kbd class="shortcuts-kbd">${escapeHtml(formatShortcutLabel(k))}</kbd>`)
    .join('<span class="shortcuts-key-sep" aria-hidden="true">/</span>');
}

function ensureShortcutsModalStyles(): void {
  if (typeof document === 'undefined' || !document.head || document.getElementById(STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
    .shortcuts-modal-backdrop {
      align-items: center;
      padding: 20px;
    }
    .shortcuts-card {
      width: min(760px, calc(100vw - 32px));
      max-height: calc(var(--vh, 100vh) - 40px);
      background: var(--bg-glass-strong);
      backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: var(--shadow-modal), var(--glass-specular);
      color: var(--text-primary);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      outline: none;
    }
    .modal-backdrop.open .shortcuts-card {
      animation: modal-glass-in 200ms var(--ease-flow) both;
    }
    .shortcuts-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 13px 16px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }
    .shortcuts-title-wrap {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
    }
    .shortcuts-title {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--text-primary);
      line-height: 1.25;
    }
    .shortcuts-body {
      padding: 14px 16px 16px;
      overflow-y: auto;
      min-height: 0;
    }
    .shortcuts-body:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: -2px;
    }
    .shortcuts-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
    }
    @media (max-width: 620px) {
      .shortcuts-grid {
        grid-template-columns: 1fr;
      }
    }
    .shortcuts-group {
      background: color-mix(in srgb, var(--bg-surface) 62%, transparent);
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 7px;
      box-shadow: var(--glass-specular);
    }
    [data-theme='light'] .shortcuts-group {
      background: color-mix(in srgb, var(--bg-canvas) 62%, #ffffff);
    }
    .shortcuts-group-title {
      margin: 0;
      padding-bottom: 6px;
      border-bottom: 1px solid var(--border-hairline);
      font-size: 12.5px;
      font-weight: 600;
      color: var(--accent-text);
    }
    .shortcuts-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .shortcuts-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      min-height: 24px;
    }
    .shortcuts-desc {
      font-size: 13px;
      color: var(--text-secondary);
      line-height: 1.3;
      min-width: 0;
    }
    .shortcuts-keys {
      display: inline-flex;
      align-items: center;
      justify-content: flex-end;
      flex-wrap: nowrap;
      flex-shrink: 0;
      gap: 2px;
    }
    .shortcuts-kbd {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 22px;
      height: 22px;
      padding: 0 7px;
      border-radius: 5px;
      font-family: var(--font-mono);
      font-size: 11.5px;
      font-weight: 500;
      line-height: 1;
      letter-spacing: 0.01em;
      white-space: nowrap;
      color: var(--text-primary);
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.095) 0%, rgba(255, 255, 255, 0.04) 100%);
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-bottom-color: rgba(255, 255, 255, 0.25);
      box-shadow: 0 1px 0 rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.12);
    }
    [data-theme='light'] .shortcuts-kbd {
      color: var(--text-primary);
      background: linear-gradient(180deg, #ffffff 0%, #eeede7 100%);
      border: 1px solid rgba(17, 19, 24, 0.18);
      border-bottom-color: rgba(17, 19, 24, 0.30);
      box-shadow: 0 1px 0 rgba(17, 19, 24, 0.11), inset 0 1px 0 rgba(255, 255, 255, 0.96);
    }
    .shortcuts-key-sep {
      font-size: 11px;
      color: var(--text-muted);
      padding: 0 2px;
      user-select: none;
    }
    .shortcuts-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 16px;
      border-top: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 72%, transparent);
      font-size: 12px;
      color: var(--text-muted);
      flex-shrink: 0;
    }
    .shortcuts-footer-hint {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    @media (prefers-reduced-motion: reduce) {
      .modal-backdrop.open .shortcuts-card {
        animation: none !important;
      }
    }
  `;
  document.head.appendChild(style);
}

/**
 * Clean, minimal frosted liquid-glass keyboard shortcuts modal (`?`).
 * Implements ARIA dialog semantics, internal Tab focus trap with focus
 * restoration, Escape/backdrop dismissal, and tactile `uisfx` audio cues.
 */
export class ShortcutsModal {
  readonly el: HTMLElement;
  private readonly opts: ShortcutsModalOptions;
  private cardEl: HTMLElement | null = null;
  private closeBtnEl: HTMLButtonElement | null = null;
  private openState = false;
  private disposed = false;
  private previousFocus: HTMLElement | null = null;
  private previousActiveRaw: HTMLElement | null = null;
  private openRafId: number | null = null;
  private restoreRafId: number | null = null;
  private backdropClickCleanup: (() => void) | null = null;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onCloseClickBound: () => void;

  constructor(opts: ShortcutsModalOptions = {}) {
    this.opts = opts;
    ensureShortcutsModalStyles();

    this.el = document.createElement('div');
    this.el.id = 'shortcuts-modal';
    this.el.className = 'modal-backdrop shortcuts-modal-backdrop';
    this.el.setAttribute('data-shortcuts-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.onKeyDownBound = (e) => this.handleKeyDown(e);
    this.onCloseClickBound = () => {
      this.close();
    };

    this.render();
    this.bindEvents();
  }

  private render(): void {
    const groupsHtml = SHORTCUT_GROUPS.map(
      (group) => `
        <section class="shortcuts-group" data-shortcuts-group="${escapeHtml(group.id)}" aria-label="${escapeHtml(group.title)}">
          <h3 class="shortcuts-group-title">${escapeHtml(group.title)}${
            group.scope ? ` <span class="shortcuts-scope">${escapeHtml(group.scope)}</span>` : ''
          }</h3>
          <ul class="shortcuts-list">
            ${group.items
              .map((item) => {
                const notes = [item.scope, shortcutExplorerNote(group, item)].filter((n): n is string => Boolean(n));
                return `
                  <li class="shortcuts-row" data-shortcut-row>
                    <span class="shortcuts-desc">${escapeHtml(item.description)}${
                      notes.map((n) => ` <span class="shortcuts-scope">${escapeHtml(n)}</span>`).join('')
                    }</span>
                    <span class="shortcuts-keys">${renderKeyCaps(item.keys)}</span>
                  </li>
                `;
              })
              .join('')}
          </ul>
        </section>
      `,
    ).join('');

    this.el.innerHTML = `
      <div
        class="shortcuts-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-shortcuts-title"
        tabindex="-1"
        data-shortcuts-dialog
      >
        <div class="shortcuts-header">
          <div class="shortcuts-title-wrap">
            <kbd class="shortcuts-kbd" aria-hidden="true">?</kbd>
            <h2 id="cgs-shortcuts-title" class="shortcuts-title">Keyboard Shortcuts</h2>
          </div>
          <button
            type="button"
            class="icon-btn"
            data-shortcuts-close
            aria-label="Close keyboard shortcuts"
            data-tooltip="Close (Esc)"
          >${iconSvg('close', 14)}</button>
        </div>

        <div class="shortcuts-body" role="region" tabindex="0" aria-label="Shortcut list">
          <div class="shortcuts-grid" data-shortcuts-grid>
            ${groupsHtml}
          </div>
        </div>

        <div class="shortcuts-footer" role="status" aria-live="polite">
          <span class="shortcuts-footer-hint">
            Press <kbd class="shortcuts-kbd">?</kbd> to toggle
          </span>
          <span class="shortcuts-footer-hint">
            <kbd class="shortcuts-kbd">Esc</kbd> to close
          </span>
        </div>
      </div>
    `;

    this.cardEl = this.el.querySelector<HTMLElement>('[data-shortcuts-dialog]');
    this.closeBtnEl = this.el.querySelector<HTMLButtonElement>('[data-shortcuts-close]');
  }

  private bindEvents(): void {
    this.closeBtnEl?.addEventListener('click', this.onCloseClickBound);
  }

  private blurFocusedDescendant(): void {
    if (
      typeof document !== 'undefined' &&
      typeof HTMLElement !== 'undefined' &&
      document.activeElement instanceof HTMLElement &&
      this.el.contains(document.activeElement)
    ) {
      try {
        document.activeElement.blur();
      } catch {
        // Ignore in headless/mock DOM
      }
    }
  }

  private clearBackdropClickGuard(): void {
    this.backdropClickCleanup?.();
    this.backdropClickCleanup = null;
  }

  private cancelPendingFocusRafs(): void {
    if (typeof cancelAnimationFrame === 'function') {
      if (this.openRafId !== null) cancelAnimationFrame(this.openRafId);
      if (this.restoreRafId !== null) cancelAnimationFrame(this.restoreRafId);
    }
    this.openRafId = null;
    this.restoreRafId = null;
  }

  private focusTrap: ModalFocusTrap | null = null;

  isOpen(): boolean {
    return this.openState;
  }

  open(): void {
    if (this.openState || this.disposed) return;

    this.cancelPendingFocusRafs();

    if (!this.el.isConnected && typeof document !== 'undefined' && document.body) {
      document.body.appendChild(this.el);
    }

    const active =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    this.previousActiveRaw = active && !this.el.contains(active) ? active : null;
    this.previousFocus = this.previousActiveRaw
      ? resolveModalOpenerElement(this.previousActiveRaw)
      : null;

    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate({ focusFirst: false });

    this.clearBackdropClickGuard();
    this.backdropClickCleanup = bindBackdropClickGuard(this.el, () => {
      if (this.openState && !this.disposed) {
        this.close();
      }
    });

    uisfx.play('popover-open');
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', this.onKeyDownBound, true);
    }

    const focusInitial = (): void => {
      if (this.disposed || !this.openState) return;
      const target =
        this.closeBtnEl && isElementFocusable(this.closeBtnEl, this.el)
          ? this.closeBtnEl
          : this.cardEl;
      try {
        target?.focus?.({ preventScroll: true });
      } catch {
        // Ignore in headless/mock DOM
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      let ranSync = false;
      const rafId = requestAnimationFrame(() => {
        ranSync = true;
        this.openRafId = null;
        focusInitial();
      });
      if (!ranSync) {
        this.openRafId = rafId;
      }
    } else {
      focusInitial();
    }
  }

  close(opts: { silent?: boolean } = {}): void {
    if (!this.openState) return;
    this.cancelPendingFocusRafs();
    this.clearBackdropClickGuard();
    this.focusTrap?.deactivate({ restoreFocus: false });
    this.openState = false;
    this.blurFocusedDescendant();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', this.onKeyDownBound, true);
    }

    if (!opts.silent) {
      uisfx.play('popover-close');
    }

    const target = this.previousFocus;
    const rawOpener = this.previousActiveRaw;
    this.previousFocus = null;
    this.previousActiveRaw = null;
    if (!this.disposed && target && target.isConnected) {
      const restore = (): void => {
        if (this.disposed || this.openState) return;
        if (!target.isConnected || !isElementFocusable(target)) return;
        if (hasOpenModalOverlay(this.el)) return;
        if (typeof document !== 'undefined') {
          const active = document.activeElement;
          if (
            active &&
            active !== document.body &&
            active !== document.documentElement &&
            active !== rawOpener &&
            !this.el.contains(active)
          ) {
            return;
          }
        }
        try {
          target.focus({ preventScroll: true });
        } catch {
          // Ignore in headless/mock DOM
        }
      };
      if (typeof requestAnimationFrame === 'function') {
        let ranSync = false;
        const rafId = requestAnimationFrame(() => {
          ranSync = true;
          this.restoreRafId = null;
          restore();
        });
        if (!ranSync) {
          this.restoreRafId = rafId;
        }
      } else {
        restore();
      }
    }

    if (!this.disposed) {
      this.opts.onClose?.();
    }
  }

  toggle(): void {
    if (this.disposed) return;
    if (this.openState) {
      this.close();
    } else {
      this.open();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPendingFocusRafs();
    this.clearBackdropClickGuard();
    this.openState = false;
    this.previousFocus = null;
    this.previousActiveRaw = null;
    this.blurFocusedDescendant();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.focusTrap?.destroy();
    this.focusTrap = null;
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', this.onKeyDownBound, true);
    }
    this.closeBtnEl?.removeEventListener('click', this.onCloseClickBound);
    this.el.remove?.();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (!this.openState || this.disposed) return;
    if (this.el.getAttribute('aria-hidden') === 'true') return;

    if (
      e.key === 'Escape' &&
      !e.defaultPrevented &&
      !e.isComposing &&
      e.keyCode !== 229 &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !isPtyShellTarget(e.target) &&
      !hasOpenModalOverlay(this.el)
    ) {
      consumeEscapeEvent(e);
      this.close();
      return;
    }
    // Tab is trapped by ModalFocusTrap (activated in open()).
  }
}
