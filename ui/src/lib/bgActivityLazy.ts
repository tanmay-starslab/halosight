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

  const ensureLoaded = () => {
    if (disposed || loaded || loading) return;
    loading = true;
    void loadDrawer()
      .then(({ BackgroundActivityDrawer }) => {
        loading = false;
        if (disposed) return;
        const drawer = new BackgroundActivityDrawer(store);
        drawer.attachTrigger(getTriggerEl?.() ?? null);
        root.appendChild(drawer.el);
        drawerInst = drawer;
        drawerEl = drawer.el;
        loaded = true;
        unsub?.();
        unsub = null;
      })
      .catch((err: unknown) => {
        loading = false;
        if (disposed) return;
        if (store.get().isOpen) {
          store.close();
        }
        onError?.(err);
      });
  };

  unsub = store.subscribe((snap) => {
    if (snap.isOpen && !loaded) {
      ensureLoaded();
    }
  });

  if (store.get().isOpen) {
    ensureLoaded();
  }

  return {
    getDrawerEl: () => drawerEl,
    ensureLoaded,
    dispose: () => {
      disposed = true;
      unsub?.();
      unsub = null;
      drawerInst?.dispose?.();
      drawerInst = null;
      drawerEl = undefined;
    },
  };
}
