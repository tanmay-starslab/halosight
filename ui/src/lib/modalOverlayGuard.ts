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
  if ('inert' in el && Boolean((el as HTMLElement & { inert?: boolean }).inert)) return false;
  if (typeof el.hasAttribute === 'function' && el.hasAttribute('inert')) return false;
  if (typeof el.closest === 'function' && el.closest('[hidden], [inert], [aria-hidden="true"]')) {
    return false;
  }
  if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') {
    return false;
  }
  const hasComputedStyle =
    typeof window !== 'undefined' && typeof window.getComputedStyle === 'function';
  let elVisibility = '';
  let cur: HTMLElement | null = el;
  while (cur) {
    if (cur.hidden) return false;
    if ('inert' in cur && Boolean((cur as HTMLElement & { inert?: boolean }).inert)) return false;
    if (typeof cur.hasAttribute === 'function' && cur.hasAttribute('inert')) return false;
    if (typeof cur.getAttribute === 'function' && cur.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    if (hasComputedStyle) {
      const style = window.getComputedStyle(cur);
      if (style.display === 'none') return false;
      if (cur === el) {
        if (style.visibility === 'hidden' || style.visibility === 'collapse') return false;
        elVisibility = style.visibility;
      } else if (
        (style.visibility === 'hidden' || style.visibility === 'collapse') &&
        elVisibility !== 'visible'
      ) {
        return false;
      }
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

export interface OverlayClickGuard {
  /** Record a `pointerdown` / `mousedown` event so drag origin is tracked. */
  handlePointerDown: (ev: { target: EventTarget | null; button?: number }) => void;
  /** Record a `pointerup` / `mouseup` event so release target/button and outside/iframe drags are tracked. */
  handlePointerUp: (ev?: { target: EventTarget | null; button?: number }) => void;
  /** Clear pending pointer gesture state (e.g. on `pointercancel`, window `blur`, or close). */
  reset: () => void;
  /**
   * Decide whether a `click` event should close `backdrop`, then reset gesture state.
   * Blocks drag-start-inside/release-outside, drag-start-outside/release-inside,
   * presses originating outside the document (such as an iframe), non-primary buttons,
   * and already `defaultPrevented` clicks. Programmatic `backdrop.click()` (with no
   * preceding pointerdown/pointerup) is allowed.
   */
  shouldCloseOnClick: (
    backdrop: HTMLElement,
    ev: { target: EventTarget | null; button?: number; defaultPrevented?: boolean },
  ) => boolean;
}

/**
 * Create a reusable state guard preventing accidental backdrop closes when a pointer
 * drag starts inside a modal dialog (or iframe) and is released on the overlay backdrop,
 * or starts on the backdrop and is released inside a descendant widget.
 */
export function createOverlayClickGuard(): OverlayClickGuard {
  let hasDown = false;
  let downTarget: EventTarget | null = null;
  let downButton = 0;
  let hasUp = false;
  let upTarget: EventTarget | null = null;
  let upButton = 0;
  let sawUpWithoutDown = false;

  const reset = (): void => {
    hasDown = false;
    downTarget = null;
    downButton = 0;
    hasUp = false;
    upTarget = null;
    upButton = 0;
    sawUpWithoutDown = false;
  };

  return {
    handlePointerDown(ev) {
      hasDown = true;
      downTarget = ev.target;
      downButton = typeof ev.button === 'number' ? ev.button : 0;
      hasUp = false;
      upTarget = null;
      upButton = 0;
      sawUpWithoutDown = false;
    },
    handlePointerUp(ev) {
      if (!hasDown) {
        sawUpWithoutDown = true;
        return;
      }
      if (ev !== undefined) {
        hasUp = true;
        upTarget = ev.target;
        upButton = typeof ev.button === 'number' ? ev.button : 0;
      }
    },
    reset,
    shouldCloseOnClick(backdrop, ev) {
      const prevHasDown = hasDown;
      const prevDownTarget = downTarget;
      const prevDownButton = downButton;
      const prevHasUp = hasUp;
      const prevUpTarget = upTarget;
      const prevUpButton = upButton;
      const prevSawUpWithoutDown = sawUpWithoutDown;
      reset();

      if (ev.defaultPrevented) return false;
      if (ev.target !== backdrop) return false;
      if (typeof ev.button === 'number' && ev.button !== 0) return false;
      if (prevHasDown) {
        if (prevDownButton !== 0 || prevDownTarget !== backdrop) return false;
        if (prevHasUp && (prevUpButton !== 0 || prevUpTarget !== backdrop)) return false;
        return true;
      }
      if (prevSawUpWithoutDown) {
        return false;
      }
      return true;
    },
  };
}

/**
 * Attach a drag-safe backdrop click handler using capture-phase pointer/mouse down tracking
 * so drags starting inside child widgets (even ones calling `stopPropagation()`) or
 * releasing outside/inside child widgets do not accidentally close the modal.
 */
export function bindBackdropClickGuard(
  backdrop: HTMLElement,
  onClose: (ev: MouseEvent) => void,
): () => void {
  const guard = createOverlayClickGuard();
  const doc = backdrop.ownerDocument ?? (typeof document !== 'undefined' ? document : null);

  const onPointerDown = (ev: Event): void => {
    const pe = ev as PointerEvent | MouseEvent;
    guard.handlePointerDown({ target: pe.target, button: pe.button });
  };
  const onPointerUp = (ev: Event): void => {
    const pe = ev as PointerEvent | MouseEvent;
    guard.handlePointerUp({ target: pe.target, button: pe.button });
  };
  const onReset = (): void => {
    guard.reset();
  };
  const onDocClickReset = (ev: Event): void => {
    const target = ev.target;
    if (typeof Node !== 'undefined' && target instanceof Node && backdrop.contains(target)) {
      return;
    }
    guard.reset();
  };
  const onClick = (ev: Event): void => {
    const me = ev as MouseEvent;
    if (guard.shouldCloseOnClick(backdrop, me)) {
      onClose(me);
    }
  };

  backdrop.addEventListener('pointerdown', onPointerDown, true);
  backdrop.addEventListener('mousedown', onPointerDown, true);
  backdrop.addEventListener('pointerup', onPointerUp, true);
  backdrop.addEventListener('mouseup', onPointerUp, true);
  backdrop.addEventListener('pointercancel', onReset, true);
  backdrop.addEventListener('click', onClick);
  if (doc) {
    doc.addEventListener('pointerup', onPointerUp, true);
    doc.addEventListener('mouseup', onPointerUp, true);
    doc.addEventListener('pointercancel', onReset, true);
    doc.addEventListener('click', onDocClickReset, true);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('blur', onReset);
  }

  return () => {
    guard.reset();
    backdrop.removeEventListener('pointerdown', onPointerDown, true);
    backdrop.removeEventListener('mousedown', onPointerDown, true);
    backdrop.removeEventListener('pointerup', onPointerUp, true);
    backdrop.removeEventListener('mouseup', onPointerUp, true);
    backdrop.removeEventListener('pointercancel', onReset, true);
    backdrop.removeEventListener('click', onClick);
    if (doc) {
      doc.removeEventListener('pointerup', onPointerUp, true);
      doc.removeEventListener('mouseup', onPointerUp, true);
      doc.removeEventListener('pointercancel', onReset, true);
      doc.removeEventListener('click', onDocClickReset, true);
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('blur', onReset);
    }
  };
}
