/**
 * WAI-ARIA horizontal tablist helper with roving tabindex and
 * ArrowLeft / ArrowRight / Home / End keyboard navigation (WCAG 2.2 AA).
 */

export type RovingTabKey = 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End';

/**
 * Resolve the next tab index for a horizontal WAI-ARIA tablist.
 * Returns `null` if `key` is not a tablist navigation key or `count <= 0`.
 */
export function resolveRovingTabIndex(
  currentIndex: number,
  count: number,
  key: string,
): number | null {
  if (count <= 0) return null;
  const clamped = ((currentIndex % count) + count) % count;
  switch (key) {
    case 'ArrowRight':
      return (clamped + 1) % count;
    case 'ArrowLeft':
      return (clamped - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

export interface TabElementLike {
  classList: { toggle(token: string, force?: boolean): boolean };
  setAttribute(name: string, value: string): void;
  tabIndex: number;
  disabled?: boolean;
  hidden?: boolean;
  focus(): void;
  click(): void;
}

/**
 * Synchronize `.active`, `aria-selected`, and roving `tabIndex` (0 vs -1)
 * across all tabs in a tablist.
 */
export function syncRovingTablistState<T extends TabElementLike>(
  tabs: readonly T[],
  isSelected: (tab: T, index: number) => boolean,
): void {
  let hasActive = false;
  for (let i = 0; i < tabs.length; i++) {
    const active = isSelected(tabs[i], i);
    if (active) hasActive = true;
    tabs[i].classList.toggle('active', active);
    tabs[i].setAttribute('aria-selected', String(active));
    tabs[i].tabIndex = active ? 0 : -1;
    tabs[i].setAttribute('tabindex', active ? '0' : '-1');
  }
  if (!hasActive && tabs.length > 0) {
    tabs[0].tabIndex = 0;
    tabs[0].setAttribute('tabindex', '0');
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
    preventDefault(): void;
    stopPropagation(): void;
  },
): number | null {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  const enabledTabs = tabs.filter((t) => !t.disabled && !t.hidden);
  if (enabledTabs.length <= 1 || !currentTab) return null;
  const idx = enabledTabs.indexOf(currentTab);
  if (idx < 0) return null;
  const nextIdx = resolveRovingTabIndex(idx, enabledTabs.length, event.key);
  if (nextIdx === null) return null;
  event.preventDefault();
  event.stopPropagation();
  const target = enabledTabs[nextIdx];
  syncRovingTablistState(tabs, (t) => t === target);
  target.focus();
  target.click();
  return tabs.indexOf(target);
}

/**
 * Bind WAI-ARIA roving tabindex keyboard navigation to a tablist element.
 */
export function bindRovingTablist(
  tablistEl: HTMLElement | null,
  tabSelector = '[role="tab"]',
): () => void {
  if (!tablistEl) return () => {};
  const onKeyDown = (ev: KeyboardEvent) => {
    const target = ev.target instanceof Element ? ev.target.closest<HTMLButtonElement>(tabSelector) : null;
    if (!target || !tablistEl.contains(target)) return;
    const tabs = Array.from(tablistEl.querySelectorAll<HTMLButtonElement>(tabSelector));
    handleRovingTablistKeydown(tabs, target, ev);
  };
  tablistEl.addEventListener('keydown', onKeyDown);
  return () => {
    tablistEl.removeEventListener('keydown', onKeyDown);
  };
}
