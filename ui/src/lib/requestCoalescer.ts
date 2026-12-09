/**
 * In-flight GET request coalescer and short-TTL JSON cache.
 *
 * Eliminates redundant concurrent HTTP round-trips (especially over SSH
 * port-forwarding) when multiple UI panels mount and request the same
 * read-only status/environment endpoints simultaneously.
 *
 * Key invariants:
 * - Concurrent non-refresh callers for the same key share a single in-flight
 *   request.
 * - Resolved responses are cached for a short TTL (default 15s), bounded by
 *   `maxEntries`.
 * - Rejected/failed requests are NEVER cached (errors cannot poison the cache).
 * - `refresh: true` bypasses the client cache and appends `?refresh=true` (or
 *   `&refresh=true`) so server-side TTL caches are bypassed too.
 * - `invalidate(keyOrPrefix?)` clears matching cached & in-flight entries and
 *   bumps a generation counter so stale in-flight responses cannot repopulate
 *   the cache after invalidation.
 * - Per-caller `AbortSignal` aborts only that caller's awaited promise without
 *   cancelling a shared in-flight request needed by other concurrent callers.
 */

export const DEFAULT_COALESCER_TTL_MS = 15_000;
export const DEFAULT_COALESCER_MAX_ENTRIES = 128;

export interface RequestCoalescerOptions {
  /** Default cache TTL in milliseconds (default: 15_000). */
  defaultTtlMs?: number;
  /** Maximum cached entries before evicting expired/oldest (default: 128). */
  maxEntries?: number;
  /** Clock provider for deterministic unit testing (default: Date.now). */
  now?: () => number;
}

export interface CoalesceOptions {
  /** Override TTL in milliseconds for this entry (`0` = coalesce in-flight only). */
  ttlMs?: number;
  /** Bypass client TTL cache and append `refresh=true` to the request URL. */
  refresh?: boolean;
  /** Per-caller abort signal (cancels only this caller's promise). */
  signal?: AbortSignal;
}

export type InvalidationListener = (keyOrPrefix?: string) => void;

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

interface InflightEntry {
  promise: Promise<unknown>;
  controller: AbortController;
  activeCallers: number;
}

function createAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function attachCallerSignal<T>(
  entry: InflightEntry,
  key: string,
  inflight: Map<string, InflightEntry>,
  signal?: AbortSignal,
): Promise<T> {
  entry.activeCallers += 1;
  const promise = entry.promise as Promise<T>;
  if (!signal) return promise;
  if (signal.aborted) {
    entry.activeCallers -= 1;
    if (entry.activeCallers <= 0) {
      if (inflight.get(key) === entry) {
        inflight.delete(key);
      }
      entry.controller.abort(signal.reason);
    }
    return Promise.reject(createAbortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      entry.activeCallers -= 1;
      if (entry.activeCallers <= 0) {
        if (inflight.get(key) === entry) {
          inflight.delete(key);
        }
        entry.controller.abort(signal.reason);
      }
      reject(createAbortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Append `refresh=true` to a URL (preserving existing query params and hash).
 * If a `refresh=...` parameter is already present, normalizes it to `refresh=true`.
 */
export function appendRefreshQueryParam(url: string): string {
  const hashIdx = url.indexOf('#');
  const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';

  const qIdx = base.indexOf('?');
  if (qIdx < 0) {
    return `${base}?refresh=true${hash}`;
  }
  const path = base.slice(0, qIdx);
  const query = base.slice(qIdx + 1);
  if (!query) {
    return `${path}?refresh=true${hash}`;
  }
  if (/(?:^|&)refresh=[^&]*/.test(query)) {
    const updated = query.replace(/(^|&)refresh=[^&]*/g, '$1refresh=true');
    return `${path}?${updated}${hash}`;
  }
  return `${base}&refresh=true${hash}`;
}

/**
 * Extract the path+query suffix of an absolute or relative URL for prefix matching.
 */
function extractUrlPath(key: string): string {
  if (key.startsWith('/')) return key;
  const schemeIdx = key.indexOf('://');
  if (schemeIdx >= 0) {
    const slashIdx = key.indexOf('/', schemeIdx + 3);
    return slashIdx >= 0 ? key.slice(slashIdx) : '/';
  }
  return key;
}

function matchesKeyOrPrefix(key: string, keyOrPrefix: string): boolean {
  if (key === keyOrPrefix || key.startsWith(keyOrPrefix)) {
    return true;
  }
  const path = extractUrlPath(key);
  return path === keyOrPrefix || path.startsWith(keyOrPrefix);
}

export class RequestCoalescer {
  private readonly defaultTtlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, InflightEntry>();
  private readonly keyGenerations = new Map<string, number>();
  private readonly invalidationListeners = new Set<InvalidationListener>();
  private globalGeneration = 0;

  constructor(opts: RequestCoalescerOptions = {}) {
    this.defaultTtlMs = Math.max(0, opts.defaultTtlMs ?? DEFAULT_COALESCER_TTL_MS);
    this.maxEntries = Math.max(1, opts.maxEntries ?? DEFAULT_COALESCER_MAX_ENTRIES);
    this.now = opts.now ?? (() => Date.now());
  }

  /**
   * Fetch or return a coalesced/cached value for `key`.
   *
   * `fetcher` receives `requestKey`, which equals `appendRefreshQueryParam(key)`
   * when `opts.refresh` is `true`, or `key` otherwise.
   */
  get<T>(
    key: string,
    fetcher: (requestKey: string, signal: AbortSignal) => Promise<T>,
    opts: CoalesceOptions = {},
  ): Promise<T> {
    if (opts.signal?.aborted) {
      return Promise.reject(createAbortError(opts.signal));
    }

    const ttlMs = opts.ttlMs !== undefined ? Math.max(0, opts.ttlMs) : this.defaultTtlMs;
    const refresh = opts.refresh === true;
    const nowMs = this.now();

    if (!refresh) {
      const cached = this.cache.get(key);
      if (cached) {
        if (cached.expiresAt > nowMs) {
          return Promise.resolve(cached.value as T);
        }
        this.cache.delete(key);
      }

      const existing = this.inflight.get(key);
      if (existing) {
        return attachCallerSignal<T>(existing, key, this.inflight, opts.signal);
      }
    }

    if (refresh) {
      this.keyGenerations.set(key, (this.keyGenerations.get(key) ?? 0) + 1);
    }
    const startGlobalGen = this.globalGeneration;
    const startKeyGen = this.keyGenerations.get(key) ?? 0;
    const requestKey = refresh ? appendRefreshQueryParam(key) : key;
    const sharedController = new AbortController();

    let rawPromise: Promise<T>;
    try {
      rawPromise = Promise.resolve(fetcher(requestKey, sharedController.signal));
    } catch (syncErr) {
      rawPromise = Promise.reject(syncErr);
    }

    const entry: InflightEntry = {
      promise: undefined as unknown as Promise<unknown>,
      controller: sharedController,
      activeCallers: 0,
    };

    const sharedPromise = rawPromise
      .then((value) => {
        const unchanged =
          this.globalGeneration === startGlobalGen &&
          (this.keyGenerations.get(key) ?? 0) === startKeyGen;
        if (unchanged && ttlMs > 0 && !sharedController.signal.aborted) {
          this.storeEntry(key, value, this.now() + ttlMs);
        }
        return value;
      })
      .finally(() => {
        if (this.inflight.get(key) === entry) {
          this.inflight.delete(key);
        }
      });

    // Prevent unhandled rejection warnings if all callers abort via signal
    // before the underlying fetch settles with an error.
    sharedPromise.catch(() => undefined);

    entry.promise = sharedPromise;
    this.inflight.set(key, entry);
    return attachCallerSignal<T>(entry, key, this.inflight, opts.signal);
  }

  /**
   * Invalidate all cached/in-flight entries (when called with no argument) or
   * all entries matching `keyOrPrefix` (by full key or URL path prefix).
   */
  invalidate(keyOrPrefix?: string): void {
    if (!keyOrPrefix) {
      this.globalGeneration += 1;
      this.cache.clear();
      this.inflight.clear();
      this.keyGenerations.clear();
    } else {
      const touchedKeys = new Set<string>([keyOrPrefix]);
      for (const k of this.cache.keys()) {
        if (matchesKeyOrPrefix(k, keyOrPrefix)) {
          this.cache.delete(k);
          touchedKeys.add(k);
        }
      }
      for (const k of this.inflight.keys()) {
        if (matchesKeyOrPrefix(k, keyOrPrefix)) {
          this.inflight.delete(k);
          touchedKeys.add(k);
        }
      }
      for (const k of touchedKeys) {
        this.keyGenerations.set(k, (this.keyGenerations.get(k) ?? 0) + 1);
      }
    }

    for (const listener of this.invalidationListeners) {
      try {
        listener(keyOrPrefix);
      } catch {
        // Never let one invalidation listener break others
      }
    }
  }

  /** Subscribe to `invalidate()` calls (e.g. to synchronize secondary caches). */
  onInvalidate(listener: InvalidationListener): () => void {
    this.invalidationListeners.add(listener);
    return () => {
      this.invalidationListeners.delete(listener);
    };
  }

  /** Inspect a non-expired cached value without triggering a fetch. */
  peek<T>(key: string): T | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.cache.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  /** Clear all cached and in-flight entries. */
  clear(): void {
    this.invalidate();
  }

  /** Number of currently cached entries (including not-yet-evicted expired ones). */
  size(): number {
    return this.cache.size;
  }

  /** Number of currently tracked in-flight requests. */
  inflightCount(): number {
    return this.inflight.size;
  }

  private storeEntry(key: string, value: unknown, expiresAt: number): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    if (this.cache.size >= this.maxEntries) {
      const nowMs = this.now();
      for (const [k, entry] of this.cache.entries()) {
        if (entry.expiresAt <= nowMs) {
          this.cache.delete(k);
        }
      }
      while (this.cache.size >= this.maxEntries) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey === undefined) break;
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, { value, expiresAt });
  }
}
