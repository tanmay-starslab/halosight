/**
 * Centralized ModalManager for HaloSight (Wave 42B).
 *
 * Guarantees across every studio modal, lab dialog, command palette, and drawer:
 * 1. Automatic mutual exclusion (opening any exclusive modal closes all other open exclusive modals).
 * 2. Reliable LIFO `Escape` dismissal for every registered modal.
 * 3. Unified global keyboard shortcut suppression (`?`, `R`, `F`, `Space`, etc.) while any dialog is open.
 * 4. WCAG 2.1 focus restoration to the invoking outside trigger element when the last modal closes.
 */

import {
  getModalFocusableElements,
  isElementFocusable,
  resolveModalOpenerElement,
} from '../lib/modalFocusTrap';

let labModalScrollabilityCssLoaded = false;
function ensureLabModalScrollabilityStyles(): void {
  if (labModalScrollabilityCssLoaded) return;
  labModalScrollabilityCssLoaded = true;
  void import('../styles/lab-modal-scrollability.css').catch(() => {
    labModalScrollabilityCssLoaded = false;
  });
}

let modalBackdropShellCssLoaded = false;
function ensureModalBackdropShellStyles(): void {
  if (modalBackdropShellCssLoaded) return;
  modalBackdropShellCssLoaded = true;
  void import('../styles/modal-backdrop-shell.css').catch(() => {
    modalBackdropShellCssLoaded = false;
  });
}

let modalTableScrollMarginsCssLoaded = false;
function ensureModalTableScrollMarginsStyles(): void {
  if (modalTableScrollMarginsCssLoaded) return;
  modalTableScrollMarginsCssLoaded = true;
  void import('../styles/modal-table-scroll-margins.css').catch(() => {
    modalTableScrollMarginsCssLoaded = false;
  });
}

function ensureSharedModalStyles(): void {
  ensureLabModalScrollabilityStyles();
  ensureModalBackdropShellStyles();
  ensureModalTableScrollMarginsStyles();
}

export interface ManagedModal {
  /** Stable unique modal identifier (e.g. `'multiMessenger'`, `'radioObservatory'`, `'settings'`). */
  id: string;
  /** Returns true when this modal is currently open / visible. */
  isOpen: () => boolean;
  /** Closes this modal. Receives `{ silent: true }` when closed silently due to mutual exclusion. */
  close: (opts?: { silent?: boolean }) => void;
  /** Optional root element for focus-containment checks. */
  el?: HTMLElement;
  /** Whether pressing `Escape` closes this modal (default: `true`). */
  dismissOnEscape?: boolean;
  /**
   * When `true`, opening another modal does NOT automatically close this panel,
   * and opening this panel does not force-close exclusive modals (default: `false`).
   */
  nonExclusive?: boolean;
  /** Whether this modal suppresses single-key global shortcuts while open (default: `true`). */
  suppressShortcuts?: boolean;
}

function isFocusLostFromClosedModal(closedEl?: HTMLElement): boolean {
  if (typeof document === 'undefined') return true;
  const active = document.activeElement;
  return (
    !active ||
    active === document.body ||
    active === document.documentElement ||
    Boolean(closedEl && closedEl.contains(active))
  );
}

function scheduleFocusWork(apply: () => void): void {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(apply);
  } else {
    apply();
  }
}

function restoreElementFocus(
  target: HTMLElement | null,
  closedEl: HTMLElement | undefined,
  canRestore: () => boolean,
): void {
  if (!target || typeof document === 'undefined' || !target.isConnected) return;
  scheduleFocusWork(() => {
    if (!canRestore()) return;
    if (!isFocusLostFromClosedModal(closedEl)) return;
    if (!target.isConnected || !isElementFocusable(target)) return;
    try {
      target.focus({ preventScroll: true });
    } catch {
      // Ignore non-focusable elements in headless / JSDOM environments
    }
  });
}

export class ModalManager {
  private readonly registry = new Map<string, ManagedModal>();
  private openStack: string[] = [];
  private returnFocusTargets = new Map<string, HTMLElement | null>();

