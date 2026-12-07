/**
 * Shared WCAG 2.1 keyboard focus trap and focus restoration helper for studio modals.
 *
 * Traps `Tab` / `Shift+Tab` inside the active dialog container, optionally handles
 * `Escape` via `consumeEscapeEvent`, saves the previously focused `document.activeElement`
 * on open, and restores it cleanly on close.
 */
import { hasModalRelevantMutation } from './mainLifecycleGuards';
import { consumeEscapeEvent } from './modalOverlayGuard';
import { isPtyShellTarget } from './shortcutKeys';

export interface ModalFocusTrapOptions {
  /** Optional Escape handler invoked (after consumeEscapeEvent) when this trap is topmost. */
  onEscape?: (ev: KeyboardEvent) => void;
}

const activeTrapStack: ModalFocusTrap[] = [];
const suppressedAutoFocusContainers = new WeakSet<HTMLElement>();
const suppressedRestoreFocusContainers = new WeakSet<HTMLElement>();

export function hasActiveModalFocusTrap(el: HTMLElement): boolean {
  return activeTrapStack.some(
    (trap) =>
      trap.isContainerMatch(el),
  );
}

export function isModalAutoFocusSuppressed(el: HTMLElement): boolean {
  return suppressedAutoFocusContainers.has(el);
}

export function wasModalRestoreFocusSuppressed(el: HTMLElement): boolean {
  return suppressedRestoreFocusContainers.has(el);
}

