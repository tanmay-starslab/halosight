import { noteToastForFeedback } from './feedbackToastLog';
import { setInlineParts } from './inlineParts';
export type ToastTone = 'info' | 'error';

export interface ToastShowOptions {
  /** Use `'error'` for failure notifications that need assertive alert semantics. */
  tone?: ToastTone;
}

export interface ToastControllerOptions {
  /** Dynamic CSS loader; must resolve when toast stylesheet is active. */
  loadCss?: () => Promise<unknown>;
  /** Auto-dismiss delay in milliseconds (default: 2400; error tone defaults to 4000). */
  durationMs?: number;
  /** Maximum concurrent stacked toast notifications (default: 3). */
  maxVisible?: number;
  /** Optional abort signal to clean up active timers and pending loads on unmount. */
  signal?: AbortSignal;
}

export interface ToastController {
  (message: string, sub?: ToastSub, opts?: ToastShowOptions): void;
  dismissAll(): void;
  dispose(): void;
  getActiveCount(): number;
}

interface ActiveToastEntry {
  el: HTMLElement;
  timer: ReturnType<typeof setTimeout> | null;
}

interface PendingToastEntry {
  message: string;
  sub?: ToastSub;
  opts?: ToastShowOptions;
}

const DEFAULT_TOAST_DURATION_MS = 2400;
const DEFAULT_ERROR_TOAST_DURATION_MS = 4000;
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
): ToastController {
  const hasExplicitDuration =
    typeof options.durationMs === 'number' && Number.isFinite(options.durationMs);
  const durationMs = hasExplicitDuration
    ? Math.max(100, options.durationMs!)
    : DEFAULT_TOAST_DURATION_MS;
  const errorDurationMs = hasExplicitDuration
    ? durationMs
    : DEFAULT_ERROR_TOAST_DURATION_MS;
  const maxVisible =
    typeof options.maxVisible === 'number' && Number.isFinite(options.maxVisible)
      ? Math.max(1, Math.floor(options.maxVisible))
      : DEFAULT_MAX_VISIBLE_TOASTS;
  const loadCss = options.loadCss ?? (() => Promise.resolve());

  let toastCssLoaded = false;
  let toastCssPromise: Promise<boolean> | null = null;
  let disposed = false;
  const activeToasts: ActiveToastEntry[] = [];
  const pendingQueue: PendingToastEntry[] = [];

  const syncOffsets = () => {
    for (let i = 0; i < activeToasts.length; i += 1) {
      const offsetPx = i * TOAST_STACK_STEP_PX;
      activeToasts[i].el.style.setProperty('--cgs-toast-offset', `${offsetPx}px`);
    }
  };

  const dismissEntry = (entry: ActiveToastEntry) => {
    if (entry.timer !== null) {
      globalThis.clearTimeout(entry.timer);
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

  const dismissAll = () => {
    pendingQueue.length = 0;
    while (activeToasts.length > 0) {
      const entry = activeToasts[0];
      if (!entry) break;
      dismissEntry(entry);
    }
  };

  const showNow = (message: string, sub?: ToastSub, opts?: ToastShowOptions) => {
    if (disposed) return;
    while (activeToasts.length >= maxVisible) {
      const oldest = activeToasts[0];
      if (!oldest) break;
      dismissEntry(oldest);
    }

    const isError = opts?.tone === 'error';
    const toastEl = document.createElement('div');
    toastEl.className = isError ? 'cgs-toast is-error' : 'cgs-toast';
    toastEl.setAttribute('role', isError ? 'alert' : 'status');
    toastEl.setAttribute('aria-live', isError ? 'assertive' : 'polite');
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

    entry.timer = globalThis.setTimeout(() => {
      dismissEntry(entry);
    }, isError ? errorDurationMs : durationMs);
  };

  const enqueuePending = (entry: PendingToastEntry) => {
    pendingQueue.push(entry);
    while (pendingQueue.length > maxVisible) {
      pendingQueue.shift();
    }
  };

  const onAbort = () => {
    dispose();
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    options.signal?.removeEventListener('abort', onAbort);
    dismissAll();
  };

  if (options.signal) {
    if (options.signal.aborted) {
      disposed = true;
    } else {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  const showToast = (message: string, sub?: ToastSub, opts?: ToastShowOptions) => {
    if (disposed || typeof message !== 'string' || !message.trim()) return;
    noteToastForFeedback(message, sub);
    if (toastCssLoaded) {
      showNow(message, sub, opts);
      return;
    }
    enqueuePending({ message, sub, opts });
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
          pendingQueue.length = 0;
          return false;
        });
      void toastCssPromise.then((loaded) => {
        if (disposed || !loaded || !toastCssLoaded) {
          pendingQueue.length = 0;
          return;
        }
        const batch = pendingQueue.splice(0, pendingQueue.length);
        for (const item of batch) {
          showNow(item.message, item.sub, item.opts);
        }
      });
    }
  };

  return Object.assign(showToast, {
    dismissAll,
    dispose,
    getActiveCount: () => activeToasts.length,
  });
}
