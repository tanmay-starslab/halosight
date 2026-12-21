/** Draggable width for the left rail (`.scale-rail`). Width lives in the CSS variable --cgs-rail-w. */
export const RAIL_WIDTH_KEY = 'cgs.rail.width.v1';
export const RAIL_MIN = 220;
export const RAIL_MAX = 480;
export const RAIL_DEFAULT = 296;
const MAIN_MIN = 520; // the workspace beside the rail keeps at least this much
export const RAIL_RESIZE_MIN_VIEWPORT = 900; // narrower windows use the compact rail and cannot be dragged
const STEP = 16;
const STEP_BIG = 48;

export function clampRailWidth(w: number, viewportWidth: number): number {
  const safeViewport = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 0;
  const max = Math.max(RAIL_MIN, Math.min(RAIL_MAX, safeViewport - MAIN_MIN));
  return Math.max(RAIL_MIN, Math.min(max, Math.round(Number.isFinite(w) ? w : RAIL_DEFAULT)));
}

export function readRailWidth(): number | null {
  try {
    const n = Number(localStorage.getItem(RAIL_WIDTH_KEY));
    return Number.isFinite(n) && n > 0 ? n : null; // missing (null -> 0), corrupt (NaN) and negative all fall back
  } catch {
    return null;
  }
}

function writeRailWidth(w: number | null): void {
  try {
    if (w === null) localStorage.removeItem(RAIL_WIDTH_KEY);
    else localStorage.setItem(RAIL_WIDTH_KEY, String(w));
  } catch {
    // blocked storage: the width still applies for this session
  }
}

