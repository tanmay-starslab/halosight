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
  if (typeof container.querySelector !== 'function') return;
  let indicator = container.querySelector<HTMLElement>(':scope > .cgs-swipe-pill-indicator');
  if (!indicator) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
    indicator = document.createElement('span');
    indicator.className = 'cgs-swipe-pill-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    if (typeof container.prepend === 'function') container.prepend(indicator);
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
    existing.activeEl = null;
    trackObservers.delete(container);
    try {
      existing.ro.disconnect();
    } catch {
      // ignore observer cleanup errors
    }
  }
}

export function syncSwipePillIndicator(
  container: HTMLElement | null | undefined,
  activeEl: HTMLElement | null | undefined,
): void {
  if (!container) return;
  const target = activeEl ?? null;
  positionIndicator(container, target);

  const existing = trackObservers.get(container);
  if (existing) {
    existing.activeEl = target;
    return;
  }

  if (typeof ResizeObserver === 'function') {
    let state: TrackState | null = null;
    try {
      const ro = new ResizeObserver(() => {
        if (!state) return;
        if (trackObservers.get(container) !== state) {
          state.activeEl = null;
          try {
            state.ro.disconnect();
          } catch {
            // ignore observer cleanup errors
          }
          return;
        }
        if (!container.isConnected) {
          state.activeEl = null;
          trackObservers.delete(container);
          try {
            state.ro.disconnect();
          } catch {
            // ignore observer cleanup errors
          }
          return;
        }
        positionIndicator(container, state.activeEl);
      });
      state = { activeEl: target, ro };
      trackObservers.set(container, state);
      ro.observe(container);
    } catch {
      if (state && trackObservers.get(container) === state) {
        trackObservers.delete(container);
        state.activeEl = null;
      }
      try {
        state?.ro.disconnect();
      } catch {
        // ignore observer cleanup errors
      }
    }
  }
}
