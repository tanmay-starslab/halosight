import '../styles/shortcuts-modal.css';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { formatShortcutLabel } from '../lib/shortcutKeys';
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
  if (typeof document === 'undefined' || document.getElementById(STYLE_ELEMENT_ID)) return;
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
  private cardEl!: HTMLElement;
  private closeBtnEl!: HTMLButtonElement;
  private openState = false;
  private previousFocus: HTMLElement | null = null;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;

  constructor(opts: ShortcutsModalOptions = {}) {
    this.opts = opts;
    ensureShortcutsModalStyles();

    this.el = document.createElement('div');
    this.el.id = 'shortcuts-modal';
    this.el.className = 'modal-backdrop shortcuts-modal-backdrop';
    this.el.setAttribute('data-shortcuts-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.onKeyDownBound = (e) => this.handleKeyDown(e);

    this.render();
    this.bindEvents();
  }

  private render(): void {
    const groupsHtml = SHORTCUT_GROUPS.map(
      (group) => `
        <section class="shortcuts-group" data-shortcuts-group="${group.id}" aria-label="${escapeHtml(group.title)}">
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

        <div class="shortcuts-body" tabindex="0" aria-label="Shortcut list">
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

    this.cardEl = this.el.querySelector<HTMLElement>('[data-shortcuts-dialog]')!;
    this.closeBtnEl = this.el.querySelector<HTMLButtonElement>('[data-shortcuts-close]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.closeBtnEl.addEventListener('click', () => {
      this.close();
    });
  }

  private focusTrap: ModalFocusTrap | null = null;

  isOpen(): boolean {
    return this.openState;
  }

  open(): void {
    if (this.openState) return;

    if (!this.el.isConnected && typeof document !== 'undefined' && document.body) {
      document.body.appendChild(this.el);
    }

    this.previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate({ focusFirst: false });

    uisfx.play('popover-open');
    document.addEventListener('keydown', this.onKeyDownBound, true);

    requestAnimationFrame(() => {
      if (!this.openState) return;
      (this.closeBtnEl ?? this.cardEl).focus({ preventScroll: true });
    });
  }

  close(opts: { silent?: boolean } = {}): void {
    if (!this.openState) return;
    this.focusTrap?.deactivate({ restoreFocus: false });
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', this.onKeyDownBound, true);

    if (!opts.silent) {
      uisfx.play('popover-close');
    }

    const target = this.previousFocus;
    this.previousFocus = null;
    if (target && target.isConnected) {
      requestAnimationFrame(() => {
        if (!this.openState && target.isConnected) {
          target.focus({ preventScroll: true });
        }
      });
    }

    this.opts.onClose?.();
  }

  toggle(): void {
    if (this.openState) {
      this.close();
    } else {
      this.open();
    }
  }

  dispose(): void {
    this.focusTrap?.destroy();
    document.removeEventListener('keydown', this.onKeyDownBound, true);
    this.el.remove();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (!this.openState) return;

    if (e.key === 'Escape' && !e.defaultPrevented) {
      consumeEscapeEvent(e);
      this.close();
      return;
    }
    // Tab is trapped by ModalFocusTrap (activated in open()).
  }
}