  register(modal: ManagedModal): () => void {
    const prev = this.registry.get(modal.id);
    this.registry.set(modal.id, modal);
    if (modal.isOpen()) {
      ensureSharedModalStyles();
      this.pushToStackTop(modal.id);
    } else if (prev && prev !== modal) {
      const closedIdx = this.openStack.indexOf(modal.id);
      const focusTarget = this.returnFocusTargets.get(modal.id) ?? null;
      this.openStack = this.openStack.filter((entry) => entry !== modal.id);
      this.returnFocusTargets.delete(modal.id);
      this.propagateFocusTargetAbove(modal.id, prev.el, focusTarget, closedIdx);
    }
    return () => {
      if (this.registry.get(modal.id) === modal) {
        this.unregister(modal.id);
      }
    };
  }

  private propagateFocusTargetAbove(
    id: string,
    closedEl: HTMLElement | undefined,
    focusTarget: HTMLElement | null,
    closedIdx: number,
  ): void {
    if (!focusTarget || closedIdx < 0) return;
    for (let i = closedIdx; i < this.openStack.length; i += 1) {
      const aboveId = this.openStack[i];
      if (aboveId === id) continue;
      const aboveModal = this.registry.get(aboveId);
      if (!aboveModal || !aboveModal.isOpen()) continue;
      const aboveTarget = this.returnFocusTargets.get(aboveId);
      if (
        (!aboveTarget || (closedEl && closedEl.contains(aboveTarget))) &&
        !(aboveModal.el && aboveModal.el.contains(focusTarget))
      ) {
        this.returnFocusTargets.set(aboveId, focusTarget);
      }
      break;
    }
  }

  unregister(id: string): void {
    const removed = this.registry.get(id);
    const closedIdx = this.openStack.indexOf(id);
    const focusTarget = this.returnFocusTargets.get(id) ?? null;
    this.registry.delete(id);
    this.openStack = this.openStack.filter((entry) => entry !== id);
    this.returnFocusTargets.delete(id);
    this.propagateFocusTargetAbove(id, removed?.el, focusTarget, closedIdx);
  }

  getRegisteredIds(): string[] {
    return Array.from(this.registry.keys());
  }

  /**
   * Synchronize the LIFO stack against live `isOpen()` state so modals opened
   * directly (e.g. via store flags or click handlers inside child panes) still
   * participate in deterministic LIFO Escape dismissal.
   */
  syncOpenStack(): void {
    // 1. Remove any modals that are no longer open and deduplicate stack entries
    const seen = new Set<string>();
    this.openStack = this.openStack.filter((id) => {
      if (seen.has(id)) return false;
      const m = this.registry.get(id);
      const stillOpen = Boolean(m && m.isOpen());
      if (!stillOpen) {
        this.returnFocusTargets.delete(id);
        return false;
      }
      seen.add(id);
      return true;
    });

    // 2. Append any registered modals that became open outside `manager.open()`
    for (const modal of this.registry.values()) {
      if (modal.isOpen() && !seen.has(modal.id)) {
        ensureSharedModalStyles();
        seen.add(modal.id);
        this.openStack.push(modal.id);
      }
    }

    // 3. Prune stale return-focus targets for modals that are no longer open
    for (const id of this.returnFocusTargets.keys()) {
      if (!seen.has(id)) {
        this.returnFocusTargets.delete(id);
      }
    }
  }

  private pushToStackTop(id: string): void {
    this.openStack = this.openStack.filter((entry) => entry !== id);
    this.openStack.push(id);
  }

  private getTopOpenModal(): ManagedModal | null {
    for (let i = this.openStack.length - 1; i >= 0; i -= 1) {
      const m = this.registry.get(this.openStack[i]);
      if (m && m.isOpen()) {
        return m;
      }
    }
    return null;
  }

