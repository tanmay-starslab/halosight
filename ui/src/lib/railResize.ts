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
    const rectW = rail.getBoundingClientRect().width;
    return Number.isFinite(rectW) && rectW > 0 ? Math.round(rectW) : RAIL_DEFAULT;
  };
  let dragging = false;
  let disposed = false;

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
    if (disposed) return;
    width = null;
    apply();
    writeRailWidth(null);
  };

  const end = (ev?: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    rail.classList.remove('is-resizing');
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('rail-resizing');
    }
    if (ev) {
      try {
        handle.releasePointerCapture(ev.pointerId);
      } catch {
        // capture already gone
      }
    }
    save(); // once per drag, not per move
  };
  const onDown = (ev: PointerEvent) => {
    if (disposed || ev.button !== 0 || !enabled() || rail.classList.contains('collapsed')) return;
    dragging = true;
    rail.classList.add('is-resizing');
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.add('rail-resizing');
    }
    try {
      handle.setPointerCapture(ev.pointerId);
    } catch {
      // synthetic pointers may not be capturable
    }
    ev.preventDefault();
  };
  const onMove = (ev: PointerEvent) => {
    if (dragging && !disposed) set(ev.clientX - rail.getBoundingClientRect().left);
  };
  const onLostCapture = () => end();
  const onKey = (ev: KeyboardEvent) => {
    if (disposed) return;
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
    if (!disposed) apply();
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