export function installRailResize(rail: HTMLElement): () => void {
  if (!rail || typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return () => {};
  }
  const handle = document.createElement('div');
  handle.className = 'rail-resize-handle';
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', 'vertical');
  handle.setAttribute('aria-label', 'Resize left panel');
  handle.setAttribute('aria-valuemin', String(RAIL_MIN));
  handle.tabIndex = 0;
  rail.append(handle);

  // null = never dragged: the stylesheet default applies (296 px, 238 px on laptops), so no inline width is set.
  let width: number | null = readRailWidth();
  const current = () => {
    if (width !== null) return width;
    const rectW = rail.getBoundingClientRect?.()?.width;
    return Number.isFinite(rectW) && rectW > 0 ? Math.round(rectW) : RAIL_DEFAULT;
  };
  let dragging = false;
  let disposed = false;
  let activePointerId: number | null = null;
  let hasCapture = false;
  let dragListenersAttached = false;

  const isMatchingPointer = (ev?: PointerEvent): boolean => {
    if (!ev || activePointerId === null) return true;
    return (
      typeof ev.pointerId !== 'number' ||
      !Number.isFinite(ev.pointerId) ||
      ev.pointerId === activePointerId
    );
  };

  const vw = () =>
    typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0
      ? window.innerWidth
      : 0;
  const enabled = () => vw() >= RAIL_RESIZE_MIN_VIEWPORT;
  const apply = () => {
    if (disposed) return;
    const on = enabled();
    handle.hidden = !on;
    if (!on || width === null) rail.style.removeProperty('--cgs-rail-w');
    if (!on) return;
    const w = clampRailWidth(current(), vw());
    if (width !== null) rail.style.setProperty('--cgs-rail-w', `${w}px`);
    handle.setAttribute('aria-valuemax', String(clampRailWidth(RAIL_MAX, vw())));
    handle.setAttribute('aria-valuenow', String(w));
  };
  const set = (w: number) => {
    if (disposed) return;
    width = clampRailWidth(w, vw());
    apply();
  };
  const save = () => writeRailWidth(width);
  const reset = () => {
    if (disposed || !enabled() || rail.classList.contains('collapsed')) return;
    width = null;
    apply();
    writeRailWidth(null);
  };

  const onWindowBlur = () => end();
  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.hidden) end();
  };
  const onWindowKeyDown = (ev: KeyboardEvent) => {
    if (ev?.key === 'Escape') end();
  };
  const onWindowPointerUp = (ev: PointerEvent) => end(ev);
  const onWindowPointerMove = (ev: PointerEvent) => {
    if (!hasCapture && ev?.target !== handle) onMove(ev);
  };

  const attachDragListeners = () => {
    if (dragListenersAttached) return;
    dragListenersAttached = true;
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('blur', onWindowBlur);
      window.addEventListener('pointermove', onWindowPointerMove);
      window.addEventListener('pointerup', onWindowPointerUp);
      window.addEventListener('pointercancel', onWindowPointerUp);
      window.addEventListener('keydown', onWindowKeyDown, true);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
  };

  const detachDragListeners = () => {
    if (!dragListenersAttached) return;
    dragListenersAttached = false;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerUp);
      window.removeEventListener('keydown', onWindowKeyDown, true);
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };

  const end = (ev?: PointerEvent) => {
    if (!dragging || !isMatchingPointer(ev)) return;
    const pid = activePointerId;
    const shouldRelease = hasCapture && pid !== null;
    dragging = false;
    activePointerId = null;
    hasCapture = false;
    detachDragListeners();
    rail.classList.remove('is-resizing');
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('rail-resizing');
    }
    if (shouldRelease && typeof handle.releasePointerCapture === 'function') {
      try {
        handle.releasePointerCapture(pid);
      } catch {
        // capture already gone
      }
    }
    save(); // once per drag, not per move
  };
  const onDown = (ev: PointerEvent) => {
    if (
      !ev ||
      disposed ||
      dragging ||
      ev.button !== 0 ||
      !enabled() ||
      rail.classList.contains('collapsed')
    ) {
      return;
    }
    dragging = true;
    activePointerId =
      typeof ev.pointerId === 'number' && Number.isFinite(ev.pointerId) ? ev.pointerId : null;
    hasCapture = false;
    attachDragListeners();
    rail.classList.add('is-resizing');
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.add('rail-resizing');
    }
    if (activePointerId !== null && typeof handle.setPointerCapture === 'function') {
      try {
        handle.setPointerCapture(activePointerId);
        hasCapture = true;
      } catch {
        // synthetic pointers may not be capturable; window listeners cover release/move
        hasCapture = false;
      }
    }
    ev.preventDefault?.();
  };
  const onMove = (ev: PointerEvent) => {
    if (!ev || !dragging || disposed || !isMatchingPointer(ev)) return;
    if (!enabled() || rail.classList.contains('collapsed')) {
      end();
      return;
    }
    const left = rail.getBoundingClientRect?.()?.left;
    if (!Number.isFinite(ev.clientX) || !Number.isFinite(left)) return;
    set(ev.clientX - left);
  };
  const onLostCapture = (ev: Event) => {
    if (!isMatchingPointer(ev as PointerEvent)) return;
    hasCapture = false;
    end();
  };
  const onKey = (ev: KeyboardEvent) => {
    if (!ev || disposed || !enabled() || rail.classList.contains('collapsed')) return;
    const step = ev.shiftKey ? STEP_BIG : STEP;
    const cur = clampRailWidth(current(), vw());
    if (ev.key === 'ArrowLeft') set(cur - step);
    else if (ev.key === 'ArrowRight') set(cur + step);
    else if (ev.key === 'Home') set(RAIL_MIN);
    else if (ev.key === 'End') set(RAIL_MAX);
    else if (ev.key === 'Enter') return void (ev.preventDefault(), reset());
    else return;
    ev.preventDefault();
    save();
  };
  const onResize = () => {
    if (disposed) return;
    if (dragging && (!enabled() || rail.classList.contains('collapsed'))) {
      end();
    }
    apply();
  };

  handle.addEventListener('pointerdown', onDown);
  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  handle.addEventListener('lostpointercapture', onLostCapture);
  handle.addEventListener('dblclick', reset);
  handle.addEventListener('keydown', onKey);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', onResize);
  }
  // The default width comes from CSS and changes with the window and the collapse state: keep aria-valuenow true.
  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver === 'function') {
    try {
      ro = new ResizeObserver(onResize);
      ro.observe(rail);
    } catch {
      try {
        ro?.disconnect();
      } catch {
        // ignore observer cleanup errors
      }
      ro = null;
    }
  }
  apply();

  return () => {
    if (disposed) return;
    end();
    detachDragListeners();
    disposed = true;
    handle.removeEventListener('pointerdown', onDown);
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', end);
    handle.removeEventListener('pointercancel', end);
    handle.removeEventListener('lostpointercapture', onLostCapture);
    handle.removeEventListener('dblclick', reset);
    handle.removeEventListener('keydown', onKey);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', onResize);
    }
    if (ro) {
      try {
        ro.disconnect();
      } catch {
        // ignore observer cleanup errors
      }
      ro = null;
    }
    handle.remove();
    rail.style.removeProperty('--cgs-rail-w');
  };
}
