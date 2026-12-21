/**
 * Shared WCAG 2.1 keyboard focus trap and focus restoration helper for studio modals.
 *
 * Traps `Tab` / `Shift+Tab` inside the active dialog container, optionally handles
 * `Escape` via `consumeEscapeEvent`, saves the previously focused `document.activeElement`
 * on open, and restores it cleanly on close.
 */
import { hasModalRelevantMutation } from './mainLifecycleGuards';
import { consumeEscapeEvent, createOverlayClickGuard } from './modalOverlayGuard';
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

function getFirstDirectChildByTag(parent: HTMLElement, upperTag: string): HTMLElement | null {
  const children = parent.children;
  if (!children) return null;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (
      typeof child?.tagName === 'string' &&
      child.tagName.toUpperCase() === upperTag
    ) {
      return child as HTMLElement;
    }
  }
  return null;
}

function isHiddenByClosedDetails(el: HTMLElement): boolean {
  let child: HTMLElement = el;
  let ancestor: HTMLElement | null = el.parentElement;
  while (ancestor) {
    const ancestorTag = typeof ancestor.tagName === 'string' ? ancestor.tagName.toUpperCase() : '';
    if (
      ancestorTag === 'DETAILS' &&
      typeof ancestor.hasAttribute === 'function' &&
      !ancestor.hasAttribute('open')
    ) {
      const firstSummary = getFirstDirectChildByTag(ancestor, 'SUMMARY');
      if (!firstSummary || child !== firstSummary) {
        return true;
      }
    }
    child = ancestor;
    ancestor = ancestor.parentElement;
  }
  return false;
}

function isDisabledByFieldset(el: HTMLElement): boolean {
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag !== 'BUTTON' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') {
    return false;
  }
  let child: HTMLElement = el;
  let ancestor: HTMLElement | null = el.parentElement;
  while (ancestor) {
    const ancestorTag = typeof ancestor.tagName === 'string' ? ancestor.tagName.toUpperCase() : '';
    if (ancestorTag === 'FIELDSET') {
      const isDisabled =
        Boolean((ancestor as HTMLFieldSetElement).disabled) ||
        (typeof ancestor.hasAttribute === 'function' && ancestor.hasAttribute('disabled'));
      if (isDisabled) {
        const firstLegend = getFirstDirectChildByTag(ancestor, 'LEGEND');
        if (!firstLegend || child !== firstLegend) {
          return true;
        }
      }
    }
    child = ancestor;
    ancestor = ancestor.parentElement;
  }
  return false;
}

