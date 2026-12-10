/**
 * Shared modal overlay detection, interactive Space-key target guards,
 * and Escape event consumption helpers used across global shortcut listeners,
 * drawers, spectra pane, 2D inspector, and modals.
 */

const MODAL_BACKDROP_OPEN_SELECTOR =
  '.modal-backdrop.open, .vo-backdrop.open, .ion-zoom-backdrop.open, .palette-backdrop.open, .obs2d-ds9-overlay.open';
const MODAL_BACKDROP_ANY_SELECTOR =
  '.modal-backdrop, .vo-backdrop, .ion-zoom-backdrop, .palette-backdrop, .obs2d-ds9-overlay';
const MODAL_DIALOG_SELECTOR = '[role="dialog"][aria-modal="true"]';
const MENU_DROPDOWN_OPEN_SELECTOR = '.menu-dropdown.open';
const NON_MODAL_DRAWER_SELECTOR = '[role="dialog"][aria-modal="false"]';

const INTERACTIVE_SPACE_SELECTOR = [
  'button',
  'a[href]',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="option"]',
  '[role="combobox"]',
  '[role="slider"]',
].join(', ');

function isOverlayVisible(el: HTMLElement): boolean {
  if (!el.isConnected || el.hidden) return false;
  if (el.closest('[hidden]')) return false;
  if (el.getAttribute('aria-hidden') === 'true' || el.closest('[aria-hidden="true"]')) {
    return false;
  }
  const hasComputedStyle =
    typeof window !== 'undefined' && typeof window.getComputedStyle === 'function';
  let cur: HTMLElement | null = el;
  while (cur) {
    if (cur.hidden || cur.getAttribute('aria-hidden') === 'true') return false;
    if (hasComputedStyle) {
      const style = window.getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    cur = cur.parentElement;
  }
  return true;
}

/**
 * Returns true if any visible modal backdrop or modal dialog (`[role="dialog"][aria-modal="true"]`)
 * is currently open, optionally excluding a specific container (e.g. a non-exclusive drawer or inner overlay).
 */
export function hasOpenModalOverlay(excludeEl?: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false;

  const isExcluded = (el: HTMLElement): boolean =>
    Boolean(excludeEl && (el === excludeEl || excludeEl.contains(el)));

  for (const el of document.querySelectorAll<HTMLElement>(MODAL_BACKDROP_OPEN_SELECTOR)) {
    if (isExcluded(el)) continue;
    if (isOverlayVisible(el)) return true;
  }

  for (const dialog of document.querySelectorAll<HTMLElement>(MODAL_DIALOG_SELECTOR)) {
    if (isExcluded(dialog)) continue;
    const backdrop = dialog.closest<HTMLElement>(MODAL_BACKDROP_ANY_SELECTOR);
    if (backdrop && !backdrop.classList.contains('open')) continue;
    if (isOverlayVisible(dialog)) return true;
  }

  return false;
}

/**
 * Returns true if any application menu dropdown (`[role="menu"].open`) or expanded menu trigger is visible.
 */
export function hasOpenMenuOverlay(): boolean {
  if (typeof document === 'undefined') return false;
  for (const el of document.querySelectorAll<HTMLElement>(
    '[role="menu"].open, .menu-trigger[aria-expanded="true"], [data-menu][aria-expanded="true"]',
  )) {
    if (isOverlayVisible(el)) return true;
  }
  return false;
}

/**
 * Returns true if any open header menu dropdown (`.menu-dropdown.open`) or
 * non-modal drawer (`[role="dialog"][aria-modal="false"]`, excluding floating windows)
 * is currently visible so lower-precedence Escape listeners yield cleanly.
 */
export function hasOpenMenuOrNonModalDrawer(excludeEl?: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false;

  const isExcluded = (el: HTMLElement): boolean =>
    Boolean(excludeEl && (el === excludeEl || excludeEl.contains(el)));

  for (const menu of document.querySelectorAll<HTMLElement>(MENU_DROPDOWN_OPEN_SELECTOR)) {
    if (isExcluded(menu)) continue;
    if (isOverlayVisible(menu)) return true;
  }

  for (const dialog of document.querySelectorAll<HTMLElement>(NON_MODAL_DRAWER_SELECTOR)) {
    if (isExcluded(dialog)) continue;
    if (
      dialog.classList?.contains('cgs-fw-window') ||
      dialog.className?.split(/\s+/).includes('cgs-fw-window') ||
      Boolean(dialog.dataset?.floatingWindowId)
    ) {
      continue;
    }
    if (isOverlayVisible(dialog)) return true;
  }

  return false;
}

/**
 * Returns true if the event target is an interactive control that should handle
 * Space natively (buttons, links, tabs, switches, checkboxes, sliders, etc.).
 */
export function isInteractiveSpaceTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as Partial<HTMLElement>;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return true;
  if (typeof el.closest === 'function') {
    return Boolean(el.closest(INTERACTIVE_SPACE_SELECTOR));
  }
  return false;
}

/**
 * Returns true if the event target is a text-entry or contentEditable element.
 */
export function isEditableKeyTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as Partial<HTMLElement>;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (typeof el.getAttribute === 'function') {
    const ce = el.getAttribute('contenteditable');
    if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
  }
  if (typeof el.closest === 'function') {
    if (el.closest('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]')) {
      return true;
    }
  }
  return false;
}

/**
 * Fully consume an Escape KeyboardEvent so no lower modal, drawer, or pane listener
 * also reacts to the same keypress.
 */
export function consumeEscapeEvent(e: {
  preventDefault?: () => void;
  stopPropagation?: () => void;
  stopImmediatePropagation?: () => void;
}): void {
  e.preventDefault?.();
  e.stopPropagation?.();
  e.stopImmediatePropagation?.();
}
