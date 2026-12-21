/**
 * Lightweight sliding-pill active indicator helper for segmented controls,
 * axis toggles, category chips, and sub-view tabs.
 *
 * Measures the active button relative to its scroll container and positions
 * a dedicated `.cgs-swipe-pill-indicator` span with smooth spring transforms
 * (instant under prefers-reduced-motion via CSS).
 */

interface TrackState {
  activeEl: HTMLElement | null;
  ro: ResizeObserver;
}

const trackObservers = new WeakMap<HTMLElement, TrackState>();

function positionIndicator(container: HTMLElement, activeEl: HTMLElement | null): void {
  let indicator = container.querySelector<HTMLElement>(':scope > .cgs-swipe-pill-indicator');
  if (!indicator) {
    if (typeof document === 'undefined') return;
    indicator = document.createElement('span');
    indicator.className = 'cgs-swipe-pill-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    container.prepend(indicator);
  }

  if (!activeEl || activeEl === indicator || !container.contains(activeEl)) {
    indicator.style.opacity = '0';
    return;
  }

  const left = activeEl.offsetLeft;
  const top = activeEl.offsetTop;
  const width = activeEl.offsetWidth;
  const height = activeEl.offsetHeight;

  if (
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    indicator.style.opacity = '0';
    return;
  }

  indicator.style.opacity = '1';
  indicator.style.width = `${width}px`;
  indicator.style.height = `${height}px`;
  indicator.style.transform = `translate3d(${left}px, ${top}px, 0)`;
}

export function disconnectSwipePillIndicator(container: HTMLElement | null | undefined): void {
  if (!container) return;
  const existing = trackObservers.get(container);
  if (existing) {
    existing.ro.disconnect();
    existing.activeEl = null;
    trackObservers.delete(container);
  }
}

export function syncSwipePillIndicator(
  container: HTMLElement | null | undefined,
  activeEl: HTMLElement | null | undefined,
): void {
  if (!container) return;
  const target = activeEl ?? null;
  positionIndicator(container, target);

  if (typeof ResizeObserver !== 'undefined') {
    const existing = trackObservers.get(container);
    if (existing) {
      existing.activeEl = target;
    } else {
      const state: TrackState = {
        activeEl: target,
        ro: new ResizeObserver(() => {
          if (trackObservers.get(container) !== state) {
            state.ro.disconnect();
            state.activeEl = null;
            return;
          }
          if (!container.isConnected) {
            state.ro.disconnect();
            state.activeEl = null;
            trackObservers.delete(container);
            return;
          }
          positionIndicator(container, state.activeEl);
        }),
      };
      state.ro.observe(container);
      trackObservers.set(container, state);
    }
  }
}