function isElementVisibleForFocus(el: HTMLElement, root?: HTMLElement): boolean {
  if (el.isConnected === false) return false;
  if (el.hidden || (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true')) {
    return false;
  }
  if ('inert' in el && Boolean((el as HTMLElement & { inert?: boolean }).inert)) return false;
  if (typeof el.hasAttribute === 'function' && el.hasAttribute('inert')) return false;
  if (typeof el.closest === 'function' && el.closest('[hidden], [inert], [aria-hidden="true"]')) {
    return false;
  }
  if (isHiddenByClosedDetails(el)) return false;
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

function isDetailsFirstSummary(el: HTMLElement): boolean {
  const parent = el.parentElement;
  if (!parent) return false;
  const parentTag = typeof parent.tagName === 'string' ? parent.tagName.toUpperCase() : '';
  if (parentTag !== 'DETAILS') return false;
  return getFirstDirectChildByTag(parent, 'SUMMARY') === el;
}

function isElementTabbable(el: HTMLElement): boolean {
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (typeof el.hasAttribute === 'function' && el.hasAttribute('tabindex')) {
    const raw = (el.getAttribute('tabindex') ?? '').trim();
    if (/^[+-]?\d+$/.test(raw)) {
      return Number.parseInt(raw, 10) >= 0;
    }
    if (tag === 'SUMMARY' && isDetailsFirstSummary(el)) return true;
    return typeof el.tabIndex === 'number' && el.tabIndex >= 0;
  }
  // HappyDOM reports tabIndex === -1 on native <summary> even though browsers make the first <summary> of <details> tabbable.
  if (tag === 'SUMMARY') return isDetailsFirstSummary(el);
  return typeof el.tabIndex !== 'number' || el.tabIndex >= 0;
}

export function isElementFocusable(el: HTMLElement, root?: HTMLElement): boolean {
  if (!isElementVisibleForFocus(el, root)) return false;
  if ('disabled' in el && Boolean((el as HTMLButtonElement).disabled)) return false;
  if (
    typeof el.tagName === 'string' &&
    el.tagName.toUpperCase() === 'INPUT' &&
    (el as HTMLInputElement).type === 'hidden'
  ) {
    return false;
  }
  if (isDisabledByFieldset(el)) return false;
  return true;
}

export function getModalFocusableElements(container: HTMLElement): HTMLElement[] {
  if (typeof container.querySelectorAll !== 'function') return [];
  return Array.from(container.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE_SELECTOR)).filter(
    (el) => isElementFocusable(el, container) && isElementTabbable(el),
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
  if (!activeInside || active === null) {
    return shiftKey ? last : first;
  }
  if (focusables.length === 1) {
    return first;
  }
  if (shiftKey && active === first) {
    return last;
  }
  if (!shiftKey && active === last) {
    return first;
  }
  if (focusables.indexOf(active) === -1) {
    return shiftKey ? last : first;
  }
  return null;
}

function resolveDialogTabTarget(
  container: HTMLElement,
  focusables: readonly HTMLElement[],
  activeEl: HTMLElement | null,
  activeInside: boolean,
  shiftKey: boolean,
): HTMLElement | 'container' | null {
  if (focusables.length === 0) return 'container';
  if (focusables.length === 1) return focusables[0];
  if (!activeInside || !activeEl || activeEl === container) {
    return resolveModalFocusTrapTarget(focusables, activeEl, false, shiftKey);
  }
  if (focusables.includes(activeEl)) {
    return resolveModalFocusTrapTarget(focusables, activeEl, true, shiftKey);
  }
  if (
    activeEl.isConnected !== false &&
    typeof activeEl.compareDocumentPosition === 'function'
  ) {
    const DISCONNECTED = 1;
    const PRECEDING = 2;
    const FOLLOWING = 4;
    if (!shiftKey) {
      for (const candidate of focusables) {
        const pos = activeEl.compareDocumentPosition(candidate);
        if ((pos & DISCONNECTED) === 0 && (pos & FOLLOWING) !== 0) {
          return candidate;
        }
      }
      return focusables[0];
    }
    for (let i = focusables.length - 1; i >= 0; i -= 1) {
      const candidate = focusables[i];
      const pos = activeEl.compareDocumentPosition(candidate);
      if ((pos & DISCONNECTED) === 0 && (pos & PRECEDING) !== 0) {
        return candidate;
      }
    }
    return focusables[focusables.length - 1];
  }
  return resolveModalFocusTrapTarget(focusables, activeEl, true, shiftKey);
}

function findTopLiveTrap(): ModalFocusTrap | null {
  for (let i = activeTrapStack.length - 1; i >= 0; i -= 1) {
    if (activeTrapStack[i].isLiveContainer()) {
      return activeTrapStack[i];
    }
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
    if (findTopLiveTrap() !== this) {
      return;
    }
    if (
      this.container.hidden ||
      (typeof this.container.getAttribute === 'function' &&
        this.container.getAttribute('aria-hidden') === 'true') ||
      (this.container.isConnected && !isElementVisibleForFocus(this.container))
    ) {
      return;
    }
    if (ev.key === 'Escape' && this.onEscape) {
      if (ev.defaultPrevented || ev.isComposing || ev.keyCode === 229 || isPtyShellTarget(ev.target)) {
        return;
      }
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
    const activeInside =
      activeEl !== null &&
      typeof this.container.contains === 'function' &&
      this.container.contains(activeEl);
    const target = resolveDialogTabTarget(
      this.container,
      focusables,
      activeEl,
      activeInside,
      ev.shiftKey,
    );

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

  isLiveContainer(): boolean {
    if (this.container.hidden) return false;
    if (
      typeof this.container.getAttribute === 'function' &&
      this.container.getAttribute('aria-hidden') === 'true'
    ) {
      return false;
    }
    if (this.container.isConnected === false) return false;
    if (this.container.isConnected && !isElementVisibleForFocus(this.container)) {
      return false;
    }
    return true;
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
          if (
            this.container.hidden ||
            (typeof this.container.getAttribute === 'function' &&
              this.container.getAttribute('aria-hidden') === 'true') ||
            (this.container.isConnected && !isElementVisibleForFocus(this.container))
          ) {
            return;
          }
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
    const wasTop =
      activeTrapStack.length > 0 && activeTrapStack[activeTrapStack.length - 1] === this;
    const idx = activeTrapStack.indexOf(this);
    if (idx >= 0) activeTrapStack.splice(idx, 1);
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('keydown', this.onKeyDown, true);
    }
    const opener = this.openerEl;
    this.openerEl = null;
    if (opts?.restoreFocus === false || !wasTop) return;

    const parentTrap = findTopLiveTrap();
    const isFocusLost = (): boolean => {
      if (typeof document === 'undefined') return true;
      const active = document.activeElement;
      return (
        !active ||
        active === document.body ||
        active === document.documentElement ||
        (typeof this.container.contains === 'function' && this.container.contains(active))
      );
    };

    if (parentTrap) {
      const applyNested = () => {
        if (findTopLiveTrap() !== parentTrap) return;
        if (!isFocusLost()) return;
        const openerInParent =
          opener &&
          opener.isConnected &&
          !(typeof this.container.contains === 'function' && this.container.contains(opener)) &&
          typeof parentTrap.container.contains === 'function' &&
          parentTrap.container.contains(opener) &&
          isElementFocusable(opener, parentTrap.container);
        if (openerInParent) {
          try {
            opener.focus({ preventScroll: true });
          } catch {
            // Ignore in headless/mock DOM
          }
          return;
        }
        const fallback = getModalFocusableElements(parentTrap.container).find(
          (el) =>
            el !== this.container &&
            !(typeof this.container.contains === 'function' && this.container.contains(el)),
        );
        if (fallback) {
          try {
            fallback.focus({ preventScroll: true });
          } catch {
            // Ignore in headless/mock DOM
          }
        } else {
          parentTrap.focusContainer();
        }
      };
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(applyNested);
      } else {
        applyNested();
      }
      return;
    }

    if (opener && opener.isConnected && isElementFocusable(opener)) {
      const apply = () => {
        if (findTopLiveTrap() !== null) return;
        if (!opener.isConnected || !isElementFocusable(opener)) return;
        if (!isFocusLost()) return;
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
  const overlayClickGuard = createOverlayClickGuard();
  let lastOutsideTrigger: HTMLElement | null = null;

  const getModalDialogContainer = (backdrop: HTMLElement): HTMLElement =>
    backdrop.querySelector<HTMLElement>('[role="dialog"]') ?? backdrop;

  const getFocusableElements = (container: HTMLElement): HTMLElement[] =>
    Array.from(container.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE_SELECTOR)).filter(
      (el) => isElementVisible(el) && isElementFocusable(el, container) && isElementTabbable(el),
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
    const removedBackdrops: HTMLElement[] = [];
    let removedTop = false;
    let topSuppressed = false;
    const topBeforeBackdrop = stack.length > 0 ? stack[stack.length - 1].backdrop : null;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (!openSet.has(stack[i].backdrop)) {
        const [removed] = stack.splice(i, 1);
        removedBackdrops.push(removed.backdrop);
        const dialog = getModalDialogContainer(removed.backdrop);
        const suppressed =
          wasModalRestoreFocusSuppressed(removed.backdrop) ||
          wasModalRestoreFocusSuppressed(dialog);
        if (removed.backdrop === topBeforeBackdrop) {
          removedTop = true;
          topSuppressed = suppressed;
        }
        // Preserve the outer trigger if a lower modal closes while a nested modal above it stays open.
        if (i < stack.length && removed.returnFocusTo) {
          const above = stack[i];
          if (!above.returnFocusTo || removed.backdrop.contains(above.returnFocusTo)) {
            above.returnFocusTo = removed.returnFocusTo;
          }
        }
        // If both parent and child close in the same sync cycle, walk restoreTarget through the closed chain.
        if (
          restoreTarget &&
          (removed.backdrop === restoreTarget || removed.backdrop.contains(restoreTarget))
        ) {
          restoreTarget = !suppressed ? removed.returnFocusTo : null;
        } else if (!restoreTarget && !suppressed && removed.returnFocusTo) {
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

    const isFocusLostFromClosed = (cur: HTMLElement | null): boolean =>
      !cur ||
      cur === document.body ||
      cur === document.documentElement ||
      removedBackdrops.some((b) => b.contains(cur));

    if (restoreTarget && stack.length === 0) {
      const target = restoreTarget;
      requestAnimationFrame(() => {
        if (getOpenModalBackdrops().length > 0 || findTopLiveTrap() !== null) return;
        const cur = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (!isFocusLostFromClosed(cur)) return;
        if (target.isConnected && isElementVisible(target) && isElementFocusable(target)) {
          target.focus({ preventScroll: true });
        }
      });
    } else if ((restoreTarget || (removedTop && !topSuppressed)) && stack.length > 0) {
      const top = stack[stack.length - 1];
      const target = restoreTarget;
      requestAnimationFrame(() => {
        if (!isElementVisible(top.backdrop)) return;
        const cur = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (cur && top.backdrop.contains(cur) && !removedBackdrops.some((b) => b.contains(cur))) {
          return;
        }
        if (
          target &&
          target.isConnected &&
          top.backdrop.contains(target) &&
          !removedBackdrops.some((b) => b.contains(target)) &&
          isElementVisible(target) &&
          isElementFocusable(target, top.backdrop)
        ) {
          target.focus({ preventScroll: true });
          return;
        }
        const dialog = getModalDialogContainer(top.backdrop);
        if (isModalAutoFocusSuppressed(top.backdrop) || isModalAutoFocusSuppressed(dialog)) return;
        const focusables = getFocusableElements(dialog).filter(
          (el) => !removedBackdrops.some((b) => b.contains(el)),
        );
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
    overlayClickGuard.handlePointerDown({ target: e.target, button: e.button });
  };

  const onMouseDown = (e: MouseEvent) => {
    overlayClickGuard.handlePointerDown({ target: e.target, button: e.button });
  };

  const onPointerUp = (e: PointerEvent | MouseEvent) => {
    overlayClickGuard.handlePointerUp({ target: e.target, button: e.button });
  };

  const onOverlayReset = () => {
    overlayClickGuard.reset();
  };

  const onClick = (e: MouseEvent) => {
    if (stack.length === 0 && !hasAnyPotentialOpenModal()) {
      overlayClickGuard.reset();
      return;
    }
    const target = e.target;
    if (!(target instanceof HTMLElement)) {
      overlayClickGuard.reset();
      return;
    }
    const matchedBackdrop =
      stack.find((entry) => entry.backdrop === target)?.backdrop ??
      (typeof target.matches === 'function' && target.matches(openModalSelector) ? target : null);
    if (!matchedBackdrop) {
      overlayClickGuard.reset();
      return;
    }
    if (!overlayClickGuard.shouldCloseOnClick(matchedBackdrop, e)) {
      e.preventDefault?.();
      e.stopPropagation?.();
    }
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
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const activeInside = active !== null && dialog.contains(active);
      const target = resolveDialogTabTarget(dialog, focusables, active, activeInside, e.shiftKey);
      if (target === 'container') {
        e.preventDefault();
        dialog.focus({ preventScroll: true });
      } else if (target !== null) {
        e.preventDefault();
        target.focus({ preventScroll: true });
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
  document.addEventListener('mousedown', onMouseDown, true);
  document.addEventListener('pointerup', onPointerUp, true);
  document.addEventListener('mouseup', onPointerUp, true);
  document.addEventListener('pointercancel', onOverlayReset, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('keydown', onKeyDown, true);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('blur', onOverlayReset);
  }

  return () => {
    mo.disconnect();
    overlayClickGuard.reset();
    if (syncRafId !== null) {
      cancelAnimationFrame(syncRafId);
      syncRafId = null;
    }
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('mousedown', onMouseDown, true);
    document.removeEventListener('pointerup', onPointerUp, true);
    document.removeEventListener('mouseup', onPointerUp, true);
    document.removeEventListener('pointercancel', onOverlayReset, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('keydown', onKeyDown, true);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('blur', onOverlayReset);
    }
  };
}
