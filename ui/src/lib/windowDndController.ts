import type { WorkspaceId } from '../state/workspaceRouter';
import type { IonSpectrum } from '../types';
import { basenameOf, extractNativePathFromDrop, hasDraggedFiles } from './appOrchestration';
import type { DroppedFileRoute, ParsedSpectrumTable } from './fileDropRouter';

export const MODAL_DROPZONE_SELECTOR =
  '[data-slot="drop-zone"], [data-slot="dropzone"], [data-session-dropzone]';

export const OPEN_MODAL_DROPZONE_SELECTOR =
  '.modal-backdrop.open [data-slot="drop-zone"], .modal-backdrop.open [data-slot="dropzone"], .vo-backdrop.open [data-session-dropzone], .modal-overlay.open [data-slot="dropzone"]';

export interface GlobalDropRouteHandlers {
  onActivateWorkspace: (ws: WorkspaceId) => void;
  onRouteFitsFile: (file: File) => Promise<boolean> | void;
  onRouteDs9RegionFile: (file: File) => Promise<boolean> | void;
  onRouteSpectrumTableFile: (file: File) => Promise<void> | void;
  onRouteUniversalImporterFile: (file: File) => void;
  onRouteNativeFitsPath: (fullPath: string) => void;
  onRouteNativeUniversalImporterPath: (fullPath: string) => void;
  onLoadParsedSpectrumTable: (table: ParsedSpectrumTable, spec: IonSpectrum) => void;
  onLoadNativeDs9RegionText: (text: string, filename: string) => Promise<boolean>;
}

export interface WindowDndControllerDeps {
  root: HTMLElement;
  showToast: (message: string, sub?: string) => void;
  playSound?: (kind: 'click' | 'select' | 'popover-open') => void;
  handlers: GlobalDropRouteHandlers;
  loadNativeSimulationPath: (fullPath: string) => Promise<void>;
  openHdf5ModalPrefilled: (filename: string, errorMessage?: string) => void;
  readNativeTextFile: (fullPath: string) => Promise<{ filename: string; content: string }>;
  mountOverlay?: (root: HTMLElement) => Promise<HTMLElement | null>;
  loadFileDropRouter?: () => Promise<typeof import('./fileDropRouter')>;
  resolveBrowserNativePaths?: (
    files: File[],
    dt: DataTransfer | null,
    dtNativePath: string | null,
  ) => Promise<string[] | null>;
  isUniversalImporterOpen?: () => boolean;
  getWindowBounds?: () => { innerWidth: number; innerHeight: number };
}

function asElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== 'object') return null;
  try {
    if ('closest' in target && typeof (target as Element).closest === 'function') {
      return target as Element;
    }
    if ('parentElement' in target) {
      return (target as Node).parentElement ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function isRelatedTargetOutsideRoot(
  root: HTMLElement | null | undefined,
  relatedTarget: EventTarget | null | undefined,
): boolean {
  if (
    !root ||
    typeof root.contains !== 'function' ||
    !relatedTarget ||
    typeof relatedTarget !== 'object'
  ) {
    return false;
  }
  try {
    return 'nodeType' in relatedTarget && !root.contains(relatedTarget as Node);
  } catch {
    return false;
  }
}

export function isModalDropzoneTarget(target: EventTarget | null): boolean {
  const el = asElement(target);
  return Boolean(el?.closest?.(MODAL_DROPZONE_SELECTOR));
}

export function hasOpenModalDropzone(root: ParentNode | null | undefined): boolean {
  if (!root || typeof root.querySelector !== 'function') return false;
  return root.querySelector(OPEN_MODAL_DROPZONE_SELECTOR) !== null;
}

export function shouldResetOverlayOnDragLeave(
  e: Pick<DragEvent, 'relatedTarget' | 'clientX' | 'clientY'>,
  dragDepth: number,
  visible: boolean,
  win?: { innerWidth?: number; innerHeight?: number },
): 'keep-iframe' | 'decrement' | 'reset' {
  if (!e) return 'reset';
  const safeDepth = Number.isFinite(dragDepth) && dragDepth > 0 ? Math.floor(dragDepth) : 0;
  const noRelatedTarget = e.relatedTarget == null;
  if (noRelatedTarget && visible) {
    const winW = win?.innerWidth ?? 0;
    const winH = win?.innerHeight ?? 0;
    const insideViewport =
      Number.isFinite(winW) &&
      Number.isFinite(winH) &&
      Number.isFinite(e.clientX) &&
      Number.isFinite(e.clientY) &&
      winW > 0 &&
      winH > 0 &&
      e.clientX > 0 &&
      e.clientY > 0 &&
      e.clientX < winW &&
      e.clientY < winH;
    if (insideViewport && safeDepth > 0) {
      return 'keep-iframe';
    }
    return 'reset';
  }
  const nextDepth = Math.max(0, safeDepth - 1);
  if (nextDepth === 0 || noRelatedTarget) {
    return 'reset';
  }
  return 'decrement';
}

export function createWindowDndController(deps: WindowDndControllerDeps) {
  const {
    root,
    showToast,
    playSound = () => {},
    handlers,
    loadNativeSimulationPath,
    openHdf5ModalPrefilled,
    readNativeTextFile,
  } = deps;

  const getRouter = deps.loadFileDropRouter ?? (() => import('./fileDropRouter'));
  const mountOverlayFn =
    deps.mountOverlay ??
    ((mountRoot: HTMLElement) =>
      import('./dndOverlay').then(({ mountWindowDndOverlay }) => mountWindowDndOverlay(mountRoot)));

  let overlay: HTMLElement | null = null;
  let overlayLoading: Promise<HTMLElement | null> | null = null;
  let disposed = false;
  let dragDepth = 0;
  let visible = false;

  const ensureOverlayMounted = (): Promise<HTMLElement | null> => {
    if (overlay) return Promise.resolve(overlay);
    if (!overlayLoading) {
      overlayLoading = mountOverlayFn(root)
        .then((el) => {
          if (!el) {
            overlayLoading = null;
            return null;
          }
          if (disposed) {
            el.remove();
            return null;
          }
          overlay = el;
          el.classList.toggle('visible', visible);
          el.setAttribute('aria-hidden', String(!visible));
          return el;
        })
        .catch(() => {
          overlayLoading = null;
          return null;
        });
    }
    return overlayLoading;
  };

  const setVisible = (next: boolean): void => {
    if (disposed && next) return;
    if (visible === next) return;
    visible = next;
    // Sync pointer-events on any 3D portal <iframe> immediately on dragenter/dragleave
    // so dragging across the viewport iframe never triggers spurious dragleave resets.
    root?.classList?.toggle?.('cgs-dnd-active', next);
    if (overlay) {
      overlay.classList.toggle('visible', next);
      overlay.setAttribute('aria-hidden', String(!next));
    } else if (next) {
      void ensureOverlayMounted();
    }
  };

  const resetOverlay = (): void => {
    dragDepth = 0;
    if (!visible) {
      root?.classList?.toggle?.('cgs-dnd-active', false);
      if (overlay) {
        overlay.classList.toggle('visible', false);
        overlay.setAttribute('aria-hidden', 'true');
      }
      return;
    }
    setVisible(false);
  };

  const routeNativeSpectrumPath = async (
    targetPath: string,
    filename: string,
    router: typeof import('./fileDropRouter'),
  ): Promise<void> => {
    try {
      const fileData = await readNativeTextFile(targetPath);
      const parsed = router.parseSpectrumTableText(fileData.content, fileData.filename || filename);
      if (parsed) {
        handlers.onActivateWorkspace('spectra');
        const spec = router.spectrumTableToIonSpectrum(parsed);
        handlers.onLoadParsedSpectrumTable(parsed, spec);
        showToast(
          'Loaded 1D Spectrum Table',
          `${parsed.filename} (${parsed.rowCount} samples: ${parsed.xLabel} vs ${parsed.yLabel})`,
        );
      } else {
        handlers.onActivateWorkspace('cgm');
        handlers.onRouteNativeUniversalImporterPath(targetPath);
        showToast('Opened Universal Importer', filename);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('Failed to read spectrum file', msg);
    }
  };

  const routeNativeDs9Path = async (targetPath: string, filename: string): Promise<void> => {
    try {
      const fileData = await readNativeTextFile(targetPath);
      await handlers.onLoadNativeDs9RegionText(fileData.content, fileData.filename || filename);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('Failed to read DS9 region file', msg);
    }
  };

  // One failing entry must not abort the rest of a multi-file drop or surface as an unhandled rejection.
  const guardRoute = async (label: string, fn: () => Promise<unknown> | unknown): Promise<void> => {
    try {
      await fn();
    } catch (err) {
      showToast(`Could not open ${label}`, err instanceof Error ? err.message : String(err));
    }
  };

  const handleNativePaths = async (paths: string[]): Promise<void> => {
    const cleaned = paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
    if (cleaned.length === 0) return;

    const router = await getRouter();
    if (disposed) return;
    const plan = router.planMultiFileDrop(cleaned, (p) => p);
    if (plan.routes.length === 0) {
      playSound('click');
      const unsupportedNames = plan.unsupported.slice(0, 3).map((u) => u.route.filename);
      const extra = plan.unsupported.length > 3 ? ` (+${plan.unsupported.length - 3} more)` : '';
      showToast(
        'Drop a supported file (.fits, .hdf5, .h5, .csv, .tsv, .reg, .tipsy, .enzo)',
        unsupportedNames.length > 0 ? `${unsupportedNames.join(', ')}${extra}` : basenameOf(cleaned[0]),
      );
      return;
    }

    if (plan.unsupported.length > 0) {
      const skippedNames = plan.unsupported.slice(0, 3).map((u) => u.route.filename).join(', ');
      const extra = plan.unsupported.length > 3 ? ` (+${plan.unsupported.length - 3} more)` : '';
      showToast(
        `Skipped ${plan.unsupported.length} unsupported ${plan.unsupported.length === 1 ? 'file' : 'files'}`,
        `${skippedNames}${extra}`,
      );
    }

    const importerOpen = deps.isUniversalImporterOpen?.() ?? false;
    if (importerOpen && plan.routes.length === 1) {
      const only = plan.routes[0];
      if (
        only.route.category === 'universal-importer' ||
        only.route.category === 'spectrum-table' ||
        only.route.category === 'hdf5' ||
        only.route.category === 'numpy-volume'
      ) {
        handlers.onRouteNativeUniversalImporterPath(only.item);
        return;
      }
    }

    for (const entry of plan.routes) {
      const targetPath = entry.item;
      const route: DroppedFileRoute = entry.route;
      await guardRoute(basenameOf(targetPath), async () => {
      if (route.category === 'fits') {
        playSound('select');
        handlers.onActivateWorkspace('fits');
        handlers.onRouteNativeFitsPath(targetPath);
      } else if (route.category === 'hdf5' || route.category === 'numpy-volume') {
        handlers.onActivateWorkspace('cgm');
        await loadNativeSimulationPath(targetPath);
      } else if (route.category === 'universal-importer') {
        playSound('popover-open');
        handlers.onActivateWorkspace('cgm');
        handlers.onRouteNativeUniversalImporterPath(targetPath);
      } else if (route.category === 'spectrum-table') {
        playSound('select');
        await routeNativeSpectrumPath(targetPath, route.filename, router);
      } else if (route.category === 'ds9-region') {
        playSound('select');
        handlers.onActivateWorkspace('fits');
        await routeNativeDs9Path(targetPath, route.filename);
      }
      });
    }
  };

  const routeBrowserFiles = async (files: File[], items: Array<import('./fileDropRouter').BrowserDropItemLike | null>): Promise<void> => {
    const router = await getRouter();
    if (disposed) return;
    const regularFiles: File[] = [];
    const folderNames: string[] = [];

    files.forEach((file, idx) => {
      if (!file) return;
      if (router.isBrowserDirectoryEntry(file, items[idx] ?? null)) {
        folderNames.push(file.name);
      } else {
        regularFiles.push(file);
      }
    });

    if (regularFiles.length === 0 && folderNames.length > 0) {
      playSound('click');
      const msg = router.getFolderDropRejectionMessage(folderNames[0]);
      showToast('Folder drop requires local path', msg);
      if (/^(?:snapdir[_-]|output_\d+|(?:dd|rd)\d+)/i.test(folderNames[0])) {
        openHdf5ModalPrefilled(folderNames[0], msg);
      }
      return;
    }

    if (folderNames.length > 0) {
      showToast('Skipped folder drop in browser', router.getFolderDropRejectionMessage(folderNames[0]));
    }

    const plan = router.planMultiFileDrop(regularFiles, (f) => f.name);
    if (plan.routes.length === 0) {
      playSound('click');
      const unsupportedNames = plan.unsupported.slice(0, 3).map((u) => u.route.filename);
      const extra = plan.unsupported.length > 3 ? ` (+${plan.unsupported.length - 3} more)` : '';
      showToast(
        'Drop a supported file (.fits, .hdf5, .h5, .csv, .tsv, .reg, .tipsy, .enzo)',
        unsupportedNames.length > 0
          ? `${unsupportedNames.join(', ')}${extra}`
          : (regularFiles[0]?.name ?? 'Unsupported file'),
      );
      return;
    }

    if (plan.unsupported.length > 0) {
      const skippedNames = plan.unsupported.slice(0, 3).map((u) => u.route.filename).join(', ');
      const extra = plan.unsupported.length > 3 ? ` (+${plan.unsupported.length - 3} more)` : '';
      showToast(
        `Skipped ${plan.unsupported.length} unsupported ${plan.unsupported.length === 1 ? 'file' : 'files'}`,
        `${skippedNames}${extra}`,
      );
    }

    let openedHdf5Modal = false;
    for (const entry of plan.routes) {
      const targetFile = entry.item;
      const route = entry.route;
      await guardRoute(targetFile.name, async () => {
        const sizeCheck = router.checkDroppedFileSize(targetFile, route);
        if (!sizeCheck.allowed) {
          playSound('click');
          showToast(sizeCheck.title ?? 'File too large', sizeCheck.message);
          return;
        }
        if (route.category === 'fits') {
          playSound('select');
          handlers.onActivateWorkspace('fits');
          await handlers.onRouteFitsFile(targetFile);
        } else if (route.category === 'ds9-region') {
          playSound('select');
          handlers.onActivateWorkspace('fits');
          await handlers.onRouteDs9RegionFile(targetFile);
        } else if (route.category === 'spectrum-table') {
          playSound('select');
          await handlers.onRouteSpectrumTableFile(targetFile);
        } else if (route.category === 'universal-importer') {
          playSound('popover-open');
          handlers.onActivateWorkspace('cgm');
          handlers.onRouteUniversalImporterFile(targetFile);
        } else if (!openedHdf5Modal) {
          openedHdf5Modal = true;
          playSound('popover-open');
          handlers.onActivateWorkspace('cgm');
          openHdf5ModalPrefilled(targetFile.name);
          showToast(
            'Local path required in browser',
            `Select ${targetFile.name} in Browse Local Files or enter its folder path`,
          );
        }
      });
    }
  };

  const defaultResolveBrowserNativePaths = async (
    files: File[],
    _dt: DataTransfer | null,
    dtNativePath: string | null,
  ): Promise<string[] | null> => {
    const { pickPrimaryDroppedFile } = await getRouter();
    const primaryRoute = pickPrimaryDroppedFile(files.map((f) => f.name));
    const targetFile = primaryRoute
      ? files.find((f) => f.name === primaryRoute.filename) ?? files[0] ?? null
      : files[0] ?? null;
    const nativePath = extractNativePathFromDrop(targetFile, null) ?? dtNativePath;
    if (!nativePath) return null;
    const allPaths = files
      .map((f) => extractNativePathFromDrop(f, null))
      .filter((p): p is string => Boolean(p));
    return allPaths.length > 0 ? allPaths : [nativePath];
  };

  const resolveNativePaths = deps.resolveBrowserNativePaths ?? defaultResolveBrowserNativePaths;

  const onDragEnter = (e: DragEvent): void => {
    if (disposed || !e || !hasDraggedFiles(e)) return;
    if (isModalDropzoneTarget(e.target) || hasOpenModalDropzone(root)) {
      if (visible || dragDepth > 0 || !Number.isFinite(dragDepth)) resetOverlay();
      return;
    }
    e.preventDefault();
    dragDepth = Number.isFinite(dragDepth) && dragDepth > 0 ? dragDepth + 1 : 1;
    setVisible(true);
  };

  const onDragOver = (e: DragEvent): void => {
    if (disposed || !e || !hasDraggedFiles(e)) return;
    if (isModalDropzoneTarget(e.target) || hasOpenModalDropzone(root)) {
      if (visible || dragDepth > 0 || !Number.isFinite(dragDepth)) resetOverlay();
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
    if (!visible) {
      dragDepth = Number.isFinite(dragDepth) && dragDepth > 0 ? dragDepth : 1;
      setVisible(true);
    }
  };

  const onDragLeave = (e: DragEvent): void => {
    if (disposed || !e) return;
    if (!visible && (!Number.isFinite(dragDepth) || dragDepth <= 0)) {
      dragDepth = 0;
      return;
    }
    if (overlay !== null && e.target === overlay && e.relatedTarget == null) {
      resetOverlay();
      return;
    }
    if (isRelatedTargetOutsideRoot(root, e.relatedTarget)) {
      resetOverlay();
      return;
    }
    const bounds =
      deps.getWindowBounds?.() ??
      (typeof window !== 'undefined'
        ? { innerWidth: window.innerWidth, innerHeight: window.innerHeight }
        : { innerWidth: 0, innerHeight: 0 });
    const action = shouldResetOverlayOnDragLeave(e, dragDepth, visible, bounds);
    if (action === 'keep-iframe') return;
    if (action === 'reset') {
      resetOverlay();
    } else {
      dragDepth = Number.isFinite(dragDepth) && dragDepth > 0 ? Math.max(0, dragDepth - 1) : 0;
      if (dragDepth === 0) {
        resetOverlay();
      }
    }
  };

  const onDrop = (e: DragEvent): Promise<void> | void => {
    if (disposed) return;
    if (!e) {
      resetOverlay();
      return;
    }
    // Never hijack drops aimed at an active modal dropzone (UniversalImporterModal,
    // ProjectBundleModal, Hdf5Modal, VoInteropModal): let bubble listeners handle them.
    if (isModalDropzoneTarget(e.target)) {
      resetOverlay();
      return;
    }

    const dt = e.dataTransfer;
    const rawFiles = Array.from(dt?.files ?? []);
    const rawItems = Array.from(dt?.items ?? []) as import('./fileDropRouter').BrowserDropItemLike[];
    const files: File[] = [];
    const dtItems: Array<import('./fileDropRouter').BrowserDropItemLike | null> = [];
    rawFiles.forEach((file, idx) => {
      if (!file) return;
      files.push(file);
      dtItems.push(rawItems[idx] ?? null);
    });
    const dtNativePath = extractNativePathFromDrop(null, dt);
    const isFileDrop = hasDraggedFiles(e) || files.length > 0 || dtNativePath !== null;
    resetOverlay();
    if (!isFileDrop) return;

    e.preventDefault();
    e.stopPropagation();

    // If a modal with a dropzone is open and the user missed its dropzone onto the
    // backdrop, prevent browser navigation without routing away from the modal.
    if (hasOpenModalDropzone(root)) {
      return;
    }

    if (files.length === 0) {
      if (dtNativePath) {
        return guardRoute(basenameOf(dtNativePath), () => handleNativePaths([dtNativePath]));
      }
      return;
    }

    return guardRoute(files[0]?.name ?? 'dropped files', () =>
      resolveNativePaths(files, dt, dtNativePath).then((nativePaths) => {
        if (disposed) return;
        return nativePaths && nativePaths.length > 0
          ? handleNativePaths(nativePaths)
          : routeBrowserFiles(files, dtItems);
      }),
    );
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (disposed || !e) return;
    if (e.key === 'Escape' && (visible || dragDepth > 0 || !Number.isFinite(dragDepth))) {
      resetOverlay();
    }
  };

  const dispose = (): void => {
    disposed = true;
    resetOverlay();
    overlay?.remove();
    overlay = null;
    overlayLoading = null;
  };

  return {
    onDragEnter,
    onDragOver,
    onDragLeave,
    onDrop,
    onDragEnd: resetOverlay,
    onKeyDown,
    handleNativePaths: (paths: string[]) => {
      const safePaths = Array.isArray(paths) ? paths : [];
      const firstValid =
        typeof safePaths[0] === 'string' && safePaths[0].trim().length > 0
          ? basenameOf(safePaths[0])
          : 'dropped files';
      return guardRoute(firstValid, () => handleNativePaths(safePaths));
    },
    resetOverlay,
    setVisible,
    isVisible: () => visible,
    getDragDepth: () => dragDepth,
    dispose,
  };
}
