import { noteToastForFeedback } from './feedbackToastLog';
import { setInlineParts } from './inlineParts';
export interface ToastControllerOptions {
  /** Dynamic CSS loader; must resolve when toast stylesheet is active. */
  loadCss?: () => Promise<unknown>;
  /** Auto-dismiss delay in milliseconds (default: 2400). */
  durationMs?: number;
  /** Maximum concurrent stacked toast notifications (default: 3). */
  maxVisible?: number;
}

interface ActiveToastEntry {
  el: HTMLElement;
  timer: number | null;
}

const DEFAULT_TOAST_DURATION_MS = 2400;
const DEFAULT_MAX_VISIBLE_TOASTS = 3;
const TOAST_STACK_STEP_PX = 44;

/**
 * Creates a toast notification function mounted under `root`.
 * Defers visibility until `loadCss` resolves (preventing unstyled in-flow layout shifts
 * if lazy CSS fails to load) and stacks concurrent notifications up to `maxVisible`.
 */
/** Sub-line: plain text, or separate items laid out with spacing. */
export type ToastSub = string | readonly string[];

export function createToastController(
  root: HTMLElement,
  options: ToastControllerOptions = {},
): (message: string, sub?: ToastSub) => void {
  const durationMs = Math.max(100, options.durationMs ?? DEFAULT_TOAST_DURATION_MS);
  const maxVisible = Math.max(1, Math.floor(options.maxVisible ?? DEFAULT_MAX_VISIBLE_TOASTS));
  const loadCss = options.loadCss ?? (() => Promise.resolve());

  let toastCssLoaded = false;
  let toastCssPromise: Promise<boolean> | null = null;
  const activeToasts: ActiveToastEntry[] = [];

  const syncOffsets = () => {
    for (let i = 0; i < activeToasts.length; i += 1) {
      const offsetPx = i * TOAST_STACK_STEP_PX;
      activeToasts[i].el.style.setProperty('--cgs-toast-offset', `${offsetPx}px`);
    }
  };

  const dismissEntry = (entry: ActiveToastEntry) => {
    if (entry.timer !== null) {
      window.clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.el.classList.remove('visible');
    const idx = activeToasts.indexOf(entry);
    if (idx !== -1) {
      activeToasts.splice(idx, 1);
    }
    entry.el.remove();
    syncOffsets();
  };

  const showNow = (message: string, sub?: ToastSub) => {
    while (activeToasts.length >= maxVisible) {
      const oldest = activeToasts[0];
      if (!oldest) break;
      dismissEntry(oldest);
    }

    const toastEl = document.createElement('div');
    toastEl.className = 'cgs-toast';
    toastEl.setAttribute('role', 'status');
    toastEl.setAttribute('aria-live', 'polite');
    toastEl.setAttribute('aria-atomic', 'true');

    const dot = document.createElement('span');
    dot.className = 'cgs-toast-dot';
    dot.setAttribute('aria-hidden', 'true');
    const mainSpan = document.createElement('span');
    mainSpan.className = 'cgs-toast-text';
    mainSpan.textContent = message;
    toastEl.append(dot, mainSpan);
    if (sub) {
      const subSpan = document.createElement('span');
      subSpan.className = 'cgs-toast-sub mono';
      if (typeof sub === 'string') subSpan.textContent = sub;
      else setInlineParts(subSpan, sub);
      toastEl.appendChild(subSpan);
    }

    const entry: ActiveToastEntry = { el: toastEl, timer: null };
    activeToasts.push(entry);
    syncOffsets();
    root.appendChild(toastEl);
    toastEl.classList.add('visible');

    entry.timer = window.setTimeout(() => {
      dismissEntry(entry);
    }, durationMs);
  };

  return (message: string, sub?: ToastSub) => {
    noteToastForFeedback(message, sub);
    if (toastCssLoaded) {
      showNow(message, sub);
      return;
    }
    if (!toastCssPromise) {
      toastCssPromise = loadCss()
        .then(() => {
          toastCssLoaded = true;
          toastCssPromise = null;
          return true;
        })
        .catch(() => {
          toastCssLoaded = false;
          toastCssPromise = null;
          return false;
        });
    }
    void toastCssPromise.then((loaded) => {
      if (!loaded || !toastCssLoaded) return;
      showNow(message, sub);
    });
  };
}
