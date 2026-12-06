import type { ManagedModal, ModalManager } from '../state/modalManager';

/** Minimum handle contract satisfied by dynamically code-split studio modals. */
export interface ModalHandle {
  readonly el: HTMLElement;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  open: (...args: any[]) => unknown;
  close: (opts?: { silent?: boolean }) => void;
}

export type ModalOpenArgs<T extends ModalHandle> = Parameters<T['open']>;

export interface LazyModalOptions<T extends ModalHandle> {
  modalManager: ModalManager;
  mountRoot: HTMLElement;
  /** Optional custom open-state probe (defaults to `instance.isOpen()` or `instance.isModalOpen()`). */
  isOpen?: (instance: T) => boolean;
  /** Optional open-state probe used while the chunk is not yet loaded (for store-driven modals). */
  isOpenWhenUnloaded?: () => boolean;
  /** Optional close handler used when closing while the chunk is not yet loaded (e.g. resetting store flags). */
  onCloseWhenUnloaded?: (opts?: { silent?: boolean }) => void;
  nonExclusive?: boolean;
  dismissOnEscape?: boolean;
  suppressShortcuts?: boolean;
  /** Invoked if the dynamic chunk fails to load (e.g. offline network failure). */
  onError?: (err: unknown, modalId: string) => void;
}

export interface LazyModalController<T extends ModalHandle> {
  readonly id: string;
  /** Dynamically load (on first call), mount into DOM, and invoke `instance.open(...args)`. */
  open: (...args: ModalOpenArgs<T>) => Promise<T | null>;
  /** Dynamically load (on first call), mount into DOM, and invoke a custom open method (e.g. `openWithIonSpectrum`). */
  openWith: (invoke: (instance: T) => unknown) => Promise<T | null>;
  /** Close the modal if loaded or cancel a pending first-load open. */
  close: (opts?: { silent?: boolean }) => void;
  /** True while the modal is open or mid-load for an active open request. */
  isOpen: () => boolean;
  /** True once the dynamic chunk has been fetched and instantiated. */
  isLoaded: () => boolean;
  /** Returns the cached modal instance if already loaded, otherwise `null`. */
  getInstance: () => T | null;
  /** Preload and instantiate the modal without opening it. */
  ensureLoaded: () => Promise<T>;
  /** Unregister from ModalManager. */
  dispose: () => void;
}

function defaultCheckOpen<T extends ModalHandle>(instance: T): boolean {
  const probe = instance as unknown as {
    isOpen?: unknown;
    isModalOpen?: unknown;
  };
  if (typeof probe.isOpen === 'function') {
    return Boolean((probe.isOpen as () => boolean).call(instance));
  }
  if (typeof probe.isModalOpen === 'function') {
    return Boolean((probe.isModalOpen as () => boolean).call(instance));
  }
  return instance.el.classList.contains('open');
}

/**
 * Type-safe Vite ESM code-splitting wrapper for on-demand studio modals.
 *
 * Registers synchronously with `ModalManager` at boot so mutual exclusion,
 * LIFO Escape dismissal, global shortcut suppression, and registration parity
 * are 100% preserved while deferring JS download, parse, and DOM creation until
 * the first `.open(...)` call.
 */
export function createLazyModal<T extends ModalHandle, M = Record<string, unknown>>(
  id: string,
  loader: () => Promise<M>,
  init: (mod: M) => T,
  opts: LazyModalOptions<T>,
): LazyModalController<T> {
  const { modalManager, mountRoot } = opts;
  const checkOpen = opts.isOpen ?? defaultCheckOpen;

  let instance: T | null = null;
  let loadPromise: Promise<T> | null = null;
  let pendingOpen = false;
  let openToken = 0;
  let cancelledByClose = false;

  const ensureLoaded = (): Promise<T> => {
    if (instance) return Promise.resolve(instance);
    if (!loadPromise) {
      loadPromise = loader()
        .then((mod) => {
          const created = init(mod);
          instance = created;
          if (!created.el.isConnected) {
            mountRoot.appendChild(created.el);
          }
          return created;
        })
        .catch((err) => {
          loadPromise = null;
          throw err;
        });
    }
    return loadPromise;
  };

  const isOpen = (): boolean => {
    if (pendingOpen) return true;
    if (instance) return checkOpen(instance);
    return opts.isOpenWhenUnloaded ? opts.isOpenWhenUnloaded() : false;
  };

  const close = (closeOpts?: { silent?: boolean }): void => {
    openToken += 1;
    pendingOpen = false;
    cancelledByClose = true;
    if (instance) {
      if (checkOpen(instance)) {
        instance.close(closeOpts);
      }
    } else if (opts.onCloseWhenUnloaded) {
      opts.onCloseWhenUnloaded(closeOpts);
    }
  };

  const managedEntry: ManagedModal = {
    id,
    get el(): HTMLElement | undefined {
      return instance?.el;
    },
    isOpen,
    close,
    nonExclusive: opts.nonExclusive,
    dismissOnEscape: opts.dismissOnEscape,
    suppressShortcuts: opts.suppressShortcuts,
  };

  const dispose = modalManager.register(managedEntry);

  const openWith = (invoke: (inst: T) => unknown): Promise<T | null> => {
    const token = ++openToken;
    cancelledByClose = false;
    let resolvedPromise: Promise<T | null> = Promise.resolve(null);

    const cleanupFailedOpen = (err: unknown): null => {
      if (token === openToken) {
        // Ensure ModalManager pops `id`, closes any half-open instance, and restores trigger focus.
        pendingOpen = true;
        modalManager.close(id, { silent: true, restoreFocus: true });
        opts.onError?.(err, id);
      }
      return null;
    };

    modalManager.open(id, () => {
      if (instance) {
        const cached = instance;
        pendingOpen = false;
        try {
          resolvedPromise = Promise.resolve(invoke(cached))
            .then(() => {
              if (cancelledByClose && checkOpen(cached)) {
                cached.close({ silent: true });
              }
              return cached;
            })
            .catch(cleanupFailedOpen);
        } catch (err) {
          resolvedPromise = Promise.resolve().then(() => cleanupFailedOpen(err));
        }
        return;
      }

      pendingOpen = true;
      resolvedPromise = ensureLoaded()
        .then((loaded) => {
          if (token !== openToken) {
            return loaded;
          }
          pendingOpen = false;
          return Promise.resolve()
            .then(() => invoke(loaded))
            .then(() => {
              if (cancelledByClose && checkOpen(loaded)) {
                loaded.close({ silent: true });
              }
              return loaded;
            });
        })
        .catch(cleanupFailedOpen);
    });

    return resolvedPromise;
  };

  const open = (...args: ModalOpenArgs<T>): Promise<T | null> =>
    openWith((inst) => inst.open(...args));

  return {
    id,
    open,
    openWith,
    close,
    isOpen,
    isLoaded: () => instance !== null,
    getInstance: () => instance,
    ensureLoaded,
    dispose,
  };
}
