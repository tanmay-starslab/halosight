/**
 * Replace `container`'s children and, if focus was on a child carrying `attr`, move focus to the
 * new child with the same `attr` value, so a re-render does not drop focus to <body> (WCAG 2.4.3).
 */
export function replaceChildrenKeepingFocus(container: HTMLElement, next: Node, attr: string): void {
  const doc = container.ownerDocument ?? (typeof document !== 'undefined' ? document : undefined);
  const active = doc?.activeElement as HTMLElement | null | undefined;
  const id = active && container.contains(active) ? active.getAttribute(attr) : null;
  if (typeof container.replaceChildren === 'function') {
    container.replaceChildren(next);
  } else {
    container.innerHTML = '';
    container.appendChild(next);
  }
  if (id === null) return;
  const match = Array.from(container.querySelectorAll<HTMLElement>(`[${attr}]`)).find(
    (el) => el.getAttribute(attr) === id,
  );
  match?.focus({ preventScroll: true });
}
