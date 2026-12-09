/**
 * Owner rule: no separator characters between UI items. Short status lines render each
 * item as its own span, and the `.cgs-parts` gap does the separating.
 */
export function setInlineParts(el: HTMLElement, parts: readonly (string | null | undefined | false)[]): void {
  const items = parts.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
  el.classList?.add('cgs-parts');
  // shortcut: hosts without element children (unit-test stubs) get the spaced plain text.
  if (typeof el.replaceChildren !== 'function' || typeof document === 'undefined') {
    el.textContent = joinInlineParts(items);
    return;
  }
  el.replaceChildren(
    ...items.map((p) => {
      const span = document.createElement('span');
      span.textContent = p;
      return span;
    }),
  );
}

/** Plain-text form of the same parts for aria-labels, exports and canvas strings. */
export function joinInlineParts(parts: readonly (string | null | undefined | false)[], gap = '   '): string {
  return parts.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).join(gap);
}
