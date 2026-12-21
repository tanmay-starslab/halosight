const INLINE_PARTS_FRAGMENT_THRESHOLD = 1024;

function normalizeInlineParts(parts: readonly (string | null | undefined | false)[]): string[] {
  if (!Array.isArray(parts)) return [];
  const items: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i];
    if (typeof p === 'string' && p.trim().length > 0) {
      items.push(p);
    }
  }
  return items;
}

/**
 * Owner rule: no separator characters between UI items. Short status lines render each
 * item as its own span, and the `.cgs-parts` gap does the separating.
 */
export function setInlineParts(el: HTMLElement, parts: readonly (string | null | undefined | false)[]): void {
  if (!el || typeof el !== 'object') return;
  const items = normalizeInlineParts(parts);
  if (typeof el.classList?.add === 'function') {
    el.classList.add('cgs-parts');
  }
  // shortcut: hosts without element children (unit-test stubs) get the spaced plain text.
  if (
    typeof el.replaceChildren !== 'function' ||
    typeof document === 'undefined' ||
    typeof document.createElement !== 'function' ||
    typeof document.createTextNode !== 'function'
  ) {
    el.textContent = joinInlineParts(items);
    return;
  }
  // Anonymous text-only spans prevent HTML/XSS injection and never create duplicate DOM IDs.
  // A plain space between spans keeps textContent readable for screen readers and copy;
  // flex layout drops whitespace-only runs, so only the CSS gap shows.
  if (items.length === 0) {
    el.replaceChildren();
    return;
  }
  if (items.length > INLINE_PARTS_FRAGMENT_THRESHOLD && typeof document.createDocumentFragment === 'function') {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < items.length; i += 1) {
      if (i > 0) frag.appendChild(document.createTextNode(' '));
      const span = document.createElement('span');
      span.textContent = items[i];
      frag.appendChild(span);
    }
    el.replaceChildren(frag);
    return;
  }
  const nodes: Node[] = [];
  for (let i = 0; i < items.length; i += 1) {
    if (i > 0) nodes.push(document.createTextNode(' '));
    const span = document.createElement('span');
    span.textContent = items[i];
    nodes.push(span);
  }
  el.replaceChildren(...nodes);
}

/** Plain-text form of the same parts for aria-labels, exports and canvas strings. */
export function joinInlineParts(parts: readonly (string | null | undefined | false)[], gap = '   '): string {
  const safeGap = typeof gap === 'string' ? gap : '   ';
  return normalizeInlineParts(parts).join(safeGap);
}
