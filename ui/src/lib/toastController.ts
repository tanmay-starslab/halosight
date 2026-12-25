import { noteToastForFeedback } from './feedbackToastLog';
import { setInlineParts } from './inlineParts';
/** `'notice'`: a sentence or two that must be read, so it wraps and stays longer. */
export type ToastTone = 'info' | 'error' | 'notice';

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
  key: string;
  tone: ToastTone;
  timer: ReturnType<typeof setTimeout> | null;
  dismissed: boolean;
}

interface PendingToastEntry {
  key: string;
  message: string;
  sub?: ToastSub;
  opts?: ToastShowOptions;
}

const DEFAULT_TOAST_DURATION_MS = 2400;
const DEFAULT_ERROR_TOAST_DURATION_MS = 4000;
const NOTICE_TOAST_DURATION_MS = 15_000;
const MIN_TOAST_DURATION_MS = 100;
const MAX_TOAST_DURATION_MS = 300_000;
const DEFAULT_MAX_VISIBLE_TOASTS = 3;
const MAX_ALLOWED_VISIBLE_TOASTS = 20;
const MAX_TOAST_MESSAGE_CHARS = 512;
const MAX_TOAST_SUB_CHARS = 512;
const MAX_TOAST_SUB_PARTS = 16;
const MAX_TOAST_SCAN_CHARS = 4096;
const TOAST_STACK_STEP_PX = 44;

