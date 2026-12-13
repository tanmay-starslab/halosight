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
  const max = Math.max(RAIL_MIN, Math.min(RAIL_MAX, viewportWidth - MAIN_MIN));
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
  const current = () => width ?? (Math.round(rail.getBoundingClientRect().width) || RAIL_DEFAULT);
  let dragging = false;

  const vw = () => window.innerWidth;
  const enabled = () => vw() >= RAIL_RESIZE_MIN_VIEWPORT;
  const apply = () => {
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
    width = clampRailWidth(w, vw());
    apply();
  };
  const save = () => writeRailWidth(width);
  const reset = () => {
    width = null;
    apply();
    writeRailWidth(null);
  };

  const end = (ev?: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    rail.classList.remove('is-resizing');
    document.body.classList.remove('rail-resizing');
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
    if (ev.button !== 0 || !enabled() || rail.classList.contains('collapsed')) return;
    dragging = true;
    rail.classList.add('is-resizing');
    document.body.classList.add('rail-resizing');
    try {
      handle.setPointerCapture(ev.pointerId);
    } catch {
      // synthetic pointers may not be capturable
    }
    ev.preventDefault();
  };
  const onMove = (ev: PointerEvent) => {
    if (dragging) set(ev.clientX - rail.getBoundingClientRect().left);
  };
  const onKey = (ev: KeyboardEvent) => {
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
  const onResize = () => apply();

  handle.addEventListener('pointerdown', onDown);
  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  handle.addEventListener('lostpointercapture', () => end());
  handle.addEventListener('dblclick', reset);
  handle.addEventListener('keydown', onKey);
  window.addEventListener('resize', onResize);
  // The default width comes from CSS and changes with the window and the collapse state: keep aria-valuenow true.
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize);
  ro?.observe(rail);
  apply();

  return () => {
    end();
    window.removeEventListener('resize', onResize);
    ro?.disconnect();
    handle.remove();
    rail.style.removeProperty('--cgs-rail-w');
  };
}