  /**
   * Capture the focus target to restore when modal `id` closes:
   * - If focus is outside all modals, capture that outside trigger.
   * - If focus is inside a modal that stays open (nested stacking), capture that inner trigger.
   * - If focus is inside an exclusive modal that is about to be closed, inherit that modal's saved trigger.
   */
  private captureFocusTargetForOpen(id: string, shouldCloseOthers: boolean): HTMLElement | null {
    if (typeof document === 'undefined') return null;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return null;
    if (active === document.body || active === document.documentElement) return null;

    const targetModal = this.registry.get(id);
    if (targetModal?.el && targetModal.el.contains(active)) {
      return null;
    }

    const getOrderedOpenModals = (): ManagedModal[] => {
      const seen = new Set<string>();
      const ordered: ManagedModal[] = [];
      for (let i = this.openStack.length - 1; i >= 0; i -= 1) {
        const modal = this.registry.get(this.openStack[i]);
        if (modal && modal.id !== id && modal.isOpen() && !seen.has(modal.id)) {
          seen.add(modal.id);
          ordered.push(modal);
        }
      }
      for (const modal of this.registry.values()) {
        if (modal.id !== id && modal.isOpen() && !seen.has(modal.id)) {
          seen.add(modal.id);
          ordered.push(modal);
        }
      }
      return ordered;
    };

    const openModals = getOrderedOpenModals();
    const resolveInheritedTarget = (initialModal: ManagedModal): HTMLElement | null => {
      const visited = new Set<string>([initialModal.id]);
      let candidate = this.returnFocusTargets.get(initialModal.id) ?? null;
      while (candidate) {
        const enclosing = openModals.find(
          (m) =>
            !visited.has(m.id) &&
            shouldCloseOthers &&
            !m.nonExclusive &&
            Boolean(m.el && m.el.contains(candidate)),
        );
        if (!enclosing) break;
        visited.add(enclosing.id);
        candidate = this.returnFocusTargets.get(enclosing.id) ?? null;
      }
      return candidate;
    };

    for (const modal of openModals) {
      if (modal.el && modal.el.contains(active)) {
        const willBeClosed = shouldCloseOthers && !modal.nonExclusive;
        if (willBeClosed) {
          const inherited = resolveInheritedTarget(modal);
          return targetModal?.el && inherited && targetModal.el.contains(inherited)
            ? null
            : inherited;
        }
        return resolveModalOpenerElement(active);
      }
    }
    return resolveModalOpenerElement(active);
  }

  /**
   * Record that a registered modal was opened externally (for example via a store patch)
   * and optionally close all other exclusive modals.
   */
  noteOpened(id: string, opts?: { closeOthers?: boolean }): void {
    const modal = this.registry.get(id);
    if (!modal) return;
    ensureSharedModalStyles();
    const alreadyOnStack = this.openStack.includes(id);
    const alreadyTop = this.openStack[this.openStack.length - 1] === id;
    const shouldCloseOthers = Boolean(opts?.closeOthers && !modal.nonExclusive);
    const needsTrigger = !alreadyOnStack || !this.returnFocusTargets.has(id);
    const triggerFocus = needsTrigger
      ? this.captureFocusTargetForOpen(id, shouldCloseOthers)
      : null;
    if (shouldCloseOthers) {
      this.closeAll({ except: id, silent: true });
    }
    if (needsTrigger) {
      this.returnFocusTargets.set(id, triggerFocus);
    }
    this.pushToStackTop(id);
    if (!alreadyOnStack || !alreadyTop) {
      this.notifyModalOpened(id);
    }
  }

