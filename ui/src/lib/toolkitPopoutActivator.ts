import type { ExternalToolkitSpec } from './toolkitRegistry';

export interface ToolkitPopoutTargetView {
  setFitsPath(fitsPath: string | null): void;
  setToolkit(toolkitId: string | null): boolean;
}

export interface ToolkitPopoutActivateOptions {
  updateUrl?: boolean;
  pushState?: boolean;
}

export interface ToolkitPopoutActivatorDeps {
  loadRegistry: () => Promise<{ getToolkitById: (id: string) => ExternalToolkitSpec | null }>;
  ensurePopoutView: () => Promise<ToolkitPopoutTargetView | null | undefined>;
  getExistingPopoutView: () => ToolkitPopoutTargetView | null | undefined;
  setActiveToolkit: (
    toolkitId: string | null,
    opts?: ToolkitPopoutActivateOptions,
  ) => void;
  setDatasetToolkit: (toolkitId: string | null) => void;
  setShellVisible: (visible: boolean) => void;
  getActiveFitsPath: () => string | null;
  onShowShell?: () => void;
  onError?: (err: unknown) => void;
  signal?: AbortSignal;
}

export type ToolkitPopoutActivator = ((
  toolkitId: string | null,
  opts?: ToolkitPopoutActivateOptions,
) => Promise<void>) & {
  dispose: () => void;
};

function sameActivateOptions(
  a: ToolkitPopoutActivateOptions | undefined,
  b: ToolkitPopoutActivateOptions | undefined,
): boolean {
  return a?.updateUrl === b?.updateUrl && a?.pushState === b?.pushState;
}

function safeClearView(view: ToolkitPopoutTargetView | null | undefined): void {
  if (view && typeof view.setToolkit === 'function') {
    view.setToolkit(null);
  }
}

/**
 * Creates a sequence-guarded controller for activating/exiting the Toolkit Pop-Out
 * view so rapid `activate(id)` -> `activate(null)` transitions never apply stale
 * async results, duplicate in-flight activations coalesce, blocked/null views
 * restore the shell, and `dispose()` / `signal` abort cleans up listeners.
 */
export function createToolkitPopoutActivator(
  deps: ToolkitPopoutActivatorDeps,
): ToolkitPopoutActivator {
  let activeSeq = 0;
  let disposed = Boolean(deps.signal?.aborted);
  let inFlight: {
    seq: number;
    key: string;
    opts: ToolkitPopoutActivateOptions | undefined;
    promise: Promise<void>;
  } | null = null;

  const restoreShell = (
    opts?: ToolkitPopoutActivateOptions,
    view?: ToolkitPopoutTargetView | null,
  ): void => {
    deps.setActiveToolkit(null, opts);
    deps.setDatasetToolkit(null);
    safeClearView(view !== undefined ? view : deps.getExistingPopoutView());
    deps.setShellVisible(true);
    deps.onShowShell?.();
  };

  let abortListenerAttached = false;
  const onAbort = (): void => {
    dispose();
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    activeSeq += 1;
    inFlight = null;
    if (abortListenerAttached && deps.signal && typeof deps.signal.removeEventListener === 'function') {
      try {
        deps.signal.removeEventListener('abort', onAbort);
      } catch {
        // Ignore non-standard AbortSignal teardown errors.
      }
      abortListenerAttached = false;
    }
  };

  if (!disposed && deps.signal && typeof deps.signal.addEventListener === 'function') {
    try {
      deps.signal.addEventListener('abort', onAbort, { once: true });
      abortListenerAttached = true;
    } catch {
      // Ignore non-standard AbortSignal listener errors.
    }
  }

  const activate = (
    toolkitId: string | null,
    opts?: ToolkitPopoutActivateOptions,
  ): Promise<void> => {
    if (disposed) return Promise.resolve();

    const safeOpts = opts
      ? { updateUrl: opts.updateUrl, pushState: opts.pushState }
      : undefined;

    const normalizedInput = typeof toolkitId === 'string' ? toolkitId.trim() : '';
    if (!normalizedInput) {
      activeSeq += 1;
      inFlight = null;
      restoreShell(safeOpts);
      return Promise.resolve();
    }

    const key = normalizedInput.toLowerCase();
    if (inFlight && inFlight.key === key && sameActivateOptions(inFlight.opts, safeOpts)) {
      return inFlight.promise;
    }

    const seq = ++activeSeq;
    let loadPromise:
      | Promise<{ getToolkitById: (id: string) => ExternalToolkitSpec | null }>
      | undefined;
    let viewPromise:
      | Promise<ToolkitPopoutTargetView | null | undefined>
      | undefined;
    try {
      loadPromise = Promise.resolve(deps.loadRegistry());
      viewPromise = Promise.resolve(deps.ensurePopoutView());
    } catch (err) {
      loadPromise?.catch(() => {});
      viewPromise?.catch(() => {});
      if (!disposed && seq === activeSeq) {
        inFlight = null;
        restoreShell(safeOpts);
        deps.onError?.(err);
      }
      return Promise.resolve();
    }

    const promise = Promise.all([loadPromise, viewPromise])
      .then(([registryModule, popoutView]) => {
        if (inFlight?.seq === seq) inFlight = null;
        if (disposed || seq !== activeSeq) return;
        if (!registryModule || typeof registryModule.getToolkitById !== 'function') {
          throw new Error('Toolkit registry module unavailable');
        }
        if (
          !popoutView ||
          typeof popoutView.setToolkit !== 'function' ||
          typeof popoutView.setFitsPath !== 'function'
        ) {
          throw new Error('Toolkit popout view unavailable');
        }
        const spec = registryModule.getToolkitById(normalizedInput);
        if (!spec || typeof spec.id !== 'string' || !spec.id.trim()) {
          restoreShell(safeOpts, popoutView);
          return;
        }
        const fitsPath = deps.getActiveFitsPath();
        if (disposed || seq !== activeSeq) return;
        popoutView.setFitsPath(fitsPath);
        if (disposed || seq !== activeSeq) return;
        const activated = popoutView.setToolkit(spec.id);
        if (disposed || seq !== activeSeq) return;
        if (activated) {
          deps.setActiveToolkit(spec.id, safeOpts);
          deps.setDatasetToolkit(spec.id);
          deps.setShellVisible(false);
        } else {
          restoreShell(safeOpts, popoutView);
        }
      })
      .catch((err) => {
        if (inFlight?.seq === seq) inFlight = null;
        if (disposed || seq !== activeSeq) return;
        restoreShell(safeOpts);
        deps.onError?.(err);
      });

    if (!disposed && seq === activeSeq) {
      inFlight = { seq, key, opts: safeOpts, promise };
    }
    return promise;
  };

  return Object.assign(activate, { dispose });
}

/**
 * A popped-out lab window opens the lab itself, with its own window title; the companion page stays
 * behind it. A toolkit without a lab keeps the companion page.
 */
export async function openPoppedOutLab(deps: {
  toolkitId: string;
  search: string;
  loadRegistry: ToolkitPopoutActivatorDeps['loadRegistry'];
  setTitle: (title: string) => void;
  openLab: (labId: string, preset: string | null) => void;
}): Promise<void> {
  const spec = (await deps.loadRegistry()).getToolkitById(deps.toolkitId);
  if (!spec) return;
  deps.setTitle(`${spec.name}, HaloSight`);
  if (spec.deepLinkLabId) deps.openLab(spec.deepLinkLabId, new URLSearchParams(deps.search).get('preset')?.trim() || null);
}
