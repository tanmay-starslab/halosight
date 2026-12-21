import type { ActivityStore } from '../state/activityStore';

export interface LazyBgActivityDrawerInstance {
  readonly el: HTMLElement;
  attachTrigger(el: HTMLElement | null): void;
  dispose?(): void;
}

export interface LazyBgActivityControllerOptions {
  store: ActivityStore;
  root: HTMLElement;
  loadDrawer: () => Promise<{
    BackgroundActivityDrawer: new (store: ActivityStore) => LazyBgActivityDrawerInstance;
  }>;
  getTriggerEl?: () => HTMLElement | null;
  onError?: (err: unknown) => void;
}

export interface LazyBgActivityController {
  getDrawerEl(): HTMLElement | undefined;
  ensureLoaded(): void;
  dispose(): void;
}

/**
 * Lazily loads and mounts `BackgroundActivityDrawer` when `activityStore` opens.
 * If loading fails, closes the store cleanly (stopping polling and clearing `aria-expanded`)
 * and keeps the subscription armed so subsequent clicks can retry.
 */
export function createLazyBgActivityController(
  options: LazyBgActivityControllerOptions,
): LazyBgActivityController {
  const { store, root, loadDrawer, getTriggerEl, onError } = options;
  let loaded = false;
  let loading = false;
  let disposed = false;
  let drawerEl: HTMLElement | undefined;
  let drawerInst: LazyBgActivityDrawerInstance | null = null;
  let unsub: (() => void) | null = null;

  const cleanupDrawer = (
    inst: LazyBgActivityDrawerInstance | null,
    el: HTMLElement | undefined,
  ) => {
    try {
      inst?.dispose?.();
    } catch {
      // Isolate drawer teardown errors so controller cleanup completes.
    }
    try {
      if (el && el.parentNode && typeof el.remove === 'function') {
        el.remove();
      }
    } catch {
      // Ignore DOM detach errors during teardown.
    }
  };

  const handleLoadError = (err: unknown) => {
    loading = false;
    if (disposed) return;
    try {
      if (store.get().isOpen) {
        store.close();
      }
    } catch {
      // Keep error reporting isolated if closing the store throws.
    }
    if (disposed) return;
    try {
      onError?.(err);
    } catch {
      // Prevent throwing onError callbacks from creating unhandled rejections.
    }
  };

  const ensureLoaded = () => {
    if (disposed || loaded || loading) return;
    loading = true;

    let loadPromise: Promise<{
      BackgroundActivityDrawer: new (store: ActivityStore) => LazyBgActivityDrawerInstance;
    }>;
    try {
      loadPromise = Promise.resolve(loadDrawer());
    } catch (err: unknown) {
      handleLoadError(err);
      return;
    }

    void loadPromise
      .then((mod) => {
        loading = false;
        if (disposed) return;
        const DrawerCtor = mod?.BackgroundActivityDrawer;
        if (typeof DrawerCtor !== 'function') {
          handleLoadError(new TypeError('BackgroundActivityDrawer constructor unavailable'));
          return;
        }
        let drawer: LazyBgActivityDrawerInstance | null = null;
        try {
          drawer = new DrawerCtor(store);
          if (disposed) {
            cleanupDrawer(drawer, drawer.el);
            return;
          }
          drawer.attachTrigger(getTriggerEl?.() ?? null);
          if (disposed) {
            cleanupDrawer(drawer, drawer.el);
            return;
          }
          root.appendChild(drawer.el);
          if (disposed) {
            cleanupDrawer(drawer, drawer.el);
            return;
          }
        } catch (err: unknown) {
          cleanupDrawer(drawer, drawer?.el);
          handleLoadError(err);
          return;
        }
        drawerInst = drawer;
        drawerEl = drawer.el;
        loaded = true;
        const prevUnsub = unsub;
        unsub = null;
        try {
          prevUnsub?.();
        } catch {
          // Isolate unsubscribe errors once mounted.
        }
      })
      .catch(handleLoadError);
  };

  const initialUnsub = store.subscribe((snap) => {
    if (!disposed && snap.isOpen && !loaded) {
      ensureLoaded();
    }
  });
  if (disposed) {
    try {
      initialUnsub();
    } catch {
      // ignore
    }
  } else {
    unsub = initialUnsub;
  }

  if (!disposed && store.get().isOpen) {
    ensureLoaded();
  }

  return {
    getDrawerEl: () => drawerEl,
    ensureLoaded,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      loading = false;
      const prevUnsub = unsub;
      unsub = null;
      const prevInst = drawerInst;
      drawerInst = null;
      const prevEl = drawerEl;
      drawerEl = undefined;
      try {
        prevUnsub?.();
      } catch {
        // Isolate unsubscribe errors so drawer teardown still runs.
      }
      cleanupDrawer(prevInst, prevEl);
    },
  };
}