  /**
   * Open a registered modal with automatic mutual exclusion, LIFO stack tracking,
   * and trigger focus capture for WCAG 2.1 focus restoration on close.
   */
  open(id: string, openAction: () => void, opts?: { closeOthers?: boolean }): void {
    ensureSharedModalStyles();
    const modal = this.registry.get(id);
    const wasOpen = Boolean(modal?.isOpen());
    const alreadyOnStack = this.openStack.includes(id);
    const alreadyTop = this.openStack[this.openStack.length - 1] === id;
    const shouldCloseOthers = opts?.closeOthers !== false && !(modal?.nonExclusive ?? false);
    const shouldCaptureFocus = !wasOpen || !alreadyOnStack || !this.returnFocusTargets.has(id);
    const triggerFocus = shouldCaptureFocus
      ? this.captureFocusTargetForOpen(id, shouldCloseOthers)
      : null;
    if (shouldCloseOthers) {
      this.closeAll({ except: id, silent: true });
    }
    if (shouldCaptureFocus) {
      this.returnFocusTargets.set(id, triggerFocus);
    }
    this.pushToStackTop(id);
    try {
      openAction();
    } catch (err) {
      if (!this.registry.get(id)?.isOpen()) {
        this.openStack = this.openStack.filter((entry) => entry !== id);
        this.returnFocusTargets.delete(id);
      }
      throw err;
    }
    if (!wasOpen || !alreadyOnStack || !alreadyTop) {
      this.notifyModalOpened(id);
    }
  }

