/**
 * Wave 161: Non-Blocking Request Cancellation, Debouncing & In-Flight Tracking.
 *
 * Designed for high-latency links (e.g. SSH port-forwarding) so rapid slider drags,
 * pan/zoom gestures, colormap/stretch tweaks, or workspace switches immediately
 * abort superseded HTTP requests instead of piling up in-flight requests, while
 * surfacing sleek non-blocking background activity across workspaces.
 */

export type InFlightWorkspace = 'cgm' | 'fits' | 'spectra' | 'studio' | 'global';

export interface InFlightJob {
  readonly id: number;
  readonly key: string;
  readonly label: string;
  readonly workspace: InFlightWorkspace;
  readonly startedAtMs: number;
}

export interface InFlightSnapshot {
  readonly activeCount: number;
  readonly jobs: readonly InFlightJob[];
  readonly primaryLabel: string | null;
}

export type InFlightListener = (snapshot: InFlightSnapshot) => void;

export interface InFlightTracker {
  begin(opts: { key: string; label: string; workspace: InFlightWorkspace }): () => void;
  track<T>(
    opts: { key: string; label: string; workspace: InFlightWorkspace },
    fn: () => Promise<T>,
  ): Promise<T>;
  getSnapshot(): InFlightSnapshot;
  subscribe(listener: InFlightListener): () => void;
  clear(): void;
}

/** Returns true if an error represents a cancelled/aborted request. */
export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  return name === 'AbortError';
}

/**
 * Manages keyed `AbortController` slots so starting a new request for a given key
 * immediately aborts any superseded in-flight request for that same key.
 */
export class KeyedAbortController {
  private readonly controllers = new Map<string, AbortController>();

  /** Abort any prior controller for `key` and register a fresh one. */
  next(key: string): AbortController {
    const prev = this.controllers.get(key);
    const ctrl = new AbortController();
    this.controllers.set(key, ctrl);
    if (prev) {
      try {
        prev.abort();
      } catch (err) {
        this.release(key, ctrl);
        throw err;
      }
    }
    return ctrl;
  }

  /** Abort the active controller for `key`, if any. Returns true if one was active. */
  abort(key: string): boolean {
    const prev = this.controllers.get(key);
    if (!prev) return false;
    this.controllers.delete(key);
    prev.abort();
    return true;
  }

  /** Clear `key` only if `ctrl` is still the registered controller for it. */
  release(key: string, ctrl: AbortController): void {
    if (this.controllers.get(key) === ctrl) {
      this.controllers.delete(key);
    }
  }

  /** True if `ctrl` is still the latest active controller for `key` and not aborted. */
  isCurrent(key: string, ctrl: AbortController): boolean {
    return this.controllers.get(key) === ctrl && !ctrl.signal.aborted;
  }

  /** Abort all tracked slots (e.g. on component destroy/unmount). */
  abortAll(): void {
    if (this.controllers.size === 0) return;
    const pending = Array.from(this.controllers.values());
    this.controllers.clear();
    let firstError: unknown;
    let hasError = false;
    for (const ctrl of pending) {
      try {
        ctrl.abort();
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
      }
    }
    if (hasError) {
      throw firstError;
    }
  }

  get activeSize(): number {
    return this.controllers.size;
  }
}

export interface DebouncedAbortOptions {
  /** Debounce delay in ms before dispatching the network request. */
  delayMs: number;
  /**
   * When true (default), calling `trigger()` immediately aborts any in-flight
   * request so superseded SSH-tunnel requests stop consuming bandwidth right away.
   */
  abortOnTrigger?: boolean;
}

export interface DebouncedAbortableTask<TArgs extends unknown[]> {
  /** Schedule execution after `delayMs`, aborting any superseded in-flight request. */
  trigger(...args: TArgs): void;
  /** Execute immediately (cancelling pending timer and aborting any prior in-flight request). */
  flush(...args: TArgs): void;
  /** Cancel pending timer and abort any active in-flight request. */
  cancel(): void;
  /** Whether a debounce timer or in-flight request is currently active. */
  isPending(): boolean;
}

const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * Creates a debounced, abort-aware task runner for rapid scrubbing/panning/zooming.
 * Each invocation receives a fresh `AbortSignal` that is automatically aborted if
 * a newer trigger arrives or `cancel()` is called.
 */
