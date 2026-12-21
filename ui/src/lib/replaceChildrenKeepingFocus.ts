interface SavedSelection {
  start: number;
  end: number;
  direction?: 'forward' | 'backward' | 'none';
}

function captureSelection(el: HTMLElement): SavedSelection | null {
  try {
    const input = el as HTMLInputElement;
    if (
      typeof input.selectionStart === 'number' &&
      Number.isFinite(input.selectionStart) &&
      typeof input.selectionEnd === 'number' &&
      Number.isFinite(input.selectionEnd)
    ) {
      const direction =
        input.selectionDirection === 'forward' ||
        input.selectionDirection === 'backward' ||
        input.selectionDirection === 'none'
          ? input.selectionDirection
          : undefined;
      return { start: input.selectionStart, end: input.selectionEnd, direction };
    }
  } catch {
    // non-text input types throw InvalidStateError on selectionStart/End
  }
  return null;
}

function restoreSelection(el: HTMLElement, selection: SavedSelection): void {
  try {
    const input = el as HTMLInputElement;
    if (typeof input.setSelectionRange !== 'function') return;
    if (!Number.isFinite(selection.start) || !Number.isFinite(selection.end)) return;
    const maxLen = typeof input.value === 'string' ? input.value.length : Math.max(selection.start, selection.end);
    const start = Math.min(Math.max(0, selection.start), maxLen);
    const end = Math.min(Math.max(start, selection.end), maxLen);
    input.setSelectionRange(start, end, selection.direction);
  } catch {
    // element does not support selection restoration
  }
}

function readFiniteScroll(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function readScrollOffset(container: HTMLElement, prop: 'scrollTop' | 'scrollLeft'): number | null {
  try {
    return readFiniteScroll(container[prop]);
  } catch {
    return null;
  }
}

function writeScrollOffset(
  container: HTMLElement,
  prop: 'scrollTop' | 'scrollLeft',
  value: number | null,
): void {
  if (value === null) return;
  try {
    if (container[prop] !== value) {
      container[prop] = value;
    }
  } catch {
    // ignore read-only or throwing scroll offset
  }
}

/**
 * Replace `container`'s children and, if focus was on a child carrying `attr`, move focus to the
 * new child with the same `attr` value, so a re-render does not drop focus to <body> (WCAG 2.4.3).
 */
export function replaceChildrenKeepingFocus(container: HTMLElement, next: Node, attr: string): void {
  if (!container) return;

  const canTrackFocus = typeof attr === 'string' && attr.trim().length > 0;
  let id: string | null = null;
  let savedSelection: SavedSelection | null = null;
  if (canTrackFocus) {
    try {
      const doc = container.ownerDocument ?? (typeof document !== 'undefined' ? document : undefined);
      const active = doc?.activeElement as HTMLElement | null | undefined;
      if (
        active &&
        active.isConnected !== false &&
        container.isConnected !== false &&
        typeof container.contains === 'function' &&
        container.contains(active) &&
        typeof active.getAttribute === 'function'
      ) {
        id = active.getAttribute(attr);
        if (id !== null) {
          savedSelection = captureSelection(active);
        }
      }
    } catch {
      id = null;
      savedSelection = null;
    }
  }

  const savedScrollTop = readScrollOffset(container, 'scrollTop');
  const savedScrollLeft = readScrollOffset(container, 'scrollLeft');

  const hasNext = next !== null && next !== undefined;
  if (typeof container.replaceChildren === 'function') {
    if (hasNext) container.replaceChildren(next);
    else container.replaceChildren();
  } else {
    container.innerHTML = '';
    if (hasNext && typeof container.appendChild === 'function') {
      container.appendChild(next);
    }
  }

  if (hasNext && id !== null && typeof container.querySelectorAll === 'function') {
    let match: HTMLElement | undefined;
    try {
      match = Array.from(container.querySelectorAll<HTMLElement>(`[${attr}]`)).find(
        (el) => el && typeof el.getAttribute === 'function' && el.getAttribute(attr) === id,
      );
    } catch {
      match = undefined;
    }
    if (match && match.isConnected !== false && container.isConnected !== false) {
      if (typeof match.focus === 'function') {
        try {
          match.focus({ preventScroll: true });
        } catch {
          // ignore unfocusable/detached target
        }
      }
      if (savedSelection !== null) {
        restoreSelection(match, savedSelection);
      }
    }
  }

  writeScrollOffset(container, 'scrollTop', savedScrollTop);
  writeScrollOffset(container, 'scrollLeft', savedScrollLeft);
}
