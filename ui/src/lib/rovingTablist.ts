/**
 * WAI-ARIA horizontal tablist helper with roving tabindex and
 * ArrowLeft / ArrowRight / Home / End keyboard navigation (WCAG 2.2 AA).
 */

export type RovingTabKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End';

/**
 * Resolve the next tab index for a horizontal or vertical WAI-ARIA tablist.
 * Returns `null` if `key` is not a tablist navigation key or `count <= 0`.
 */
export function resolveRovingTabIndex(
  currentIndex: number,
  count: number,
  key: string,
  orientation: 'horizontal' | 'vertical' = 'horizontal',
): number | null {
  if (count <= 0) return null;
  const clamped = ((currentIndex % count) + count) % count;
  const nextKey = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight';
  const prevKey = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
  if (key === nextKey || key === 'ArrowRight') {
    return (clamped + 1) % count;
  }
  if (key === prevKey || key === 'ArrowLeft') {
    return (clamped - 1 + count) % count;
  }
  switch (key) {
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

export interface TabElementLike {
  classList: {
    toggle(token: string, force?: boolean): boolean;
    contains?(token: string): boolean;
  };
  setAttribute(name: string, value: string): void;
  getAttribute?(name: string): string | null;
  hasAttribute?(name: string): boolean;
  tabIndex: number;
  disabled?: boolean;
  hidden?: boolean | 'until-found';
  focus(): void;
  click(): void;
}

/**
 * Returns true iff a tab element is enabled and visible (not disabled,
 * `aria-disabled="true"`, `hidden`, `aria-hidden="true"`, `.hidden`, or
 * CSS-hidden via `display: none` / `visibility: hidden` on itself or an ancestor).
 */
export function isRovingTabAvailable(tab: TabElementLike | null | undefined): boolean {
  if (!tab) return false;
  if (tab.disabled || tab.hidden) return false;
  if (typeof tab.getAttribute === 'function') {
    if (tab.getAttribute('aria-disabled') === 'true') return false;
    if (tab.getAttribute('aria-hidden') === 'true') return false;
    const hiddenAttr = tab.getAttribute('hidden');
    if (hiddenAttr !== null && hiddenAttr !== undefined) return false;
  }
  if (typeof tab.hasAttribute === 'function') {
    if (tab.hasAttribute('hidden') || tab.hasAttribute('disabled') || tab.hasAttribute('inert')) {
      return false;
    }
  }
  if (typeof tab.classList?.contains === 'function' && tab.classList.contains('hidden')) {
    return false;
  }
  if (typeof Element !== 'undefined' && tab instanceof Element) {
    if (tab.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    let elVisibility = '';
    if (
      tab.isConnected &&
      typeof window !== 'undefined' &&
      typeof window.getComputedStyle === 'function'
    ) {
      try {
        const selfCs = window.getComputedStyle(tab);
        if (
          selfCs.display === 'none' ||
          selfCs.visibility === 'hidden' ||
          selfCs.visibility === 'collapse'
        ) {
          return false;
        }
        elVisibility = selfCs.visibility;
      } catch {
        // ignore getComputedStyle errors in partial DOM shims
      }
    }
    let cur: Element | null = tab;
    while (cur) {
      const htmlEl = cur as HTMLElement & { inert?: boolean };
      if (htmlEl.hidden || htmlEl.inert) return false;
      if (htmlEl.style?.display === 'none') return false;
      if (
        cur === tab &&
        (htmlEl.style?.visibility === 'hidden' || htmlEl.style?.visibility === 'collapse')
      ) {
        return false;
      }
      if (
        cur !== tab &&
        (htmlEl.style?.visibility === 'hidden' || htmlEl.style?.visibility === 'collapse') &&
        elVisibility !== 'visible'
      ) {
        return false;
      }
      if (
        cur !== tab &&
        cur.isConnected &&
        typeof window !== 'undefined' &&
        typeof window.getComputedStyle === 'function'
      ) {
        try {
          const cs = window.getComputedStyle(cur);
          if (cs.display === 'none') return false;
          if (
            (cs.visibility === 'hidden' || cs.visibility === 'collapse') &&
            elVisibility !== 'visible'
          ) {
            return false;
          }
        } catch {
          // ignore getComputedStyle errors in partial DOM shims
        }
      }
      cur = cur.parentElement;
    }
  }
  return true;
}

/**
 * Synchronize `.active`, `aria-selected`, and roving `tabIndex` (0 vs -1)
 * across all tabs in a tablist, ensuring hidden or disabled tabs never receive `tabindex="0"`.
 */
export function syncRovingTablistState<T extends TabElementLike>(
  tabs: readonly T[],
  isSelected: (tab: T, index: number) => boolean,
): void {
  let hasActive = false;
  let firstAvailableIdx = -1;
  for (let i = 0; i < tabs.length; i++) {
    const available = isRovingTabAvailable(tabs[i]);
    if (available && firstAvailableIdx < 0) {
      firstAvailableIdx = i;
    }
    const active = available && isSelected(tabs[i], i);
    if (active) hasActive = true;
    tabs[i].classList.toggle('active', active);
    tabs[i].setAttribute('aria-selected', String(active));
    tabs[i].tabIndex = active ? 0 : -1;
    tabs[i].setAttribute('tabindex', active ? '0' : '-1');
  }
  if (!hasActive && firstAvailableIdx >= 0) {
    tabs[firstAvailableIdx].tabIndex = 0;
    tabs[firstAvailableIdx].setAttribute('tabindex', '0');
  }
}

/**
 * Handle a keydown event on a horizontal tablist.
 * Returns the newly focused/activated tab index, or `null` if unhandled.
 */
export function handleRovingTablistKeydown<T extends TabElementLike>(
  tabs: readonly T[],
  currentTab: T | null,
  event: {
    key: string;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    defaultPrevented?: boolean;
    preventDefault(): void;
    stopPropagation(): void;
  },
  orientation: 'horizontal' | 'vertical' = 'horizontal',
): number | null {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }
  const enabledTabs = tabs.filter((t) => isRovingTabAvailable(t));
  if (enabledTabs.length <= 1 || !currentTab) return null;
  const idx = enabledTabs.indexOf(currentTab);
  if (idx < 0) return null;
  const nextIdx = resolveRovingTabIndex(idx, enabledTabs.length, event.key, orientation);
  if (nextIdx === null) return null;
  event.preventDefault();
  event.stopPropagation();
  const target = enabledTabs[nextIdx];
  syncRovingTablistState(tabs, (t) => t === target);
  target.focus();
  target.click();
  return tabs.indexOf(target);
}

function getOwnedTabs(tablistEl: HTMLElement, tabSelector: string): HTMLButtonElement[] {
  return Array.from(tablistEl.querySelectorAll<HTMLButtonElement>(tabSelector)).filter(
    (tab) => typeof tab.closest !== 'function' || tab.closest('[role="tablist"]') === tablistEl,
  );
}

/**
 * Bind WAI-ARIA roving tabindex keyboard navigation to a tablist element.
 */
export function bindRovingTablist(
  tablistEl: HTMLElement | null,
  tabSelector = '[role="tab"]',
): () => void {
  if (!tablistEl) return () => {};
  const orientation =
    tablistEl.getAttribute('aria-orientation') === 'vertical' ? 'vertical' : 'horizontal';
  const onKeyDown = (ev: KeyboardEvent) => {
    const target = ev.target instanceof Element ? ev.target.closest<HTMLButtonElement>(tabSelector) : null;
    if (!target || !tablistEl.contains(target)) return;
    if (typeof target.closest === 'function' && target.closest('[role="tablist"]') !== tablistEl) {
      return;
    }
    const tabs = getOwnedTabs(tablistEl, tabSelector);
    handleRovingTablistKeydown(tabs, target, ev, orientation);
  };
  tablistEl.addEventListener?.('keydown', onKeyDown);
  return () => {
    tablistEl.removeEventListener?.('keydown', onKeyDown);
  };
}

/**
 * Install a single document-level delegated WAI-ARIA roving tablist handler covering
 * all `[role="tablist"]` containers across studio dialogs and science/toolkit modals.
 * Respects `ev.defaultPrevented` so tablists with explicit local `bindRovingTablist()`
 * bindings are never handled twice.
 */
export function installDelegatedRovingTablist(
  root: Document | HTMLElement = document,
): () => void {
  const onKeyDown = (ev: Event) => {
    const kev = ev as KeyboardEvent;
    if (kev.defaultPrevented) return;
    const target = kev.target instanceof Element ? kev.target.closest<HTMLButtonElement>('[role="tab"]') : null;
    if (!target) return;
    const tablist = target.closest<HTMLElement>('[role="tablist"]');
    if (!tablist) return;
    const tabs = getOwnedTabs(tablist, '[role="tab"]');
    const orientation =
      tablist.getAttribute('aria-orientation') === 'vertical' ? 'vertical' : 'horizontal';
    handleRovingTablistKeydown(tabs, target, kev, orientation);
  };

  const onFocusIn = (ev: Event) => {
    const target = ev.target instanceof Element ? ev.target.closest<HTMLButtonElement>('[role="tab"]') : null;
    if (!target) return;
    const tablist = target.closest<HTMLElement>('[role="tablist"]');
    if (!tablist) return;
    const tabs = getOwnedTabs(tablist, '[role="tab"]');
    if (tabs.length <= 1) return;
    const availableIndices: number[] = [];
    for (let i = 0; i < tabs.length; i++) {
      if (isRovingTabAvailable(tabs[i])) availableIndices.push(i);
    }
    const isTabStopZero = (t: HTMLButtonElement): boolean =>
      t.getAttribute('tabindex') === '0' || (!t.hasAttribute('tabindex') && t.tabIndex === 0);
    const zeroCount = tabs.filter(isTabStopZero).length;
    const expectedZeroCount = availableIndices.length > 0 ? 1 : 0;
    const hasInvalidZero = tabs.some(
      (t, i) => isTabStopZero(t) && !availableIndices.includes(i),
    );
    const activeIdx = availableIndices.find(
      (i) =>
        tabs[i].getAttribute('aria-selected') === 'true' ||
        tabs[i].classList.contains('active') ||
        tabs[i].classList.contains('is-active'),
    );
    const selectedMismatch =
      activeIdx !== undefined && tabs[activeIdx].getAttribute('tabindex') !== '0';
    if (zeroCount !== expectedZeroCount || hasInvalidZero || selectedMismatch) {
      const selectedIdx = activeIdx ?? availableIndices[0] ?? -1;
      for (let i = 0; i < tabs.length; i++) {
        const isFocusTarget = i === selectedIdx;
        tabs[i].tabIndex = isFocusTarget ? 0 : -1;
        tabs[i].setAttribute('tabindex', isFocusTarget ? '0' : '-1');
      }
    }
  };

  root.addEventListener('keydown', onKeyDown);
  root.addEventListener('focusin', onFocusIn);
  return () => {
    root.removeEventListener('keydown', onKeyDown);
    root.removeEventListener('focusin', onFocusIn);
  };
}
