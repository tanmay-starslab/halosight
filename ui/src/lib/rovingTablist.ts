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
  if (!Number.isFinite(count) || count <= 0) return null;
  const safeCount = Math.trunc(count);
  if (safeCount <= 0) return null;
  const safeCurrent = Number.isFinite(currentIndex) ? Math.trunc(currentIndex) : 0;
  const clamped = ((safeCurrent % safeCount) + safeCount) % safeCount;
  const nextKey = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight';
  const prevKey = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
  if (key === nextKey || key === 'ArrowRight') {
    return (clamped + 1) % safeCount;
  }
  if (key === prevKey || key === 'ArrowLeft') {
    return (clamped - 1 + safeCount) % safeCount;
  }
  switch (key) {
    case 'Home':
      return 0;
    case 'End':
      return safeCount - 1;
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

function isAttrTrue(el: { getAttribute?(name: string): string | null }, name: string): boolean {
  if (typeof el.getAttribute !== 'function') return false;
  const val = el.getAttribute(name);
  return typeof val === 'string' && val.trim().toLowerCase() === 'true';
}

function hasAttr(el: { getAttribute?(name: string): string | null; hasAttribute?(name: string): boolean }, name: string): boolean {
  if (typeof el.hasAttribute === 'function' && el.hasAttribute(name)) return true;
  if (typeof el.getAttribute === 'function') {
    const val = el.getAttribute(name);
    if (val !== null && val !== undefined) return true;
  }
  return false;
}

/**
 * Returns true iff a tab element is enabled and visible (not disabled,
 * `aria-disabled="true"`, `hidden`, `aria-hidden="true"`, `.hidden`, or
 * CSS-hidden via `display: none` / `visibility: hidden` on itself or an ancestor).
 */
export function isRovingTabAvailable(tab: TabElementLike | null | undefined): boolean {
  if (!tab) return false;
  if (tab.disabled || tab.hidden) return false;
  if (isAttrTrue(tab, 'aria-disabled') || isAttrTrue(tab, 'aria-hidden')) return false;
  if (hasAttr(tab, 'hidden') || hasAttr(tab, 'disabled') || hasAttr(tab, 'inert')) return false;
  if (typeof tab.classList?.contains === 'function' && tab.classList.contains('hidden')) {
    return false;
  }
  if (typeof Element !== 'undefined' && tab instanceof Element) {
    if (
      typeof tab.closest === 'function' &&
      tab.closest('[hidden], [inert], [aria-hidden="true"]')
    ) {
      return false;
    }
    let elVisibility = (tab as HTMLElement).style?.visibility ?? '';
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
        if (selfCs.visibility) elVisibility = selfCs.visibility;
      } catch {
        // ignore getComputedStyle errors in partial DOM shims
      }
    }
    let cur: Element | null = tab;
    while (cur) {
      const htmlEl = cur as HTMLElement & { inert?: boolean };
      if (htmlEl.hidden || htmlEl.inert) return false;
      if (
        isAttrTrue(cur, 'aria-hidden') ||
        hasAttr(cur, 'hidden') ||
        hasAttr(cur, 'inert')
      ) {
        return false;
      }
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
    const tab = tabs[i];
    if (!tab) continue;
    const available = isRovingTabAvailable(tab);
    if (available && firstAvailableIdx < 0) {
      firstAvailableIdx = i;
    }
    const active = available && !hasActive && isSelected(tab, i);
    if (active) hasActive = true;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    tab.setAttribute('tabindex', active ? '0' : '-1');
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
  const hasConnectedElement =
    typeof Element !== 'undefined' && tabs.some((t) => t instanceof Element && t.isConnected);
  const enabledTabs = tabs.filter((t) => {
    if (!isRovingTabAvailable(t)) return false;
    if (hasConnectedElement && t instanceof Element && !t.isConnected) return false;
    return true;
  });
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

function isElementLike(node: EventTarget | null): node is Element {
  return (
    node !== null &&
    typeof node === 'object' &&
    typeof (node as Element).closest === 'function'
  );
}

function isOwnedByTablist(tab: Element, tablistEl: HTMLElement): boolean {
  if (typeof tab.closest !== 'function') return true;
  const closestList = tab.closest('[role="tablist"]');
  if (tablistEl.getAttribute?.('role') === 'tablist') {
    return closestList === tablistEl;
  }
  return !closestList || !tablistEl.contains(closestList);
}

function getOwnedTabs(tablistEl: HTMLElement, tabSelector: string): HTMLButtonElement[] {
  return Array.from(tablistEl.querySelectorAll<HTMLButtonElement>(tabSelector)).filter((tab) =>
    isOwnedByTablist(tab, tablistEl),
  );
}

function resolveTablistOrientation(tablistEl: HTMLElement): 'horizontal' | 'vertical' {
  const raw = tablistEl.getAttribute?.('aria-orientation');
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'vertical'
    ? 'vertical'
    : 'horizontal';
}

function repairRovingTablistTabStops(tablistEl: HTMLElement, tabSelector: string): void {
  const tabs = getOwnedTabs(tablistEl, tabSelector);
  if (tabs.length === 0) return;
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
  const activeIdx =
    availableIndices.find((i) => isAttrTrue(tabs[i], 'aria-selected')) ??
    availableIndices.find(
      (i) =>
        tabs[i].classList.contains('active') || tabs[i].classList.contains('is-active'),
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
}

/**
 * Bind WAI-ARIA roving tabindex keyboard navigation to a tablist element.
 */
export function bindRovingTablist(
  tablistEl: HTMLElement | null,
  tabSelector = '[role="tab"]',
): () => void {
  if (!tablistEl) return () => {};
  let destroyed = false;
  const onKeyDown = (ev: KeyboardEvent) => {
    if (destroyed) return;
    const target = isElementLike(ev.target)
      ? ev.target.closest<HTMLButtonElement>(tabSelector)
      : null;
    if (!target || !tablistEl.contains(target)) return;
    if (!isOwnedByTablist(target, tablistEl)) return;
    const tabs = getOwnedTabs(tablistEl, tabSelector);
    handleRovingTablistKeydown(tabs, target, ev, resolveTablistOrientation(tablistEl));
  };
  const onFocusIn = (ev: FocusEvent) => {
    if (destroyed) return;
    const target = isElementLike(ev.target)
      ? ev.target.closest<HTMLButtonElement>(tabSelector)
      : null;
    if (!target || !tablistEl.contains(target)) return;
    if (!isOwnedByTablist(target, tablistEl)) return;
    repairRovingTablistTabStops(tablistEl, tabSelector);
  };
  tablistEl.addEventListener?.('keydown', onKeyDown);
  tablistEl.addEventListener?.('focusin', onFocusIn);
  return () => {
    if (destroyed) return;
    destroyed = true;
    tablistEl.removeEventListener?.('keydown', onKeyDown);
    tablistEl.removeEventListener?.('focusin', onFocusIn);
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
  if (!root || typeof root.addEventListener !== 'function') return () => {};
  let disposed = false;
  const isDoc = typeof Document !== 'undefined' && root instanceof Document;
  const inScope = (tablist: HTMLElement): boolean =>
    isDoc || typeof (root as Node).contains !== 'function' || root.contains(tablist);

  const onKeyDown = (ev: Event) => {
    if (disposed) return;
    const kev = ev as KeyboardEvent;
    if (kev.defaultPrevented) return;
    const target = isElementLike(kev.target)
      ? kev.target.closest<HTMLButtonElement>('[role="tab"]')
      : null;
    if (!target) return;
    const tablist = target.closest<HTMLElement>('[role="tablist"]');
    if (!tablist || !inScope(tablist)) return;
    const tabs = getOwnedTabs(tablist, '[role="tab"]');
    handleRovingTablistKeydown(tabs, target, kev, resolveTablistOrientation(tablist));
  };

  const onFocusIn = (ev: Event) => {
    if (disposed) return;
    const target = isElementLike(ev.target)
      ? ev.target.closest<HTMLButtonElement>('[role="tab"]')
      : null;
    if (!target) return;
    const tablist = target.closest<HTMLElement>('[role="tablist"]');
    if (!tablist || !inScope(tablist)) return;
    repairRovingTablistTabStops(tablist, '[role="tab"]');
  };

  root.addEventListener('keydown', onKeyDown);
  root.addEventListener('focusin', onFocusIn);
  return () => {
    if (disposed) return;
    disposed = true;
    root.removeEventListener('keydown', onKeyDown);
    root.removeEventListener('focusin', onFocusIn);
  };
}
