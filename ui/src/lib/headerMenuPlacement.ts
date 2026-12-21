/** Offset of `.menu-dropdown` below its trigger's top edge (matches `top: 34px` in top-header-menu-dropdown.css). */
const DROPDOWN_TOP_OFFSET = 34;
const EDGE_GAP = 8;
const MIN_DROPDOWN_MAX_HEIGHT = 80;

type Placeable = Pick<HTMLElement, 'offsetWidth'> & {
  style: Pick<CSSStyleDeclaration, 'position' | 'top' | 'left'> & {
    maxWidth?: string;
    maxHeight?: string;
  };
};

function readWindowInnerHeight(): number | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    return Number.isFinite(window.innerHeight) && window.innerHeight > 0
      ? window.innerHeight
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Pin an open header dropdown under its trigger in viewport coordinates. Below 900px the header
 * scrolls sideways (overflow-x: auto), which clips an absolutely positioned dropdown to 40px.
 */
export function pinDropdown(
  dd: Placeable,
  trigger: Pick<HTMLElement, 'getBoundingClientRect'>,
  viewportWidth: number,
  viewportHeight?: number,
): void {
  if (!dd || !dd.style || !trigger || typeof trigger.getBoundingClientRect !== 'function') return;
  const r = trigger.getBoundingClientRect();
  const safeViewportWidth = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 0;
  const safeOffsetWidth =
    Number.isFinite(dd.offsetWidth) && dd.offsetWidth > 0 ? dd.offsetWidth : 0;
  const safeLeft = r && Number.isFinite(r.left) ? r.left : EDGE_GAP;
  const safeTop = r && Number.isFinite(r.top) ? r.top : 0;
  const maxAllowedWidth = Math.max(0, Math.floor(safeViewportWidth - EDGE_GAP * 2));
  const effectiveWidth = Math.min(safeOffsetWidth, maxAllowedWidth);
  const maxLeft = Math.max(EDGE_GAP, Math.floor(safeViewportWidth - effectiveWidth - EDGE_GAP));
  const resolvedHeight =
    viewportHeight !== undefined
      ? Number.isFinite(viewportHeight) && viewportHeight > 0
        ? viewportHeight
        : undefined
      : readWindowInnerHeight();
  const rawTop = Math.max(EDGE_GAP, Math.round(safeTop + DROPDOWN_TOP_OFFSET));
  dd.style.position = 'fixed';
  dd.style.left = `${Math.round(Math.min(Math.max(EDGE_GAP, safeLeft), maxLeft))}px`;
  dd.style.maxWidth = `${maxAllowedWidth}px`;
  if (resolvedHeight !== undefined) {
    const minHeight = Math.min(
      MIN_DROPDOWN_MAX_HEIGHT,
      Math.max(0, Math.floor(resolvedHeight - EDGE_GAP * 2)),
    );
    const maxTop = Math.max(EDGE_GAP, Math.floor(resolvedHeight - EDGE_GAP - minHeight));
    const top = Math.min(rawTop, maxTop);
    dd.style.top = `${top}px`;
    dd.style.maxHeight = `${Math.max(minHeight, Math.floor(resolvedHeight - top - EDGE_GAP))}px`;
  } else {
    dd.style.top = `${rawTop}px`;
    dd.style.maxHeight = '';
  }
}

export function unpinDropdown(dd: Placeable): void {
  if (!dd || !dd.style) return;
  dd.style.position = '';
  dd.style.top = '';
  dd.style.left = '';
  dd.style.maxWidth = '';
  dd.style.maxHeight = '';
}

/** Vertical wheel scrolls an overflowing header sideways; its scrollbar is hidden, so a mouse cannot reach the right end otherwise. */
export function scrollSidewaysOnWheel(
  el: Pick<HTMLElement, 'scrollWidth' | 'clientWidth' | 'scrollLeft'>,
  e: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'preventDefault'>,
): void {
  if (
    !el ||
    !e ||
    typeof e.preventDefault !== 'function' ||
    !Number.isFinite(el.scrollWidth) ||
    !Number.isFinite(el.clientWidth) ||
    !Number.isFinite(el.scrollLeft) ||
    !Number.isFinite(e.deltaX) ||
    !Number.isFinite(e.deltaY)
  ) {
    return;
  }
  if (
    el.clientWidth <= 0 ||
    el.scrollWidth <= el.clientWidth ||
    Math.abs(e.deltaX) >= Math.abs(e.deltaY)
  ) {
    return;
  }
  const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
  el.scrollLeft = Math.min(Math.max(0, el.scrollLeft + e.deltaY), maxScroll);
  e.preventDefault();
}