  private notifyModalOpened(id: string): void {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('cgs:modal-opened', { detail: { id } }));
    }
  }

  /**
   * Close a specific registered modal if open, cleaning LIFO stack and restoring focus
   * to the triggering parent modal (when nested) or outside opener (when last modal closes).
   */
  close(id: string, opts?: { silent?: boolean; restoreFocus?: boolean }): boolean {
    const modal = this.registry.get(id);
    if (!modal || !modal.isOpen()) {
      this.openStack = this.openStack.filter((entry) => entry !== id);
      this.returnFocusTargets.delete(id);
      return false;
    }

    const topBefore = this.getTopOpenModal();
    const wasTop = topBefore === null || topBefore.id === id;
    const focusTarget = this.returnFocusTargets.get(id) ?? null;
    const closedIdx = this.openStack.indexOf(id);
    this.openStack = this.openStack.filter((entry) => entry !== id);
    this.returnFocusTargets.delete(id);
    // Preserve outer trigger if a lower modal closes while a nested modal above it stays open.
    if (!wasTop) {
      this.propagateFocusTargetAbove(id, modal.el, focusTarget, closedIdx);
    }
    modal.close(opts?.silent ? { silent: true } : undefined);

    if (opts?.restoreFocus === false || !wasTop) {
      return true;
    }

    const parentModal = this.getTopOpenModal();
    if (parentModal && parentModal.id !== id) {
      const targetInParent =
        focusTarget &&
        (!parentModal.el || parentModal.el.contains(focusTarget)) &&
        !(modal.el && modal.el !== parentModal.el && modal.el.contains(focusTarget));
      if (targetInParent || (parentModal.el && parentModal.suppressShortcuts !== false)) {
        if (typeof document !== 'undefined') {
          scheduleFocusWork(() => {
            if (this.registry.get(parentModal.id) !== parentModal) return;
            if (this.getTopOpenModal()?.id !== parentModal.id) return;
            if (!isFocusLostFromClosedModal(modal.el)) return;
            if (
              targetInParent &&
              focusTarget &&
              focusTarget.isConnected &&
              isElementFocusable(focusTarget, parentModal.el)
            ) {
              try {
                focusTarget.focus({ preventScroll: true });
              } catch {
                // Ignore non-focusable elements in headless / JSDOM environments
              }
              return;
            }
            if (parentModal.el && parentModal.el.isConnected && parentModal.suppressShortcuts !== false) {
              const fallback = getModalFocusableElements(parentModal.el).find(
                (el) => !modal.el || (el !== modal.el && !modal.el.contains(el)),
              );
              const fallbackTarget = fallback ?? parentModal.el;
              if (
                fallbackTarget === parentModal.el &&
                typeof fallbackTarget.hasAttribute === 'function' &&
                typeof fallbackTarget.setAttribute === 'function' &&
                !fallbackTarget.hasAttribute('tabindex')
              ) {
                fallbackTarget.setAttribute('tabindex', '-1');
              }
              try {
                fallbackTarget.focus({ preventScroll: true });
              } catch {
                // Ignore non-focusable elements in headless / JSDOM environments
              }
            }
          });
        }
        return true;
      }
    }

    if (!this.hasOpenModal({ shortcutSuppressingOnly: true })) {
      restoreElementFocus(
        focusTarget,
        modal.el,
        () =>
          !this.registry.get(id)?.isOpen() &&
          !this.hasOpenModal({ shortcutSuppressingOnly: true }),
      );
    }
    return true;
  }

  /**
   * Close all open registered modals in LIFO order (respecting `except` and `nonExclusive`).
   * Returns the number of modals closed.
   */
  closeAll(opts?: {
    except?: string;
    silent?: boolean;
    includeNonExclusive?: boolean;
  }): number {
    const exceptId = opts?.except;
    const silent = opts?.silent ?? true;
    const includeNonExclusive = opts?.includeNonExclusive ?? false;
    let closedCount = 0;

    // Close top-to-bottom along openStack first, then sweep remaining registered modals.
    const orderedIds: string[] = [];
    const queued = new Set<string>();
    for (let i = this.openStack.length - 1; i >= 0; i -= 1) {
      const id = this.openStack[i];
      if (!queued.has(id)) {
        queued.add(id);
        orderedIds.push(id);
      }
    }
    for (const id of this.registry.keys()) {
      if (!queued.has(id)) {
        queued.add(id);
        orderedIds.push(id);
      }
    }

    for (const id of orderedIds) {
      if (id === exceptId) continue;
      const modal = this.registry.get(id);
      if (!modal) {
        this.openStack = this.openStack.filter((entry) => entry !== id);
        this.returnFocusTargets.delete(id);
        continue;
      }
      if (modal.nonExclusive && !includeNonExclusive) continue;
      const wasOpen = modal.isOpen();
      const closedIdx = this.openStack.indexOf(id);
      const focusTarget = this.returnFocusTargets.get(id) ?? null;
      this.openStack = this.openStack.filter((entry) => entry !== id);
      this.returnFocusTargets.delete(id);
      if (exceptId !== undefined && wasOpen) {
        this.propagateFocusTargetAbove(id, modal.el, focusTarget, closedIdx);
      }
      if (wasOpen) {
        modal.close(silent ? { silent: true } : undefined);
        closedCount += 1;
      }
    }
    return closedCount;
  }

  /**
   * Dismiss the topmost open modal in LIFO order when the user presses `Escape`.
   * Returns `true` if a modal was closed, `false` if no Escape-dismissible modal was open.
   */
  dismissTopOnEscape(): boolean {
    this.syncOpenStack();

    for (let i = this.openStack.length - 1; i >= 0; i -= 1) {
      const id = this.openStack[i];
      const modal = this.registry.get(id);
      if (!modal || modal.dismissOnEscape === false || !modal.isOpen()) {
        continue;
      }
      return this.close(id, { silent: false, restoreFocus: true });
    }

    // Defensive fallback for any open modal not yet on the stack
    for (const modal of this.registry.values()) {
      if (modal.dismissOnEscape === false) continue;
      if (modal.isOpen()) {
        return this.close(modal.id, { silent: false, restoreFocus: true });
      }
    }

    return false;
  }

  /**
   * Returns true if any registered modal (optionally excluding `except` or restricted
   * to shortcut-suppressing dialogs) is currently open.
   */
  hasOpenModal(opts?: { except?: string; shortcutSuppressingOnly?: boolean }): boolean {
    const exceptId = opts?.except;
    const shortcutOnly = opts?.shortcutSuppressingOnly ?? false;
    for (const modal of this.registry.values()) {
      if (modal.id === exceptId) continue;
      if (shortcutOnly && modal.suppressShortcuts === false) continue;
      if (modal.isOpen()) return true;
    }
    return false;
  }

  /**
   * Convenience guard for global single-key shortcuts (`?`, `R`, `F`, `Space`, etc.).
   */
  shouldSuppressGlobalShortcuts(opts?: { except?: string }): boolean {
    return this.hasOpenModal({ except: opts?.except, shortcutSuppressingOnly: true });
  }

  /**
   * Returns currently open modal IDs ordered from bottom to top (most recently opened last).
   */
  getOpenIds(): string[] {
    this.syncOpenStack();
    return [...this.openStack];
  }
}
