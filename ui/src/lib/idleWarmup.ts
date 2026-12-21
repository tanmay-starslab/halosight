/**
 * Low-priority post-paint idle warm-up for coalesced status endpoints.
 *
 * Schedules a single background warm-up after initial paint using
 * `requestIdleCallback` (with a `setTimeout(..., 1500)` fallback) so the first
 * time the user opens Settings, Managed Environments, or any Toolkit modal,
 * `/api/backends/status` and `/api/envs` are already warm in
 * `statusRequestCoalescer` (backed by the server-side TTL cache).
 *
 * Invariants:
 * - Respects `navigator.connection?.saveData` and `document.hidden` (skips
 *   both before scheduling and right before executing if state changed).
 * - Cancellable at any point via `handle.cancel()` or an external `AbortSignal`
 *   (clears pending idle/timeout handles and aborts in-flight warm-up fetches).
 * - Errors (network failures, offline server, aborts, synchronous throws) fail
 *   silently without toasts or console errors.
 */

import {
  fetchBackendsStatusJson,
  fetchEnvsStatusJson,
  type StatusFetchOptions,
} from '../api/coreClient';

export const DEFAULT_IDLE_WARMUP_FALLBACK_DELAY_MS = 1_500;
export const DEFAULT_IDLE_WARMUP_TIMEOUT_MS = 3_000;

export interface NavigatorConnectionLike {
  saveData?: boolean;
}

export interface NavigatorLike {
  connection?: NavigatorConnectionLike | null;
}

export interface DocumentLike {
  hidden?: boolean;
}

export interface IdleWarmupEnv {
  navigator?: NavigatorLike | null;
  document?: DocumentLike | null;
}

export type IdleWarmupTask = (signal: AbortSignal) => Promise<unknown> | unknown;

export type IdleWarmupStatus = 'completed' | 'skipped' | 'cancelled';

export interface ScheduleIdleWarmupOptions extends IdleWarmupEnv {
  /** Tasks to run during idle warm-up. Defaults to status coalescer warmers. */
  tasks?: IdleWarmupTask[];
  /** Fallback `setTimeout` delay when `requestIdleCallback` is unavailable (default: 1500 ms). */
  fallbackDelayMs?: number;
  /** `requestIdleCallback` timeout in ms (default: 3000 ms). */
  idleTimeoutMs?: number;
  /** Optional external abort signal; aborting cancels scheduling and in-flight work. */
  signal?: AbortSignal;
  /** Override `requestIdleCallback` (pass `null` to force `setTimeout` fallback in tests). */
  requestIdleCallback?:
    | ((cb: () => void, opts?: { timeout?: number }) => number)
    | null;
  /** Override `cancelIdleCallback`. */
  cancelIdleCallback?: ((id: number) => void) | null;
  /** Override `setTimeout` for deterministic testing. */
  setTimeout?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  /** Override `clearTimeout` for deterministic testing. */
  clearTimeout?: (id: ReturnType<typeof setTimeout>) => void;
  /** Optional callback invoked once the warm-up completes, skips, or is cancelled. */
  onSettled?: (status: IdleWarmupStatus) => void;
}

export interface IdleWarmupHandle {
  /** Cancel pending idle scheduling and abort any in-flight warm-up tasks. */
  cancel: () => void;
  /** Internal AbortController backing the warm-up signal. */
  readonly controller: AbortController;
  readonly cancelled: boolean;
  readonly completed: boolean;
  readonly skipped: boolean;
}

function getDefaultNavigator(): NavigatorLike | null {
  try {
    if (typeof navigator === 'undefined') return null;
    return navigator as NavigatorLike;
  } catch {
    return null;
  }
}

function getDefaultDocument(): DocumentLike | null {
  try {
    if (typeof document === 'undefined') return null;
    return document as DocumentLike;
  } catch {
    return null;
  }
}

/** Returns `true` when the user agent signals Data Saver (`navigator.connection.saveData`). */
export function isSaveDataEnabled(nav: NavigatorLike | null | undefined = getDefaultNavigator()): boolean {
  try {
    return Boolean(nav?.connection?.saveData);
  } catch {
    return false;
  }
}

/** Returns `true` when the page is currently hidden (`document.hidden`). */
export function isDocumentHidden(doc: DocumentLike | null | undefined = getDefaultDocument()): boolean {
  try {
    return Boolean(doc?.hidden);
  } catch {
    return false;
  }
}

/** Returns `true` when background idle warm-up should be skipped. */
export function shouldSkipIdleWarmup(env: IdleWarmupEnv = {}): boolean {
  const safeEnv = env ?? {};
  const nav = safeEnv.navigator !== undefined ? safeEnv.navigator : getDefaultNavigator();
  const doc = safeEnv.document !== undefined ? safeEnv.document : getDefaultDocument();
  return isSaveDataEnabled(nav) || isDocumentHidden(doc);
}

/**
 * Default low-priority warm-up tasks that prime `#2209`'s `statusRequestCoalescer`
 * (backed by `#2201`'s server-side status probe TTL cache).
 */
export function createDefaultStatusWarmupTasks(
  opts: Omit<StatusFetchOptions, 'signal'> = {},
): IdleWarmupTask[] {
  return [
    (signal) => fetchBackendsStatusJson({ ...opts, signal }),
    (signal) => fetchEnvsStatusJson({ ...opts, signal }),
    (signal) => fetchEnvsStatusJson({ ...opts, sizes: true, signal }),
  ];
}

function normalizeDelayMs(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : fallback;
}

