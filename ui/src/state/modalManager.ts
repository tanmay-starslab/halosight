/**
 * Centralized ModalManager for HaloSight (Wave 42B).
 *
 * Guarantees across every studio modal, lab dialog, command palette, and drawer:
 * 1. Automatic mutual exclusion (opening any exclusive modal closes all other open exclusive modals).
 * 2. Reliable LIFO `Escape` dismissal for every registered modal.
 * 3. Unified global keyboard shortcut suppression (`?`, `R`, `F`, `Space`, etc.) while any dialog is open.
 * 4. WCAG 2.1 focus restoration to the invoking outside trigger element when the last modal closes.
 */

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

function captureOutsideFocus(openModals: Iterable<ManagedModal>): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return null;
  if (active === document.body || active === document.documentElement) return null;
  for (const modal of openModals) {
    if (modal.el && modal.el.contains(active)) {
      return null;
    }
  }
  const menuWrap = active.closest<HTMLElement>('.menu-item-wrap');
  if (menuWrap && active.closest('.menu-dropdown')) {
    const trigger = menuWrap.querySelector<HTMLElement>('.menu-trigger');
    if (trigger && trigger.isConnected) return trigger;
  }
  return active;
}

function restoreElementFocus(target: HTMLElement | null): void {
  if (!target || typeof document === 'undefined' || !target.isConnected) return;
  const apply = () => {
    if (!target.isConnected || target.hidden) return;
    try {
      target.focus({ preventScroll: true });
    } catch {
      // Ignore non-focusable elements in headless / JSDOM environments
    }
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(apply);
  } else {
    apply();
  }
}

export class ModalManager {
  private readonly registry = new Map<string, ManagedModal>();
  private openStack: string[] = [];
  private returnFocusTargets = new Map<string, HTMLElement | null>();

  register(modal: ManagedModal): () => void {
    this.registry.set(modal.id, modal);
    if (modal.isOpen()) {
      ensureSharedModalStyles();
      this.pushToStackTop(modal.id);
    }
    return () => {
      this.unregister(modal.id);
    };
  }

  unregister(id: string): void {
    this.registry.delete(id);
    this.openStack = this.openStack.filter((entry) => entry !== id);
    this.returnFocusTargets.delete(id);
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
    // 1. Remove any modals that are no longer open
    this.openStack = this.openStack.filter((id) => {
      const m = this.registry.get(id);
      const stillOpen = Boolean(m && m.isOpen());
      if (!stillOpen) {
        this.returnFocusTargets.delete(id);
      }
      return stillOpen;
    });

    // 2. Append any registered modals that became open outside `manager.open()`
    for (const modal of this.registry.values()) {
      if (modal.isOpen() && !this.openStack.includes(modal.id)) {
        ensureSharedModalStyles();
        this.openStack.push(modal.id);
      }
    }
  }

  private pushToStackTop(id: string): void {
    this.openStack = this.openStack.filter((entry) => entry !== id);
    this.openStack.push(id);
  }

  /**
   * Record that a registered modal was opened externally (for example via a store patch)
   * and optionally close all other exclusive modals.
   */
  noteOpened(id: string, opts?: { closeOthers?: boolean }): void {
    const modal = this.registry.get(id);
    if (!modal) return;
    ensureSharedModalStyles();
    if (!this.returnFocusTargets.has(id)) {
      this.returnFocusTargets.set(id, captureOutsideFocus(this.registry.values()));
    }
    if (opts?.closeOthers && !modal.nonExclusive) {
      this.closeAll({ except: id, silent: true });
    }
    this.pushToStackTop(id);
    this.notifyModalOpened(id);
  }

  /**
   * Open a registered modal with automatic mutual exclusion, LIFO stack tracking,
   * and trigger focus capture for WCAG 2.1 focus restoration on close.
   */
  open(id: string, openAction: () => void, opts?: { closeOthers?: boolean }): void {
    ensureSharedModalStyles();
    const modal = this.registry.get(id);
    const triggerFocus = captureOutsideFocus(this.registry.values());
    const shouldCloseOthers = opts?.closeOthers !== false && !(modal?.nonExclusive ?? false);
    if (shouldCloseOthers) {
      this.closeAll({ except: id, silent: true });
    }
    if (triggerFocus || !this.returnFocusTargets.has(id)) {
      this.returnFocusTargets.set(id, triggerFocus);
    }
    openAction();
    this.pushToStackTop(id);
    this.notifyModalOpened(id);
  }

  private notifyModalOpened(id: string): void {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('cgs:modal-opened', { detail: { id } }));
    }
  }

  /**
   * Close a specific registered modal if open, cleaning LIFO stack and restoring focus
   * when no other modals remain open.
   */
  close(id: string, opts?: { silent?: boolean; restoreFocus?: boolean }): boolean {
    const modal = this.registry.get(id);
    if (!modal || !modal.isOpen()) {
      this.openStack = this.openStack.filter((entry) => entry !== id);
      this.returnFocusTargets.delete(id);
      return false;
    }

    const focusTarget = this.returnFocusTargets.get(id) ?? null;
    this.openStack = this.openStack.filter((entry) => entry !== id);
    this.returnFocusTargets.delete(id);
    modal.close(opts?.silent ? { silent: true } : undefined);

    if (opts?.restoreFocus !== false && !this.hasOpenModal({ shortcutSuppressingOnly: true })) {
      restoreElementFocus(focusTarget);
    }
    return true;
  }

  /**
   * Close all open registered modals (respecting `except` and `nonExclusive`).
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

    for (const modal of this.registry.values()) {
      if (modal.id === exceptId) continue;
      if (modal.nonExclusive && !includeNonExclusive) continue;
      if (modal.isOpen()) {
        modal.close(silent ? { silent: true } : undefined);
        closedCount += 1;
      }
      this.openStack = this.openStack.filter((entry) => entry !== modal.id);
      this.returnFocusTargets.delete(modal.id);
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
