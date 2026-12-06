/** Offset of `.menu-dropdown` below its trigger's top edge (matches `top: 34px` in top-header-menu-dropdown.css). */
const DROPDOWN_TOP_OFFSET = 34;
const EDGE_GAP = 8;

type Placeable = Pick<HTMLElement, 'offsetWidth'> & { style: Pick<CSSStyleDeclaration, 'position' | 'top' | 'left'> };

/**
 * Pin an open header dropdown under its trigger in viewport coordinates. Below 900px the header
 * scrolls sideways (overflow-x: auto), which clips an absolutely positioned dropdown to 40px.
 */
export function pinDropdown(dd: Placeable, trigger: Pick<HTMLElement, 'getBoundingClientRect'>, viewportWidth: number): void {
  const r = trigger.getBoundingClientRect();
  const maxLeft = Math.max(EDGE_GAP, viewportWidth - dd.offsetWidth - EDGE_GAP);
  dd.style.position = 'fixed';
  dd.style.top = `${Math.round(r.top + DROPDOWN_TOP_OFFSET)}px`;
  dd.style.left = `${Math.round(Math.min(Math.max(EDGE_GAP, r.left), maxLeft))}px`;
}

export function unpinDropdown(dd: Placeable): void {
  dd.style.position = '';
  dd.style.top = '';
  dd.style.left = '';
}

/** Vertical wheel scrolls an overflowing header sideways; its scrollbar is hidden, so a mouse cannot reach the right end otherwise. */
export function scrollSidewaysOnWheel(
  el: Pick<HTMLElement, 'scrollWidth' | 'clientWidth' | 'scrollLeft'>,
  e: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'preventDefault'>,
): void {
  if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
  el.scrollLeft += e.deltaY;
  e.preventDefault();
}
