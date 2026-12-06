/**
 * Shared WCAG 2.1 keyboard focus trap and focus restoration helper for studio modals.
 *
 * Traps `Tab` / `Shift+Tab` inside the active dialog container, optionally handles
 * `Escape` via `consumeEscapeEvent`, saves the previously focused `document.activeElement`
 * on open, and restores it cleanly on close.
 */
import { consumeEscapeEvent } from './modalOverlayGuard';

export interface ModalFocusTrapOptions {
  /** Optional Escape handler invoked (after consumeEscapeEvent) when this trap is topmost. */
  onEscape?: (ev: KeyboardEvent) => void;
}

const activeTrapStack: ModalFocusTrap[] = [];

export const MODAL_FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export function isElementFocusable(el: HTMLElement, root?: HTMLElement): boolean {
  if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
  if ('disabled' in el && Boolean((el as HTMLButtonElement).disabled)) return false;
  if (typeof el.closest === 'function' && el.closest('[hidden], [aria-hidden="true"]')) {
    return false;
  }
  if (typeof getComputedStyle === 'function') {
    let elVisibility = '';
    try {
      const selfStyle = getComputedStyle(el);
      if (
        selfStyle.display === 'none' ||
        selfStyle.visibility === 'hidden' ||
        selfStyle.visibility === 'collapse'
      ) {
        return false;
      }
      elVisibility = selfStyle.visibility;
    } catch {
      // Ignore in mock/JSDOM environments
    }
    let ancestor: HTMLElement | null = el.parentElement;
    while (ancestor) {
      try {
        const style = getComputedStyle(ancestor);
        if (style.display === 'none') return false;
        if (
          (style.visibility === 'hidden' || style.visibility === 'collapse') &&
          elVisibility !== 'visible'
        ) {
          return false;
        }
      } catch {
        // Ignore in mock/JSDOM environments
      }
      if (root && ancestor === root) break;
      ancestor = ancestor.parentElement;
    }
  }
  return true;
}

export function getModalFocusableElements(container: HTMLElement): HTMLElement[] {
  if (typeof container.querySelectorAll !== 'function') return [];
  return Array.from(container.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE_SELECTOR)).filter(
    (el) => isElementFocusable(el, container),
  );
}

/**
 * Pure focus-trap next-target resolver for `Tab` / `Shift+Tab`.
 * Returns:
 * - `'container'` when there are no focusable descendants,
 * - a specific element when focus should wrap or enter the dialog, or
 * - `null` when native browser tab traversal should proceed unhindered.
 */
export function resolveModalFocusTrapTarget<T>(
  focusables: readonly T[],
  active: T | null,
  activeInside: boolean,
  shiftKey: boolean,
): T | 'container' | null {
  if (focusables.length === 0) return 'container';
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (!activeInside) {
    return shiftKey ? last : first;
  }
  if (shiftKey && active === first) {
    return last;
  }
  if (!shiftKey && active === last) {
    return first;
  }
  return null;
}

export class ModalFocusTrap {
  private readonly container: HTMLElement;
  private readonly onEscape?: (ev: KeyboardEvent) => void;
  private openerEl: HTMLElement | null = null;
  private active = false;

  private readonly onKeyDown = (ev: KeyboardEvent): void => {
    if (!this.active) return;
    if (activeTrapStack.length > 0 && activeTrapStack[activeTrapStack.length - 1] !== this) {
      return;
    }
    if (typeof this.container.getAttribute === 'function' && this.container.getAttribute('aria-hidden') === 'true') return;
    if (ev.key === 'Escape' && this.onEscape) {
      if (ev.defaultPrevented) return;
      consumeEscapeEvent(ev);
      this.onEscape(ev);
      return;
    }
    if (ev.key !== 'Tab') return;
    if (typeof document === 'undefined') return;

    const focusables = getModalFocusableElements(this.container);
    const activeEl =
      typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const activeInside = activeEl !== null && typeof this.container.contains === 'function' && this.container.contains(activeEl);
    const target = resolveModalFocusTrapTarget(focusables, activeEl, activeInside, ev.shiftKey);

    if (target === 'container') {
      ev.preventDefault();
      this.focusContainer();
    } else if (target !== null) {
      ev.preventDefault();
      try {
        target.focus({ preventScroll: true });
      } catch {
        // Ignore in headless/mock DOM
      }
    }
  };

  constructor(container: HTMLElement, options?: ModalFocusTrapOptions) {
    this.container = container;
    this.onEscape = options?.onEscape;
  }

  private focusContainer(): void {
    if (!this.container.hasAttribute('tabindex')) {
      this.container.setAttribute('tabindex', '-1');
    }
    try {
      this.container.focus({ preventScroll: true });
    } catch {
      // Ignore in headless/mock DOM
    }
  }

  activate(opts?: { focusFirst?: boolean }): void {
    if (this.active) return;
    if (typeof document !== 'undefined') {
      const current = document.activeElement;
      const isEl = typeof HTMLElement !== 'undefined' && current instanceof HTMLElement;
      if (
        isEl &&
        current !== document.body &&
        current !== document.documentElement &&
        !(typeof this.container.contains === 'function' && this.container.contains(current))
      ) {
        this.openerEl = current;
      } else {
        this.openerEl = null;
      }
      if (typeof document.addEventListener === 'function') {
        document.addEventListener('keydown', this.onKeyDown, true);
      }
    }
    this.active = true;
    const existingIdx = activeTrapStack.indexOf(this);
    if (existingIdx >= 0) activeTrapStack.splice(existingIdx, 1);
    activeTrapStack.push(this);

    if (opts?.focusFirst !== false && typeof document !== 'undefined') {
      const activeEl =
        typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      if (!activeEl || !(typeof this.container.contains === 'function' && this.container.contains(activeEl))) {
        const focusTarget = () => {
          if (!this.active) return;
          const nowActive =
            typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
          if (nowActive && typeof this.container.contains === 'function' && this.container.contains(nowActive)) return;
          const focusables = getModalFocusableElements(this.container);
          if (focusables.length > 0) {
            try {
              focusables[0].focus({ preventScroll: true });
            } catch {
              // Ignore in headless/mock DOM
            }
          } else {
            this.focusContainer();
          }
        };
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(focusTarget);
        } else {
          focusTarget();
        }
      }
    }
  }

  deactivate(opts?: { restoreFocus?: boolean }): void {
    if (!this.active) return;
    this.active = false;
    const idx = activeTrapStack.indexOf(this);
    if (idx >= 0) activeTrapStack.splice(idx, 1);
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('keydown', this.onKeyDown, true);
    }
    const opener = this.openerEl;
    this.openerEl = null;
    if (opts?.restoreFocus !== false && opener && opener.isConnected && !opener.hidden) {
      const apply = () => {
        if (!opener.isConnected || opener.hidden) return;
        if (typeof document !== 'undefined') {
          const active = document.activeElement;
          if (
            active &&
            active !== document.body &&
            active !== document.documentElement &&
            !(typeof this.container.contains === 'function' && this.container.contains(active))
          ) {
            return;
          }
        }
        try {
          opener.focus({ preventScroll: true });
        } catch {
          // Ignore in headless/mock DOM
        }
      };
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(apply);
      } else {
        apply();
      }
    }
  }

  destroy(): void {
    this.deactivate({ restoreFocus: false });
  }
}