function sliceSafe(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  let end = maxLen;
  if (end > 0) {
    const lastCode = text.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

function cleanToastText(raw: string, maxLen: number): string {
  const bounded = sliceSafe(raw, MAX_TOAST_SCAN_CHARS);
  let out = '';
  let inControl = false;
  for (let i = 0; i < bounded.length; i += 1) {
    const code = bounded.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      if (!inControl) {
        out += ' ';
        inControl = true;
      }
    } else {
      out += bounded[i];
      inControl = false;
    }
  }
  const collapsed = out.replace(/\s+/g, ' ').trim();
  return sliceSafe(collapsed, maxLen).trimEnd();
}

function normalizeSub(sub: ToastSub | undefined): ToastSub | undefined {
  if (typeof sub === 'string') {
    const cleaned = cleanToastText(sub, MAX_TOAST_SUB_CHARS);
    return cleaned || undefined;
  }
  if (Array.isArray(sub)) {
    const out: string[] = [];
    const limit = Math.min(sub.length, MAX_TOAST_SUB_PARTS);
    for (let i = 0; i < limit; i += 1) {
      const item: unknown = sub[i];
      if (typeof item === 'string') {
        const cleaned = cleanToastText(item, MAX_TOAST_SUB_CHARS);
        if (cleaned) out.push(cleaned);
      }
    }
    return out.length > 0 ? out : undefined;
  }
  return undefined;
}

function toastTone(opts: ToastShowOptions | undefined): ToastTone {
  const tone = opts && typeof opts === 'object' ? opts.tone : undefined;
  return tone === 'error' || tone === 'notice' ? tone : 'info';
}

function buildToastKey(message: string, sub: ToastSub | undefined, tone: ToastTone): string {
  const subKey = sub === undefined ? null : typeof sub === 'string' ? [sub] : sub;
  return JSON.stringify([tone, message, subKey]);
}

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
  const safeOptions = options && typeof options === 'object' ? options : {};
  const hasExplicitDuration =
    typeof safeOptions.durationMs === 'number' && Number.isFinite(safeOptions.durationMs);
  const durationMs = hasExplicitDuration
    ? Math.min(MAX_TOAST_DURATION_MS, Math.max(MIN_TOAST_DURATION_MS, safeOptions.durationMs!))
    : DEFAULT_TOAST_DURATION_MS;
  const errorDurationMs = hasExplicitDuration
    ? durationMs
    : DEFAULT_ERROR_TOAST_DURATION_MS;
  const maxVisible =
    typeof safeOptions.maxVisible === 'number' && Number.isFinite(safeOptions.maxVisible)
      ? Math.min(MAX_ALLOWED_VISIBLE_TOASTS, Math.max(1, Math.floor(safeOptions.maxVisible)))
      : DEFAULT_MAX_VISIBLE_TOASTS;
  const loadCss =
    typeof safeOptions.loadCss === 'function' ? safeOptions.loadCss : () => Promise.resolve();
  const rawSignal = safeOptions.signal;
  const signal =
    rawSignal &&
    typeof rawSignal === 'object' &&
    typeof rawSignal.addEventListener === 'function' &&
    typeof rawSignal.removeEventListener === 'function'
      ? rawSignal
      : undefined;

  let toastCssLoaded = false;
  let toastCssPromise: Promise<boolean> | null = null;
  let disposed = false;
  const activeToasts: ActiveToastEntry[] = [];
  const pendingQueue: PendingToastEntry[] = [];

  const syncOffsets = () => {
    let offsetPx = 0;
    for (const { el } of activeToasts) {
      el.style.setProperty('--cgs-toast-offset', `${offsetPx}px`);
      offsetPx += Math.max(TOAST_STACK_STEP_PX, (el.offsetHeight || 0) + 6);
    }
  };

  const clearEntryTimer = (entry: ActiveToastEntry) => {
    if (entry.timer !== null) {
      globalThis.clearTimeout(entry.timer);
      entry.timer = null;
    }
  };

  const dismissEntry = (entry: ActiveToastEntry) => {
    if (entry.dismissed) return;
    entry.dismissed = true;
    clearEntryTimer(entry);
    entry.el.classList.remove('visible');
    const idx = activeToasts.indexOf(entry);
    if (idx !== -1) {
      activeToasts.splice(idx, 1);
    }
    entry.el.remove();
    syncOffsets();
  };

  const scheduleEntryTimer = (entry: ActiveToastEntry) => {
    clearEntryTimer(entry);
    entry.timer = globalThis.setTimeout(
      () => {
        dismissEntry(entry);
      },
      { info: durationMs, error: errorDurationMs, notice: NOTICE_TOAST_DURATION_MS }[entry.tone],
    );
  };

  const dismissAll = () => {
    pendingQueue.length = 0;
    while (activeToasts.length > 0) {
      const entry = activeToasts[0];
      if (!entry) break;
      dismissEntry(entry);
    }
  };

  const showNow = (message: string, sub: ToastSub | undefined, opts: ToastShowOptions | undefined, key: string) => {
    if (
      disposed ||
      !root ||
      typeof root.appendChild !== 'function' ||
      typeof document === 'undefined'
    ) {
      return;
    }

    const existing = activeToasts.find((item) => item.key === key);
    if (existing) {
      scheduleEntryTimer(existing);
      return;
    }

    while (activeToasts.length >= maxVisible) {
      const oldest = activeToasts[0];
      if (!oldest) break;
      dismissEntry(oldest);
    }

    const tone = toastTone(opts);
    const isError = tone === 'error';
    const toastEl = document.createElement('div');
    toastEl.className = tone === 'info' ? 'cgs-toast' : `cgs-toast is-${tone}`;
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
    if (sub !== undefined) {
      const subSpan = document.createElement('span');
      subSpan.className = 'cgs-toast-sub mono';
      if (typeof sub === 'string') subSpan.textContent = sub;
      else setInlineParts(subSpan, sub);
      toastEl.appendChild(subSpan);
    }

    const entry: ActiveToastEntry = { el: toastEl, key, tone, timer: null, dismissed: false };
    activeToasts.push(entry);
    try {
      root.appendChild(toastEl);
    } catch {
      dismissEntry(entry);
      return;
    }
    syncOffsets();
    toastEl.classList.add('visible');
    scheduleEntryTimer(entry);
  };

  const enqueuePending = (entry: PendingToastEntry) => {
    const dupIdx = pendingQueue.findIndex((item) => item.key === entry.key);
    if (dupIdx !== -1) {
      pendingQueue.splice(dupIdx, 1);
    }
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
    try {
      signal?.removeEventListener('abort', onAbort);
    } catch {
      // Ignore errors from custom/malformed AbortSignal implementations during cleanup.
    }
    dismissAll();
  };

  if (signal) {
    let isAborted = false;
    try {
      isAborted = Boolean(signal.aborted);
    } catch {
      isAborted = false;
    }
    if (isAborted) {
      disposed = true;
    } else {
      try {
        signal.addEventListener('abort', onAbort, { once: true });
      } catch {
        // Ignore errors from custom/malformed AbortSignal implementations.
      }
    }
  }

  const showToast = (message: string, sub?: ToastSub, opts?: ToastShowOptions) => {
    if (disposed || typeof message !== 'string') return;
    const cleanMessage = cleanToastText(message, MAX_TOAST_MESSAGE_CHARS);
    if (!cleanMessage) return;
    const cleanSub = normalizeSub(sub);
    noteToastForFeedback(message, sub);
    const tone = toastTone(opts);
    const safeOpts: ToastShowOptions | undefined = tone === 'info' ? undefined : { tone };
    const key = buildToastKey(cleanMessage, cleanSub, tone);
    if (toastCssLoaded) {
      showNow(cleanMessage, cleanSub, safeOpts, key);
      return;
    }
    enqueuePending({ key, message: cleanMessage, sub: cleanSub, opts: safeOpts });
    if (!toastCssPromise) {
      let loadPromise: Promise<unknown>;
      try {
        loadPromise = Promise.resolve(loadCss());
      } catch (err) {
        loadPromise = Promise.reject(err);
      }
      toastCssPromise = loadPromise
        .then(() => {
          if (disposed) {
            toastCssPromise = null;
            pendingQueue.length = 0;
            return false;
          }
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
          showNow(item.message, item.sub, item.opts, item.key);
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
