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
    defaultPrevented?: boolean;
    preventDefault(): void;
    stopPropagation(): void;
  },
  orientation: 'horizontal' | 'vertical' = 'horizontal',
): number | null {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }
  const enabledTabs = tabs.filter((t) => !t.disabled && !t.hidden);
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
    const tabs = Array.from(tablistEl.querySelectorAll<HTMLButtonElement>(tabSelector));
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
    const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const orientation =
      tablist.getAttribute('aria-orientation') === 'vertical' ? 'vertical' : 'horizontal';
    handleRovingTablistKeydown(tabs, target, kev, orientation);
  };

  const onFocusIn = (ev: Event) => {
    const target = ev.target instanceof Element ? ev.target.closest<HTMLButtonElement>('[role="tab"]') : null;
    if (!target) return;
    const tablist = target.closest<HTMLElement>('[role="tablist"]');
    if (!tablist) return;
    const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    if (tabs.length <= 1) return;
    const anyNegative = tabs.some((t) => t.getAttribute('tabindex') === '-1');
    if (!anyNegative) {
      const activeIdx = tabs.findIndex(
        (t) =>
          t.getAttribute('aria-selected') === 'true' ||
          t.classList.contains('active') ||
          t.classList.contains('is-active'),
      );
      const selectedIdx = activeIdx >= 0 ? activeIdx : 0;
      for (let i = 0; i < tabs.length; i++) {
        tabs[i].tabIndex = i === selectedIdx ? 0 : -1;
        tabs[i].setAttribute('tabindex', i === selectedIdx ? '0' : '-1');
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