export function createDebouncedAbortableTask<TArgs extends unknown[]>(
  fn: (signal: AbortSignal, ...args: TArgs) => void | Promise<void>,
  opts: DebouncedAbortOptions,
): DebouncedAbortableTask<TArgs> {
  const delayMs = Number.isNaN(opts.delayMs)
    ? 0
    : Math.min(MAX_TIMEOUT_MS, Math.max(0, opts.delayMs));
  const abortOnTrigger = opts.abortOnTrigger !== false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeCtrl: AbortController | null = null;
  let generation = 0;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const abortActive = (): void => {
    if (activeCtrl) {
      const ctrl = activeCtrl;
      activeCtrl = null;
      ctrl.abort();
    }
  };

  const runNow = (args: TArgs): void => {
    const gen = ++generation;
    clearTimer();
    abortActive();
    if (gen !== generation) {
      return;
    }
    const ctrl = new AbortController();
    activeCtrl = ctrl;
    try {
      const maybePromise = fn(ctrl.signal, ...args);
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        void (maybePromise as Promise<void>).then(
          () => {
            if (activeCtrl === ctrl) activeCtrl = null;
          },
          () => {
            if (activeCtrl === ctrl) activeCtrl = null;
          },
        );
      } else if (activeCtrl === ctrl) {
        activeCtrl = null;
      }
    } catch {
      if (activeCtrl === ctrl) activeCtrl = null;
    }
  };

  return {
    trigger(...args: TArgs): void {
      const gen = ++generation;
      clearTimer();
      if (abortOnTrigger) {
        abortActive();
      }
      if (gen !== generation) {
        return;
      }
      if (delayMs === 0) {
        runNow(args);
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        if (gen !== generation) return;
        runNow(args);
      }, delayMs);
    },
    flush(...args: TArgs): void {
      runNow(args);
    },
    cancel(): void {
      generation++;
      clearTimer();
      abortActive();
    },
    isPending(): boolean {
      return timer !== null || activeCtrl !== null;
    },
  };
}

/**
 * Links an optional external `AbortSignal` with a keyed `AbortController` slot so
 * either a newer request for the same `cancelKey` OR the caller's signal cancels the fetch.
 */
export function createLinkedAbort(
  registry: KeyedAbortController,
  cancelKey: string | undefined,
  externalSignal?: AbortSignal,
): { signal: AbortSignal | undefined; cleanup: () => void } {
  if (!cancelKey) {
    return { signal: externalSignal, cleanup: () => {} };
  }
  const ctrl = registry.next(cancelKey);
  if (ctrl.signal.aborted) {
    registry.release(cancelKey, ctrl);
    return { signal: ctrl.signal, cleanup: () => {} };
  }
  if (!externalSignal) {
    let cleaned = false;
    return {
      signal: ctrl.signal,
      cleanup: () => {
        if (cleaned) return;
        cleaned = true;
        registry.release(cancelKey, ctrl);
      },
    };
  }
  if (externalSignal.aborted) {
    registry.release(cancelKey, ctrl);
    ctrl.abort(externalSignal.reason);
    return {
      signal: ctrl.signal,
      cleanup: () => {},
    };
  }
  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    externalSignal.removeEventListener('abort', onExternalAbort);
    ctrl.signal.removeEventListener('abort', onInternalAbort);
    registry.release(cancelKey, ctrl);
  };
  const onExternalAbort = (): void => {
    cleanup();
    ctrl.abort(externalSignal.reason);
  };
  const onInternalAbort = (): void => {
    cleanup();
  };
  externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  ctrl.signal.addEventListener('abort', onInternalAbort, { once: true });
  return {
    signal: ctrl.signal,
    cleanup,
  };
}

/**
 * Creates a lightweight reactive tracker for client-side in-flight compute jobs.
 * Zero polling: listeners are notified synchronously only when jobs start or finish.
 */
export function createInFlightTracker(nowImpl: () => number = () => Date.now()): InFlightTracker {
  let nextId = 1;
  const jobsByKey = new Map<string, InFlightJob>();
  const listeners = new Set<InFlightListener>();

  const buildSnapshot = (): InFlightSnapshot => {
    const jobs = Array.from(jobsByKey.values());
    const latest = jobs.length > 0 ? jobs[jobs.length - 1] : null;
    return {
      activeCount: jobs.length,
      jobs,
      primaryLabel: latest ? latest.label : null,
    };
  };

  const emit = (): void => {
    if (listeners.size === 0) return;
    const snap = buildSnapshot();
    for (const listener of listeners) {
      try {
        listener(snap);
      } catch {
        // Isolate listener failures
      }
    }
  };

  return {
    begin(opts: { key: string; label: string; workspace: InFlightWorkspace }): () => void {
      const id = nextId++;
      const job: InFlightJob = {
        id,
        key: opts.key,
        label: opts.label,
        workspace: opts.workspace,
        startedAtMs: nowImpl(),
      };
      jobsByKey.delete(opts.key);
      jobsByKey.set(opts.key, job);
      emit();

      let finished = false;
      return () => {
        if (finished) return;
        finished = true;
        const cur = jobsByKey.get(opts.key);
        if (cur && cur.id === id) {
          jobsByKey.delete(opts.key);
          emit();
        }
      };
    },

    async track<T>(
      opts: { key: string; label: string; workspace: InFlightWorkspace },
      fn: () => Promise<T>,
    ): Promise<T> {
      const done = this.begin(opts);
      try {
        return await fn();
      } finally {
        done();
      }
    },

    getSnapshot(): InFlightSnapshot {
      return buildSnapshot();
    },

    subscribe(listener: InFlightListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    clear(): void {
      if (jobsByKey.size === 0) return;
      jobsByKey.clear();
      emit();
    },
  };
}

/** Global singleton tracker for non-blocking cross-workspace background jobs. */
export const inFlightTracker: InFlightTracker = createInFlightTracker();

/** Global keyed AbortController registry for core API compute slots. */
export const coreAbortRegistry = new KeyedAbortController();