export function resolveModalOpenerElement(el: HTMLElement | null): HTMLElement | null {
  if (
    !el ||
    !el.isConnected ||
    (typeof document !== 'undefined' && (el === document.body || el === document.documentElement))
  ) {
    return null;
  }
  if (typeof el.closest === 'function') {
    const menuWrap = el.closest<HTMLElement>('.menu-item-wrap');
    if (menuWrap && el.closest('.menu-dropdown')) {
      const trigger = menuWrap.querySelector<HTMLElement>('.menu-trigger');
      if (trigger && trigger.isConnected) return trigger;
    }
  }
  return el;
}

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
  if (el.hidden || (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true')) {
    return false;
  }
  if ('inert' in el && Boolean((el as HTMLElement & { inert?: boolean }).inert)) return false;
  if (typeof el.hasAttribute === 'function' && el.hasAttribute('inert')) return false;
  if ('disabled' in el && Boolean((el as HTMLButtonElement).disabled)) return false;
  if (typeof el.closest === 'function' && el.closest('[hidden], [inert], [aria-hidden="true"]')) {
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
    if (!this.active || ev.defaultPrevented) return;
    if (activeTrapStack.length > 0 && activeTrapStack[activeTrapStack.length - 1] !== this) {
      return;
    }
    if (typeof this.container.getAttribute === 'function' && this.container.getAttribute('aria-hidden') === 'true') return;
    if (ev.key === 'Escape' && this.onEscape) {
      if (ev.defaultPrevented || isPtyShellTarget(ev.target)) return;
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

  isContainerMatch(el: HTMLElement): boolean {
    return (
      this.container === el ||
      (typeof el.contains === 'function' && el.contains(this.container)) ||
      (typeof this.container.contains === 'function' && this.container.contains(el))
    );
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
    suppressedRestoreFocusContainers.delete(this.container);
    if (opts?.focusFirst === false) {
      suppressedAutoFocusContainers.add(this.container);
    } else {
      suppressedAutoFocusContainers.delete(this.container);
    }
    if (typeof document !== 'undefined') {
      const current = document.activeElement;
      const isEl = typeof HTMLElement !== 'undefined' && current instanceof HTMLElement;
      if (
        isEl &&
        !(typeof this.container.contains === 'function' && this.container.contains(current))
      ) {
        this.openerEl = resolveModalOpenerElement(current);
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
    suppressedAutoFocusContainers.delete(this.container);
    if (opts?.restoreFocus === false) {
      suppressedRestoreFocusContainers.add(this.container);
    } else {
      suppressedRestoreFocusContainers.delete(this.container);
    }
    const idx = activeTrapStack.indexOf(this);
    if (idx >= 0) activeTrapStack.splice(idx, 1);
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('keydown', this.onKeyDown, true);
    }
    const opener = this.openerEl;
    this.openerEl = null;
    if (opts?.restoreFocus !== false && opener && opener.isConnected && isElementFocusable(opener)) {
      const apply = () => {
        if (activeTrapStack.length > 0) return;
        if (!opener.isConnected || !isElementFocusable(opener)) return;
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

export interface DocumentModalFocusTrapDeps {
  getOpenModalBackdrops: () => HTMLElement[];
  isElementVisible: (el: HTMLElement) => boolean;
  openModalSelector: string;
  openModalDialogSelector: string;
  modalWatchSelector: string;
  attributeFilter?: string[];
}

export function installDocumentModalFocusTrap(deps: DocumentModalFocusTrapDeps): () => void {
  const {
    getOpenModalBackdrops,
    isElementVisible,
    openModalSelector,
    openModalDialogSelector,
    modalWatchSelector,
    attributeFilter = ['class', 'hidden', 'style', 'aria-hidden'],
  } = deps;

  interface ActiveModalEntry {
    backdrop: HTMLElement;
    returnFocusTo: HTMLElement | null;
  }

  const stack: ActiveModalEntry[] = [];
  let lastOutsideTrigger: HTMLElement | null = null;

  const getModalDialogContainer = (backdrop: HTMLElement): HTMLElement =>
    backdrop.querySelector<HTMLElement>('[role="dialog"]') ?? backdrop;

  const getFocusableElements = (container: HTMLElement): HTMLElement[] =>
    Array.from(container.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE_SELECTOR)).filter(
      (el) => isElementVisible(el) && el.tabIndex >= 0,
    );

  const isInsideAnyOpenModal = (el: HTMLElement | null): boolean => {
    if (!el) return false;
    return stack.some((entry) => entry.backdrop.contains(el));
  };

  const trackTrigger = (candidate: EventTarget | null) => {
    if (!(candidate instanceof HTMLElement)) return;
    const interactive = candidate.closest<HTMLElement>(
      'button, a[href], [role="button"], [role="menuitem"], [tabindex]:not([tabindex="-1"]), input, select, textarea',
    );
    const target = resolveModalOpenerElement(interactive ?? candidate);
    if (
      target &&
      !isInsideAnyOpenModal(target) &&
      !target.closest(openModalSelector) &&
      !target.closest(openModalDialogSelector)
    ) {
      lastOutsideTrigger = target;
    }
  };

  const syncOpenModals = () => {
    const openNow = getOpenModalBackdrops();
    const openSet = new Set(openNow);

    let restoreTarget: HTMLElement | null = null;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (!openSet.has(stack[i].backdrop)) {
        const [removed] = stack.splice(i, 1);
        const dialog = getModalDialogContainer(removed.backdrop);
        const suppressed =
          wasModalRestoreFocusSuppressed(removed.backdrop) ||
          wasModalRestoreFocusSuppressed(dialog);
        if (!restoreTarget && !suppressed && removed.returnFocusTo) {
          restoreTarget = removed.returnFocusTo;
        }
      }
    }

    for (const backdrop of openNow) {
      if (stack.some((entry) => entry.backdrop === backdrop)) continue;
      const dialog = getModalDialogContainer(backdrop);
      if (!dialog.hasAttribute('role')) dialog.setAttribute('role', 'dialog');
      if (!dialog.hasAttribute('aria-modal')) dialog.setAttribute('aria-modal', 'true');
      if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');

      const activeEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const captured =
        activeEl && !backdrop.contains(activeEl)
          ? resolveModalOpenerElement(activeEl) ?? lastOutsideTrigger
          : lastOutsideTrigger;

      stack.push({ backdrop, returnFocusTo: captured });

      if (!isModalAutoFocusSuppressed(backdrop) && !isModalAutoFocusSuppressed(dialog)) {
        requestAnimationFrame(() => {
          if (!isElementVisible(backdrop)) return;
          if (isModalAutoFocusSuppressed(backdrop) || isModalAutoFocusSuppressed(dialog)) return;
          const cur = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          if (cur && backdrop.contains(cur)) return;
          const focusables = getFocusableElements(dialog);
          (focusables[0] ?? dialog).focus({ preventScroll: true });
        });
      }
    }

    if (restoreTarget && stack.length === 0) {
      const target = restoreTarget;
      requestAnimationFrame(() => {
        if (getOpenModalBackdrops().length > 0 || activeTrapStack.length > 0) return;
        if (target.isConnected && isElementVisible(target)) {
          target.focus({ preventScroll: true });
        }
      });
    } else if (restoreTarget && stack.length > 0) {
      const top = stack[stack.length - 1];
      requestAnimationFrame(() => {
        if (!isElementVisible(top.backdrop)) return;
        const cur = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (cur && top.backdrop.contains(cur)) return;
        const dialog = getModalDialogContainer(top.backdrop);
        if (isModalAutoFocusSuppressed(top.backdrop) || isModalAutoFocusSuppressed(dialog)) return;
        const focusables = getFocusableElements(dialog);
        (focusables[0] ?? dialog).focus({ preventScroll: true });
      });
    }
  };

  const hasAnyPotentialOpenModal = (): boolean =>
    document.querySelector(openModalSelector) !== null ||
    document.querySelector(openModalDialogSelector) !== null;

  let syncRafId: number | null = null;
  const scheduleSyncOpenModals = () => {
    if (syncRafId !== null) return;
    syncRafId = requestAnimationFrame(() => {
      syncRafId = null;
      syncOpenModals();
    });
  };

  const onPointerDown = (e: PointerEvent) => {
    trackTrigger(e.target);
  };

  const onFocusIn = (e: FocusEvent) => {
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (stack.length === 0 && !hasAnyPotentialOpenModal()) {
      trackTrigger(target);
      return;
    }
    syncOpenModals();
    if (stack.length === 0) {
      trackTrigger(target);
      return;
    }
    const top = stack[stack.length - 1];
    if (target && !top.backdrop.contains(target) && !target.closest('[data-workflow-stepper]')) {
      const dialog = getModalDialogContainer(top.backdrop);
      const focusables = getFocusableElements(dialog);
      (focusables[0] ?? dialog).focus({ preventScroll: true });
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    if (e.key !== 'Tab' && e.key !== 'Escape') return;
    if (stack.length === 0 && !hasAnyPotentialOpenModal()) return;
    syncOpenModals();
    if (stack.length === 0) return;

    const top = stack[stack.length - 1];
    if (e.key === 'Tab') {
      const dialog = getModalDialogContainer(top.backdrop);
      if (hasActiveModalFocusTrap(top.backdrop) || hasActiveModalFocusTrap(dialog)) {
        return;
      }
      const focusables = getFocusableElements(dialog);
      if (focusables.length === 0) {
        e.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;

      if (!active || !dialog.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }

      if (focusables.length === 1) {
        e.preventDefault();
        first.focus();
        return;
      }

      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    } else if (e.key === 'Escape') {
      scheduleSyncOpenModals();
    }
  };

  const mo = new MutationObserver((records) => {
    if (
      hasModalRelevantMutation(
        records,
        modalWatchSelector,
        stack.map((entry) => entry.backdrop),
      )
    ) {
      scheduleSyncOpenModals();
    }
  });
  mo.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter,
  });

  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('keydown', onKeyDown, true);

  return () => {
    mo.disconnect();
    if (syncRafId !== null) {
      cancelAnimationFrame(syncRafId);
      syncRafId = null;
    }
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('keydown', onKeyDown, true);
  };
}
