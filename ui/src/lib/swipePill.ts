/**
 * Lightweight sliding-pill active indicator helper for segmented controls,
 * axis toggles, category chips, and sub-view tabs.
 *
 * Measures the active button relative to its scroll container and positions
 * a dedicated `.cgs-swipe-pill-indicator` span with smooth spring transforms
 * (instant under prefers-reduced-motion via CSS).
 */

export function syncSwipePillIndicator(
  container: HTMLElement | null | undefined,
  activeEl: HTMLElement | null | undefined,
): void {
  if (!container) return;
  let indicator = container.querySelector<HTMLElement>(':scope > .cgs-swipe-pill-indicator');
  if (!indicator) {
    indicator = document.createElement('span');
    indicator.className = 'cgs-swipe-pill-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    container.prepend(indicator);
  }

  if (!activeEl || !container.contains(activeEl)) {
    indicator.style.opacity = '0';
    return;
  }

  const left = activeEl.offsetLeft;
  const top = activeEl.offsetTop;
  const width = activeEl.offsetWidth;
  const height = activeEl.offsetHeight;

  if (width <= 0 || height <= 0) {
    indicator.style.opacity = '0';
    return;
  }

  indicator.style.opacity = '1';
  indicator.style.width = `${width}px`;
  indicator.style.height = `${height}px`;
  indicator.style.transform = `translate3d(${left}px, ${top}px, 0)`;
}