function resolveRequestIdleCallback(
  override: ScheduleIdleWarmupOptions['requestIdleCallback'],
): ((cb: () => void, opts?: { timeout?: number }) => number) | null {
  if (override !== undefined) return typeof override === 'function' ? override : null;
  try {
    const g = globalThis as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
    };
    return typeof g.requestIdleCallback === 'function'
      ? (cb, opts) => g.requestIdleCallback!(cb, opts)
      : null;
  } catch {
    return null;
  }
}

function resolveCancelIdleCallback(
  override: ScheduleIdleWarmupOptions['cancelIdleCallback'],
): ((id: number) => void) | null {
  if (override !== undefined) return typeof override === 'function' ? override : null;
  try {
    const g = globalThis as unknown as {
      cancelIdleCallback?: (id: number) => void;
    };
    return typeof g.cancelIdleCallback === 'function'
      ? (id) => g.cancelIdleCallback!(id)
      : null;
  } catch {
    return null;
  }
}

/**
 * Schedule a single low-priority background warm-up after initial paint.
 */
export function scheduleIdleWarmup(opts: ScheduleIdleWarmupOptions = {}): IdleWarmupHandle {
  const controller = new AbortController();
  let cancelled = false;
  let completed = false;
  let skipped = false;
  let settled = false;
  let started = false;

  let idleId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const env: IdleWarmupEnv = {
    navigator: opts.navigator,
    document: opts.document,
  };

  const rIC = resolveRequestIdleCallback(opts.requestIdleCallback);
  const cIC = resolveCancelIdleCallback(opts.cancelIdleCallback);
  const scheduleTimeout =
    opts.setTimeout ?? ((cb: () => void, ms: number) => globalThis.setTimeout(cb, ms));
  const cancelTimeout =
    opts.clearTimeout ?? ((id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id));

  const notifySettled = (status: IdleWarmupStatus): void => {
    if (settled) return;
    settled = true;
    try {
      opts.onSettled?.(status);
    } catch {
      // Never propagate observer errors from background warm-up
    }
  };

  const clearScheduled = (): void => {
    if (idleId !== null) {
      const id = idleId;
      idleId = null;
      try {
        cIC?.(id);
      } catch {
        // Ignore host cancelIdleCallback errors
      }
    }
    if (timerId !== null) {
      const id = timerId;
      timerId = null;
      try {
        cancelTimeout(id);
      } catch {
        // Ignore host clearTimeout errors
      }
    }
  };

  const onExternalAbort = (): void => {
    cancel();
  };

  const detachExternalSignal = (): void => {
    opts.signal?.removeEventListener('abort', onExternalAbort);
  };

  const cancel = (): void => {
    if (cancelled || completed || skipped) return;
    cancelled = true;
    clearScheduled();
    detachExternalSignal();
    try {
      controller.abort(opts.signal?.reason);
    } catch {
      // Ignore abort edge cases
    }
    notifySettled('cancelled');
  };

  const handle: IdleWarmupHandle = {
    cancel,
    controller,
    get cancelled() {
      return cancelled;
    },
    get completed() {
      return completed;
    },
    get skipped() {
      return skipped;
    },
  };

  if (opts.signal?.aborted) {
    cancelled = true;
    try {
      controller.abort(opts.signal.reason);
    } catch {
      // Ignore abort edge cases
    }
    notifySettled('cancelled');
    return handle;
  }

  if (shouldSkipIdleWarmup(env)) {
    skipped = true;
    notifySettled('skipped');
    return handle;
  }

  if (opts.signal) {
    opts.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const rawTasks = opts.tasks ?? createDefaultStatusWarmupTasks();
  const tasks = Array.isArray(rawTasks) ? rawTasks.slice() : [];
  const fallbackDelayMs = normalizeDelayMs(
    opts.fallbackDelayMs,
    DEFAULT_IDLE_WARMUP_FALLBACK_DELAY_MS,
  );
  const idleTimeoutMs = normalizeDelayMs(
    opts.idleTimeoutMs,
    DEFAULT_IDLE_WARMUP_TIMEOUT_MS,
  );

  const runWarmup = (): void => {
    idleId = null;
    timerId = null;
    if (started) return;
    if (cancelled || completed || skipped) {
      detachExternalSignal();
      return;
    }
    if (controller.signal.aborted) {
      cancelled = true;
      detachExternalSignal();
      notifySettled('cancelled');
      return;
    }
    started = true;
    if (shouldSkipIdleWarmup(env)) {
      skipped = true;
      detachExternalSignal();
      notifySettled('skipped');
      return;
    }

    const runs: Promise<unknown>[] = [];
    for (const task of tasks) {
      if (cancelled || controller.signal.aborted) break;
      if (typeof task !== 'function') continue;
      try {
        runs.push(Promise.resolve(task(controller.signal)).catch(() => undefined));
      } catch {
        runs.push(Promise.resolve(undefined));
      }
    }

    void Promise.allSettled(runs).then(() => {
      detachExternalSignal();
      if (settled) return;
      if (cancelled || controller.signal.aborted) {
        cancelled = true;
        notifySettled('cancelled');
        return;
      }
      completed = true;
      notifySettled('completed');
    });
  };

  let scheduled = false;
  if (rIC) {
    try {
      const id = rIC(runWarmup, { timeout: idleTimeoutMs });
      scheduled = true;
      if (!started && !cancelled && !skipped && !completed && id != null) {
        idleId = id;
      }
    } catch {
      // Fall back to setTimeout when requestIdleCallback throws
    }
  }
  if (!scheduled && !started && !cancelled && !skipped && !completed) {
    try {
      const id = scheduleTimeout(runWarmup, fallbackDelayMs);
      scheduled = true;
      if (!started && !cancelled && !skipped && !completed && id != null) {
        timerId = id;
      }
    } catch {
      skipped = true;
      detachExternalSignal();
      notifySettled('skipped');
    }
  }

  return handle;
}
