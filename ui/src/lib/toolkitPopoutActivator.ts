import type { ExternalToolkitSpec } from './toolkitRegistry';

export interface ToolkitPopoutTargetView {
  setFitsPath(fitsPath: string | null): void;
  setToolkit(toolkitId: string | null): boolean;
}

export interface ToolkitPopoutActivatorDeps {
  loadRegistry: () => Promise<{ getToolkitById: (id: string) => ExternalToolkitSpec | null }>;
  ensurePopoutView: () => Promise<ToolkitPopoutTargetView>;
  getExistingPopoutView: () => ToolkitPopoutTargetView | null;
  setActiveToolkit: (
    toolkitId: string | null,
    opts?: { updateUrl?: boolean; pushState?: boolean },
  ) => void;
  setDatasetToolkit: (toolkitId: string | null) => void;
  setShellVisible: (visible: boolean) => void;
  getActiveFitsPath: () => string | null;
  onShowShell?: () => void;
  onError?: (err: unknown) => void;
}

/**
 * Creates a sequence-guarded controller for activating/exiting the Toolkit Pop-Out
 * view so rapid `activate(id)` -> `activate(null)` transitions never apply stale
 * async results and dynamic chunk load failures never cause unhandled rejections.
 */
export function createToolkitPopoutActivator(deps: ToolkitPopoutActivatorDeps) {
  let activeSeq = 0;

  return (
    toolkitId: string | null,
    opts?: { updateUrl?: boolean; pushState?: boolean },
  ): Promise<void> => {
    const seq = ++activeSeq;
    if (!toolkitId) {
      deps.setActiveToolkit(null, opts);
      deps.setDatasetToolkit(null);
      deps.getExistingPopoutView()?.setToolkit(null);
      deps.setShellVisible(true);
      deps.onShowShell?.();
      return Promise.resolve();
    }

    return Promise.all([deps.loadRegistry(), deps.ensurePopoutView()])
      .then(([{ getToolkitById }, popoutView]) => {
        if (seq !== activeSeq) return;
        const spec = getToolkitById(toolkitId);
        deps.setActiveToolkit(spec?.id ?? null, opts);
        if (spec) {
          deps.setDatasetToolkit(spec.id);
          deps.setShellVisible(false);
          popoutView.setFitsPath(deps.getActiveFitsPath());
          popoutView.setToolkit(spec.id);
        } else {
          deps.setDatasetToolkit(null);
          popoutView.setToolkit(null);
          deps.setShellVisible(true);
          deps.onShowShell?.();
        }
      })
      .catch((err) => {
        if (seq !== activeSeq) return;
        deps.setActiveToolkit(null, opts);
        deps.setDatasetToolkit(null);
        deps.getExistingPopoutView()?.setToolkit(null);
        deps.setShellVisible(true);
        deps.onShowShell?.();
        deps.onError?.(err);
      });
  };
}
