import { bindDisplayPrefs, RESET_DISPLAY_EVENT } from './state/displayPrefs';
import { installRailResize } from './lib/railResize';
import { requestUpdateCheck } from './lib/updateBus';
import { installPopoutSizeMemory } from './lib/popoutWindow';
import { installProvenanceLineHook } from './lib/engineProvenanceLine';
import './styles/fonts.css';
import './styles/studio.css';
import './styles/tactile-workspaces.css';
import './styles/glass-icons.css';
import './styles/contextual-cursors.css';
import './styles/nonblocking-loading.css';
import {
  API_BASE,
  checkBackendHealth,
  externalHttpsUrl,
  formatPhysicalLength,
  getDesktopBackendError,
  getPhysicalRayBounds,
  initDesktopBackend,
  installDesktopLinkRouting,
  isTauriRuntime,
  openExternalHttpsUrl,
  openNativeSnapshot,
  readLocalTextFile,
  toServerAssetUrl,
} from './api/coreClient';
import { initLiveRpcSync, liveRpcClient } from './api/liveRpc';
import { copyTextToClipboard } from './lib/kinematics';
import { scheduleIdleWarmup } from './lib/idleWarmup';
import { normalizeToolkitId } from './lib/toolkitIds';
import { createToolkitPopoutActivator, openPoppedOutLab } from './lib/toolkitPopoutActivator';
import { volumeDecodeClient } from './workers/volumeDecodeClient';
import type { FigureComposerContext } from './components/FigureComposerModal';
import type { HodSurveyPresetId } from './components/HalotoolsToolkitModal';
import { installGlobalErrorBoundary, sanitizeErrorMessage } from './components/ErrorBoundary';
import { mountIconSprite } from './components/IconSprite';
import type { LabsHubActions, LabsHubModalOptions } from './data/labsHubCatalog';
import type { MacroPreviewTabId, MacroReplayStepResult } from './components/MacroRecorderModal';
import type { ProjectBundleTabId } from './components/ProjectBundleModal';
import type { RoiBoxPayload } from './components/RoiBundlePanel';
import type { ScaleLadderLabAction } from './components/ScaleLadderModal';
import { ScaleRail } from './components/ScaleRail';
import { WelcomeCard } from './components/WelcomeCard';
import { pickExample, startFirstRun } from './lib/firstRun';
import { SpectraPane } from './components/SpectraPane';
import type { ExplainerCaseId } from './components/SpectrumExplainerModal';
import { SplitPane } from './components/SplitPane';
import { StatusBar } from './components/StatusBar';
import { activityStore } from './state/activityStore';
import { installUnifiedTooltip, unifiedTooltip } from './lib/unifiedTooltip';
import { TopHeader } from './components/TopHeader';
import { PopoutToolbar } from './components/WorkspaceBar';
import {
  Viewport3D,
  type CameraPreset,
  type DopplerRayProfile,
  type ExplorerLayerId,
  type ProjectionMode,
  type RayPickResult,
  type RoiSelectionResult,
} from './components/Viewport3D';
import { wireExplorerEntry } from './components/explorerHudModel';
import type { VoInteropTabId } from './components/VoInteropModal';
import {
  DEFAULT_B_TURB_KMS,
  CATALOG_OBJECTS,
  RETIRED_PRESET_EVENT,
  ensureFullCatalogLoaded,
  resolveActiveFieldWindow,
  resolveRetiredPreset,
  takeRetiredPresetNote,
} from './data/catalog';
import {
  basenameOf,
  extractNativePathFromDrop,
  findFirstObjectForScale,
  readFavoriteIds,
  unitToKpcFactor,
  writeFavoriteIds,
} from './lib/appOrchestration';
import {
  createWindowDndController,
  hasOpenModalDropzone,
  type GlobalDropRouteHandlers,
} from './lib/windowDndController';
import { normalizeDeepLinkLabId, parseDeepLinkParams } from './lib/deepLinks';
import { createLazyModal } from './lib/lazyModal';
import {
  applyMacroCastSightline,
  applyMacroLabOrExportStep,
  applyMacroSetCamera,
  applyMacroSetRendering,
  type MacroReplayDeps,
} from './lib/macroReplay';
import {
  bindPaletteLoaderToStore,
  bindTauriEventSafe,
  createResilientAsyncCache,
  disposeTauriListenerBag,
  findButtonByDataset,
  isCgmShortcutWorkspace,
  isTrustedViewportKeydownMessage,
  shouldAllowKeyInToolkitPopout,
  VALID_COLORMAPS,
  VALID_FIELD_IDS,
  type TauriListenerBag,
} from './lib/mainLifecycleGuards';
import { isResearchOnlyNativeMenuAction, isResearchOnlyShortcut } from './lib/controlRules';
import {
  buildMainWindowUrl,
  buildWorkspaceUrl,
  hasExplicitWorkspaceInSearch,
  isPopoutSearch,
  isSplitViewActive,
  parsePopoutWindowFromSearch,
  parseToolkitFromSearch,
  parseWorkspaceFromSearch,
  resolveEffectiveSplitLayout,
  resolvePopoutWindowRoute,
  type WorkspaceId,
  workspaceRouter,
} from './state/workspaceRouter';
import { resolveRemoteDisplayTarget } from './lib/remoteQueue';
import { formatGalaxyFrame, recenterLocalGalaxy } from './lib/galaxyFrame';
import {
  formatObservatoryWindow,
  getObservatoryPreset,
  setObservedRedshift,
  setObservatoryPreset,
} from './lib/observatories';
import {
  cycleCompareMode,
  getCompareMode,
  getPinnedRef,
  setPinnedRef,
  toggleBlinkSide,
  type PinnedComparisonRef,
} from './state/comparison';
import { NavigationHistory, type NavHistoryEntry } from './state/history';
import { macroStore, type MacroStep } from './state/macroStore';
import { ModalManager } from './state/modalManager';
import { createLazyBgActivityController } from './lib/bgActivityLazy';
import { createToastController } from './lib/toastController';
import { runFeedbackCommand } from './lib/feedbackReport';
import {
  consumeEscapeEvent,
  hasOpenMenuOverlay,
  hasOpenModalOverlay,
  isInteractiveSpaceTarget,
} from './lib/modalOverlayGuard';
import { settingsStore } from './state/settings';
import { parseWorkspaceHash, store } from './state/store';
import {
  isEditableShortcutTarget,
  UndoHistoryStack,
  type UndoSnapshot,
} from './state/undoHistory';
import type {
  ScienceWorkflowDef,
  WorkflowActionId,
  WorkflowContextSnapshot,
} from './state/workflowEngine';
import {
  getWorkspacePresetById,
  saveCustomWorkspacePreset,
  setActiveWorkspacePresetId,
} from './state/workspacePresets';
import type {
  ColormapId,
  CosmicObject,
  FieldId,
  ScaleId,
  SpectraViewMode,
  ThemeMode,
  UiMode,
} from './types';
import { installDelegatedRovingTablist } from './lib/rovingTablist';
import { installDocumentModalFocusTrap } from './lib/modalFocusTrap';
import { uisfx } from './utils/uisfx';
import {
  isMacPlatform,
  isPtyShellTarget,
  isTerminalShortcutTarget,
  isTypedCharChord,
  primaryShortcutAction,
  shortcutKey,
} from './lib/shortcutKeys';

const OPEN_MODAL_SELECTOR =
  '.modal-backdrop.open, .vo-backdrop.open, .ion-zoom-backdrop.open, .palette-backdrop.open, .obs2d-ds9-overlay.open';
const OPEN_MODAL_DIALOG_SELECTOR = '[role="dialog"][aria-modal="true"]';
const MODAL_WATCH_SELECTOR =
  '.modal-backdrop, .vo-backdrop, .ion-zoom-backdrop, .palette-backdrop, .obs2d-ds9-overlay, [role="dialog"]';

function isElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected || el.hidden) return false;
  if ('inert' in el && Boolean((el as HTMLElement & { inert?: boolean }).inert)) return false;
  if (el.hasAttribute('inert')) return false;
  if (el.closest('[hidden], [inert]')) return false;
  if (el.getAttribute('aria-hidden') === 'true' || el.closest('[aria-hidden="true"]')) {
    return false;
  }
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  return el.getClientRects().length > 0;
}

export function getOpenModalBackdrops(): HTMLElement[] {
  const seen = new Set<HTMLElement>();
  const open: HTMLElement[] = [];

  for (const el of document.querySelectorAll<HTMLElement>(OPEN_MODAL_SELECTOR)) {
    if (isElementVisible(el) && !seen.has(el)) {
      seen.add(el);
      open.push(el);
    }
  }

  for (const dialog of document.querySelectorAll<HTMLElement>(OPEN_MODAL_DIALOG_SELECTOR)) {
    if (!isElementVisible(dialog) || seen.has(dialog)) continue;
    // Deduplicate dialogs that already live inside a tracked open backdrop
    if (open.some((backdrop) => backdrop.contains(dialog))) continue;
    seen.add(dialog);
    open.push(dialog);
  }

  return open;
}

/**
 * Reusable keyboard focus-trap & ARIA focus-restoration manager for all open dialogs
 * (`.modal-backdrop.open`, `.ion-zoom-backdrop.open`, `.palette-backdrop.open`).
 * Keeps `Tab` / `Shift+Tab` inside the topmost dialog and restores focus cleanly to
 * the triggering control when the modal closes via `Esc`, backdrop click, or close button.
 */
export function installModalFocusTrap(): () => void {
  return installDocumentModalFocusTrap({
    getOpenModalBackdrops,
    isElementVisible,
    openModalSelector: OPEN_MODAL_SELECTOR,
    openModalDialogSelector: OPEN_MODAL_DIALOG_SELECTOR,
    modalWatchSelector: MODAL_WATCH_SELECTOR,
    attributeFilter: ['class', 'hidden', 'style', 'aria-hidden'],
  });
}

async function copyTextReliable(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback for non-secure http://127.0.0.1 contexts
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}


interface TauriDragPayload {
  paths?: string[];
}

interface TauriEventLike<T = unknown> {
  payload?: T;
}

interface TauriGlobalLike {
  core?: {
    invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
  event?: {
    listen?: (
      eventName: string,
      handler: (event: TauriEventLike<unknown>) => void,
    ) => Promise<() => void> | (() => void);
  };
}

function installWindowHdf5DropOverlay(
  root: HTMLElement,
  ensureHdf5Modal: () => Promise<{ el: HTMLElement }>,
  showToast: (message: string, sub?: string) => void,
  handlers: GlobalDropRouteHandlers,
  isUniversalImporterOpen?: () => boolean,
): () => void {
  const openHdf5ModalPrefilled = (filename: string, errorMessage?: string) => {
    store.closeAllModals();
    store.patch({ hdf5ModalOpen: true });

    void ensureHdf5Modal()
      .then((hdf5Modal) => {
        if (!store.get().hdf5ModalOpen) return;
        const applyFields = () => {
          if (!store.get().hdf5ModalOpen) return;
          const pathInput = hdf5Modal.el.querySelector<HTMLInputElement>('[data-slot="path-input"]');
          const feedbackEl = hdf5Modal.el.querySelector<HTMLElement>('[data-slot="feedback"]');
          if (pathInput) {
            pathInput.value = filename;
            pathInput.focus({ preventScroll: true });
            try {
              pathInput.setSelectionRange(0, 0);
            } catch {
              // ignore selection errors
            }
          }
          if (feedbackEl) {
            if (errorMessage) {
              feedbackEl.classList.add('is-error');
              feedbackEl.textContent = errorMessage;
            } else {
              feedbackEl.classList.remove('is-error');
              feedbackEl.textContent = `Dropped "${filename}" — browsers hide local folder paths for security. Select it in Browse Local Files below, or prepend its directory path above and press Enter.`;
            }
          }
        };

        applyFields();
        requestAnimationFrame(applyFields);
      })
      .catch((err) => {
        store.patch({ hdf5ModalOpen: false });
        // store.subscribe already surfaces the Failed to load HDF5 modal toast when hdf5ModalOpen toggles
        void err;
      });
  };

  const loadNativePath = async (fullPath: string) => {
    const fileLabel = basenameOf(fullPath);
    uisfx.play('select');
    showToast('Loading simulation…', fileLabel);
    try {
      const res = await openNativeSnapshot(fullPath);
      res.object.openedWith = {};
      const existing = store.get().nativeSnapshots.filter((s) => s.id !== res.object.id);
      store.patch({
        engineMode: 'rust-local',
        nativeSnapshots: [res.object, ...existing],
        hdf5ModalOpen: false,
      });
      store.selectObject(res.object);
      store.updateTelemetry({
        voxelizeLatencyMs: res.latencyMs,
        lastError: null,
      });
      const nWarn = res.streamingStats?.unit_warnings?.length ?? 0;
      const warnTxt = nWarn > 0 ? `, ${nWarn} import ${nWarn === 1 ? 'warning' : 'warnings'}` : '';
      showToast(`Loaded ${res.object.name}`, `${res.latencyMs.toFixed(1)} ms (Rust Engine)${warnTxt}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      openHdf5ModalPrefilled(fullPath, `Failed to open dropped simulation: ${msg}`);
    }
  };

  const controller = createWindowDndController({
    root,
    showToast,
    playSound: (kind) => uisfx.play(kind),
    handlers,
    loadNativeSimulationPath: loadNativePath,
    openHdf5ModalPrefilled,
    readNativeTextFile: (fullPath) => readLocalTextFile(fullPath),
    isUniversalImporterOpen,
    resolveBrowserNativePaths: async (files, _dt, dtNativePath) => {
      const { pickPrimaryDroppedFile } = await import('./lib/fileDropRouter');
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
    },
  });

  window.addEventListener('dragenter', controller.onDragEnter, true);
  window.addEventListener('dragover', controller.onDragOver, true);
  window.addEventListener('dragleave', controller.onDragLeave, true);
  window.addEventListener('drop', controller.onDrop, true);
  window.addEventListener('dragend', controller.resetOverlay, true);
  window.addEventListener('blur', controller.resetOverlay);
  window.addEventListener('keydown', controller.onKeyDown, true);

  // Optional Tauri v2/v1 desktop native file-drop event integration (no npm package required)
  const tauriBag: TauriListenerBag = { disposed: false, unlisteners: [] };
  const tauriListen = (window as unknown as { __TAURI__?: TauriGlobalLike }).__TAURI__?.event?.listen;
  if (typeof tauriListen === 'function') {
    const bindTauri = (eventName: string, handler: (ev: TauriEventLike<unknown>) => void) => {
      bindTauriEventSafe(tauriListen, eventName, handler, tauriBag);
    };

    bindTauri('tauri://drag-enter', () => {
      if (!hasOpenModalDropzone(root)) controller.setVisible(true);
    });
    bindTauri('tauri://drag-over', () => {
      if (!hasOpenModalDropzone(root)) controller.setVisible(true);
    });
    bindTauri('tauri://drag-leave', () => controller.resetOverlay());
    bindTauri('tauri://drag-drop', (ev) => {
      controller.resetOverlay();
      const payload = ev.payload as TauriDragPayload | string[] | undefined;
      const paths = Array.isArray(payload) ? payload : Array.isArray(payload?.paths) ? payload.paths : [];
      void controller.handleNativePaths(paths);
    });
    // Tauri v1 event aliases
    bindTauri('tauri://file-drop-hover', () => {
      if (!hasOpenModalDropzone(root)) controller.setVisible(true);
    });
    bindTauri('tauri://file-drop-cancelled', () => controller.resetOverlay());
    bindTauri('tauri://file-drop', (ev) => {
      controller.resetOverlay();
      const paths = Array.isArray(ev.payload) ? (ev.payload as string[]) : [];
      void controller.handleNativePaths(paths);
    });
    // OS file-open associations (.fits, .hdf5, .h5, .cgs1) from macOS RunEvent::Opened or CLI launch
    bindTauri('cgs-open-file', (ev) => {
      const paths = Array.isArray(ev.payload)
        ? (ev.payload as unknown[]).filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        : [];
      if (paths.length > 0) {
        void controller.handleNativePaths(paths);
      }
    });
  }

  const tauriInvoke = (window as unknown as { __TAURI__?: TauriGlobalLike }).__TAURI__?.core?.invoke;
  if (
    typeof tauriInvoke === 'function' &&
    !isPopoutSearch(window.location.search) &&
    !parseToolkitFromSearch(window.location.search)
  ) {
    void tauriInvoke<string[]>('take_pending_open_files')
      .then((pending) => {
        if (tauriBag.disposed || !Array.isArray(pending) || pending.length === 0) return;
        const paths = pending.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
        if (paths.length > 0) {
          void controller.handleNativePaths(paths);
        }
      })
      .catch(() => {
        // Ignore ACL or unavailable command errors in non-main / browser contexts
      });
  }

  return () => {
    window.removeEventListener('dragenter', controller.onDragEnter, true);
    window.removeEventListener('dragover', controller.onDragOver, true);
    window.removeEventListener('dragleave', controller.onDragLeave, true);
    window.removeEventListener('drop', controller.onDrop, true);
    window.removeEventListener('dragend', controller.resetOverlay, true);
    window.removeEventListener('blur', controller.resetOverlay);
    window.removeEventListener('keydown', controller.onKeyDown, true);
    disposeTauriListenerBag(tauriBag);
    controller.dispose();
  };
}

const EXPORT_ICON_SVG = `
<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M8 2.2v7.2"/>
  <path d="M5.2 5L8 2.2 10.8 5"/>
  <path d="M3 9.5v2.7A1.8 1.8 0 0 0 4.8 14h6.4a1.8 1.8 0 0 0 1.8-1.8V9.5"/>
</svg>
`;

function getActiveRightTab(spectraEl: HTMLElement): SpectraViewMode {
  const activeBtn = spectraEl.querySelector<HTMLButtonElement>('[data-view].active');
  const raw = activeBtn?.dataset.view;
  if (raw === 'analysis') return 'analysis';
  if (raw === 'detectability') return 'detectability';
  return 'spectra';
}

let suppressRightTabUndoDepth = 0;

function setActiveRightTab(
  spectraEl: HTMLElement,
  tab: SpectraViewMode,
  opts?: { silent?: boolean },
): void {
  const target = spectraEl.querySelector<HTMLButtonElement>(`[data-view="${tab}"]`);
  if (target && !target.classList.contains('active')) {
    if (opts?.silent) {
      suppressRightTabUndoDepth += 1;
      try {
        target.click();
      } finally {
        suppressRightTabUndoDepth = Math.max(0, suppressRightTabUndoDepth - 1);
      }
    } else {
      target.click();
    }
  }
}

function readAnalysisSessionState(spectraEl: HTMLElement): Record<string, unknown> {
  const modeBtn = spectraEl.querySelector<HTMLButtonElement>('[data-analysis-mode].active');
  const ionSel = spectraEl.querySelector<HTMLSelectElement>('[data-slot="ion-select"]');
  const ionXSel = spectraEl.querySelector<HTMLSelectElement>('[data-slot="ion-x-select"]');
  const threshSlider = spectraEl.querySelector<HTMLInputElement>('[data-slot="fc-thresh-slider"]');
  const phaseColorBtn = spectraEl.querySelector<HTMLButtonElement>('[data-phase-color].active');
  const cloudyModelSel = spectraEl.querySelector<HTMLSelectElement>('[data-cloudy-model]');
  return {
    mode: modeBtn?.dataset.analysisMode ?? 'radial-phase',
    ion: ionSel?.value ?? 'OVI',
    ionX: ionXSel?.value ?? 'CIV',
    fcThreshold: threshSlider ? Number(threshSlider.value) : null,
    phaseColor: phaseColorBtn?.dataset.phaseColor ?? 'metallicity',
    cloudyModel: cloudyModelSel?.value ?? 'c23-fg20',
  };
}

function applyAnalysisSessionState(
  spectraEl: HTMLElement,
  raw: Record<string, unknown> | undefined,
): void {
  if (!raw || typeof raw !== 'object') return;
  if (typeof raw.mode === 'string') {
    const modeBtn = findButtonByDataset(spectraEl, '[data-analysis-mode]', 'analysisMode', raw.mode);
    if (modeBtn && !modeBtn.classList.contains('active')) modeBtn.click();
  }
  if (typeof raw.ion === 'string') {
    const ionSel = spectraEl.querySelector<HTMLSelectElement>('[data-slot="ion-select"]');
    if (ionSel && Array.from(ionSel.options).some((o) => o.value === raw.ion)) {
      ionSel.value = raw.ion;
      ionSel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
  if (typeof raw.ionX === 'string') {
    const ionXSel = spectraEl.querySelector<HTMLSelectElement>('[data-slot="ion-x-select"]');
    if (ionXSel && Array.from(ionXSel.options).some((o) => o.value === raw.ionX)) {
      ionXSel.value = raw.ionX;
      ionXSel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
  if (typeof raw.fcThreshold === 'number' && Number.isFinite(raw.fcThreshold)) {
    const threshSlider = spectraEl.querySelector<HTMLInputElement>('[data-slot="fc-thresh-slider"]');
    if (threshSlider) {
      threshSlider.value = raw.fcThreshold.toFixed(1);
      threshSlider.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
  if (typeof raw.phaseColor === 'string') {
    const phaseBtn = findButtonByDataset(
      spectraEl,
      '[data-phase-color]',
      'phaseColor',
      raw.phaseColor,
    );
    if (phaseBtn && !phaseBtn.classList.contains('active')) phaseBtn.click();
  }
  if (typeof raw.cloudyModel === 'string') {
    const cloudySel = spectraEl.querySelector<HTMLSelectElement>('[data-cloudy-model]');
    if (cloudySel && Array.from(cloudySel.options).some((o) => o.value === raw.cloudyModel)) {
      cloudySel.value = raw.cloudyModel;
      cloudySel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
}

function jumpToScale(scale: ScaleId): void {
  uisfx.play('scale');
  const st = store.get();
  const first = findFirstObjectForScale(scale, st.nativeSnapshots, CATALOG_OBJECTS);
  // An explicit scale switch leaves Saved and clears the search (selectObject keeps Saved otherwise).
  if (scale !== st.activeScale) store.patch({ suiteFilter: 'ALL', searchQuery: '', sortBy: 'default' });
  if (first) {
    store.selectObject(first);
  } else {
    store.patch({ activeScale: scale });
  }
}

function bootstrap(): () => void {
  const root = document.getElementById('app');
  if (!root) return () => {};

  const disposers: Array<() => void> = [];
  const bootstrapAc = new AbortController();
  disposers.push(() => bootstrapAc.abort());
  const listenWindow = (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions,
  ): void => {
    window.addEventListener(type, listener, { ...options, signal: bootstrapAc.signal });
  };

  const shell = document.createElement('div');
  shell.className = 'studio-shell';

  let toggleAskDrawer = (): void => {};
  let openSpectrumExplainer = (_initialCase?: ExplainerCaseId): void => {};
  let openScalingExplorer = (_mode?: 'atlas' | 'supplementary'): void => {};
  let openDiskIsmLab = (): void => {};
  let openMergerHistory = (): void => {};
  let openFigureComposer = (): void => {};
  let applyWorkspacePreset = (_presetId: string): void => {};
  let saveCurrentWorkspaceLayout = (): void => {};
  let performUndo = (): void => {};
  let performRedo = (): void => {};
  let openIfuViewer = (_initialPath?: string): void => {};
  let openMorphEnv = (): void => {};
  let openGalfitToolkit = (_presetId?: string, _fullWindow?: boolean): void => {};
  let openMultiMessenger = (): void => {};
  let openShocksCavities = (): void => {};
  let openTimeSeries = (): void => {};
  let openRadioObservatory = (): void => {};
  let openMhdTopology = (): void => {};
  let openDustPolarization = (): void => {};
  let openSkirtToolkit = (): void => {};
  let openFrbTomography = (): void => {};
  let openMultiSimCompare = (): void => {};
  let openTridentYtToolkit = (_opts?: { popout?: boolean }): void => {};
  let openYtWorkbenchToolkit = (_opts?: { popout?: boolean }): void => {};
  let openSwiftToolkit = (_opts?: { popout?: boolean; presetId?: string | null; preset?: string | null }): void => {};
  let openHalotoolsToolkit = (_opts?: { popout?: boolean; presetId?: HodSurveyPresetId }): void => {};
  let openGalpyToolkit = (_opts?: { popout?: boolean }): void => {};
  let openGalapyToolkit = (_presetId?: string): void => {};
  let openRbcodesToolkit = (_opts?: { popout?: boolean; presetId?: string | null }): void => {};
  let openUpstreamSpecPipeline = (): void => {};
  let openGalaxToolkit = (): void => {};
  let openHaloxToolkit = (_opts?: { presetId?: string }): void => {};
  let openDspsToolkit = (_opts?: { preset?: string }): void => {};
  let openPowderdayToolkit = (_presetId?: string): void => {};
  let openGrizliToolkit = (_opts?: { preset?: string }): void => {};
  let openMsaexpToolkit = (_opts?: { popout?: boolean }): void => {};
  let openUpstreamSedWorkbench = (): void => {};
  let openPyigmToolkit = (): void => {};
  let openPianistpyToolkit = (_opts?: { preset?: string }): void => {};
  let openAgamaToolkit = (_opts?: { preset?: string; popout?: boolean }): void => {};
  let openLinetoolsToolkit = (_opts?: { popout?: boolean }): void => {};
  let openRascasToolkit = (_opts?: { popout?: boolean; presetId?: string | null }): void => {};
  let openSmartToolkit = (_opts?: { popout?: boolean; presetId?: string | null }): void => {};
  let openThorToolkit = (_opts?: { popout?: boolean; presetId?: string | null }): void => {};
  let openVoigtLab = (): void => {};
  let openVoigtfitToolkit = (_opts?: { popout?: boolean }): void => {};
  let openVpfitToolkit = (_opts?: { preset?: string | null; popout?: boolean }): void => {};
  let openBlindFinder = (): void => {};
  let openBayesianLab = (_presetId?: string): void => {};
  let openVoInterop = (_tab?: VoInteropTabId): void => {};
  let openLensingPhaseSpace = (): void => {};
  let openJwstAlma = (): void => {};
  let openMockSps = (): void => {};
  let openBagpipesToolkit = (): void => {};
  let openPpxfToolkit = (_opts?: { fullWindow?: boolean; preset?: string }): void => {};
  let openProspectorToolkit = (_opts?: { popout?: boolean; preset?: string | null }): void => {};
  let openRadexToolkit = (_opts?: { popout?: boolean; preset?: string | null; presetId?: string | null }): void => {};
  let openMesaToolkit = (_opts?: { popout?: boolean; presetId?: string | null }): void => {};
  let openAthenaToolkit = (_opts?: { popout?: boolean; presetId?: string | null }): void => {};
  let openCigaleToolkit = (): void => {};
  let openEnzoGrackleToolkit = (_opts?: { presetId?: string }): void => {};
  let openRamsesToolkit = (_opts?: { popout?: boolean; presetId?: string | null }): void => {};
  let openCambClassToolkit = (_opts?: { popout?: boolean; presetId?: string | null }): void => {};
  let openLenstronomyToolkit = (_opts?: { presetId?: string | null }): void => {};
  let openArepoSublinkToolkit = (_opts?: { presetId?: string | null }): void => {};
  let openPhoebeToolkit = (_opts?: { popout?: boolean; presetId?: string | null; preset?: string | null }): void => {};
  let openGizmoFireToolkit = (_opts?: { popout?: boolean; presetId?: string | null }): void => {};
  let openEmceeDynestyToolkit = (_opts?: { popout?: boolean; presetId?: string | null }): void => {};
  let openSedFitter = (): void => {};
  let openSubstructureLab = (): void => {};
  let openDmHaloLab = (): void => {};
  let openIgmEor = (): void => {};
  let openReionization = (): void => {};
  let openNeutronStar = (): void => {};
  let openXrayBinary = (): void => {};
  let openXspecToolkit = (): void => {};
  let openGrbAfterglow = (): void => {};
  let openBlazarNeutrino = (): void => {};
  let openPdrAstrochem = (): void => {};
  let openHabitabilityEbm = (): void => {};
  let openStellarEvo = (): void => {};
  let openStellarWind = (): void => {};
  let openEazySextractor = (): void => {};
  let openCosmoEvolution = (): void => {};
  let openGalacticDynamics = (): void => {};
  let openOutflowsLab = (): void => {};
  let openMlPhaseSpace = (): void => {};
  let openAgnSmbh = (): void => {};
  let openStarforgeGmc = (): void => {};
  let openProtoDisk = (): void => {};
  let openExoplanetSpec = (): void => {};
  let openLssBao = (): void => {};
  let openCamelsSuite = (): void => {};
  let openCmbSpectra = (): void => {};
  let openCosmicRays = (): void => {};
  let openChemEvo = (): void => {};
  let openPynebToolkit = (): void => {};
  let openUpstreamRtWorkbench = (): void => {};
  let openXrismSz = (): void => {};
  let openJwstNebular = (): void => {};
  let openGwSmbh = (): void => {};
  let openTransients = (): void => {};
  let openRemoteCompute = (): void => {};
  let openUniversalImporter = (_demoId?: string): void => {};
  let openAdaptiveLod = (): void => {};
  let toggleNotebookConsole = (_snippetId?: string): void => {};
  let toggleTerminalDrawer = (): void => {};
  let openLyaMcrt = (): void => {};
  let openPerfProfiler = (): void => {};
  let togglePerfHud = (): void => {};
  let openArchiveCollector = (): void => {};
  let openMacroRecorder = (_tab?: MacroPreviewTabId): void => {};
  let toggleMacroRecording = (): void => {};
  let openWorkflowWorkbench = (): void => {};
  let openScaleLadder = (_initialRungId?: string): void => {};
  let openProjectBundler = (_tab?: ProjectBundleTabId): void => {};
  let openLabsHub = (): void => {};
  let launchWorkflowById = (_workflowId: string, _stepIndex?: number): void => {};
  let activateWorkspace = (
    _ws: WorkspaceId,
    _opts?: { updateUrl?: boolean; pushState?: boolean },
  ): void => {};
  let popOutWorkspace = (_ws?: WorkspaceId): void => {};
  let popOutToolkit = (_toolkitId: string): void => {};
  let activateToolkitPopout = (
    _toolkitId: string | null,
    _opts?: { updateUrl?: boolean; pushState?: boolean },
  ): void => {};

  const ensureSplitWorkspaceVisible = (targetWs: 'cgm' | 'spectra' = 'cgm'): void => {
    const cur = workspaceRouter.getActive();
    if (cur === 'fits' || cur === 'studio') {
      activateWorkspace(targetWs);
    }
  };

  const openIonZoomFromHub = (): void => {
    ensureSplitWorkspaceVisible('cgm');
    const st = store.get();
    if (st.layoutMode === '3d') {
      store.patch({ layoutMode: 'split' });
    }
    setActiveRightTab(spectra.el, 'spectra');
    if (!spectra.openActiveIonZoom()) {
      showToast('Ion Zoom', 'Waiting for sightline spectra to finish loading.');
    }
  };

  const labsHubActions: LabsHubActions = {};

  let openSettingsModal: (tab?: import('./components/SettingsModal').SettingsTabId) => void = () => {};
  const errorBoundaryHandle = installGlobalErrorBoundary({
    signal: bootstrapAc.signal,
    onRetry: () => {
      if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
        window.location.reload();
      }
    },
    onOpenLocalFile: () => openUniversalImporter(),
    onInstallManagedEnv: () => openSettingsModal('scientific_backends'),
  });
  disposers.push(() => errorBoundaryHandle.dispose());
  let setUiMode: (mode: UiMode, opts?: { silentToast?: boolean }) => void = (mode) => {
    store.setUiMode(mode);
  };
  let statusBarRef: StatusBar | null = null;
  let fitsWorkspaceRef: import('./components/FitsWorkspace').FitsWorkspace | null = null;

  const openDocsPortal = (): void => {
    const theme = store.get().theme === 'light' ? 'light' : 'dark';
    const docsUrl = toServerAssetUrl(`/docs/?theme=${theme}`);
    const popOutDocsUrl = isTauriRuntime()
      ? toServerAssetUrl(`/docs/?theme=${theme}&desktop=1`)
      : docsUrl;
    void ensureFloatingWindowManager()
      .then(({ floatingWindowManager }) => {
        const frame = document.createElement('iframe');
        frame.src = docsUrl;
        frame.title = 'HaloSight Documentation';
        frame.className = 'cgs-docs-iframe';
        frame.style.width = '100%';
        frame.style.height = '100%';
        frame.style.border = '0';
        frame.style.display = 'block';
        floatingWindowManager.openWindow({
          id: 'docs-portal',
          title: 'HaloSight Documentation',
          badge: '/docs',
          content: frame,
          width: 980,
          height: 680,
          minWidth: 520,
          minHeight: 380,
          flushBody: true,
          popOutUrl: popOutDocsUrl,
        });
      })
      .catch(() => {
        window.open(popOutDocsUrl, '_blank', 'noopener,noreferrer');
      });
  };

  const displayPrefs = bindDisplayPrefs(store);
  disposers.push(displayPrefs.dispose);

  const showWelcome = startFirstRun(); // before the rail records the boot object in Recent
  const rail = new ScaleRail({
    onOpenLabsHub: () => openLabsHub(),
    labActions: labsHubActions,
    onOpenVoigtLab: () => openVoigtLab(),
    onOpenIonZoom: () => openIonZoomFromHub(),
    onOpenBlindFinder: () => openBlindFinder(),
    onOpenMultiSimCompare: () => openMultiSimCompare(),
    onOpenRemoteCompute: () => openRemoteCompute(),
    onOpenSettings: () => openSettingsModal(),
    onOpenDocs: () => openDocsPortal(),
    onOpenDreams: () => {
      void hdf5Modal.open('dreams');
    },
    onSelectWorkspace: (ws) => activateWorkspace(ws),
    onFocusLayers: () => {
      const nextSightline = !store.get().layers.sightline;
      store.updateLayers({ sightline: nextSightline });
      showToast(
        nextSightline ? '3D Sightline Ray Shown' : '3D Sightline Ray Hidden',
        'Toggle layers and 3D overlays from the 3D Viewport.',
      );
    },
  });
  const initialWsOnBoot = workspaceRouter.getActive();
  const initialToolkitOnBoot = workspaceRouter.getActiveToolkit();
  const initialHasExplicitWsOnBoot = hasExplicitWorkspaceInSearch(window.location.search);
  const initialHashLayoutOnBoot = parseWorkspaceHash().layoutMode;
  const initialSpectraBoot =
    initialWsOnBoot === 'spectra' ||
    (initialWsOnBoot === 'cgm' &&
      !initialHasExplicitWsOnBoot &&
      initialHashLayoutOnBoot === 'spectra');
  const shouldDefer3dMount =
    Boolean(initialToolkitOnBoot) || initialWsOnBoot !== 'cgm' || initialSpectraBoot;

  const viewport = new Viewport3D({
    onNotify: (msg, sub) => showToast(msg, sub),
    onOpenLocalSnapshot: () => void hdf5Modal.open(),
    deferInitialMount: shouldDefer3dMount,
  });
  volumeDecodeClient.warmup();
  const tryExample = (): void => {
    const example = pickExample(store.get().activeObject.id);
    if (example) store.selectObject(example);
  };
  if (showWelcome && store.get().uiMode !== 'explorer') {
    const welcome = new WelcomeCard({
      onOpenGalaxy: () => rail.openBrowse(),
      onLoadFile: () => void hdf5Modal.open(),
      onTakeTour: () => {
        void ensureExplorerHudMounted()
          .then((hud) => {
            setUiMode('explorer', { silentToast: true });
            hud.startTour();
          })
          .catch(() => showToast('The tour could not be loaded', 'The server cannot be reached'));
      },
    });
    viewport.el.appendChild(welcome.el);
    disposers.push(() => welcome.destroy());
  }

  const spectra = new SpectraPane({
    onIonFocusChange: (ionId) => {
      spectra.setAnalysisSelectedIon(ionId);
      statusBarRef?.setSpectraState({ activeIon: ionId });
    },
    onOpenExplainer: () => openSpectrumExplainer(),
    onClearSalsaSightlines: () => viewport.clearSalsaSightlines(),
    onControlStatus: (status) => statusBarRef?.setSpectraState(status),
    isTrustedViewportMessage: (ev) => viewport.isTrustedIframeMessage(ev),
    deferInitialCast:
      isPopoutSearch() ||
      Boolean(initialToolkitOnBoot) ||
      (initialWsOnBoot !== 'cgm' && initialWsOnBoot !== 'spectra'),
  });

  const header = new TopHeader({
    onRecenter: () => viewport.recenterCamera(),
    onExportCsv: () => spectra.exportCsv(),
    onSavePng: () => viewport.exportSnapshotPng(),
    onToggleHandsFree: () => viewport.toggleHandsFree(),
    onToggleAsk: () => toggleAskDrawer(),
    onOpenSettings: () => openSettingsModal(),
    onOpenDocs: () => openDocsPortal(),
    onOpenDreams: () => {
      void hdf5Modal.open('dreams');
    },
    onOpenExplainer: () => openSpectrumExplainer(),
    onOpenFigureComposer: () => openFigureComposer(),
    onOpenVoInterop: (tab) => openVoInterop(tab),
    onOpenRemoteCompute: () => openRemoteCompute(),
    onOpenUniversalImporter: () => openUniversalImporter(),
    onToggleNotebookConsole: () => toggleNotebookConsole(),
    onOpenMacroRecorder: (tab) => openMacroRecorder(tab),
    onOpenProjectBundler: () => openProjectBundler(),
    onOpenLabsHub: () => openLabsHub(),
    onSetUiMode: (mode) => setUiMode(mode),
    onResetSplitRatio: () => split.resetRatio(),
    onToggleSplitView: () => {
      const activeWs = workspaceRouter.getActive();
      const splitActive = isSplitViewActive(activeWs, store.get().layoutMode);
      uisfx.play(splitActive ? 'toggle-off' : 'toggle-on');
      if (splitActive) {
        store.patch({ layoutMode: '3d' });
      } else {
        if (activeWs !== 'cgm') {
          activateWorkspace('cgm');
        }
        store.patch({ layoutMode: 'split' });
      }
    },
    onSelectWorkspace: (ws) => activateWorkspace(ws),
    onPopOutWorkspace: (ws) => popOutWorkspace(ws),
    onExportFigure: () => openExportStudio('figure'),
    onExportSession: () => openExportStudio('session'),
    onCopyLink: () => {
      void copyShareableLink();
    },
    onOpenShortcuts: () => toggleShortcutsModal(),
    onFeedback: (cmd) => {
      void runFeedbackCommand(cmd, (msg, sub) => showToast(msg, sub), copyTextReliable);
    },
  });

  // Read at start, not with the first message: that message may be that the server is gone.
  const toastCss = import('./styles/cgs-toast.css').catch(() => null);
  const showToast = createToastController(root, {
    loadCss: () => toastCss.then((css) => css ?? import('./styles/cgs-toast.css')),
  });
  disposers.push(() => showToast.dispose());
  // An old link or Recent entry named a retired ISM preset: say so once, plainly.
  const flushRetiredPresetNote = () => {
    const note = takeRetiredPresetNote();
    if (note) showToast(note, undefined, { tone: 'notice' });
  };
  window.addEventListener(RETIRED_PRESET_EVENT, flushRetiredPresetNote);
  disposers.push(() => window.removeEventListener(RETIRED_PRESET_EVENT, flushRetiredPresetNote));
  flushRetiredPresetNote();
  if (settingsStore.takeIonModelMoved()) {
    showToast('Spectra now use the newer ionization model. Numbers change slightly. Change in Settings.', undefined, {
      tone: 'notice',
    });
  }
  store.setSnapshotOpener(async (obj) => {
    if (!obj.hdf5Path || !obj.openedWith) throw new Error('Open the file again with File, Open Snapshot');
    showToast('Loading simulation…', obj.name);
    const res = await openNativeSnapshot(obj.hdf5Path, obj, obj.openedWith);
    showToast(`Loaded ${obj.name}`);
    return res.object;
  });
  disposers.push(() => store.setSnapshotOpener(null));
  const modalManager = new ModalManager();

  // Complete any pending OpenRouter OAuth PKCE redirect only when OAuth callback params are present.
  if (/[?&](?:code|state|error)=/.test(window.location.search)) {
    void import('./lib/aiAuth')
      .then(({ completePendingOpenRouterOAuth }) =>
        completePendingOpenRouterOAuth({
          apiBase: API_BASE,
          onNotify: (msg, sub) => showToast(msg, sub),
        }),
      )
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        showToast('OpenRouter sign-in failed', msg);
      });
  }

  const copyShareableLink = async () => {
    const url = store.getShareableUrl();
    const ok = await copyTextReliable(url);
    uisfx.play(ok ? 'select' : 'click');
    showToast(ok ? 'Copied workspace link' : 'Deep-link ready in address bar');
  };

  const handleResize = () => {
    viewport.resize();
    spectra.resize();
  };

  let uiModeSeq = 0;
  setUiMode = (mode: UiMode, opts?: { silentToast?: boolean }) => {
    const seq = ++uiModeSeq;
    const applyMode = () => {
      if (seq !== uiModeSeq) return;
      const prev = store.get().uiMode;
      if (mode === 'explorer') {
        modalManager.closeAll({ silent: true, includeNonExclusive: true });
        if (workspaceRouter.getActive() !== 'cgm') {
          activateWorkspace('cgm');
        }
      }
      store.setUiMode(mode);
      requestAnimationFrame(handleResize);
      window.setTimeout(handleResize, 210);
      if (!opts?.silentToast && prev !== mode) {
        showToast(
          mode === 'explorer' ? 'Explorer Mode' : 'Research Mode',
          mode === 'explorer'
            ? ['Full-bleed 3D universe discovery', 'Shift+E to switch']
            : ['Full astrophysics observatory restored', 'Shift+E to switch'],
        );
      }
    };

    if (mode === 'explorer' && !explorerHudInstance) {
      void ensureExplorerHudMounted()
        .then(() => {
          applyMode();
        })
        .catch(() => {
          if (seq === uiModeSeq && !opts?.silentToast) {
            showToast('Explorer Mode unavailable', 'Could not load Explorer shell assets. Please try again.');
          }
        });
      return;
    }

    applyMode();
  };

  let explorerHudInstance: import('./components/ExplorerHud').ExplorerHud | null = null;
  let explorerHudPromise: Promise<import('./components/ExplorerHud').ExplorerHud> | null = null;
  const ensureExplorerHudMounted = (): Promise<import('./components/ExplorerHud').ExplorerHud> => {
    if (explorerHudInstance) return Promise.resolve(explorerHudInstance);
    if (!explorerHudPromise) {
      explorerHudPromise = import('./components/ExplorerHud').then(({ ExplorerHud }) => {
        const inst = new ExplorerHud({
          onCameraPreset: (preset) => {
            viewport.setCameraPreset(preset);
          },
          onExplorerLayer: (layer) => {
            viewport.setExplorerLayer(layer);
          },
          onShootBeam: () => {
            void spectra.castRay();
          },
          onInspectInResearch: () => {
            setUiMode('research', { silentToast: true });
            if (store.get().layoutMode === '3d') {
              store.patch({ layoutMode: 'split' });
            }
            setActiveRightTab(spectra.el, 'spectra');
            void spectra.castRay();
            requestAnimationFrame(handleResize);
            showToast('Inspecting Starlight Spectrum', 'Switched to Research Mode');
          },
          onSwitchToResearch: () => {
            setUiMode('research');
          },
          onOpenWorkflows: () => {
            setUiMode('research', { silentToast: true });
            openWorkflowWorkbench();
          },
          onOpenScaleLadder: () => {
            openScaleLadder();
          },
          onOpenProjectBundler: () => {
            openProjectBundler();
          },
        });
        explorerHudInstance = inst;
        viewport.el.appendChild(inst.el);
        return inst;
      }).catch((err) => {
        explorerHudPromise = null;
        throw err;
      });
    }
    return explorerHudPromise;
  };
  if (store.get().uiMode === 'explorer') {
    void ensureExplorerHudMounted().catch(() => setUiMode('research', { silentToast: true }));
  }
  // Every path into explorer (hash navigation, Labs mission, palette) gets the same entry work as setUiMode.
  wireExplorerEntry({
    subscribe: (fn) => {
      const unsub = store.subscribe(fn);
      disposers.push(unsub);
      return unsub;
    },
    onEnter: () => {
      modalManager.closeAll({ silent: true, includeNonExclusive: true });
      if (workspaceRouter.getActive() !== 'cgm') activateWorkspace('cgm');
    },
    mount: ensureExplorerHudMounted,
    fallback: () => {
      setUiMode('research', { silentToast: true });
      showToast('Explorer Mode unavailable', 'Could not load Explorer shell assets. Please try again.');
    },
  });

  const split = new SplitPane(viewport.el, spectra.el, handleResize);
  activityStore.setApiBase(API_BASE);
  const statusBar = new StatusBar({
    onCycleProjectionAxis: (nextAxis) => {
      fitsWorkspaceRef?.setAxis(nextAxis);
    },
    onToggleLive3DSync: () => fitsWorkspaceRef?.toggleLiveSync(),
    onTogglePvSlit: () => fitsWorkspaceRef?.togglePvSlit(),
    onExportFits: () => {
      fitsWorkspaceRef?.el.querySelector<HTMLButtonElement>('[data-action="export-fits"]')?.click();
    },
    onExportMapPng: () => {
      fitsWorkspaceRef?.el.querySelector<HTMLButtonElement>('[data-action="export-png"]')?.click();
    },
    onToggleSpectraFrame: (nextFrame) => {
      settingsStore.update({ velocityFrame: nextFrame === 'obs' ? 'observed' : 'rest' });
    },
    onOpenVoigtLab: () => openVoigtLab(),
    onExportSpectraCsv: () => spectra.exportCsv(),
    onOpenCommandPalette: () => {
      store.closeAllModals();
      store.patch({ paletteOpen: true });
    },
    onOpenMacroRecorder: () => openMacroRecorder('ipynb'),
    onOpenPerfProfiler: () => openPerfProfiler(),
    onTogglePerfHud: () => togglePerfHud(),
  });
  statusBarRef = statusBar;
  const spectraStatus = spectra.getControlStatus();
  if (spectraStatus) statusBar.setSpectraState(spectraStatus);
  disposers.push(
    viewport.onTelemetry(({ fps, renderer }) => {
      statusBar.setTelemetry({ fps, renderer });
    }),
  );
  viewport.setTelemetrySubscribed(true, 'status-bar');
  const bgActivityController = createLazyBgActivityController({
    store: activityStore,
    root,
    loadDrawer: () => import('./components/BackgroundActivityDrawer'),
    getTriggerEl: () => statusBar.getActivityTriggerEl(),
    onError: (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('Failed to load background activity drawer', msg, { tone: 'error' });
    },
  });
  disposers.push(() => bgActivityController.dispose());
  mountIconSprite();
  const lazyModalBase = {
    modalManager,
    mountRoot: root,
    onError: (err: unknown, modalId: string) => {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Failed to load ${modalId} module`, msg);
    },
  };

  const hdf5Modal = createLazyModal(
    'hdf5',
    () => import('./components/Hdf5Modal'),
    (m) =>
      new m.Hdf5Modal({
        onOpenScalingExplorer: (mode) => openScalingExplorer(mode),
        onNotify: (msg, sub) => showToast(msg, sub),
        onLoadSalsaSpectrum: async (event) => {
          const { salsaSightlinesToHostedEntries } = await import('./lib/tngSpectraClient');
          if (event.mode === 'spectra_only') {
            store.patch({ hdf5ModalOpen: false });
            activateWorkspace('spectra');
            spectra.loadExternalSalsaSpectrum(event.payload, { mode: 'spectra_only' });
            showToast(
              `Loaded TNG SALSA ${event.payload.sim} ${event.payload.ion}`,
              [event.payload.instrument, `Ray #${event.payload.ray_index ?? '?'}`],
            );
          } else {
            const entries = salsaSightlinesToHostedEntries(event.sightlines, {
              sim: event.payload.sim,
              config: event.payload.config,
              instrument: event.payload.instrument,
              ion: event.payload.ion,
            });
            const activeId =
              event.payload.ray_index !== null && event.payload.ray_index !== undefined
                ? `salsa_r${event.payload.ray_index}`
                : entries[0]?.id ?? null;
            if (entries.length > 0) {
              viewport.setSalsaSightlines(entries, activeId);
            }
            spectra.loadExternalSalsaSpectrum(event.payload, {
              mode: 'cutout_and_spectra',
              sightlines: event.sightlines,
            });
            showToast(
              `Pinned TNG SALSA Reference (${event.payload.ion})`,
              [
                entries.length > 0 ? `${entries.length} rays overlaid in 3D` : event.payload.instrument,
                `Ray #${event.payload.ray_index ?? '?'}`,
              ],
            );
          }
        },
      }),
    {
      ...lazyModalBase,
      isOpen: () => store.get().hdf5ModalOpen,
      isOpenWhenUnloaded: () => store.get().hdf5ModalOpen,
      onCloseWhenUnloaded: (opts) => {
        if (!store.get().hdf5ModalOpen) return;
        if (!opts?.silent) uisfx.play('popover-close');
        store.patch({ hdf5ModalOpen: false });
      },
    },
  );

  const helpModal = createLazyModal(
    'help',
    () => import('./components/HelpModal'),
    (m) => {
      return new m.HelpModal();
    },
    {
      ...lazyModalBase,
      isOpen: () => store.get().helpModalOpen,
      isOpenWhenUnloaded: () => store.get().helpModalOpen,
      onCloseWhenUnloaded: (opts) => {
        if (!store.get().helpModalOpen) return;
        if (!opts?.silent) uisfx.play('popover-close');
        store.patch({ helpModalOpen: false });
      },
    },
  );

  const multiMessengerModal = createLazyModal(
    'multiMessenger',
    () => import('./components/MultiMessengerModal'),
    (m) => new m.MultiMessengerModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const xrismSzModal = createLazyModal(
    'xrismSz',
    () => import('./components/XrismSzModal'),
    (m) => new m.XrismSzModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const pynebToolkitModal = createLazyModal(
    'pynebToolkit',
    () => import('./components/PynebToolkitModal'),
    (m) => new m.PynebToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const upstreamRtWorkbenchModal = createLazyModal(
    'upstreamRtWorkbench',
    () => import('./components/UpstreamRtWorkbenchModal'),
    (m) => new m.UpstreamRtWorkbenchModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const xspecToolkitModal = createLazyModal(
    'xspecToolkit',
    () => import('./components/XspecToolkitModal'),
    (m) => new m.XspecToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const jwstNebularModal = createLazyModal(
    'jwstNebular',
    () => import('./components/JwstNebularModal'),
    (m) => new m.JwstNebularModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const gwSmbhModal = createLazyModal(
    'gwSmbh',
    () => import('./components/GwSmbhModal'),
    (m) => new m.GwSmbhModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const transientsModal = createLazyModal(
    'transients',
    () => import('./components/TransientsModal'),
    (m) => new m.TransientsModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const radioObservatoryModal = createLazyModal(
    'radioObservatory',
    () => import('./components/RadioObservatoryModal'),
    (m) => new m.RadioObservatoryModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const mhdTopologyModal = createLazyModal(
    'mhdTopology',
    () => import('./components/MhdTopologyModal'),
    (m) => new m.MhdTopologyModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const dustPolarizationModal = createLazyModal(
    'dustPolarization',
    () => import('./components/DustPolarizationModal'),
    (m) => new m.DustPolarizationModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const skirtToolkitModal = createLazyModal(
    'skirtToolkit',
    () => import('./components/SkirtToolkitModal'),
    (m) => new m.SkirtToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const frbTomographyModal = createLazyModal(
    'frbTomography',
    () => import('./components/FrbTomographyModal'),
    (m) => new m.FrbTomographyModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const multiSimCompareModal = createLazyModal(
    'multiSimCompare',
    () => import('./components/MultiSimCompareModal'),
    (m) => new m.MultiSimCompareModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const tridentYtToolkitModal = createLazyModal(
    'tridentYtToolkit',
    () => import('./components/TridentYtToolkitModal'),
    (m) =>
      new m.TridentYtToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('trident-yt'),
      }),
    lazyModalBase,
  );
  const ytWorkbenchModal = createLazyModal(
    'ytWorkbench',
    () => import('./components/YtWorkbenchModal'),
    (m) =>
      new m.YtWorkbenchModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('yt-workbench'),
      }),
    lazyModalBase,
  );
  const swiftToolkitModal = createLazyModal(
    'swiftToolkit',
    () => import('./components/SwiftToolkitModal'),
    (m) =>
      new m.SwiftToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('swift'),
      }),
    lazyModalBase,
  );
  const halotoolsToolkitModal = createLazyModal(
    'halotoolsToolkit',
    () => import('./components/HalotoolsToolkitModal'),
    (m) =>
      new m.HalotoolsToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('halotools'),
      }),
    lazyModalBase,
  );
  const galpyToolkitModal = createLazyModal(
    'galpyToolkit',
    () => import('./components/GalpyToolkitModal'),
    (m) =>
      new m.GalpyToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('galpy-gala'),
      }),
    lazyModalBase,
  );
  const galapyToolkitModal = createLazyModal(
    'galapyToolkit',
    () => import('./components/GalapyToolkitModal'),
    (m) =>
      new m.GalapyToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('galapy'),
        onRunUpstream: ({ redshift, points }) => {
          const zLo = Math.max(0.01, Number((redshift - 0.5).toFixed(2)));
          const zHi = Number((redshift + 0.5).toFixed(2));
          void upstreamSedWorkbenchModal.openWith((inst) =>
            inst.openWithEngine('galapy', {
              points,
              dataKind: 'photometry',
              priors: { z: [zLo, zHi] },
              labelNote: `Handed off ${points.length} bands from GalaPy (z ~ ${redshift.toFixed(2)})`,
            }),
          );
        },
      }),
    lazyModalBase,
  );
  const rbcodesToolkitModal = createLazyModal(
    'rbcodesToolkit',
    () => import('./components/RbcodesToolkitModal'),
    (m) =>
      new m.RbcodesToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('rbcodes'),
      }),
    lazyModalBase,
  );
  const upstreamSpecPipelineModal = createLazyModal(
    'upstreamSpecPipeline',
    () => import('./components/UpstreamSpecPipelineModal'),
    (m) =>
      new m.UpstreamSpecPipelineModal({
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );
  const galaxToolkitModal = createLazyModal(
    'galaxToolkit',
    () => import('./components/GalaxToolkitModal'),
    (m) =>
      new m.GalaxToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('galax'),
      }),
    lazyModalBase,
  );
  const haloxToolkitModal = createLazyModal(
    'haloxToolkit',
    () => import('./components/HaloxToolkitModal'),
    (m) =>
      new m.HaloxToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('halox'),
      }),
    lazyModalBase,
  );
  const dspsToolkitModal = createLazyModal(
    'dspsToolkit',
    () => import('./components/DspsToolkitModal'),
    (m) =>
      new m.DspsToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('dsps'),
        onRunUpstream: ({ redshift, points }) => {
          const zLo = Math.max(0.01, Number((redshift - 0.5).toFixed(2)));
          const zHi = Number((redshift + 0.5).toFixed(2));
          void upstreamSedWorkbenchModal.openWith((inst) =>
            inst.openWithEngine('dsps', {
              points,
              dataKind: 'photometry',
              priors: { z: [zLo, zHi] },
              labelNote: `Handed off ${points.length} bands from DSPS (z ~ ${redshift.toFixed(2)})`,
            }),
          );
        },
      }),
    lazyModalBase,
  );
  const powderdayToolkitModal = createLazyModal(
    'powderdayToolkit',
    () => import('./components/PowderdayToolkitModal'),
    (m) =>
      new m.PowderdayToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('powderday'),
      }),
    lazyModalBase,
  );
  const grizliToolkitModal = createLazyModal(
    'grizliToolkit',
    () => import('./components/GrizliToolkitModal'),
    (m) =>
      new m.GrizliToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('grizli'),
      }),
    lazyModalBase,
  );
  const msaexpToolkitModal = createLazyModal(
    'msaexpToolkit',
    () => import('./components/MsaexpToolkitModal'),
    (m) =>
      new m.MsaexpToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('msaexp'),
      }),
    lazyModalBase,
  );
  const upstreamSedWorkbenchModal = createLazyModal(
    'upstreamSedWorkbench',
    () => import('./components/UpstreamSedWorkbenchModal'),
    (m) =>
      new m.UpstreamSedWorkbenchModal({
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );
  const pyigmToolkitModal = createLazyModal(
    'pyigmToolkit',
    () => import('./components/PyigmToolkitModal'),
    (m) =>
      new m.PyigmToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('pyigm'),
      }),
    lazyModalBase,
  );
  const pianistpyToolkitModal = createLazyModal(
    'pianistpyToolkit',
    () => import('./components/PianistpyToolkitModal'),
    (m) =>
      new m.PianistpyToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('pianistpy'),
      }),
    lazyModalBase,
  );
  const agamaToolkitModal = createLazyModal(
    'agamaToolkit',
    () => import('./components/AgamaToolkitModal'),
    (m) =>
      new m.AgamaToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('agama'),
      }),
    lazyModalBase,
  );
  const upstreamDynamicsWorkbenchModal = createLazyModal(
    'upstreamDynamicsWorkbench',
    () => import('./components/UpstreamDynamicsWorkbenchModal'),
    (m) =>
      new m.UpstreamDynamicsWorkbenchModal({
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );
  const localDataBrowserModal = createLazyModal(
    'localDataBrowser',
    () => import('./components/LocalDataBrowserModal'),
    (m) =>
      new m.LocalDataBrowserModal({
        onOpenYtWorkbench: (path) => {
          void ytWorkbenchModal.openWith((inst) => inst.openWithPath(path));
        },
        onOpenSpectroscopy: (path) => {
          void upstreamSpecPipelineModal.openWith((inst) => inst.openWithPath(path));
        },
        onOpenDynamics: (path) => {
          void upstreamDynamicsWorkbenchModal.openWith((inst) => inst.openWithPath(path));
        },
        onOpenSed: (path) => {
          void upstreamSedWorkbenchModal.openWith((inst) => inst.openWithPath(path));
        },
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );
  const linetoolsToolkitModal = createLazyModal(
    'linetoolsToolkit',
    () => import('./components/LinetoolsToolkitModal'),
    (m) =>
      new m.LinetoolsToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('linetools'),
      }),
    lazyModalBase,
  );
  const rascasToolkitModal = createLazyModal(
    'rascasToolkit',
    () => import('./components/RascasToolkitModal'),
    (m) =>
      new m.RascasToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('rascas'),
      }),
    lazyModalBase,
  );
  const smartToolkitModal = createLazyModal(
    'smartToolkit',
    () => import('./components/SmartToolkitModal'),
    (m) =>
      new m.SmartToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('smart'),
      }),
    lazyModalBase,
  );
  const thorToolkitModal = createLazyModal(
    'thorToolkit',
    () => import('./components/ThorToolkitModal'),
    (m) =>
      new m.ThorToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('thor'),
      }),
    lazyModalBase,
  );
  const voigtLabModal = createLazyModal(
    'voigtLab',
    () => import('./components/VoigtLabModal'),
    (m) =>
      new m.VoigtLabModal({
        getActiveSpectra: () => spectra.getActiveSpectra(),
        getSelectedSpectrum: () => spectra.getSelectedSpectrum(),
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );
  const voigtfitToolkitModal = createLazyModal(
    'voigtfitToolkit',
    () => import('./components/VoigtfitToolkitModal'),
    (m) =>
      new m.VoigtfitToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('voigtfit'),
      }),
    lazyModalBase,
  );
  const vpfitToolkitModal = createLazyModal(
    'vpfitToolkit',
    () => import('./components/VpfitToolkitModal'),
    (m) =>
      new m.VpfitToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onPopOut: () => popOutToolkit('vpfit'),
      }),
    lazyModalBase,
  );
  const blindFinderModal = createLazyModal(
    'blindFinder',
    () => import('./components/BlindFinderModal'),
    (m) =>
      new m.BlindFinderModal({
        getActiveSpectra: () => spectra.getActiveSpectra(),
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );
  const bayesianAbsorberModal = createLazyModal(
    'bayesianLab',
    () => import('./components/BayesianAbsorberModal'),
    (m) =>
      new m.BayesianAbsorberModal({
        getActiveSpectra: () => spectra.getActiveSpectra(),
        getActiveObject: () => store.get().activeObject,
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );
  const lensingPhaseSpaceModal = createLazyModal(
    'lensingPhaseSpace',
    () => import('./components/LensingPhaseSpaceModal'),
    (m) => new m.LensingPhaseSpaceModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const lyaMcrtModal = createLazyModal(
    'lyaMcrt',
    () => import('./components/LyaMcrtModal'),
    (m) => new m.LyaMcrtModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const adaptiveLodModal = createLazyModal(
    'adaptiveLod',
    () => import('./components/AdaptiveLodModal'),
    (m) =>
      new m.AdaptiveLodModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onSyncViewportLod: (st) => viewport.setAdaptiveLodState(st),
        onInspectHotspot: (hotspot) => {
          viewport.zoomToSvoTarget(hotspot.center_kpc);
        },
      }),
    lazyModalBase,
  );
  const jwstAlmaModal = createLazyModal(
    'jwstAlma',
    () => import('./components/JwstAlmaModal'),
    (m) => new m.JwstAlmaModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const mockSpsModal = createLazyModal(
    'mockSps',
    () => import('./components/MockSpsModal'),
    (m) => new m.MockSpsModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const bagpipesToolkitModal = createLazyModal(
    'bagpipesToolkit',
    () => import('./components/BagpipesToolkitModal'),
    (m) =>
      new m.BagpipesToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onRunUpstream: ({ redshift, points }) => {
          const zLo = Math.max(0.01, Number((redshift - 0.5).toFixed(2)));
          const zHi = Number((redshift + 0.5).toFixed(2));
          void upstreamSedWorkbenchModal.openWith((inst) =>
            inst.openWithEngine('bagpipes', {
              points,
              dataKind: 'photometry',
              priors: { z: [zLo, zHi] },
              labelNote: `Handed off ${points.length} bands from Bagpipes (z ~ ${redshift.toFixed(2)})`,
            }),
          );
        },
      }),
    lazyModalBase,
  );
  const ppxfToolkitModal = createLazyModal(
    'ppxfToolkit',
    () => import('./components/PpxfToolkitModal'),
    (m) => new m.PpxfToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const prospectorToolkitModal = createLazyModal(
    'prospectorToolkit',
    () => import('./components/ProspectorToolkitModal'),
    (m) =>
      new m.ProspectorToolkitModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onRunUpstream: ({ redshift, points }) => {
          const zLo = Math.max(0.01, Number((redshift - 0.5).toFixed(2)));
          const zHi = Number((redshift + 0.5).toFixed(2));
          void upstreamSedWorkbenchModal.openWith((inst) =>
            inst.openWithEngine('prospector', {
              points,
              dataKind: 'photometry',
              priors: { z: [zLo, zHi] },
              labelNote: `Handed off ${points.length} bands from Prospector (z ~ ${redshift.toFixed(2)})`,
            }),
          );
        },
      }),
    lazyModalBase,
  );
  const radexToolkitModal = createLazyModal(
    'radexToolkit',
    () => import('./components/RadexToolkitModal'),
    (m) => new m.RadexToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const mesaToolkitModal = createLazyModal(
    'mesaToolkit',
    () => import('./components/MesaToolkitModal'),
    (m) => new m.MesaToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const athenaToolkitModal = createLazyModal(
    'athenaToolkit',
    () => import('./components/AthenaToolkitModal'),
    (m) => new m.AthenaToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const cigaleToolkitModal = createLazyModal(
    'cigaleToolkit',
    () => import('./components/CigaleToolkitModal'),
    (m) => new m.CigaleToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const enzoGrackleToolkitModal = createLazyModal(
    'enzoGrackleToolkit',
    () => import('./components/EnzoGrackleToolkitModal'),
    (m) => new m.EnzoGrackleToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const ramsesToolkitModal = createLazyModal(
    'ramsesToolkit',
    () => import('./components/RamsesToolkitModal'),
    (m) => new m.RamsesToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const cambClassToolkitModal = createLazyModal(
    'cambClassToolkit',
    () => import('./components/CambClassToolkitModal'),
    (m) => new m.CambClassToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const lenstronomyToolkitModal = createLazyModal(
    'lenstronomyToolkit',
    () => import('./components/LenstronomyToolkitModal'),
    (m) => new m.LenstronomyToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const arepoSublinkToolkitModal = createLazyModal(
    'arepoSublinkToolkit',
    () => import('./components/ArepoSublinkToolkitModal'),
    (m) => new m.ArepoSublinkToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const phoebeToolkitModal = createLazyModal(
    'phoebeToolkit',
    () => import('./components/PhoebeToolkitModal'),
    (m) => new m.PhoebeToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const gizmoFireToolkitModal = createLazyModal(
    'gizmoFireToolkit',
    () => import('./components/GizmoFireToolkitModal'),
    (m) => new m.GizmoFireToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const emceeDynestyToolkitModal = createLazyModal(
    'emceeDynestyToolkit',
    () => import('./components/EmceeDynestyToolkitModal'),
    (m) => new m.EmceeDynestyToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const sedFitterModal = createLazyModal(
    'sedFitter',
    () => import('./components/SedFitterModal'),
    (m) => new m.SedFitterModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const substructureLabModal = createLazyModal(
    'substructureLab',
    () => import('./components/SubstructureLabModal'),
    (m) => new m.SubstructureLabModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const dmHaloLabModal = createLazyModal(
    'dmHaloLab',
    () => import('./components/DmHaloLabModal'),
    (m) => new m.DmHaloLabModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const igmEorModal = createLazyModal(
    'igmEor',
    () => import('./components/IgmEorModal'),
    (m) => new m.IgmEorModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const outflowsLabModal = createLazyModal(
    'outflowsLab',
    () => import('./components/OutflowsLabModal'),
    (m) => new m.OutflowsLabModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const mlPhaseSpaceModal = createLazyModal(
    'mlPhaseSpace',
    () => import('./components/MlPhaseSpaceModal'),
    (m) =>
      new m.MlPhaseSpaceModal({
        getActiveObject: () => store.get().activeObject,
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );
  const agnSmbhModal = createLazyModal(
    'agnSmbh',
    () => import('./components/AgnSmbhModal'),
    (m) => new m.AgnSmbhModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const starforgeGmcModal = createLazyModal(
    'starforgeGmc',
    () => import('./components/StarforgeGmcModal'),
    (m) => new m.StarforgeGmcModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const protoDiskModal = createLazyModal(
    'protoDisk',
    () => import('./components/ProtoDiskModal'),
    (m) => new m.ProtoDiskModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const exoplanetSpecModal = createLazyModal(
    'exoplanetSpec',
    () => import('./components/ExoplanetSpecModal'),
    (m) => new m.ExoplanetSpecModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const lssBaoModal = createLazyModal(
    'lssBao',
    () => import('./components/LssBaoModal'),
    (m) => new m.LssBaoModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const camelsSuiteModal = createLazyModal(
    'camelsSuite',
    () => import('./components/CamelsSuiteModal'),
    (m) => new m.CamelsSuiteModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const cmbSpectraModal = createLazyModal(
    'cmbSpectra',
    () => import('./components/CmbSpectraModal'),
    (m) => new m.CmbSpectraModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const reionizationModal = createLazyModal(
    'reionization',
    () => import('./components/ReionizationModal'),
    (m) => new m.ReionizationModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const neutronStarModal = createLazyModal(
    'neutronStar',
    () => import('./components/NeutronStarModal'),
    (m) => new m.NeutronStarModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const xrayBinaryModal = createLazyModal(
    'xrayBinary',
    () => import('./components/XrayBinaryModal'),
    (m) => new m.XrayBinaryModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const grbAfterglowModal = createLazyModal(
    'grbAfterglow',
    () => import('./components/GrbAfterglowModal'),
    (m) => new m.GrbAfterglowModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const blazarNeutrinoModal = createLazyModal(
    'blazarNeutrino',
    () => import('./components/BlazarNeutrinoModal'),
    (m) => new m.BlazarNeutrinoModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const pdrAstrochemModal = createLazyModal(
    'pdrAstrochem',
    () => import('./components/PdrAstrochemModal'),
    (m) => new m.PdrAstrochemModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const cloudyToolkitModal = createLazyModal(
    'cloudyToolkit',
    () => import('./components/CloudyToolkitModal'),
    (m) => new m.CloudyToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const openCloudyToolkit = (opts?: { popout?: boolean; presetId?: string }) => {
    void cloudyToolkitModal.open(opts);
  };
  const reboundToolkitModal = createLazyModal(
    'reboundToolkit',
    () => import('./components/ReboundToolkitModal'),
    (m) => new m.ReboundToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const openReboundToolkit = (opts?: { popout?: boolean; presetId?: string }) => {
    void reboundToolkitModal.open(opts);
  };
  const colossusToolkitModal = createLazyModal(
    'colossusToolkit',
    () => import('./components/ColossusToolkitModal'),
    (m) => new m.ColossusToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const openColossusToolkit = (opts?: { popout?: boolean; presetId?: string }) => {
    void colossusToolkitModal.open(opts);
  };
  const pynbodyToolkitModal = createLazyModal(
    'pynbodyToolkit',
    () => import('./components/PynbodyToolkitModal'),
    (m) => new m.PynbodyToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const openPynbodyToolkit = (opts?: { popout?: boolean; presetId?: string }) => {
    void pynbodyToolkitModal.open(opts);
  };
  const rockstarToolkitModal = createLazyModal(
    'rockstarToolkit',
    () => import('./components/RockstarToolkitModal'),
    (m) => new m.RockstarToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const openRockstarToolkit = (opts?: { popout?: boolean; presetId?: string }) => {
    void rockstarToolkitModal.open(opts);
  };
  const habitabilityEbmModal = createLazyModal(
    'habitabilityEbm',
    () => import('./components/HabitabilityEbmModal'),
    (m) => new m.HabitabilityEbmModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const stellarEvoModal = createLazyModal(
    'stellarEvo',
    () => import('./components/StellarEvoModal'),
    (m) => new m.StellarEvoModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const stellarWindModal = createLazyModal(
    'stellarWind',
    () => import('./components/StellarWindModal'),
    (m) => new m.StellarWindModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const eazySextractorToolkitModal = createLazyModal(
    'eazySextractorToolkit',
    () => import('./components/EazySextractorToolkitModal'),
    (m) => new m.EazySextractorToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const cosmoEvolutionModal = createLazyModal(
    'cosmoEvolution',
    () => import('./components/CosmoEvolutionModal'),
    (m) => new m.CosmoEvolutionModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const galacticDynamicsModal = createLazyModal(
    'galacticDynamics',
    () => import('./components/GalacticDynamicsModal'),
    (m) => new m.GalacticDynamicsModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const cosmicRaysModal = createLazyModal(
    'cosmicRays',
    () => import('./components/CosmicRaysModal'),
    (m) => new m.CosmicRaysModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const chemEvoModal = createLazyModal(
    'chemEvo',
    () => import('./components/ChemEvoModal'),
    (m) => new m.ChemEvoModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const remoteComputeModal = createLazyModal(
    'remoteCompute',
    () => import('./components/RemoteComputeModal'),
    (m) =>
      new m.RemoteComputeModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onStatusChange: (st) => {
          const target = resolveRemoteDisplayTarget(st);
          header.setComputeTarget({
            mode: target.mode,
            host: target.host,
            cpus: st.allocated_cpus,
            ramGb: st.allocated_ram_gb,
            jobId: st.job_id,
          });
          statusBar.setRemoteHost(target.mode === 'remote' ? target.host : null);
        },
      }),
    lazyModalBase,
  );
  const universalImporterModal = createLazyModal(
    'universalImporter',
    () => import('./components/UniversalImporterModal'),
    (m) => new m.UniversalImporterModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
    lazyModalBase,
  );
  const archiveCollectorModal = createLazyModal(
    'archiveCollector',
    () => import('./components/ArchiveCollectorModal'),
    (m) =>
      new m.ArchiveCollectorModal({
        onNotify: (msg, sub) => showToast(msg, sub),
        onLoadObservedSpectrum: (payload) => {
          spectra.loadObservedArchiveSpectrum(payload);
          showToast(
            'Loaded Observed Spectrum',
            `${payload.name} (${payload.instrument}, ${payload.spectrum.n_pixels} px)`,
          );
        },
      }),
    lazyModalBase,
  );
  const shortcutsModal = createLazyModal(
    'shortcuts',
    () => import('./components/ShortcutsModal'),
    (m) => new m.ShortcutsModal(),
    lazyModalBase,
  );
  const settingsModal = createLazyModal(
    'settings',
    () => import('./components/SettingsModal'),
    (m) =>
      new m.SettingsModal({
        onOpenTngApiTab: () => {
          void hdf5Modal.open('tng');
        },
        onOpenShortcuts: () => {
          void shortcutsModal.open();
        },
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );
  let perfHudInstance: import('./components/PerfHud').PerfHud | null = null;
  let perfHudPromise: Promise<import('./components/PerfHud').PerfHud> | null = null;
  let perfProfilerOpen = false;
  const syncPerfButtonState = () => {
    statusBar.setPerfActive(Boolean(perfHudInstance?.isVisible() || perfProfilerOpen));
  };
  const perfProfilerModal = createLazyModal(
    'perfProfiler',
    () => import('./components/PerfProfilerModal'),
    (m) =>
      new m.PerfProfilerModal({
        onToggleCompactHud: () => togglePerfHud(),
        onNotify: (msg, sub) => showToast(msg, sub),
        onOpen: () => {
          perfProfilerOpen = true;
          syncPerfButtonState();
        },
        onClose: () => {
          perfProfilerOpen = false;
          syncPerfButtonState();
        },
      }),
    lazyModalBase,
  );
  const roiBundlePanel = createLazyModal(
    'roiBundle',
    () => import('./components/RoiBundlePanel'),
    (m) =>
      new m.RoiBundlePanel({
        getActiveObject: () => store.get().activeObject,
        getCloudyModel: () => store.get().cloudyModel,
        getEngineMode: () => store.get().engineMode,
        onClose: () => {
          roiModeActive = false;
          viewport.setRoiMode(false);
        },
      }),
    {
      ...lazyModalBase,
      nonExclusive: true,
      suppressShortcuts: false,
      isOpen: (inst) => inst.isVisible(),
    },
  );
  let roiModeActive = false;
  let activeProjectionMode: ProjectionMode = 'persp';
  let dmHaloOverlayActive = false;
  let smbhMarkerActive = false;
  let dopplerRayActive = false;
  const history = new NavigationHistory(50);
  const undoStack = new UndoHistoryStack(50);
  let lastCameraPreset: CameraPreset = 'iso';

  // Seed initial navigation & undo snapshots so Alt+ArrowLeft and Cmd+Z immediately restore starting view
  {
    const initialSt = store.get();
    history.push({
      scale: initialSt.activeScale,
      galaxyId: initialSt.activeObject.id,
      label: initialSt.activeObject.name,
    });
    undoStack.push({
      scale: initialSt.activeScale,
      objectId: initialSt.activeObject.id,
      objectLabel: initialSt.activeObject.name,
      sightlineId: store.getSelectedSightlineId(),
      rightTab: getActiveRightTab(spectra.el),
      splitMode: initialSt.layoutMode,
    });
  }

  const handleImportSession = async (session: Record<string, unknown>): Promise<void> => {
    const { handleImportSessionAction } = await import('./lib/sessionBundleDispatcher');
    await handleImportSessionAction(
      {
        spectra,
        split,
        viewport,
        setActiveRightTab,
        applyAnalysisSessionState,
        showToast,
      },
      session,
    );
  };

  const exportModal = createLazyModal(
    'export',
    () =>
      Promise.all([
        import('./components/ExportModal'),
        import('./lib/sessionBundleDispatcher'),
      ]),
    ([m, disp]) =>
      new m.ExportModal({
        getContext: () =>
          disp.buildExportContext({
            spectra,
            viewport,
            split,
            getActiveRightTab,
            readAnalysisSessionState,
          }),
        onImportSession: handleImportSession,
        onOpenFigureComposer: () => openFigureComposer(),
        onOpenVoInterop: (tab) => openVoInterop(tab),
      }),
    lazyModalBase,
  );

  const voInteropModal = createLazyModal(
    'voInterop',
    () =>
      Promise.all([
        import('./components/VoInteropModal'),
        import('./lib/sessionBundleDispatcher'),
      ]),
    ([m, disp]) =>
      new m.VoInteropModal({
        getContext: () => ({
          serializeSession: () =>
            disp
              .buildExportContext({
                spectra,
                viewport,
                split,
                getActiveRightTab,
                readAnalysisSessionState,
              })
              .serializeSession(),
          getActiveSpectra: () => spectra.getActiveSpectra(),
          getCatalogRows: () => spectra.getAnalysisCatalogExportRows(),
          getShareableUrl: () => store.getShareableUrl(),
        }),
        onImportSession: handleImportSession,
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );

  const findReplayObject = (
    objectId?: string | null,
    scale?: string | null,
    path?: string | null,
  ) => {
    const st = store.get();
    const allObjs = [...st.nativeSnapshots, ...CATALOG_OBJECTS];
    if (objectId && objectId.trim()) {
      const needle = objectId.trim().toLowerCase();
      return (
        allObjs.find((o) => o.id === objectId) ??
        allObjs.find((o) => o.id.toLowerCase() === needle) ??
        allObjs.find((o) => o.rawId?.toLowerCase() === needle)
      );
    }
    if (path && path.trim()) {
      const p = path.trim();
      return allObjs.find((o) => o.hdf5Path === p);
    }
    if (scale && scale.trim()) {
      const sc = scale.trim().toUpperCase();
      return allObjs.find((o) => o.scale.toUpperCase() === sc);
    }
    return undefined;
  };

  const selectAndAwaitObject = async (
    target: ReturnType<typeof findReplayObject>,
    signal?: AbortSignal,
  ): Promise<boolean> => {
    if (!target || signal?.aborted) return false;
    const changed = target.id !== store.get().activeObject.id;
    store.selectObject(target);
    await store.objectReady();
    if (store.get().activeObject.id !== target.id) return false;
    if (changed) {
      const ready = await viewport.waitForReady(8000, signal);
      if (!ready) return false;
    }
    return !signal?.aborted;
  };

  const macroReplayDeps: MacroReplayDeps = {
    getState: () => store.get(),
    patchStore: (patch) => store.patch(patch),
    updateRay: (patch) => store.updateRay(patch),
    updateTransfer: (patch) => store.updateTransfer(patch),
    updateSpectraControls: (patch) => store.updateSpectraControls(patch),
    unitToKpcFactor,
    setCameraPreset: (preset) => viewport.setCameraPreset(preset),
    setProjection: (mode, fov) => viewport.setProjection(mode, fov),
    setFov: (fov) => viewport.setFov(fov),
    stepCamera: (step) => viewport.stepCamera(step),
    setCloudyModel: (model) => {
      spectra.setSelectedCloudyModel(model);
    },
    setSelectedIon: (ionId) => {
      spectra.selectIonBySpecies(ionId);
    },
    castRay: () => spectra.castRay(),
    findReplayObject,
    selectAndAwaitObject,
    getAllObjects: () => [...store.get().nativeSnapshots, ...CATALOG_OBJECTS],
    setAnalysisTab: () => setActiveRightTab(spectra.el, 'analysis'),
    openArchiveCollector: () => openArchiveCollector(),
    openVoigtLabWithParams: async (params) => {
      await voigtLabModal.openWith((m) => m.openWithMacroParams(params));
    },
    openDiskIsmWithParams: async (params) => {
      await diskIsmModal.openWith((m) => {
        m.open();
        m.applyMacroParams(params);
      });
    },
    openBayesianWithParams: async (params) => {
      await bayesianAbsorberModal.openWith(async (m) => {
        await m.open();
        m.applyMacroParams(params);
      });
    },
    openOutflowsWithParams: async (params) => {
      await outflowsLabModal.openWith((m) => {
        m.open();
        m.applyMacroParams(params);
      });
    },
    openDmHaloWithParams: async (params) => {
      await dmHaloLabModal.openWith((m) => {
        m.open();
        m.applyMacroParams(params);
      });
    },
    openIgmP1dWithParams: async (params) => {
      await igmEorModal.openWith((m) => {
        m.open('lya_p1d');
        m.applyMacroParams(params);
      });
    },
    openMhdWithParams: async (params) => {
      await mhdTopologyModal.openWith((m) => {
        m.open();
        m.applyMacroParams(params);
      });
    },
    openFitsExportWithParams: async (params) => {
      if (params.field) {
        store.patch({ activeField: params.field as FieldId });
      }
      activateWorkspace('fits');
      const fw = await ensureFitsWorkspaceLoaded();
      fw.applyMacroExportConfig(params);
    },
    openVoInteropWithParams: async (params) => {
      await voInteropModal.openWith((m) => {
        m.open(params.broadcastSamp ? 'samp' : 'votable');
        m.applyMacroParams(params);
      });
    },
    openProjectBibtexWithParams: async (params) => {
      await projectBundleModal.openWith((m) => {
        m.open('reproducibility');
        m.applyMacroParams(params);
      });
    },
  };

  const replayMacroStep = async (
    step: MacroStep,
    signal?: AbortSignal,
  ): Promise<MacroReplayStepResult> => {
    if (signal?.aborted) return { applied: false, detail: 'Cancelled' };
    const k = step.kind;
    const st = store.get();
    switch (k.type) {
      case 'load_snapshot': {
        const found = findReplayObject(k.object_id, k.scale, k.path);
        if (!found) {
          return { applied: false, detail: `Object "${k.object_id ?? k.path ?? k.scale ?? 'unknown'}" not found` };
        }
        const ok = await selectAndAwaitObject(found, signal);
        return { applied: ok, detail: found.name };
      }
      case 'fetch_tng_subhalo': {
        const simSlug = k.sim.toLowerCase().replace(/[^a-z0-9]+/g, '');
        const subIdStr = String(k.subhalo_id);
        const allObjs = [...st.nativeSnapshots, ...CATALOG_OBJECTS];
        const found =
          findReplayObject(`native-${simSlug}-${subIdStr}`) ??
          findReplayObject(`native-tng50-${subIdStr}`) ??
          allObjs.find(
            (o) =>
              o.id.toLowerCase().includes(subIdStr) ||
              o.name.includes(`#${subIdStr}`) ||
              o.rawId === subIdStr,
          );
        if (found) {
          const ok = await selectAndAwaitObject(found, signal);
          return { applied: ok, detail: found.name };
        }
        openArchiveCollector();
        return { applied: true, detail: `${k.sim} #${k.subhalo_id}` };
      }
      case 'set_camera': {
        return applyMacroSetCamera(k, macroReplayDeps);
      }
      case 'set_rendering': {
        return applyMacroSetRendering(k, macroReplayDeps);
      }
      case 'cast_sightline': {
        return applyMacroCastSightline(k, macroReplayDeps, signal);
      }
      case 'fit_voigt_multiplet': {
        return applyMacroLabOrExportStep(k, macroReplayDeps, signal);
      }
      case 'compute_radial_profiles': {
        if (k.object_id) {
          const ok = await selectAndAwaitObject(findReplayObject(k.object_id), signal);
          if (!ok) {
            return {
              applied: false,
              detail: signal?.aborted ? 'Cancelled' : `Object "${k.object_id}" unavailable`,
            };
          }
        }
        setActiveRightTab(spectra.el, 'analysis');
        return { applied: true, detail: `${k.n_bins} shells` };
      }
      case 'compute_galaxy_props': {
        return applyMacroLabOrExportStep(k, macroReplayDeps, signal);
      }
      case 'run_bayesian_absorber': {
        return applyMacroLabOrExportStep(k, macroReplayDeps, signal);
      }
      case 'run_outflow_analysis': {
        return applyMacroLabOrExportStep(k, macroReplayDeps, signal);
      }
      case 'run_dm_halo_fit': {
        return applyMacroLabOrExportStep(k, macroReplayDeps, signal);
      }
      case 'run_igm_p1d': {
        return applyMacroLabOrExportStep(k, macroReplayDeps, signal);
      }
      case 'run_mhd_topology': {
        return applyMacroLabOrExportStep(k, macroReplayDeps, signal);
      }
      case 'export_fits': {
        return applyMacroLabOrExportStep(k, macroReplayDeps, signal);
      }
      case 'export_votable': {
        return applyMacroLabOrExportStep(k, macroReplayDeps, signal);
      }
      case 'generate_bibtex': {
        return applyMacroLabOrExportStep(k, macroReplayDeps, signal);
      }
      default: {
        const _exhaustive: never = k;
        return { applied: false, detail: `Unsupported step ${String(_exhaustive)}` };
      }
    }
  };

  const macroRecorderModal = createLazyModal(
    'macroRecorder',
    () => import('./components/MacroRecorderModal'),
    (m) =>
      new m.MacroRecorderModal({
        onReplayStep: replayMacroStep,
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );

  const getWorkflowContext = (): WorkflowContextSnapshot => {
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = unitToKpcFactor(obj.unit);
    const halfBoxPhys = obj.boxSize * 0.5;
    const bKpc = Math.max(0, st.ray.impactB * halfBoxPhys * toKpc);
    return {
      objectId: obj.id,
      objectName: obj.name,
      scale: st.activeScale,
      suite: obj.suite,
      redshift: obj.redshift,
      bKpc,
      activeField: st.renderMode === 'emission' ? `SB_${st.activeEmissionLine}` : st.activeField,
      apiBase:
        API_BASE ||
        (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
          ? window.location.origin
          : 'http://127.0.0.1:8790'),
    };
  };

  const executeWorkflowStepAction = (actionId: WorkflowActionId): void => {
    if (store.get().uiMode !== 'research') {
      setUiMode('research', { silentToast: true });
    }
    switch (actionId) {
      case 'spectra': {
        modalManager.closeAll({ silent: true });
        ensureSplitWorkspaceVisible('cgm');
        if (store.get().layoutMode === '3d') {
          store.patch({ layoutMode: 'split' });
        }
        setActiveRightTab(spectra.el, 'spectra');
        void spectra.castRay();
        requestAnimationFrame(handleResize);
        break;
      }
      case 'blindFinder':
        openBlindFinder();
        break;
      case 'bayesianLab':
        openBayesianLab();
        break;
      case 'voInterop':
        openVoInterop('votable');
        break;
      case 'universalImporter':
        openUniversalImporter();
        break;
      case 'adaptiveLod':
        openAdaptiveLod();
        break;
      case 'perfProfiler':
        openPerfProfiler();
        break;
      case 'dmHaloLab':
        openDmHaloLab();
        break;
      case 'substructureLab':
        openSubstructureLab();
        break;
      case 'chemEvo':
        openChemEvo();
        break;
      case 'igmEor':
        openIgmEor();
        break;
      case 'lyaMcrt':
        openLyaMcrt();
        break;
      case 'frbTomography':
        openFrbTomography();
        break;
      case 'xrismSz':
        openXrismSz();
        break;
      case 'agnSmbh':
        openAgnSmbh();
        break;
      case 'gwSmbh':
        openGwSmbh();
        break;
      case 'starforgeGmc':
        openStarforgeGmc();
        break;
      case 'mhdTopology':
        openMhdTopology();
        break;
      case 'outflowsLab':
        openOutflowsLab();
        break;
      case 'protoDisk':
        openProtoDisk();
        break;
      case 'exoplanetSpec':
        openExoplanetSpec();
        break;
      case 'projectBundle':
        openProjectBundler();
        break;
      case 'neutronStar':
        openNeutronStar();
        break;
      case 'transients':
        openTransients();
        break;
      case 'xrayBinary':
        openXrayBinary();
        break;
      case 'cmbSpectra':
        openCmbSpectra();
        break;
      case 'reionization':
        openReionization();
        break;
      case 'lssBao':
        openLssBao();
        break;
      case 'cosmoEvo':
        openCosmoEvolution();
        break;
      case 'galacticDynamics':
        openGalacticDynamics();
        break;
      case 'stellarEvo':
        openStellarEvo();
        break;
      case 'scaleLadder':
        openScaleLadder();
        break;
      default: {
        const _exhaustive: never = actionId;
        void _exhaustive;
        break;
      }
    }
  };

  let workflowStepperLoaded = false;
  let workflowStepperPromise: Promise<void> | null = null;
  const ensureWorkflowStepperMounted = (): Promise<void> => {
    if (workflowStepperLoaded) return Promise.resolve();
    if (!workflowStepperPromise) {
      workflowStepperPromise = import('./components/WorkflowStepper')
        .then(({ WorkflowStepper }) => {
          const stepper = new WorkflowStepper({
            onLaunchStep: (wf, step, idx) => {
              executeWorkflowStepAction(step.actionId);
              const cleanStepTitle = step.title
                .replace(/\$/g, '')
                .replace(/\\mathrm\{([^}]*)\}/g, '$1')
                .replace(/\\alpha/g, 'α');
              showToast(`Step ${idx + 1}/${wf.steps.length}: ${cleanStepTitle}`, wf.title);
            },
            onOpenWorkbench: () => openWorkflowWorkbench(),
            onCopyText: copyTextReliable,
            onNotify: (msg, sub) => showToast(msg, sub),
          });
          root.appendChild(stepper.el);
          workflowStepperLoaded = true;
        })
        .catch((err) => {
          workflowStepperPromise = null;
          throw err;
        });
    }
    return workflowStepperPromise;
  };

  const launchWorkflowStep = (workflow: ScienceWorkflowDef, stepIndex: number): void => {
    if (store.get().uiMode !== 'research') {
      setUiMode('research', { silentToast: true });
    }
    const clampedIdx = Math.max(0, Math.min(workflow.steps.length - 1, stepIndex));
    if (clampedIdx === 0 && store.get().activeScale !== workflow.targetScale) {
      jumpToScale(workflow.targetScale);
    }
    const step = workflow.steps[clampedIdx];
    void Promise.all([import('./state/workflowEngine'), ensureWorkflowStepperMounted()])
      .then(([{ workflowEngine }]) => {
        workflowEngine.startWorkflow(workflow.id, clampedIdx);
        if (!step) return;
        executeWorkflowStepAction(step.actionId);
        const cleanStepTitle = step.title
          .replace(/\$/g, '')
          .replace(/\\mathrm\{([^}]*)\}/g, '$1')
          .replace(/\\alpha/g, 'α');
        showToast(
          `Step ${clampedIdx + 1}/${workflow.steps.length}: ${cleanStepTitle}`,
          workflow.title,
        );
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        showToast('Failed to load science workflow', msg);
      });
  };

  const workflowWorkbenchModal = createLazyModal(
    'workflowWorkbench',
    () => import('./components/WorkflowWorkbenchModal'),
    (m) =>
      new m.WorkflowWorkbenchModal({
        getContext: getWorkflowContext,
        onLaunchWorkflowStep: (wf, stepIdx) => launchWorkflowStep(wf, stepIdx),
        onCopyText: copyTextReliable,
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );

  const handleScaleLadderLaunch = (action: ScaleLadderLabAction): void => {
    if (action === 'load3dCgmHalo') {
      jumpToScale('CGM');
      if (store.get().uiMode === 'research' && store.get().layoutMode === 'spectra') {
        store.patch({ layoutMode: 'split' });
      }
      showToast('Loaded 3D CGM Halo', '10–350 kpc multiphase halo stage');
      return;
    }
    if (store.get().uiMode !== 'research') {
      setUiMode('research', { silentToast: true });
    }
    switch (action) {
      case 'exoplanetSpec':
        openExoplanetSpec();
        break;
      case 'protoDisk':
        openProtoDisk();
        break;
      case 'starforgeGmc':
        openStarforgeGmc();
        break;
      case 'dustPolarization':
        openDustPolarization();
        break;
      case 'transients':
        openTransients();
        break;
      case 'mockSps':
        openMockSps();
        break;
      case 'diskIsm':
        openDiskIsmLab();
        break;
      case 'agnSmbh':
        openAgnSmbh();
        break;
      case 'gwSmbh':
        openGwSmbh();
        break;
      case 'bayesianLab':
        openBayesianLab();
        break;
      case 'adaptiveLod':
        openAdaptiveLod();
        break;
      case 'workflowWorkbench':
        openWorkflowWorkbench();
        break;
      case 'xrismSz':
        openXrismSz();
        break;
      case 'lensingPhaseSpace':
        openLensingPhaseSpace();
        break;
      case 'lssBao':
        openLssBao();
        break;
      case 'reionization':
        openReionization();
        break;
      case 'frbTomography':
        openFrbTomography();
        break;
    }
  };

  const scaleLadderModal = createLazyModal(
    'scaleLadder',
    () => import('./components/ScaleLadderModal'),
    (m) =>
      new m.ScaleLadderModal({
        onLaunchLab: handleScaleLadderLaunch,
        onJumpScale: (scale) => jumpToScale(scale),
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );

  const VALID_EXPLORER_LAYERS: ReadonlySet<string> = new Set([
    'density',
    'temperature',
    'starlight',
    'metals',
    'velocity',
    'magnetic',
  ]);

  const applyLayerFromParam = (rawLayer: string) => {
    const clean = rawLayer.trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    if (VALID_EXPLORER_LAYERS.has(lower)) {
      const expLayer = lower as ExplorerLayerId;
      void ensureExplorerHudMounted()
        .then((hud) => hud.selectLayer(expLayer))
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          showToast('Failed to load Explorer HUD', msg);
        });
      return;
    }
    const matchedField = Array.from(VALID_FIELD_IDS).find((f) => f.toLowerCase() === lower);
    if (matchedField) {
      store.patch({ activeField: matchedField as FieldId, renderMode: 'volume' });
    }
  };

  const applyPaletteFromParam = (rawPalette: string) => {
    const lower = rawPalette.trim().toLowerCase();
    if (VALID_COLORMAPS.has(lower)) {
      store.updateTransfer({ colormap: lower as ColormapId });
    }
  };

  const openLabByDeepLinkId = (rawLabId: string, presetId?: string | null): boolean => {
    const key = normalizeDeepLinkLabId(rawLabId) ?? rawLabId.trim().toLowerCase();
    if (!key) return false;
    switch (key) {
      case 'scale-ladder':
      case 'scaleladder':
        openScaleLadder(presetId ?? undefined);
        return true;
      case 'project-bundler':
      case 'project-bundle':
      case 'projectbundle':
      case 'projects':
        openProjectBundler();
        return true;
      case 'reionization':
      case 'cosmic-dawn':
        openReionization();
        return true;
      case 'exoplanet-spec':
      case 'exoplanet':
        openExoplanetSpec();
        return true;
      case 'lss-bao':
      case 'lss':
        openLssBao();
        return true;
      case 'cmb-spectra':
      case 'cmb':
        openCmbSpectra();
        return true;
      case 'starforge-gmc':
      case 'starforge':
        openStarforgeGmc();
        return true;
      case 'outflows-lab':
      case 'outflows':
        openOutflowsLab();
        return true;
      case 'galfit':
      case 'galfit-toolkit':
      case 'statmorph':
        openGalfitToolkit(presetId ?? undefined, false);
        return true;
      case 'adaptive-lod':
      case 'svo':
        openAdaptiveLod();
        return true;
      case 'bayesian-lab':
      case 'bayesian':
        openBayesianLab(presetId ?? undefined);
        return true;
      case 'cloudy':
      case 'cloudy-toolkit':
      case 'cloudy-studio':
        openCloudyToolkit({ presetId: presetId ?? undefined });
        return true;
      case 'rebound':
      case 'rebound-toolkit':
      case 'rebound-studio':
        openReboundToolkit({ presetId: presetId ?? undefined });
        return true;
      case 'colossus':
      case 'colossus-toolkit':
      case 'colossus-studio': {
        const params = new URLSearchParams(window.location.search);
        openColossusToolkit({
          presetId: presetId ?? undefined,
          popout: params.get('popout') === '1',
        });
        return true;
      }
      case 'pynbody':
      case 'tangos':
      case 'pynbody-tangos':
      case 'pynbody-toolkit':
        openPynbodyToolkit({ presetId: presetId ?? undefined });
        return true;
      case 'rockstar':
      case 'rockstar-toolkit':
      case 'rockstar-trees':
      case 'consistent-trees':
        openRockstarToolkit({ presetId: presetId ?? undefined });
        return true;
      case 'voigt-lab':
      case 'voigt':
        openVoigtLab();
        return true;
      case 'vpfit':
      case 'vpfit-toolkit':
        openVpfitToolkit({ preset: presetId ?? undefined });
        return true;
      case 'voigtfit':
      case 'voigtfit-toolkit':
      case 'voigtfit-studio':
        openVoigtfitToolkit();
        return true;
      case 'agn-smbh':
      case 'agn':
        openAgnSmbh();
        return true;
      case 'gw-smbh':
      case 'gw':
        openGwSmbh();
        return true;
      case 'proto-disk':
      case 'protodisk':
        openProtoDisk();
        return true;
      case 'transients':
        openTransients();
        return true;
      case 'xrism-sz':
      case 'xrism':
        openXrismSz();
        return true;
      case 'xspec-toolkit':
      case 'xspec':
      case 'sherpa':
        openXspecToolkit();
        return true;
      case 'jwst-nebular':
      case 'jwst-bpt':
        openJwstNebular();
        return true;
      case 'dust-polarization':
      case 'dust-pol':
        openDustPolarization();
        return true;
      case 'skirt':
      case 'skirt-toolkit':
      case 'skirt-radmc3d':
      case 'skirt-radmc3d-toolkit':
      case 'radmc3d':
        openSkirtToolkit();
        return true;
      case 'mhd-topology':
      case 'mhd':
        openMhdTopology();
        return true;
      case 'frb-tomography':
      case 'frb':
        openFrbTomography();
        return true;
      case 'workflow-workbench':
      case 'workflows':
        openWorkflowWorkbench();
        return true;
      case 'disk-ism':
        openDiskIsmLab();
        return true;
      case 'mock-sps':
        openMockSps();
        return true;
      case 'bagpipes':
      case 'bagpipes-toolkit':
        openBagpipesToolkit();
        return true;
      case 'ppxf':
      case 'ppxf-toolkit':
        openPpxfToolkit({ preset: presetId ?? undefined });
        return true;
      case 'prospector':
      case 'prospector-toolkit':
        openProspectorToolkit({ preset: presetId ?? null });
        return true;
      case 'radex':
      case 'radex-toolkit':
      case 'despotic':
        openRadexToolkit({ presetId: presetId ?? null });
        return true;
      case 'mesa':
      case 'mesa-toolkit':
      case 'mesa-studio': {
        const params = new URLSearchParams(window.location.search);
        openMesaToolkit({
          presetId: presetId ?? null,
          popout: params.get('popout') === '1',
        });
        return true;
      }
      case 'athena':
      case 'athena-toolkit':
      case 'athena-pluto':
      case 'pluto': {
        const params = new URLSearchParams(window.location.search);
        openAthenaToolkit({
          presetId: presetId ?? null,
          popout: params.get('popout') === '1',
        });
        return true;
      }
      case 'phoebe':
      case 'phoebe-toolkit':
        openPhoebeToolkit({ presetId: presetId ?? null });
        return true;
      case 'gizmo-fire':
      case 'gizmo-fire-toolkit':
        openGizmoFireToolkit({ presetId: presetId ?? null });
        return true;
      case 'lensing':
      case 'lensing-phase-space':
        openLensingPhaseSpace();
        return true;
      case 'igm-eor':
        openIgmEor();
        return true;
      case 'dm-halos':
      case 'dm-halo-lab':
        openDmHaloLab();
        return true;
      case 'substructure':
      case 'substructure-lab':
        openSubstructureLab();
        return true;
      case 'cosmic-rays':
        openCosmicRays();
        return true;
      case 'chem-evo':
        openChemEvo();
        return true;
      case 'ml-phase-space':
        openMlPhaseSpace();
        return true;
      case 'blind-finder':
        openBlindFinder();
        return true;
      case 'lya-mcrt':
        openLyaMcrt();
        return true;
      case 'multisim-compare':
        openMultiSimCompare();
        return true;
      case 'trident':
      case 'trident-yt':
      case 'tridentyt':
      case 'trident-yt-toolkit':
        openTridentYtToolkit();
        return true;
      case 'yt-workbench':
      case 'yt':
      case 'yt-studio':
      case 'yt-gui':
      case 'yt-workbench-toolkit':
        openYtWorkbenchToolkit();
        return true;
      case 'swift':
      case 'swiftsimio':
      case 'swift-simio':
      case 'swift-toolkit':
        openSwiftToolkit({ presetId: presetId ?? null });
        return true;
      case 'halotools':
      case 'halomod':
      case 'halotools-toolkit':
        openHalotoolsToolkit(
          presetId ? { presetId: presetId as HodSurveyPresetId } : undefined,
        );
        return true;
      case 'galpy-gala':
      case 'galpy':
      case 'gala':
      case 'galpy-toolkit':
        openGalpyToolkit();
        return true;
      case 'galapy':
      case 'galapy-toolkit':
      case 'galapy-sed':
        openGalapyToolkit(presetId ?? undefined);
        return true;
      case 'rbcodes':
      case 'rbcodes-toolkit':
      case 'rb_spec':
        openRbcodesToolkit(presetId ? { presetId } : undefined);
        return true;
      case 'galax':
      case 'galax-toolkit':
      case 'galax-jax':
        openGalaxToolkit();
        return true;
      case 'halox':
      case 'halox-toolkit':
      case 'halox-jax':
        openHaloxToolkit(presetId ? { presetId } : undefined);
        return true;
      case 'dsps':
      case 'dsps-toolkit':
      case 'dsps-diffstar':
      case 'diffstar':
        openDspsToolkit(presetId ? { preset: presetId } : undefined);
        return true;
      case 'powderday':
      case 'powderday-toolkit':
      case 'powderday-firefly':
      case 'firefly':
        openPowderdayToolkit(presetId ?? undefined);
        return true;
      case 'grizli':
      case 'grizli-toolkit':
      case 'grizli-grism':
        openGrizliToolkit(presetId ? { preset: presetId } : undefined);
        return true;
      case 'msaexp':
      case 'msaexp-toolkit':
      case 'nirspec-msa':
      case 'nirspec':
        openMsaexpToolkit();
        return true;
      case 'pyigm':
      case 'pyigm-toolkit':
        openPyigmToolkit();
        return true;
      case 'pianistpy':
      case 'pianistpy-toolkit':
      case 'pianistpy-studio':
      case 'pianist':
        openPianistpyToolkit(presetId ? { preset: presetId } : undefined);
        return true;
      case 'agama':
      case 'agama-toolkit':
      case 'agama-studio':
        openAgamaToolkit(presetId ? { preset: presetId } : undefined);
        return true;
      case 'linetools':
      case 'linetools-toolkit':
      case 'pypeit-linetools':
        openLinetoolsToolkit();
        return true;
      case 'rascas':
      case 'rascas-toolkit':
      case 'rascas-colt':
      case 'colt':
        openRascasToolkit({ presetId: presetId ?? null });
        return true;
      case 'smart':
      case 'smart-toolkit':
      case 'smart-sed':
      case 'ch-var-smart':
        openSmartToolkit({ presetId: presetId ?? null });
        return true;
      case 'thor':
      case 'thor-toolkit':
      case 'thor-mcrt':
        openThorToolkit({ presetId: presetId ?? null });
        return true;
      case 'eazy-sextractor':
      case 'eazy':
      case 'sextractor':
      case 'eazy-sep':
      case 'eazy-sextractor-toolkit':
      case 'eazysextractor':
        openEazySextractor();
        return true;
      case 'pyneb-toolkit':
      case 'pyneb':
        openPynebToolkit();
        return true;
      case 'upstream-rt-workbench':
      case 'upstream-rt':
        openUpstreamRtWorkbench();
        return true;
      case 'cigale':
      case 'cigale-toolkit':
      case 'pcigale':
        openCigaleToolkit();
        return true;
      case 'enzo-grackle':
      case 'enzo-grackle-toolkit':
      case 'enzo':
      case 'grackle':
        openEnzoGrackleToolkit({ presetId: presetId ?? undefined });
        return true;
      case 'ramses':
      case 'ramses-toolkit':
      case 'pymses':
        openRamsesToolkit({ presetId: presetId ?? undefined });
        return true;
      case 'camb-class':
      case 'camb-class-toolkit':
      case 'camb':
      case 'class':
      case 'classy':
        openCambClassToolkit({ popout: true, presetId: presetId ?? undefined });
        return true;
      case 'lenstronomy':
      case 'lenstronomy-toolkit':
        openLenstronomyToolkit({ presetId: presetId ?? undefined });
        return true;
      case 'arepo-sublink':
      case 'arepo-sublink-toolkit':
      case 'arepo':
      case 'sublink':
        openArepoSublinkToolkit({ presetId });
        return true;
      case 'emcee-dynesty':
      case 'emcee-dynesty-toolkit':
      case 'emcee':
      case 'dynesty':
        openEmceeDynestyToolkit({ presetId: presetId ?? null });
        return true;
      case 'neutron-star':
      case 'tov':
        openNeutronStar();
        return true;
      case 'xray-binary':
      case 'bhxrb':
        openXrayBinary();
        return true;
      case 'stellar-evo':
      case 'gaia-cmd':
        openStellarEvo();
        return true;
      case 'cosmo-evo':
      case 'cosmo-evolution':
        openCosmoEvolution();
        return true;
      case 'galactic-dynamics':
      case 'mw-orbits':
        openGalacticDynamics();
        return true;
      case 'spectrum-explainer':
      case 'explainer':
        openSpectrumExplainer();
        return true;
      case 'morph-env':
      case 'morph':
        openMorphEnv();
        return true;
      default:
        return false;
    }
  };

  const projectBundleModal = createLazyModal(
    'projectBundle',
    () =>
      Promise.all([
        import('./components/ProjectBundleModal'),
        import('./lib/sessionBundleDispatcher'),
      ]),
    ([m, disp]) => {
      const handlers = disp.createProjectBundleHandlers({
        spectra,
        viewport,
        isAdaptiveLodOpen: () => adaptiveLodModal.isOpen(),
        setAdaptiveLodOpen: (open) => {
          if (open) {
            void adaptiveLodModal.open();
          } else {
            adaptiveLodModal.close();
          }
        },
        setUiMode,
        applyLayerFromParam,
        applyPaletteFromParam,
        openLabByDeepLinkId,
        activateWorkspace,
        getExplorerLayer: () => explorerHudInstance?.getActiveLayer() ?? null,
      });
      return new m.ProjectBundleModal({
        onSavePicture: () => viewport.exportSnapshotPng(),
        captureCurrentBundle: handlers.captureCurrentBundle,
        applyProjectBundle: handlers.applyProjectBundle,
        captureWorkspaceSession: handlers.captureWorkspaceSession,
        applyWorkspaceSession: handlers.applyWorkspaceSession,
        onCopyText: copyTextReliable,
        onNotify: (msg, sub) => showToast(msg, sub),
      });
    },
    lazyModalBase,
  );

  const getFigureComposerContext = (): FigureComposerContext => {
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = unitToKpcFactor(obj.unit);
    const halfBoxPhys = obj.boxSize * 0.5;
    const bKpc = Math.max(0, st.ray.impactB * halfBoxPhys * toKpc);
    const rVirKpc = (obj.r200c ?? halfBoxPhys) * toKpc;
    const topIons = spectra
      .getActiveSpectra()
      .filter((s) => Number.isFinite(s.logNTotal) && s.logNTotal > 0)
      .sort((a, b) => b.logNTotal - a.logNTotal)
      .slice(0, 6)
      .map((s) => ({
        label: s.label || s.ionId,
        logN: s.logNTotal,
      }));
    const activeFieldWin = resolveActiveFieldWindow({
      renderMode: st.renderMode,
      activeField: st.activeField,
      activeEmissionLine: st.activeEmissionLine,
      transferPreset: st.transfer.preset,
      liveRange: viewport.getActiveColorbarRange(),
    });
    return {
      scale: st.activeScale,
      galaxyLabel: obj.name,
      suite: obj.suite,
      fieldLabel: st.renderMode === 'emission' ? `SB_${st.activeEmissionLine}` : st.activeField,
      colormap: st.colorblindSafe ? 'cividis' : st.transfer.colormap || 'inferno',
      fieldRange: activeFieldWin.fieldRange,
      fieldUnit: activeFieldWin.fieldUnit,
      bKpc,
      rVirKpc,
      redshift: obj.redshift,
      resolvingPower: st.spectraControls.rUV,
      snr: st.spectraControls.snr,
      theme: st.theme,
      topIons,
      capture3dDataUrl: () => viewport.captureFrameDataUrl(5000),
      captureSpectraCanvas: (themeOverride?: 'dark' | 'light') => {
        const rendered = spectra.renderExportCanvas(themeOverride);
        if (rendered && rendered.width > 0 && rendered.height > 0) return rendered;
        const c = spectra.el.querySelector<HTMLCanvasElement>('.spectra-canvas');
        return c && c.width > 0 && c.height > 0 ? c : null;
      },
      captureAnalysisCanvas: (themeOverride?: 'dark' | 'light') => {
        const rendered = spectra.renderAnalysisExportCanvas(themeOverride);
        if (rendered && rendered.width > 0 && rendered.height > 0) return rendered;
        const canvases = Array.from(spectra.el.querySelectorAll<HTMLCanvasElement>('.analysis-canvas'));
        return canvases.find((c) => !c.hidden && c.width > 0 && c.height > 0) ?? canvases.find((c) => c.width > 0 && c.height > 0) ?? null;
      },
    };
  };

  const figureComposerModal = createLazyModal(
    'figureComposer',
    () => import('./components/FigureComposerModal'),
    (m) =>
      new m.FigureComposerModal({
        getContext: getFigureComposerContext,
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );

  openFigureComposer = () => {
    void figureComposerModal.open();
  };

  const explainerModal = createLazyModal(
    'explainer',
    () => import('./components/SpectrumExplainerModal'),
    (m) =>
      new m.SpectrumExplainerModal({
        onExploreScale: (scale) => {
          jumpToScale(scale);
        },
      }),
    lazyModalBase,
  );

  const pinObjectAsComparisonReference = (refObj: CosmicObject): void => {
    const cur = store.get();
    if (refObj.id === cur.activeObject.id) {
      pinComparisonReference();
      return;
    }
    const toKpc = unitToKpcFactor(refObj.unit);
    const halfBoxPhys = refObj.boxSize * 0.5;
    const defaultBKpc = Math.max(
      0.01,
      Math.min(halfBoxPhys * toKpc, (refObj.r200c && refObj.r200c > 0 ? refObj.r200c * 0.25 : halfBoxPhys * toKpc * 0.28)),
    );
    const ref: PinnedComparisonRef = {
      id: refObj.id,
      label: refObj.name,
      suite: refObj.suite,
      scale: refObj.scale,
      bKpc: defaultBKpc,
      catalog: [],
      spectrum: null,
      pinnedAt: Date.now(),
      unit: refObj.unit,
      object: { ...refObj },
    };
    setPinnedRef(ref);
    spectra.hydrateAnalysisCatalogForRef(ref, refObj);
    showToast('Pinned comparison reference', `${refObj.name} (${refObj.suite})`);
  };

  const scalingExplorerModal = createLazyModal(
    'scalingExplorer',
    () => import('./components/ScalingExplorerModal'),
    (m) =>
      new m.ScalingExplorerModal({
        onSelectObject: (obj) => {
          store.selectObject(obj);
        },
        onPinRef: (obj) => {
          pinObjectAsComparisonReference(obj);
        },
        onNotify: (msg, sub) => {
          showToast(msg, sub);
        },
        onOpenCatalogManager: () => {
          void hdf5Modal.open('catalogs');
        },
        onOpenMergerHistory: () => {
          openMergerHistory();
        },
      }),
    lazyModalBase,
  );

  const mergerHistoryModal = createLazyModal(
    'mergerHistory',
    () => import('./components/MergerHistoryModal'),
    (m) =>
      new m.MergerHistoryModal({
        onNotify: (msg, sub) => {
          showToast(msg, sub);
        },
      }),
    lazyModalBase,
  );

  const ifuViewerModal = createLazyModal(
    'ifuViewer',
    () => import('./components/IfuViewerModal'),
    (m) =>
      new m.IfuViewerModal({
        onNotify: (msg, sub) => {
          showToast(msg, sub);
        },
      }),
    lazyModalBase,
  );

  const morphEnvModal = createLazyModal(
    'morphEnv',
    () => import('./components/MorphEnvModal'),
    (m) =>
      new m.MorphEnvModal({
        onNotify: (msg, sub) => {
          showToast(msg, sub);
        },
      }),
    lazyModalBase,
  );

  const galfitToolkitModal = createLazyModal(
    'galfitToolkit',
    () => import('./components/GalfitToolkitModal'),
    (m) =>
      new m.GalfitToolkitModal({
        onNotify: (msg, sub) => {
          showToast(msg, sub);
        },
      }),
    lazyModalBase,
  );

  const shocksCavitiesModal = createLazyModal(
    'shocksCavities',
    () => import('./components/ShocksCavitiesModal'),
    (m) =>
      new m.ShocksCavitiesModal({
        onNotify: (msg, sub) => {
          showToast(msg, sub);
        },
      }),
    lazyModalBase,
  );

  const timeSeriesModal = createLazyModal(
    'timeSeries',
    () => import('./components/TimeSeriesStudioModal'),
    (m) =>
      new m.TimeSeriesStudioModal({
        onNotify: (msg, sub) => {
          showToast(msg, sub);
        },
      }),
    lazyModalBase,
  );

  const diskIsmModal = createLazyModal(
    'diskIsm',
    () => import('./components/DiskIsmModal'),
    (m) =>
      new m.DiskIsmModal({
        onNotify: (msg, sub) => {
          showToast(msg, sub);
        },
      }),
    {
      ...lazyModalBase,
      isOpen: (inst) => inst.isModalOpen(),
    },
  );
  openDiskIsmLab = () => {
    void diskIsmModal.open();
  };
  const terminalWorkbenchDrawer = createLazyModal(
    'terminalWorkbenchDrawer',
    () => import('./components/TerminalWorkbenchPanel'),
    (m) =>
      new m.TerminalWorkbenchDrawer({
        apiBase: API_BASE,
        onNotify: (title, sub) => showToast(title, sub),
        onClose: () => {
          modalManager.close('terminalWorkbenchDrawer', { silent: true });
        },
      }),
    {
      ...lazyModalBase,
      nonExclusive: true,
    },
  );

  const toggleTerminalWorkbenchDrawer = (): void => {
    if (terminalWorkbenchDrawer.isOpen()) {
      modalManager.close('terminalWorkbenchDrawer');
      return;
    }
    void terminalWorkbenchDrawer.open();
  };

  const agentDashboardModal = createLazyModal(
    'agentDashboard',
    () => import('./components/AgentDashboardModal'),
    (m) =>
      new m.AgentDashboardModal({
        apiBase: API_BASE,
        onNotify: (title, sub) => showToast(title, sub),
        onToggleFloatingTerminal: () => toggleTerminalWorkbenchDrawer(),
      }),
    lazyModalBase,
  );

  const askDrawer = createLazyModal(
    'askDrawer',
    () =>
      Promise.all([
        import('./components/AskChatDrawer'),
        import('./lib/askAgentDispatcher'),
      ]),
    ([m, disp]) => {
      const handlers = disp.createAskAgentHandlers({
        spectra,
        viewport,
        getActiveRightTab,
        setActiveRightTab,
        jumpToScale,
        showToast,
        openSpectrumExplainer: () => openSpectrumExplainer(),
        openDiskIsmLab: () => openDiskIsmLab(),
        openMultiMessenger: () => openMultiMessenger(),
        openMorphEnv: () => openMorphEnv(),
        openIfuViewer: () => openIfuViewer(),
        openShocksCavities: () => openShocksCavities(),
        openRadioObservatory: () => openRadioObservatory(),
        openTimeSeries: () => openTimeSeries(),
        openFigureComposer: () => openFigureComposer(),
        openLensingPhaseSpace: () => openLensingPhaseSpace(),
        openVoigtLab: () => openVoigtLab(),
        openJwstAlma: () => openJwstAlma(),
        openCosmicRays: () => openCosmicRays(),
        openMultiSimCompare: () => openMultiSimCompare(),
        openRemoteCompute: () => openRemoteCompute(),
        openUniversalImporter: () => openUniversalImporter(),
        openVoInterop: (tab) => openVoInterop(tab),
        openSettingsModal: () => openSettingsModal(),
        activateWorkspace: (ws) => activateWorkspace(ws),
        openScalingExplorer: (mode) => openScalingExplorer(mode),
        openMergerHistory: () => openMergerHistory(),
        toggleNotebookConsole: (tabHint) => toggleNotebookConsole(tabHint),
        openStarforgeGmc: () => openStarforgeGmc(),
        openMlPhaseSpace: () => openMlPhaseSpace(),
      });
      return new m.AskChatDrawer({
        getContext: handlers.getAskContext,
        onNavigate: handlers.handleAskNavigate,
        onToolCall: handlers.handleAskToolCall,
        snapshotState: handlers.snapshotAskState,
        onOpenWorkspace: () => {
          void agentDashboardModal.open();
        },
        apiBase: API_BASE,
        onClose: () => {
          header.setAskOpen(false);
        },
      });
    },
    lazyModalBase,
  );

  const notebookConsoleDrawer = createLazyModal(
    'notebookConsole',
    () => import('./components/NotebookConsoleDrawer'),
    (m) =>
      new m.NotebookConsoleDrawer({
        getContext: () => {
          const st = store.get();
          const obj = st.activeObject;
          const bKpc = Math.max(0, st.ray.impactB * (obj.boxSize * 0.5) * unitToKpcFactor(obj.unit));
          return {
            object_id: obj.id,
            object_name: obj.name,
            scale: st.activeScale,
            suite: obj.suite,
            redshift: obj.redshift,
            b_kpc: bKpc,
            sightline_id: store.getSelectedSightlineId() ?? null,
            active_field: st.activeField,
          };
        },
        apiBase: API_BASE,
        onNotify: (msg, sub) => showToast(msg, sub),
        onClose: () => {
          header.setNotebookConsoleOpen(false);
        },
      }),
    lazyModalBase,
  );

  const terminalDrawer = createLazyModal(
    'terminalDrawer',
    () => import('./components/TerminalDrawer'),
    (m) =>
      new m.TerminalDrawer({
        apiBase: API_BASE,
        onNotify: (msg, sub) => showToast(msg, sub),
        restoreFocusOnClose: false,
        onClose: () => {
          modalManager.close('terminalDrawer', { silent: true });
        },
      }),
    lazyModalBase,
  );

  // Register eager studio modals, drawers, and overlays with centralized ModalManager.
  // All code-split Science Lab modals are already registered synchronously via `createLazyModal(...)`.
  modalManager.register({
    id: 'sightlineFinder',
    isOpen: () => spectra.isSightlineFinderOpen(),
    close: () => spectra.closeSightlineFinder(),
  });
  modalManager.register({
    id: 'ionZoom',
    get el() {
      return spectra.getIonZoomElement();
    },
    isOpen: () => spectra.isIonZoomOpen(),
    close: () => spectra.closeIonZoom(),
  });
  modalManager.register({
    id: 'bgActivity',
    get el() {
      return bgActivityController.getDrawerEl();
    },
    nonExclusive: true,
    suppressShortcuts: false,
    isOpen: () => activityStore.get().isOpen,
    close: () => {
      if (!activityStore.get().isOpen) return;
      activityStore.close();
    },
  });

  openScalingExplorer = (mode?: 'atlas' | 'supplementary') => {
    void scalingExplorerModal.open(mode);
  };

  openMergerHistory = () => {
    void mergerHistoryModal.open();
  };

  openIfuViewer = (initialPath?: string) => {
    void ifuViewerModal.open(initialPath);
  };

  openMorphEnv = () => {
    void morphEnvModal.open();
  };

  openGalfitToolkit = (presetId?: string, fullWindow = false) => {
    void galfitToolkitModal.open(presetId, fullWindow);
  };

  openMultiMessenger = () => {
    void multiMessengerModal.open();
  };

  openShocksCavities = () => {
    void shocksCavitiesModal.open();
  };

  openTimeSeries = () => {
    void timeSeriesModal.open();
  };

  openRadioObservatory = () => {
    void radioObservatoryModal.open();
  };

  openMhdTopology = () => {
    void mhdTopologyModal.open();
  };

  openDustPolarization = () => {
    void dustPolarizationModal.open();
  };

  openSkirtToolkit = () => {
    void skirtToolkitModal.open();
  };

  openFrbTomography = () => {
    void frbTomographyModal.open();
  };

  openMultiSimCompare = () => {
    void multiSimCompareModal.open();
  };

  openTridentYtToolkit = (opts?: { popout?: boolean }) => {
    void tridentYtToolkitModal.open(opts);
  };

  openYtWorkbenchToolkit = (opts?: { popout?: boolean }) => {
    void ytWorkbenchModal.open(opts);
  };

  openSwiftToolkit = (opts?: { popout?: boolean; presetId?: string | null; preset?: string | null }) => {
    void swiftToolkitModal.open(opts);
  };

  openHalotoolsToolkit = (opts?: { popout?: boolean; presetId?: HodSurveyPresetId }) => {
    void halotoolsToolkitModal.open(opts);
  };

  openGalpyToolkit = (opts?: { popout?: boolean }) => {
    void galpyToolkitModal.open(opts);
  };

  openGalapyToolkit = (presetId?: string) => {
    void galapyToolkitModal.open(presetId);
  };

  openRbcodesToolkit = (opts?: { popout?: boolean; presetId?: string | null }) => {
    void rbcodesToolkitModal.open(opts);
  };

  openUpstreamSpecPipeline = () => {
    void upstreamSpecPipelineModal.open();
  };

  openGalaxToolkit = () => {
    void galaxToolkitModal.open();
  };

  openHaloxToolkit = (opts?: { presetId?: string }) => {
    void haloxToolkitModal.open(opts);
  };

  openDspsToolkit = (opts?: { preset?: string }) => {
    void dspsToolkitModal.open(opts);
  };

  openPowderdayToolkit = (presetId?: string) => {
    void powderdayToolkitModal.open(presetId);
  };

  openGrizliToolkit = (opts?: { preset?: string }) => {
    void grizliToolkitModal.open(opts);
  };

  openMsaexpToolkit = (opts?: { popout?: boolean }) => {
    void msaexpToolkitModal.open(opts);
  };

  openUpstreamSedWorkbench = () => {
    void upstreamSedWorkbenchModal.open();
  };

  openPyigmToolkit = () => {
    void pyigmToolkitModal.open();
  };

  openPianistpyToolkit = (opts?: { preset?: string }) => {
    void pianistpyToolkitModal.open(opts);
  };

  openAgamaToolkit = (opts?: { preset?: string; popout?: boolean }) => {
    void agamaToolkitModal.open(opts);
  };

  openLinetoolsToolkit = (opts?: { popout?: boolean }) => {
    void linetoolsToolkitModal.open(opts);
  };

  openRascasToolkit = (opts?: { popout?: boolean; presetId?: string | null }) => {
    void rascasToolkitModal.open(opts);
  };

  openSmartToolkit = (opts?: { popout?: boolean; presetId?: string | null }) => {
    void smartToolkitModal.open(opts);
  };

  openThorToolkit = (opts?: { popout?: boolean; presetId?: string | null }) => {
    void thorToolkitModal.open(opts);
  };

  openJwstAlma = () => {
    void jwstAlmaModal.open();
  };

  openSubstructureLab = () => {
    void substructureLabModal.open();
  };

  openDmHaloLab = () => {
    void dmHaloLabModal.open();
  };

  openIgmEor = () => {
    void igmEorModal.open();
  };

  openOutflowsLab = () => {
    void outflowsLabModal.open();
  };

  openMlPhaseSpace = () => {
    void mlPhaseSpaceModal.open();
  };

  openAgnSmbh = () => {
    void agnSmbhModal.open();
  };

  openStarforgeGmc = () => {
    void starforgeGmcModal.open();
  };

  openCosmicRays = () => {
    void cosmicRaysModal.open();
  };

  openChemEvo = () => {
    void chemEvoModal.open();
  };

  openXrismSz = () => {
    void xrismSzModal.open();
  };

  openPynebToolkit = () => {
    void pynebToolkitModal.open();
  };

  openUpstreamRtWorkbench = () => {
    void upstreamRtWorkbenchModal.open();
  };

  openJwstNebular = () => {
    void jwstNebularModal.open();
  };

  openGwSmbh = () => {
    void gwSmbhModal.open();
  };

  openTransients = () => {
    void transientsModal.open();
  };

  openMockSps = () => {
    void mockSpsModal.open();
  };

  openBagpipesToolkit = () => {
    void bagpipesToolkitModal.open();
  };

  openPpxfToolkit = (opts?: { fullWindow?: boolean; preset?: string }) => {
    void ppxfToolkitModal.open(opts);
  };

  openProspectorToolkit = (opts?: { popout?: boolean; preset?: string | null }) => {
    void prospectorToolkitModal.open(opts);
  };

  openRadexToolkit = (opts?: { popout?: boolean; preset?: string | null; presetId?: string | null }) => {
    void radexToolkitModal.open(opts);
  };

  openMesaToolkit = (opts?: { popout?: boolean; presetId?: string | null }) => {
    void mesaToolkitModal.open(opts);
  };

  openAthenaToolkit = (opts?: { popout?: boolean; presetId?: string | null }) => {
    void athenaToolkitModal.open(opts);
  };

  openCigaleToolkit = () => {
    void cigaleToolkitModal.open();
  };

  openEnzoGrackleToolkit = (opts?: { presetId?: string }) => {
    void enzoGrackleToolkitModal.open(opts);
  };

  openRamsesToolkit = (opts?: { popout?: boolean; presetId?: string | null }) => {
    void ramsesToolkitModal.open(opts);
  };

  openCambClassToolkit = (opts?: { popout?: boolean; presetId?: string | null }) => {
    void cambClassToolkitModal.open(opts);
  };

  openLenstronomyToolkit = (opts?: { presetId?: string | null }) => {
    void lenstronomyToolkitModal.open(opts);
  };

  openArepoSublinkToolkit = (opts?: { presetId?: string | null }) => {
    void arepoSublinkToolkitModal.open(opts);
  };

  openPhoebeToolkit = (opts?: { popout?: boolean; presetId?: string | null; preset?: string | null }) => {
    void phoebeToolkitModal.open(opts);
  };

  openGizmoFireToolkit = (opts?: { popout?: boolean; presetId?: string | null }) => {
    void gizmoFireToolkitModal.open(opts);
  };

  openEmceeDynestyToolkit = (opts?: { popout?: boolean; presetId?: string | null }) => {
    void emceeDynestyToolkitModal.open(opts);
  };

  openSedFitter = () => {
    void sedFitterModal.open();
  };

  openProtoDisk = () => {
    void protoDiskModal.open();
  };

  openExoplanetSpec = () => {
    void exoplanetSpecModal.open();
  };

  openLssBao = () => {
    void lssBaoModal.open();
  };

  openCamelsSuite = () => {
    void camelsSuiteModal.open();
  };

  openCmbSpectra = () => {
    void cmbSpectraModal.open();
  };

  openReionization = () => {
    void reionizationModal.open();
  };

  openNeutronStar = () => {
    void neutronStarModal.open();
  };

  openXrayBinary = () => {
    void xrayBinaryModal.open();
  };

  openXspecToolkit = () => {
    void xspecToolkitModal.open();
  };

  openGrbAfterglow = () => {
    void grbAfterglowModal.open();
  };

  openBlazarNeutrino = () => {
    void blazarNeutrinoModal.open();
  };

  openPdrAstrochem = () => {
    void pdrAstrochemModal.open();
  };

  openHabitabilityEbm = () => {
    void habitabilityEbmModal.open();
  };

  openStellarEvo = () => {
    void stellarEvoModal.open();
  };

  openStellarWind = () => {
    void stellarWindModal.open();
  };

  openEazySextractor = () => {
    void eazySextractorToolkitModal.open();
  };

  openCosmoEvolution = () => {
    void cosmoEvolutionModal.open();
  };

  openGalacticDynamics = () => {
    void galacticDynamicsModal.open();
  };

  openVoigtLab = () => {
    const spec = spectra.getSelectedSpectrum();
    void voigtLabModal.openWith((m) => (spec ? m.openWithIonSpectrum(spec) : m.open()));
  };

  openVoigtfitToolkit = (opts?: { popout?: boolean }) => {
    void voigtfitToolkitModal.open(opts);
  };

  openVpfitToolkit = (opts?: { preset?: string | null; popout?: boolean }) => {
    void vpfitToolkitModal.open(opts);
  };

  openBlindFinder = () => {
    void blindFinderModal.open();
  };

  openBayesianLab = (presetId?: string) => {
    void bayesianAbsorberModal.open(presetId);
  };

  openVoInterop = (tab: VoInteropTabId = 'votable') => {
    void voInteropModal.open(tab);
  };

  openLensingPhaseSpace = () => {
    void lensingPhaseSpaceModal.open();
  };

  openRemoteCompute = () => {
    void remoteComputeModal.open();
  };

  openUniversalImporter = (demoId?: string) => {
    void universalImporterModal.open(demoId);
  };

  openLyaMcrt = () => {
    void lyaMcrtModal.open();
  };

  openPerfProfiler = () => {
    void perfProfilerModal.open();
  };

  openArchiveCollector = () => {
    void archiveCollectorModal.open();
  };

  openMacroRecorder = (tab?: MacroPreviewTabId) => {
    void macroRecorderModal.open(tab);
  };

  openAdaptiveLod = () => {
    void adaptiveLodModal.open();
  };

  openWorkflowWorkbench = () => {
    void workflowWorkbenchModal.open();
  };

  openScaleLadder = (initialRungId?: string) => {
    void scaleLadderModal.open(initialRungId);
  };

  openProjectBundler = (tab?: ProjectBundleTabId) => {
    void projectBundleModal.open(tab);
  };

  launchWorkflowById = (workflowId: string, stepIndex?: number) => {
    void import('./state/workflowEngine')
      .then(({ getWorkflowById, workflowEngine }) => {
        const wf = getWorkflowById(workflowId);
        if (!wf) {
          openWorkflowWorkbench();
          return;
        }
        const targetIdx =
          typeof stepIndex === 'number' && Number.isFinite(stepIndex)
            ? stepIndex
            : workflowEngine.getNextIncompleteStepIndex(wf.id);
        launchWorkflowStep(wf, targetIdx);
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        showToast('Failed to load science workflow', msg);
      });
  };

  toggleMacroRecording = () => {
    const obj = store.get().activeObject;
    const summary = `${obj.name} (${obj.scale}, z = ${obj.redshift.toFixed(2)})`;
    const active = macroStore.toggleRecording(summary);
    uisfx.play(active ? 'toggle-on' : 'toggle-off');
    showToast(
      active ? 'Macro recording active' : 'Macro recording paused',
      active
        ? 'GUI actions are traced into your Python & .ipynb pipeline'
        : `${macroStore.get().steps.filter((s) => s.enabled).length} steps captured`,
    );
  };

  // Non-blocking background studio action tracer for Wave 46A Macro Recorder
  store.subscribe((state, changed) => {
    const obj = state.activeObject;
    if (changed.has('activeObject')) {
      macroStore.setActiveObjectSummary(`${obj.name} (${obj.scale}, z = ${obj.redshift.toFixed(2)})`);
    }
    if (!macroStore.get().isRecording) return;
    if (changed.has('activeObject')) {
      macroStore.recordStep(`Select ${obj.name}`, {
        type: 'load_snapshot',
        object_id: obj.id,
        path: obj.hdf5Path ?? null,
        scale: obj.scale,
        suite: obj.suite,
        redshift: obj.redshift,
      });
    }
    if (
      changed.has('activeField') ||
      changed.has('renderMode') ||
      changed.has('activeEmissionLine') ||
      changed.has('transfer')
    ) {
      macroStore.recordStep(`Render ${state.activeField} (${state.renderMode})`, {
        type: 'set_rendering',
        render_mode: state.renderMode,
        field: state.activeField,
        colormap: state.transfer.colormap,
        density_gain: state.transfer.densityGain,
        gamma: state.transfer.gamma,
        emission_line: state.renderMode === 'emission' ? state.activeEmissionLine : null,
      });
    }
    if (changed.has('ray') || changed.has('spectraControls')) {
      const halfBoxKpc = obj.boxSize * 0.5 * unitToKpcFactor(obj.unit);
      const impactKpc = Number(Math.max(0.5, state.ray.impactB * halfBoxKpc).toFixed(2));
      const activeSpecs = spectra.getActiveSpectra();
      const primaryIon = activeSpecs[0]?.ionId ?? 'OVI';
      macroStore.recordStep(`Cast Sightline (${primaryIon}, b = ${impactKpc} kpc)`, {
        type: 'cast_sightline',
        object_id: obj.id,
        impact_kpc: impactKpc,
        azimuth_deg: Number(state.ray.azimuthDeg.toFixed(1)),
        inclination_deg: Number(state.ray.inclinationDeg.toFixed(1)),
        ion: primaryIon,
        resolving_power: state.spectraControls.rUV,
        snr: state.spectraControls.snr,
        b_turb_kms: state.spectraControls.bTurbKms ?? DEFAULT_B_TURB_KMS,
        redshift: obj.redshift,
        ...(state.spectraControls.uvLsf ? { lsf: state.spectraControls.uvLsf } : {}),
        estimator: state.spectraControls.estimator ?? 'auto',
      });
    }
  });
  openSpectrumExplainer = (initialCase?: ExplainerCaseId) => {
    void explainerModal.open(initialCase);
  };

  toggleAskDrawer = () => {
    if (askDrawer.isOpen()) {
      modalManager.close('askDrawer');
      header.setAskOpen(false);
      return;
    }
    void askDrawer.openWith((inst) => {
      inst.open();
      header.setAskOpen(true);
    });
  };

  toggleNotebookConsole = (snippetId?: string) => {
    if (!snippetId && notebookConsoleDrawer.isOpen()) {
      modalManager.close('notebookConsole');
      header.setNotebookConsoleOpen(false);
      return;
    }
    void notebookConsoleDrawer.openWith((inst) => {
      inst.open(snippetId);
      header.setNotebookConsoleOpen(true);
    });
  };

  toggleTerminalDrawer = () => {
    if (terminalDrawer.isOpen()) {
      modalManager.close('terminalDrawer');
      return;
    }
    void terminalDrawer.openWith((inst) => {
      inst.open();
    });
  };

  const openExportStudio = (mode: 'figure' | 'session' = 'figure') => {
    void exportModal.open(mode);
  };

  const toggleShortcutsModal = () => {
    if (shortcutsModal.isOpen()) {
      modalManager.close('shortcuts');
      return;
    }
    void shortcutsModal.open();
  };

  openSettingsModal = (tab?: import('./components/SettingsModal').SettingsTabId) => {
    if (settingsModal.isOpen() && !tab) {
      modalManager.close('settings');
      return;
    }
    void settingsModal.open(tab);
  };

  const restoreHistoryEntry = async (
    entry: NavHistoryEntry,
    direction: 'back' | 'forward',
  ): Promise<void> => {
    await history.runWithoutRecording(async () => {
      const st = store.get();
      const allObjs = [...st.nativeSnapshots, ...CATALOG_OBJECTS];
      const targetObj =
        allObjs.find((o) => o.id === entry.galaxyId) ??
        allObjs.find((o) => o.scale === entry.scale) ??
        null;
      if (targetObj && targetObj.id !== st.activeObject.id) {
        store.selectObject(targetObj);
        await store.objectReady();
      } else if (entry.scale !== st.activeScale) {
        jumpToScale(entry.scale);
      }
      if (typeof entry.sightlineIdx === 'number' && Number.isFinite(entry.sightlineIdx)) {
        spectra.selectHostedSightline({ index: entry.sightlineIdx }, { dispatchEvent: false });
      } else {
        spectra.clearPendingHostedSightline();
        if (store.getSelectedSightlineId() !== null) {
          store.selectSightline(null);
        }
      }
    });
    uisfx.play('select');
    const activeName = entry.label ?? store.get().activeObject.name;
    const sightlineTag =
      typeof entry.sightlineIdx === 'number' ? `, Ray #${entry.sightlineIdx + 1}` : '';
    showToast(
      direction === 'back' ? 'History Back' : 'History Forward',
      `${entry.scale} › ${activeName}${sightlineTag}`,
    );
  };

  const navigateHistoryBack = () => {
    const entry = history.back();
    if (!entry) {
      uisfx.play('click');
      showToast('At start of navigation history');
      return;
    }
    void restoreHistoryEntry(entry, 'back');
  };

  const navigateHistoryForward = () => {
    const entry = history.forward();
    if (!entry) {
      uisfx.play('click');
      showToast('At latest navigation entry');
      return;
    }
    void restoreHistoryEntry(entry, 'forward');
  };

  const pushCurrentUndoSnapshot = (extra?: Partial<Omit<UndoSnapshot, 'timestamp'>>) => {
    if (undoStack.isRestoring()) return;
    const st = store.get();
    const sightlineIdx =
      extra && 'sightlineIdx' in extra
        ? extra.sightlineIdx
        : spectra.getActiveHostedSightlineIndex();
    undoStack.push({
      scale: extra?.scale ?? st.activeScale,
      objectId: extra?.objectId ?? st.activeObject.id,
      objectLabel: extra?.objectLabel ?? st.activeObject.name,
      sightlineIdx,
      sightlineId: extra?.sightlineId !== undefined ? extra.sightlineId : store.getSelectedSightlineId(),
      rightTab: extra?.rightTab ?? getActiveRightTab(spectra.el),
      splitMode: extra?.splitMode ?? st.layoutMode,
    });
  };

  const restoreUndoSnapshot = async (
    snap: UndoSnapshot,
    kind: 'undo' | 'redo',
  ): Promise<void> => {
    await undoStack.runWithoutRecording(async () => {
      await history.runWithoutRecording(async () => {
        const st = store.get();
        const allObjs = [...st.nativeSnapshots, ...CATALOG_OBJECTS];
        const targetObj =
          allObjs.find((o) => o.id === snap.objectId) ??
          allObjs.find((o) => o.scale === snap.scale) ??
          null;
        if (targetObj && targetObj.id !== st.activeObject.id) {
          store.selectObject(targetObj);
          await store.objectReady();
        } else if (snap.scale !== st.activeScale) {
          jumpToScale(snap.scale);
        }
        if (snap.splitMode !== store.get().layoutMode) {
          store.patch({ layoutMode: snap.splitMode });
        }
        ensureSplitWorkspaceVisible(snap.splitMode === 'spectra' ? 'spectra' : 'cgm');
        if (snap.rightTab !== getActiveRightTab(spectra.el)) {
          setActiveRightTab(spectra.el, snap.rightTab, { silent: true });
        }
        if (typeof snap.sightlineIdx === 'number' && Number.isFinite(snap.sightlineIdx)) {
          spectra.selectHostedSightline({ index: snap.sightlineIdx }, { dispatchEvent: false });
        } else if (snap.sightlineId) {
          spectra.selectHostedSightline({ sid: snap.sightlineId }, { dispatchEvent: false });
        } else {
          spectra.clearPendingHostedSightline();
          if (store.getSelectedSightlineId() !== null) {
            store.selectSightline(null);
          }
        }
      });
    });
    uisfx.play('select');
    const prefix = kind === 'undo' ? 'Undid' : 'Redid';
    showToast(`${prefix} -> ${snap.objectLabel}`, [snap.scale, snap.rightTab, snap.splitMode]);
  };

  performUndo = () => {
    const snap = undoStack.undo();
    if (!snap) {
      uisfx.play('click');
      showToast('Nothing to undo');
      return;
    }
    void restoreUndoSnapshot(snap, 'undo');
  };

  performRedo = () => {
    const snap = undoStack.redo();
    if (!snap) {
      uisfx.play('click');
      showToast('Nothing to redo');
      return;
    }
    void restoreUndoSnapshot(snap, 'redo');
  };

  applyWorkspacePreset = (presetId: string) => {
    const preset = getWorkspacePresetById(presetId);
    if (!preset) return;
    uisfx.play('select');
    void undoStack
      .runWithoutRecording(() => {
        const st = store.get();
        const targetWs: WorkspaceId = preset.layoutMode === 'spectra' ? 'spectra' : 'cgm';
        if (workspaceRouter.getActive() !== targetWs) {
          activateWorkspace(targetWs);
        }
        if (preset.preferredScale && preset.preferredScale !== st.activeScale) {
          jumpToScale(preset.preferredScale);
        }
        const patch: Partial<typeof st> = {
          layoutMode: preset.layoutMode,
          theme: preset.theme,
          railCollapsed: preset.railCollapsed,
        };
        if (preset.activeField) patch.activeField = preset.activeField;
        // Never stop an active orbit when switching workspace presets; only explicit user orbit toggles stop orbit.
        if (preset.autoOrbit === true && !st.autoOrbit) patch.autoOrbit = true;
        store.patch(patch);
        if (preset.layoutMode === 'split') {
          split.setRatio(preset.splitRatio, true);
        }
        setActiveRightTab(spectra.el, preset.rightTab);
        lastCameraPreset = preset.cameraPreset;
        viewport.setCameraPreset(preset.cameraPreset);
        setActiveWorkspacePresetId(preset.id);
      })
      .then(() => {
        pushCurrentUndoSnapshot({
          rightTab: preset.rightTab,
          splitMode: preset.layoutMode,
        });
      });
    showToast(`Workspace: ${preset.name}`, [preset.layoutMode, preset.rightTab, preset.theme]);
  };

  saveCurrentWorkspaceLayout = () => {
    const st = store.get();
    const curTab = getActiveRightTab(spectra.el);
    const saved = saveCustomWorkspacePreset({
      name: `Saved ${st.activeScale} (${curTab})`,
      description: `${st.layoutMode} (${Math.round(split.getRatio() * 100)}%), ${curTab}, ${st.theme}, ${lastCameraPreset}`,
      layoutMode: st.layoutMode,
      splitRatio: split.getRatio(),
      rightTab: curTab,
      theme: st.theme,
      cameraPreset:
        lastCameraPreset === 'face-on' ||
        lastCameraPreset === 'edge-on' ||
        lastCameraPreset === 'iso' ||
        lastCameraPreset === 'reset'
          ? lastCameraPreset
          : 'iso',
      railCollapsed: st.railCollapsed,
      autoOrbit: st.autoOrbit,
    });
    paletteInstance?.refreshPresets();
    uisfx.play('select');
    showToast('Saved workspace preset', saved.name);
  };

  const toggleCurrentFavorite = () => {
    const obj = store.get().activeObject;
    const favs = readFavoriteIds();
    const exists = favs.includes(obj.id);
    const next = exists ? favs.filter((id) => id !== obj.id) : [...favs, obj.id];
    writeFavoriteIds(next);
    uisfx.play(exists ? 'toggle-off' : 'toggle-on');
    showToast(exists ? 'Removed from Saved' : 'Bookmarked favorite halo', obj.name);
  };

  const selectObservatoryPresetAndView = (presetId: string, zObs: number) => {
    const preset = getObservatoryPreset(presetId);
    setObservatoryPreset(preset.id);
    setObservedRedshift(zObs);
    ensureSplitWorkspaceVisible('cgm');
    if (store.get().layoutMode === '3d') {
      store.patch({ layoutMode: 'split' });
    }
    setActiveRightTab(spectra.el, 'detectability');
    uisfx.play('select');
    showToast(
      `Observatory: ${preset.shortName}`,
      `z_obs = ${zObs.toFixed(2)}, ${formatObservatoryWindow(preset, false)}`,
    );
  };

  const pinComparisonReference = () => {
    const tab = getActiveRightTab(spectra.el);
    const ref =
      tab === 'analysis'
        ? spectra.pinAnalysisReference() ?? spectra.pinCurrentAsReference()
        : spectra.pinCurrentAsReference();
    uisfx.play('select');
    if (ref) {
      showToast('Pinned comparison reference', ref.label);
    }
  };

  const clearComparisonReference = () => {
    spectra.clearReference();
    uisfx.play('click');
    showToast('Cleared comparison reference');
  };

  const ensurePerfHudMounted = (): Promise<import('./components/PerfHud').PerfHud> => {
    if (perfHudInstance) return Promise.resolve(perfHudInstance);
    if (!perfHudPromise) {
      perfHudPromise = import('./components/PerfHud').then(({ PerfHud }) => {
        const inst = new PerfHud();
        perfHudInstance = inst;
        root.append(inst.el);
        inst.updateMemoryMb(store.get().telemetry.memoryMb);
        inst.updateServerLatencies(
          store.get().telemetry.rayLatencyMs,
          store.get().telemetry.voxelizeLatencyMs,
        );
        inst.onVisibilityChange((visible) => {
          viewport.setTelemetrySubscribed(visible, 'perf-hud');
          syncPerfButtonState();
          if (visible) {
            void pollServerTelemetryForHud();
            if (perfTelemetryTimer === null) {
              perfTelemetryTimer = window.setInterval(() => {
                void pollServerTelemetryForHud();
              }, 10000);
            }
          } else {
            if (perfTelemetryTimer !== null) {
              window.clearInterval(perfTelemetryTimer);
              perfTelemetryTimer = null;
            }
            perfTelemetryAbort?.abort();
            perfTelemetryAbort = null;
          }
        });
        return inst;
      }).catch((err) => {
        perfHudPromise = null;
        throw err;
      });
    }
    return perfHudPromise;
  };

  togglePerfHud = () => {
    if (perfHudInstance) {
      const next = perfHudInstance.toggle();
      uisfx.play(next ? 'toggle-on' : 'toggle-off');
      return;
    }
    void ensurePerfHudMounted()
      .then((inst) => {
        const next = inst.toggle();
        uisfx.play(next ? 'toggle-on' : 'toggle-off');
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        showToast('Failed to load performance HUD', msg);
      });
  };

  const toggleVoronoiSuperres = () => {
    if (!viewport.isVoronoiInspectorAvailable()) {
      uisfx.play('click');
      showToast(
        'Exact Voronoi Inspector is local-only',
        'Open a local HDF5/AREPO/FIRE-2 particle snapshot to inspect exact Voronoi cells',
      );
      return;
    }
    const cur = viewport.getRenderMode();
    const next = cur === 'clipmap' ? 'voronoi' : 'clipmap';
    viewport.setRenderMode(next);
    uisfx.play(next === 'voronoi' ? 'toggle-on' : 'toggle-off');
    showToast(
      next === 'voronoi' ? 'Exact Voronoi Inspector' : 'Nested LOD volume',
      next === 'voronoi' ? 'Rust SALSA Voronoi bisector projection' : 'WebGL2 multi-level volume',
    );
  };

  const applyCameraPreset = (preset: CameraPreset) => {
    uisfx.play('click');
    lastCameraPreset = preset;
    viewport.setCameraPreset(preset);
  };

  const toggleRoiProbe = () => {
    const next = !roiModeActive;
    roiModeActive = next;
    uisfx.play(next ? 'toggle-on' : 'toggle-off');
    viewport.setRoiMode(next);
    if (next) {
      void roiBundlePanel.openWith((inst) => {
        inst.setActiveObject(store.get().activeObject, store.get().engineMode);
        inst.open();
      });
      showToast('3D ROI Probe active', 'Drag on 3D canvas or Alt+Drag');
    } else {
      showToast('3D ROI Probe paused');
    }
  };

  const toggleProjectionMode = () => {
    const next: ProjectionMode = activeProjectionMode === 'ortho' ? 'persp' : 'ortho';
    activeProjectionMode = next;
    uisfx.play('select');
    viewport.setProjection(next);
    liveRpcClient.pushUiState({ projection: next === 'ortho' ? 'ortho' : 'perspective' });
    showToast(
      next === 'ortho' ? 'Orthographic 3D Camera' : 'Perspective 3D Camera',
      next === 'ortho' ? 'Zero-parallax parallel projection' : 'Perspective FOV projection',
    );
  };

  const resetDepthSlab = () => {
    uisfx.play('click');
    viewport.setDepthBounds(0, 1);
    liveRpcClient.pushUiState({ start_dist: 0, dist_max: 1 });
    showToast('Reset 3D depth slab', 'Full range 0% to 100%');
  };

  const toggleDarkMatterHaloOverlay = () => {
    const next = !dmHaloOverlayActive;
    dmHaloOverlayActive = next;
    if (store.get().layoutMode === 'spectra') {
      store.patch({ layoutMode: 'split' });
    }
    uisfx.play(next ? 'toggle-on' : 'toggle-off');
    viewport.setPartTypeLayer('dm', next);
    showToast(
      next ? 'Dark Matter Halo Overlay enabled' : 'Dark Matter Halo Overlay hidden',
      'PartType1 NFW iso-density contours',
    );
  };

  const toggleSmbhMarker = () => {
    const next = !smbhMarkerActive;
    smbhMarkerActive = next;
    if (store.get().layoutMode === 'spectra') {
      store.patch({ layoutMode: 'split' });
    }
    uisfx.play(next ? 'toggle-on' : 'toggle-off');
    viewport.setPartTypeLayer('smbh', next);
    showToast(
      next ? 'SMBH Marker enabled' : 'SMBH Marker hidden',
      'PartType5 central supermassive black hole',
    );
  };

  const toggleDopplerRay = () => {
    const next = !dopplerRayActive;
    dopplerRayActive = next;
    if (store.get().layoutMode === 'spectra') {
      store.patch({ layoutMode: 'split' });
    }
    uisfx.play(next ? 'toggle-on' : 'toggle-off');
    viewport.setDopplerRayEnabled(next);
    showToast(
      next ? '3D Doppler Sightline Ribbon enabled' : '3D Doppler Sightline Ribbon hidden',
      'vₗₒₛ blue-to-amber velocity ribbon with absorber beads',
    );
  };

  const switchCloudyIonizationModel = (model: 'c17-fg11' | 'c23-fg20') => {
    ensureSplitWorkspaceVisible('cgm');
    if (store.get().layoutMode === '3d') {
      store.patch({ layoutMode: 'split' });
    }
    setActiveRightTab(spectra.el, 'analysis');
    const sel = spectra.el.querySelector<HTMLSelectElement>('[data-cloudy-model]');
    if (sel) {
      if (sel.value !== model) {
        sel.value = model;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    uisfx.play('select');
    showToast(
      model === 'c23-fg20'
        ? 'Ionization Grid: CLOUDY c23.01 / FG20'
        : 'Ionization Grid: CLOUDY c17.03 / FG11',
      model === 'c23-fg20' ? 'Faucher-Giguère 2020 UVB' : 'THOR / IllustrisTNG baseline',
    );
  };

  const expandRoiBinsToSamples = (roi: RoiSelectionResult): number[] | undefined => {
    const stats = roi.stats;
    if (!stats || !Array.isArray(stats.bins) || stats.bins.length === 0) return undefined;
    const total = stats.bins.reduce((acc, c) => acc + (Number.isFinite(c) && c > 0 ? c : 0), 0);
    if (total <= 0) return undefined;
    const lo = Number.isFinite(stats.fieldLo) ? stats.fieldLo : 0;
    const hi = Number.isFinite(stats.fieldHi) && stats.fieldHi > lo ? stats.fieldHi : lo + 1;
    const nBins = stats.bins.length;
    const targetCount = Math.min(total, 1200);
    const scale = targetCount / total;
    const out: number[] = [];
    for (let i = 0; i < nBins; i += 1) {
      const rawCount = stats.bins[i];
      if (!Number.isFinite(rawCount) || rawCount <= 0) continue;
      const count = Math.max(1, Math.round(rawCount * scale));
      const b0 = lo + (i / nBins) * (hi - lo);
      const b1 = lo + ((i + 1) / nBins) * (hi - lo);
      for (let k = 0; k < count; k += 1) {
        const frac = (k + 0.5) / count;
        out.push(b0 + frac * (b1 - b0));
      }
    }
    return out.length > 0 ? out : undefined;
  };

  const handleViewportRoiSelected = (roi: RoiSelectionResult) => {
    const st = store.get();
    const obj = st.activeObject;
    const halfPhys = Math.max(1e-3, obj.boxSize * 0.5);
    const nxMin = Math.min(roi.nx0, roi.nx1);
    const nxMax = Math.max(roi.nx0, roi.nx1);
    const nyMin = Math.min(roi.ny0, roi.ny1);
    const nyMax = Math.max(roi.ny0, roi.ny1);

    const cx = 0.5 * (nxMin + nxMax) * halfPhys;
    const cy = 0.5 * (nyMin + nyMax) * halfPhys;
    const wSpan =
      typeof roi.widthKpc === 'number' && Number.isFinite(roi.widthKpc) && roi.widthKpc > 0
        ? roi.widthKpc
        : Math.max(1e-3, (nxMax - nxMin) * halfPhys);
    const hSpan =
      typeof roi.heightKpc === 'number' && Number.isFinite(roi.heightKpc) && roi.heightKpc > 0
        ? roi.heightKpc
        : Math.max(1e-3, (nyMax - nyMin) * halfPhys);

    const db0 = Array.isArray(roi.depthBounds) && Number.isFinite(roi.depthBounds[0]) ? roi.depthBounds[0] : 0;
    const db1 = Array.isArray(roi.depthBounds) && Number.isFinite(roi.depthBounds[1]) ? roi.depthBounds[1] : 1;

    const payload: RoiBoxPayload = {
      x0_kpc: cx - wSpan * 0.5,
      x1_kpc: cx + wSpan * 0.5,
      y0_kpc: cy - hSpan * 0.5,
      y1_kpc: cy + hSpan * 0.5,
      depth_start_frac: db0,
      depth_end_frac: db1,
      pixelValues: expandRoiBinsToSamples(roi),
      fieldLabel: roi.field || st.activeField || 'log nH',
      fieldUnit: roi.mode === 'emission' ? 'log SB' : 'dex',
    };

    void roiBundlePanel.openWith((inst) => {
      inst.setActiveObject(obj, st.engineMode);
      inst.setRoiBox(payload, { openPanel: true });
    });
    uisfx.play('popover-open');
    showToast(
      'ROI Probe updated',
      `${wSpan.toFixed(0)} × ${hSpan.toFixed(0)} ${obj.unit}`,
    );
  };

  const copy12IonLatexTable = () => {
    void spectra
      .copyLatexTable()
      .then(() => {
        showToast('Copied LaTeX kinematics table', store.get().activeObject.name);
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        showToast('Failed to copy LaTeX table', msg);
      });
  };

  const copyCitationsBibtex = () => {
    const snap = store.get();
    void import('./data/literatureRegistry')
      .then(({ buildContextCitationsBibtex }) => {
        const bibtex = buildContextCitationsBibtex({
          suite: snap.activeObject.suite,
          scale: snap.activeObject.scale,
        });
        return copyTextToClipboard(bibtex).then(() => {
          showToast('Copied verified NASA ADS BibTeX', snap.activeObject.name);
        });
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        showToast('Failed to load citations registry', msg);
      });
  };

  const handleViewportRayPick = (pick: RayPickResult) => {
    const st = store.get();
    const obj = st.activeObject;
    const isLocal =
      st.engineMode === 'rust-local' ||
      Boolean(obj.hdf5Path) ||
      obj.id.startsWith('native-');
    const bounds = getPhysicalRayBounds(obj);
    const clampedRFrac = Math.max(0, Math.min(0.95, Number.isFinite(pick.rFrac) ? pick.rFrac : 0));
    const paDeg = (((Number.isFinite(pick.paDeg) ? pick.paDeg : 0) % 360) + 360) % 360;
    const r200Phys = obj.r200c && obj.r200c > 0 ? obj.r200c : bounds.halfBox;
    const targetPhysB = Math.max(0, Math.min(bounds.maxImpact, clampedRFrac * r200Phys));
    const targetBKpc = targetPhysB * bounds.toKpc;
    const targetImpactB = Math.max(
      0,
      Math.min(0.95, targetPhysB / Math.max(1e-6, bounds.halfBox)),
    );

    uisfx.play('click');

    if (isLocal) {
      const prevRay = st.ray;
      store.updateRay({
        impactB: targetImpactB,
        azimuthDeg: paDeg,
        custom: true,
      });
      if (
        Math.abs(prevRay.impactB - targetImpactB) < 1e-4 &&
        Math.abs(prevRay.azimuthDeg - paDeg) < 0.5
      ) {
        void spectra.castRay();
      }
      showToast(
        'Cast live SALSA sightline ray',
        `b = ${formatPhysicalLength(targetPhysB, bounds.unit, false)}, φ = ${Math.round(paDeg)}°`,
      );
      return;
    }

    const catalogEntries = spectra.getActiveAnalysisCatalogEntries();
    if (catalogEntries.length > 0) {
      const r200Kpc = Math.max(1e-6, r200Phys * bounds.toKpc);
      const hasFiniteAz = catalogEntries.some(
        (e) => typeof e.azimuth_deg === 'number' && Number.isFinite(e.azimuth_deg),
      );
      let best = catalogEntries[0];
      let bestDist = Infinity;
      for (const entry of catalogEntries) {
        const entryBKpc = Number.isFinite(entry.b_kpc) ? entry.b_kpc : targetBKpc;
        const db = Math.abs(entryBKpc - targetBKpc) / Math.max(1e-6, r200Kpc * 0.08);
        let dist = db;
        if (
          hasFiniteAz &&
          typeof entry.azimuth_deg === 'number' &&
          Number.isFinite(entry.azimuth_deg)
        ) {
          const dpa = Math.abs((((entry.azimuth_deg - paDeg + 540) % 360) + 360) % 360 - 180) / 45;
          dist += dpa;
        }
        if (dist < bestDist) {
          bestDist = dist;
          best = entry;
        }
      }

      const bestPhysB =
        Number.isFinite(best.b_kpc) && bounds.toKpc > 0 ? best.b_kpc / bounds.toKpc : targetPhysB;
      const bestImpactB = Math.max(
        0,
        Math.min(0.95, bestPhysB / Math.max(1e-6, bounds.halfBox)),
      );
      const bestAz =
        typeof best.azimuth_deg === 'number' && Number.isFinite(best.azimuth_deg)
          ? best.azimuth_deg
          : paDeg;
      store.selectSightline(best.id, {
        impactB: bestImpactB,
        azimuthDeg: bestAz,
      });
      showToast(
        `Aimed sightline ${best.id}`,
        `b = ${formatPhysicalLength(bestPhysB, bounds.unit, false)}, PA ${Math.round(paDeg)}°`,
      );
      return;
    }

    store.selectSightline(
      null,
      { impactB: targetImpactB, azimuthDeg: paDeg },
      { matchNearest: true },
    );
    showToast(
      'Aimed nearest hosted sightline',
      `b ≈ ${formatPhysicalLength(targetPhysB, bounds.unit, false)}, PA ${Math.round(paDeg)}°`,
    );
  };

  viewport.onRayPick(handleViewportRayPick);
  viewport.onCustomRay((ray) => {
    void spectra
      .castCustomRay(ray, (entries, activeId) => viewport.setLocalSurvey(entries, activeId))
      .then((r) => {
        viewport.postCustomRayResult(ray.id, r.ok, r.message, r.cells, r.retry);
        if (r.ok) showToast(`Cast custom ray ${ray.id}`, `${r.message}; spectra are in the Spectra view`);
        else if (r.cells === 'procedural') showToast(`Custom ray ${ray.id}: procedural stand-in`, r.message);
        else showToast(`Custom ray ${ray.id} not cast`, r.message);
      })
      .catch((err: unknown) => {
        console.error('custom ray failed', err);
        viewport.postCustomRayResult(ray.id, false, err instanceof Error ? err.message : String(err));
      });
  });
  viewport.onRoiSelected(handleViewportRoiSelected);

  let paletteInstance: import('./components/CommandPalette').CommandPalette | null = null;
  let palettePromise: Promise<import('./components/CommandPalette').CommandPalette> | null = null;
  const ensurePaletteLoaded = (): Promise<import('./components/CommandPalette').CommandPalette> => {
    if (paletteInstance) return Promise.resolve(paletteInstance);
    if (!palettePromise) {
      palettePromise = import('./components/CommandPalette')
        .then(({ CommandPalette }) => {
          const inst = new CommandPalette(
            () => {
              void spectra.castRay();
            },
            {
      onPinCompare: pinComparisonReference,
      onClearCompare: clearComparisonReference,
      onOpenExport: () => openExportStudio('figure'),
      onSaveSnapshot: () => viewport.exportSnapshotPng(),
      onTogglePerfHud: togglePerfHud,
      onResetSplitRatio: () => split.resetRatio(),
      onCameraPreset: applyCameraPreset,
      onToggleRoiProbe: toggleRoiProbe,
      onToggleProjection: toggleProjectionMode,
      onResetDepthSlab: resetDepthSlab,
      onCopyLatexTable: copy12IonLatexTable,
      onCopyCitationsBibtex: copyCitationsBibtex,
      onOpenShortcuts: toggleShortcutsModal,
      onHistoryBack: navigateHistoryBack,
      onHistoryForward: navigateHistoryForward,
      onSelectObservatoryPreset: selectObservatoryPresetAndView,
      onToggleDarkMatterHalo: toggleDarkMatterHaloOverlay,
      onToggleSmbhMarker: toggleSmbhMarker,
      onToggleDopplerRay: toggleDopplerRay,
      onSwitchCloudyModel: switchCloudyIonizationModel,
      onToggleVoronoiSuperres: toggleVoronoiSuperres,
      onToggleAsk: () => toggleAskDrawer(),
      onOpenAgentDashboard: () => {
        void agentDashboardModal.open();
      },
      onToggleLocalTerminal: () => toggleTerminalDrawer(),
      onOpenLocalDataBrowser: () => {
        void localDataBrowserModal.open();
      },
      onOpenUpstreamDynamicsWorkbench: () => {
        void upstreamDynamicsWorkbenchModal.open();
      },
      onOpenExplainer: () => openSpectrumExplainer(),
      onOpenScalingExplorer: () => openScalingExplorer(),
      onOpenDiskIsm: () => openDiskIsmLab(),
      onOpenMergerHistory: () => openMergerHistory(),
      onOpenFigureComposer: () => openFigureComposer(),
      onApplyWorkspacePreset: (presetId) => applyWorkspacePreset(presetId),
      onSaveWorkspacePreset: () => saveCurrentWorkspaceLayout(),
      onUndo: () => performUndo(),
      onRedo: () => performRedo(),
      onOpenIfuViewer: () => openIfuViewer(),
      onOpenMorphEnv: () => openMorphEnv(),
      onOpenMultiMessenger: () => openMultiMessenger(),
      onOpenXrismSz: () => openXrismSz(),
      onOpenGwSmbh: () => openGwSmbh(),
      onOpenTransients: () => openTransients(),
      onOpenShocksCavities: () => openShocksCavities(),
      onOpenSettings: () => openSettingsModal(),
      onOpenDocs: () => openDocsPortal(),
      onOpenDreams: () => {
        void hdf5Modal.open('dreams');
      },
      onFeedback: (cmd) => {
        void runFeedbackCommand(cmd, (msg, sub) => showToast(msg, sub), copyTextReliable);
      },
      onOpenTimeSeries: () => openTimeSeries(),
      onOpenRadioObservatory: () => openRadioObservatory(),
      onOpenMhdTopology: () => openMhdTopology(),
      onOpenDustPolarization: () => openDustPolarization(),
      onOpenFrbTomography: () => openFrbTomography(),
      onOpenMultiSimCompare: () => openMultiSimCompare(),
      onOpenVoigtLab: () => openVoigtLab(),
      onOpenBlindFinder: () => openBlindFinder(),
      onOpenBayesianLab: () => openBayesianLab(),
      onOpenVoInterop: (tab) => openVoInterop(tab),
      onOpenLensingPhaseSpace: () => openLensingPhaseSpace(),
      onOpenJwstAlma: () => openJwstAlma(),
      onOpenMockSps: () => openMockSps(),
      onOpenSubstructureLab: () => openSubstructureLab(),
      onOpenDmHaloLab: () => openDmHaloLab(),
      onOpenIgmEor: () => openIgmEor(),
    onOpenReionization: () => openReionization(),
      onOpenNeutronStar: () => openNeutronStar(),
      onOpenXrayBinary: () => openXrayBinary(),
      onOpenGrbAfterglow: () => openGrbAfterglow(),
      onOpenBlazarNeutrino: () => openBlazarNeutrino(),
      onOpenPdrAstrochem: () => openPdrAstrochem(),
      onOpenHabitabilityEbm: () => openHabitabilityEbm(),
      onOpenStellarEvo: () => openStellarEvo(),
      onOpenStellarWind: () => openStellarWind(),
      onOpenCosmoEvolution: () => openCosmoEvolution(),
      onOpenGalacticDynamics: () => openGalacticDynamics(),
      onOpenOutflowsLab: () => openOutflowsLab(),
      onOpenMlPhaseSpace: () => openMlPhaseSpace(),
      onOpenAgnSmbh: () => openAgnSmbh(),
      onOpenStarforgeGmc: () => openStarforgeGmc(),
      onOpenProtoDisk: () => openProtoDisk(),
      onOpenExoplanetSpec: () => openExoplanetSpec(),
      onOpenLssBao: () => openLssBao(),
      onOpenCmbSpectra: () => openCmbSpectra(),
      onOpenCosmicRays: () => openCosmicRays(),
      onOpenChemEvo: () => openChemEvo(),
      onOpenRemoteCompute: () => openRemoteCompute(),
      onOpenUniversalImporter: () => openUniversalImporter(),
      onOpenAdaptiveLod: () => openAdaptiveLod(),
      onToggleNotebookConsole: () => toggleNotebookConsole(),
      onOpenLyaMcrt: () => openLyaMcrt(),
      onOpenPerfProfiler: () => openPerfProfiler(),
      onOpenArchiveCollector: () => openArchiveCollector(),
      onOpenMacroRecorder: (tab) => openMacroRecorder(tab),
      onToggleMacroRecording: () => toggleMacroRecording(),
      onOpenWorkflowWorkbench: () => openWorkflowWorkbench(),
      onOpenScaleLadder: () => openScaleLadder(),
      onOpenProjectBundler: () => openProjectBundler(),
      onOpenLabsHub: () => openLabsHub(),
      onOpenSedFitter: () => openSedFitter(),
    onOpenUpstreamSedWorkbench: () => openUpstreamSedWorkbench(),
      onOpenCamelsSuite: () => openCamelsSuite(),
      onOpenArepoSublinkToolkit: () => openArepoSublinkToolkit(),
      onOpenAthenaToolkit: () => openAthenaToolkit(),
      onOpenBagpipesToolkit: () => openBagpipesToolkit(),
      onOpenCambClassToolkit: () => openCambClassToolkit(),
      onOpenCigaleToolkit: () => openCigaleToolkit(),
      onOpenCloudyToolkit: () => openCloudyToolkit(),
      onOpenColossusToolkit: () => openColossusToolkit(),
      onOpenEazySextractor: () => openEazySextractor(),
      onOpenEmceeDynestyToolkit: () => openEmceeDynestyToolkit(),
      onOpenEnzoGrackleToolkit: () => openEnzoGrackleToolkit(),
      onOpenGalfitToolkit: () => openGalfitToolkit(),
      onOpenGalapyToolkit: () => openGalapyToolkit(),
      onOpenGalpyToolkit: () => openGalpyToolkit(),
      onOpenRbcodesToolkit: () => openRbcodesToolkit(),
      onOpenUpstreamSpecPipeline: () => openUpstreamSpecPipeline(),
      onOpenGalaxToolkit: () => openGalaxToolkit(),
      onOpenPyigmToolkit: () => openPyigmToolkit(),
      onOpenGizmoFireToolkit: () => openGizmoFireToolkit(),
      onOpenHalotoolsToolkit: () => openHalotoolsToolkit(),
      onOpenHaloxToolkit: () => openHaloxToolkit(),
      onOpenDspsToolkit: () => openDspsToolkit(),
      onOpenPowderdayToolkit: () => openPowderdayToolkit(),
      onOpenGrizliToolkit: () => openGrizliToolkit(),
      onOpenLenstronomyToolkit: () => openLenstronomyToolkit(),
      onOpenLinetoolsToolkit: () => openLinetoolsToolkit(),
      onOpenRascasToolkit: () => openRascasToolkit(),
      onOpenSmartToolkit: () => openSmartToolkit(),
      onOpenThorToolkit: () => openThorToolkit(),
      onOpenMesaToolkit: () => openMesaToolkit(),
      onOpenMsaexpToolkit: () => openMsaexpToolkit(),
      onOpenPhoebeToolkit: () => openPhoebeToolkit(),
      onOpenPianistpyToolkit: () => openPianistpyToolkit(),
      onOpenAgamaToolkit: () => openAgamaToolkit(),
      onOpenPpxfToolkit: () => openPpxfToolkit(),
      onOpenProspectorToolkit: () => openProspectorToolkit(),
      onOpenPynbodyToolkit: () => openPynbodyToolkit(),
      onOpenPynebToolkit: () => openPynebToolkit(),
      onOpenUpstreamRtWorkbench: () => openUpstreamRtWorkbench(),
      onOpenRadexToolkit: () => openRadexToolkit(),
      onOpenRamsesToolkit: () => openRamsesToolkit(),
      onOpenReboundToolkit: () => openReboundToolkit(),
      onOpenRockstarToolkit: () => openRockstarToolkit(),
      onOpenSkirtToolkit: () => openSkirtToolkit(),
      onOpenSwiftToolkit: () => openSwiftToolkit(),
      onOpenTridentYtToolkit: () => openTridentYtToolkit(),
      onOpenYtWorkbenchToolkit: () => openYtWorkbenchToolkit(),
      onOpenVoigtfitToolkit: () => openVoigtfitToolkit(),
      onOpenVpfitToolkit: () => openVpfitToolkit(),
      onOpenXspecToolkit: () => openXspecToolkit(),
      onLaunchWorkflow: (workflowId) => launchWorkflowById(workflowId),
      onSetUiMode: (mode) => setUiMode(mode),
      onSelectWorkspace: (ws) => activateWorkspace(ws),
      onPopOutWorkspace: (ws) => popOutWorkspace(ws),
      onToggleSightlineFinder: () => {
        ensureSplitWorkspaceVisible('cgm');
        if (store.get().layoutMode === '3d') {
          store.patch({ layoutMode: 'split' });
        }
        spectra.openSightlineFinder();
      },
      onCastLocalSurvey: (nRays = 64) => {
        const st = store.get();
        const isLocal =
          st.engineMode === 'rust-local' ||
          Boolean(st.activeObject.hdf5Path) ||
          st.activeObject.id.startsWith('native-');
        if (!isLocal) {
          showToast(
            'Local simulation required',
            'Open a local HDF5 simulation via + Open Simulation first',
          );
          return;
        }
        ensureSplitWorkspaceVisible('cgm');
        if (st.layoutMode === '3d') {
          store.patch({ layoutMode: 'split' });
        }
        setActiveRightTab(spectra.el, 'analysis');
        void spectra.castLocalSurvey(nRays);
      },
      onRecenterGalaxy: () => {
        recenterLocalGalaxy(API_BASE)
          .then((f) => {
            // Re-select a fresh copy so views refetch the re-framed snapshot.
            store.selectObject({ ...store.get().activeObject });
            showToast('Centered on galaxy', formatGalaxyFrame(f));
          })
          .catch((err: unknown) =>
            showToast('Center on galaxy failed', err instanceof Error ? err.message : String(err)),
          );
      },
    },
          );
          paletteInstance = inst;
          root.appendChild(inst.el);
          return inst;
        })
        .catch((err) => {
          palettePromise = null;
          if (store.get().paletteOpen) {
            store.patch({ paletteOpen: false });
          }
          const msg = err instanceof Error ? err.message : String(err);
          showToast('Failed to load command palette', msg);
          throw err;
        });
    }
    return palettePromise;
  };

  disposers.push(bindPaletteLoaderToStore(store, ensurePaletteLoaded));

  modalManager.register({
    id: 'palette',
    isOpen: () => store.get().paletteOpen,
    close: (opts) => {
      if (!store.get().paletteOpen) return;
      if (!opts?.silent) uisfx.play('popover-close');
      store.patch({ paletteOpen: false });
    },
  });

  const labsHubModalOptions: LabsHubModalOptions = {
    onOpenVoigtLab: () => openVoigtLab(),
    onOpenVoigtfitToolkit: () => openVoigtfitToolkit(),
    onOpenVpfitToolkit: () => openVpfitToolkit(),
    onOpenCloudyToolkit: () => openCloudyToolkit(),
    onOpenReboundToolkit: () => openReboundToolkit(),
    onOpenColossusToolkit: () => openColossusToolkit(),
    onOpenPynbodyToolkit: () => openPynbodyToolkit(),
    onOpenRockstarToolkit: () => openRockstarToolkit(),
    onOpenBlindFinder: () => openBlindFinder(),
    onOpenBayesianLab: () => openBayesianLab(),
    onOpenIonZoom: () => openIonZoomFromHub(),
    onOpenLyaMcrt: () => openLyaMcrt(),
    onOpenMultiSimCompare: () => openMultiSimCompare(),
    onOpenTridentYtToolkit: () => openTridentYtToolkit(),
    onOpenYtWorkbenchToolkit: () => openYtWorkbenchToolkit(),
    onOpenSwiftToolkit: () => openSwiftToolkit(),
    onOpenHalotoolsToolkit: () => openHalotoolsToolkit(),
    onOpenHaloxToolkit: () => openHaloxToolkit(),
    onOpenDspsToolkit: () => openDspsToolkit(),
    onOpenPowderdayToolkit: () => openPowderdayToolkit(),
    onOpenGrizliToolkit: () => openGrizliToolkit(),
    onOpenGalpyToolkit: () => openGalpyToolkit(),
    onOpenGalapyToolkit: () => openGalapyToolkit(),
    onOpenRbcodesToolkit: () => openRbcodesToolkit(),
    onOpenUpstreamSpecPipeline: () => openUpstreamSpecPipeline(),
    onOpenGalaxToolkit: () => openGalaxToolkit(),
    onOpenMsaexpToolkit: () => openMsaexpToolkit(),
    onOpenPyigmToolkit: () => openPyigmToolkit(),
    onOpenPianistpyToolkit: () => openPianistpyToolkit(),
    onOpenAgamaToolkit: () => openAgamaToolkit(),
    onOpenLinetoolsToolkit: () => openLinetoolsToolkit(),
    onOpenRascasToolkit: () => openRascasToolkit(),
    onOpenSmartToolkit: () => openSmartToolkit(),
    onOpenThorToolkit: () => openThorToolkit(),
    onOpenScalingExplorer: () => openScalingExplorer(),
    onOpenIfuViewer: () => openIfuViewer(),
    onOpenFrbTomography: () => openFrbTomography(),
    onOpenJwstAlma: () => openJwstAlma(),
    onOpenJwstNebular: () => openJwstNebular(),
    onOpenExplainer: () => openSpectrumExplainer(),
    onOpenOutflowsLab: () => openOutflowsLab(),
    onOpenDiskIsm: () => openDiskIsmLab(),
    onOpenStarforgeGmc: () => openStarforgeGmc(),
    onOpenChemEvo: () => openChemEvo(),
    onOpenPdrAstrochem: () => openPdrAstrochem(),
    onOpenGalacticDynamics: () => openGalacticDynamics(),
    onOpenMockSps: () => openMockSps(),
    onOpenBagpipesToolkit: () => openBagpipesToolkit(),
    onOpenPpxfToolkit: () => openPpxfToolkit(),
    onOpenProspectorToolkit: () => openProspectorToolkit(),
    onOpenRadexToolkit: () => openRadexToolkit(),
    onOpenMesaToolkit: () => openMesaToolkit(),
    onOpenAthenaToolkit: () => openAthenaToolkit(),
    onOpenCigaleToolkit: () => openCigaleToolkit(),
    onOpenEnzoGrackleToolkit: () => openEnzoGrackleToolkit(),
    onOpenRamsesToolkit: () => openRamsesToolkit(),
    onOpenCambClassToolkit: () => openCambClassToolkit(),
    onOpenLenstronomyToolkit: () => openLenstronomyToolkit(),
    onOpenArepoSublinkToolkit: () => openArepoSublinkToolkit(),
    onOpenPhoebeToolkit: () => openPhoebeToolkit(),
    onOpenGizmoFireToolkit: () => openGizmoFireToolkit(),
    onOpenEmceeDynestyToolkit: () => openEmceeDynestyToolkit(),
    onOpenSedFitter: () => openSedFitter(),
    onOpenUpstreamSedWorkbench: () => openUpstreamSedWorkbench(),
    onOpenTimeSeries: () => openTimeSeries(),
    onOpenScaleLadder: () => openScaleLadder(),
    onOpenMergerHistory: () => openMergerHistory(),
    onOpenMorphEnv: () => openMorphEnv(),
    onOpenGalfitToolkit: () => openGalfitToolkit(),
    onOpenMhdTopology: () => openMhdTopology(),
    onOpenDustPolarization: () => openDustPolarization(),
    onOpenSkirtToolkit: () => openSkirtToolkit(),
    onOpenProtoDisk: () => openProtoDisk(),
    onOpenStellarWind: () => openStellarWind(),
    onOpenEazySextractor: () => openEazySextractor(),
    onOpenPynebToolkit: () => openPynebToolkit(),
    onOpenUpstreamRtWorkbench: () => openUpstreamRtWorkbench(),
    onOpenXrismSz: () => openXrismSz(),
    onOpenGwSmbh: () => openGwSmbh(),
    onOpenAgnSmbh: () => openAgnSmbh(),
    onOpenXrayBinary: () => openXrayBinary(),
    onOpenXspecToolkit: () => openXspecToolkit(),
    onOpenNeutronStar: () => openNeutronStar(),
    onOpenBlazarNeutrino: () => openBlazarNeutrino(),
    onOpenGrbAfterglow: () => openGrbAfterglow(),
    onOpenCosmicRays: () => openCosmicRays(),
    onOpenTransients: () => openTransients(),
    onOpenRadioObservatory: () => openRadioObservatory(),
    onOpenShocksCavities: () => openShocksCavities(),
    onOpenMultiMessenger: () => openMultiMessenger(),
    onOpenLssBao: () => openLssBao(),
    onOpenCamelsSuite: () => openCamelsSuite(),
    onOpenCmbSpectra: () => openCmbSpectra(),
    onOpenReionization: () => openReionization(),
    onOpenIgmEor: () => openIgmEor(),
    onOpenCosmoEvolution: () => openCosmoEvolution(),
    onOpenDmHaloLab: () => openDmHaloLab(),
    onOpenSubstructureLab: () => openSubstructureLab(),
    onOpenLensingPhaseSpace: () => openLensingPhaseSpace(),
    onOpenExoplanetSpec: () => openExoplanetSpec(),
    onOpenHabitabilityEbm: () => openHabitabilityEbm(),
    onOpenStellarEvo: () => openStellarEvo(),
    onOpenUniversalImporter: () => openUniversalImporter(),
    onOpenHdf5: () => {
      void hdf5Modal.open();
    },
    onOpenRemoteCompute: () => openRemoteCompute(),
    onOpenProjectBundler: () => openProjectBundler(),
    onOpenFigureComposer: () => openFigureComposer(),
    onOpenExport: () => openExportStudio('figure'),
    onOpenMlPhaseSpace: () => openMlPhaseSpace(),
    onOpenVoInterop: () => openVoInterop('votable'),
    onOpenArchiveCollector: () => openArchiveCollector(),
    onOpenMacroRecorder: () => openMacroRecorder('ipynb'),
    onOpenWorkflowWorkbench: () => openWorkflowWorkbench(),
    onOpenAdaptiveLod: () => openAdaptiveLod(),
    onOpenPerfProfiler: () => openPerfProfiler(),
    onToggleNotebookConsole: () => toggleNotebookConsole(),
    onOpenAgentDashboard: () => {
      void agentDashboardModal.open();
    },
    onToggleLocalTerminal: () => toggleTerminalDrawer(),
    onOpenLocalDataBrowser: () => {
      void localDataBrowserModal.open();
    },
    onOpenUpstreamDynamicsWorkbench: () => {
      void upstreamDynamicsWorkbenchModal.open();
    },
    onStartMissionBeginnerHalo: () => {
      setUiMode('explorer', { silentToast: true });
      showToast("Beginner Mission", "Orbit the 3D galaxy halo and inspect sightlines");
    },
    onStartMissionFitsGalaxy: () => {
      activateWorkspace('fits');
      showToast('2D Maps Workspace', 'Live 3D-synced projections, WCS coordinates, zscale stretch, and aperture photometry');
    },
    onPopOutToolkit: (toolkitId: string) => {
      popOutToolkit(toolkitId);
    },
    onFloatToolkit: (toolkitId: string) => {
      void ensureFloatingWindowManager()
        .then(({ floatingWindowManager, openFloatingToolkitWindow }) => {
          openFloatingToolkitWindow(toolkitId, floatingWindowManager, {
            onOpenBackendSettings: () => openSettingsModal('scientific_backends'),
          });
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          showToast('Failed to load floating window manager', msg);
        });
    },
    onOpenBackendSettings: () => {
      openSettingsModal('scientific_backends');
    },
    onOpenToolkit: (toolkitId: string) => {
      void import('./lib/toolkitRegistry')
        .then(({ getToolkitById }) => {
          const spec = getToolkitById(toolkitId);
          if (spec?.deepLinkLabId && openLabByDeepLinkId(spec.deepLinkLabId)) {
            return;
          }
          activateToolkitPopout(toolkitId);
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          showToast('Failed to load toolkit registry', msg);
        });
    },
  };
  Object.assign(labsHubActions, labsHubModalOptions);

  const labsHubModal = createLazyModal(
    'labsHub',
    () => import('./components/LabsHubModal'),
    (m) => new m.LabsHubModal(labsHubModalOptions),
    lazyModalBase,
  );

  openLabsHub = () => {
    void labsHubModal.open();
  };

  listenWindow('cgs:local-survey-ready', (ev) => {
    const detail = (
      ev as CustomEvent<{
        entries?: import('./api/client').HostedSightlineEntry[];
        nRays?: number;
        elapsedMs?: number;
        model?: string;
      } | null>
    ).detail;
    if (!detail || !Array.isArray(detail.entries)) return;
    viewport.setLocalSurvey(detail.entries, detail.entries[0]?.id ?? null);
    const nRays = detail.nRays ?? detail.entries.length;
    const ms = detail.elapsedMs ?? 0;
    const timeStr = ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)}s`;
    const modelTag = detail.model ?? 'c17-fg11';
    showToast(`Cast ${nRays} SALSA survey rays`, `${timeStr} (${modelTag})`);
  });

  listenWindow('cgs:local-survey-error', (ev) => {
    const detail = (ev as CustomEvent<{ message?: string } | null>).detail;
    showToast('Local survey ray-cast failed', detail?.message ?? 'Check local server connection');
  });

  // Inject Export Studio icon button cleanly into TopHeader right controls (compact-safe at 1024×700)
  const headerRight = header.el.querySelector<HTMLElement>('.header-right');
  if (headerRight && !headerRight.querySelector('[data-open-export]')) {
    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'icon-btn';
    exportBtn.dataset.openExport = 'true';
    exportBtn.dataset.tipTitle = 'Export Publication Figure & Session';
    exportBtn.dataset.tip = 'Export 2×/3× journal PNG composite figures or save/load .cgs-session.json snapshots.';
    exportBtn.dataset.tipShortcut = '⌘⇧E';
    exportBtn.setAttribute('aria-label', 'Export Figure & Session');
    exportBtn.innerHTML = EXPORT_ICON_SVG;
    exportBtn.addEventListener('click', () => {
      openExportStudio('figure');
    });
    // The update pill stays the right-most header item.
    const themeBtn =
      headerRight.querySelector('[data-action="toggle-theme"]') ?? headerRight.querySelector('[data-slot="update-pill"]');
    if (themeBtn) {
      headerRight.insertBefore(exportBtn, themeBtn);
    } else {
      headerRight.appendChild(exportBtn);
    }
  }

  let perfTelemetryTimer: number | null = null;
  let perfTelemetryAbort: AbortController | null = null;

  const pollServerTelemetryForHud = async () => {
    if (!perfHudInstance?.isVisible()) return;
    perfTelemetryAbort?.abort();
    const controller = new AbortController();
    perfTelemetryAbort = controller;
    try {
      const res = await fetch(`${API_BASE}/api/telemetry`, { signal: controller.signal });
      if (!res.ok) return;
      const tel = (await res.json()) as {
        rss_mb?: number;
        ram_used_mb?: number;
        cpu_cores?: number;
      };
      const memMb =
        typeof tel.rss_mb === 'number' && Number.isFinite(tel.rss_mb) && tel.rss_mb > 0
          ? tel.rss_mb
          : typeof tel.ram_used_mb === 'number' && Number.isFinite(tel.ram_used_mb)
            ? tel.ram_used_mb
            : null;
      if (memMb !== null) {
        perfHudInstance?.updateMemoryMb(memMb);
      }
      store.updateTelemetry({
        connected: true,
        cores:
          typeof tel.cpu_cores === 'number' && Number.isFinite(tel.cpu_cores)
            ? tel.cpu_cores
            : store.get().telemetry.cores,
        memoryMb: memMb ?? store.get().telemetry.memoryMb,
      });
    } catch {
      // ignore offline or aborted telemetry requests
    } finally {
      if (perfTelemetryAbort === controller) {
        perfTelemetryAbort = null;
      }
    }
  };

  disposers.push(() => {
    if (perfTelemetryTimer !== null) {
      window.clearInterval(perfTelemetryTimer);
      perfTelemetryTimer = null;
    }
    perfTelemetryAbort?.abort();
    perfTelemetryAbort = null;
    perfHudInstance?.destroy();
  });

  disposers.push(
    viewport.onTelemetry((data) => {
      perfHudInstance?.updateGpuTelemetry(data);
    }),
  );

  let activeFitsPath: string | null = null;
  let syncActiveFitsPath = (fitsPath: string | null): void => {
    activeFitsPath = fitsPath;
  };

  let bodyElRef: HTMLElement | null = null;
  const createLazyPanelPlaceholder = (ws: 'fits' | 'studio', label: string): HTMLElement => {
    const el = document.createElement('section');
    el.id = `cgs-ws-panel-${ws}`;
    el.setAttribute('role', 'tabpanel');
    el.setAttribute('aria-labelledby', `cgs-ws-tab-${ws}`);
    el.setAttribute('aria-label', label);
    el.dataset.workspacePanel = ws;
    el.hidden = true;
    el.setAttribute('aria-hidden', 'true');
    el.style.display = 'none';
    return el;
  };
  const fitsPanelPlaceholder = createLazyPanelPlaceholder('fits', '2D Maps Workspace');
  const studioPanelPlaceholder = createLazyPanelPlaceholder(
    'studio',
    'Studio Labs and Agent Workspace',
  );
  let fitsWorkspaceInstance: import('./components/FitsWorkspace').FitsWorkspace | null = null;
  let fitsWorkspacePromise: Promise<import('./components/FitsWorkspace').FitsWorkspace> | null = null;
  const ensureFitsWorkspaceLoaded = (): Promise<import('./components/FitsWorkspace').FitsWorkspace> => {
    if (fitsWorkspaceInstance) return Promise.resolve(fitsWorkspaceInstance);
    if (!fitsWorkspacePromise) {
      fitsWorkspacePromise = import('./components/FitsWorkspace')
        .then(({ FitsWorkspace }) => {
          const fw = new FitsWorkspace({
            onOpenIfuViewer: (initialPath) => {
              if (initialPath && initialPath.trim().length > 0) {
                syncActiveFitsPath(initialPath.trim());
              }
              openIfuViewer(initialPath);
            },
            onNotify: (msg, sub) => showToast(msg, sub),
            onFitsChange: (fitsPath) => syncActiveFitsPath(fitsPath),
            onTryExample: tryExample,
            onStatusChange: (mapState) => statusBar.setMap2DState(mapState),
          });
          fitsWorkspaceInstance = fw;
          fitsWorkspaceRef = fw;
          statusBar.setMap2DState(fw.getStatusSnapshot());
          if (fitsPanelPlaceholder.isConnected) {
            fitsPanelPlaceholder.replaceWith(fw.el);
          } else if (bodyElRef && !fw.el.isConnected) {
            bodyElRef.appendChild(fw.el);
          }
          return fw;
        })
        .catch((err) => {
          fitsWorkspacePromise = null;
          showFitsLoadError();
          throw err;
        });
    }
    return fitsWorkspacePromise;
  };

  /** 2D Maps could not be read from the server: say so in its place, and load it when the network is back. */
  const showFitsLoadError = () => {
    const note = document.createElement('div');
    note.className = 'rail-empty-state';
    note.setAttribute('role', 'alert');
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'mini-pill-btn';
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => activateWorkspace('fits', { updateUrl: false }));
    note.append('2D Maps could not be loaded. The server cannot be reached. ', retry);
    fitsPanelPlaceholder.replaceChildren(note);
    fitsPanelPlaceholder.style.flex = '1';
    syncFitsPlaceholder(workspaceRouter.getActive() === 'fits');
  };
  const syncFitsPlaceholder = (visible: boolean) => {
    const show = visible && fitsPanelPlaceholder.childElementCount > 0;
    fitsPanelPlaceholder.hidden = !show;
    fitsPanelPlaceholder.setAttribute('aria-hidden', String(!show));
    fitsPanelPlaceholder.style.display = show ? '' : 'none';
  };
  listenWindow('online', () => {
    if (!fitsWorkspaceInstance && workspaceRouter.getActive() === 'fits') activateWorkspace('fits', { updateUrl: false });
  });

  let studioWorkspaceInstance: import('./components/StudioWorkspace').StudioWorkspace | null = null;
  let studioWorkspacePromise: Promise<import('./components/StudioWorkspace').StudioWorkspace> | null = null;
  const ensureStudioWorkspaceLoaded = (): Promise<import('./components/StudioWorkspace').StudioWorkspace> => {
    if (studioWorkspaceInstance) return Promise.resolve(studioWorkspaceInstance);
    if (!studioWorkspacePromise) {
      studioWorkspacePromise = import('./components/StudioWorkspace')
        .then(({ StudioWorkspace }) => {
          const sw = new StudioWorkspace({
            actions: labsHubModalOptions,
            onOpenLabsHub: () => openLabsHub(),
          });
          studioWorkspaceInstance = sw;
          if (studioPanelPlaceholder.isConnected) {
            studioPanelPlaceholder.replaceWith(sw.el);
          } else if (bodyElRef && !sw.el.isConnected) {
            bodyElRef.appendChild(sw.el);
          }
          return sw;
        })
        .catch((err) => {
          studioWorkspacePromise = null;
          const msg = err instanceof Error ? err.message : String(err);
          showToast('Failed to load Studio workspace', msg);
          throw err;
        });
    }
    return studioWorkspacePromise;
  };

  const syncViewportActiveState = (ws: WorkspaceId = workspaceRouter.getActive()): void => {
    const toolkitOpen =
      Boolean(workspaceRouter.getActiveToolkit()) ||
      Boolean(document.documentElement.dataset.toolkit);
    const effectiveLayout = resolveEffectiveSplitLayout(ws, store.get().layoutMode);
    const is3dVisible = !toolkitOpen && ws === 'cgm' && effectiveLayout !== 'spectra';
    viewport.setTelemetrySubscribed(is3dVisible, 'status-bar');
    viewport.setPaneVisible(is3dVisible);
  };

  activateWorkspace = (ws: WorkspaceId, opts?: { updateUrl?: boolean; pushState?: boolean }) => {
    const st = store.get();
    if (ws !== 'cgm' && st.uiMode === 'explorer') {
      setUiMode('research', { silentToast: true });
    }

    const isPopoutActive = document.documentElement.dataset.popout === 'true';
    const shouldPush = opts?.pushState ?? opts?.updateUrl !== false;
    workspaceRouter.setActive(ws, {
      updateUrl: opts?.updateUrl,
      popout: isPopoutActive,
      pushState: shouldPush,
    });
    store.normalizeLayoutForWorkspace(ws, { syncHash: opts?.updateUrl !== false });
    document.documentElement.dataset.workspace = ws;

    const showSplit = ws === 'cgm' || ws === 'spectra';
    split.el.style.display = showSplit ? '' : 'none';
    spectra.setPaneVisible(showSplit);
    syncViewportActiveState(ws);

    if (ws === 'fits') {
      if (fitsWorkspaceInstance) {
        fitsWorkspaceInstance.setActive(true);
      } else {
        void ensureFitsWorkspaceLoaded()
          .then((fw) => {
            fw.setActive(workspaceRouter.getActive() === 'fits');
            requestAnimationFrame(() => handleResize());
          })
          .catch(() => {
            // Shown in place by ensureFitsWorkspaceLoaded
          });
      }
    } else {
      fitsWorkspaceInstance?.setActive(false);
      syncFitsPlaceholder(false);
    }

    if (ws === 'studio') {
      if (studioWorkspaceInstance) {
        studioWorkspaceInstance.setActive(true);
      } else {
        void ensureStudioWorkspaceLoaded()
          .then((sw) => {
            sw.setActive(workspaceRouter.getActive() === 'studio');
            requestAnimationFrame(() => handleResize());
          })
          .catch(() => {
            // Toast already emitted inside ensureStudioWorkspaceLoaded
          });
      }
    } else {
      studioWorkspaceInstance?.setActive(false);
    }

    if (ws === 'spectra' && !spectra.el.querySelector('[data-view].active')) {
      setActiveRightTab(spectra.el, 'spectra');
    }

    requestAnimationFrame(() => {
      handleResize();
    });
  };

  popOutWorkspace = (ws?: WorkspaceId) => {
    const target = ws ?? workspaceRouter.getActive();
    const res = workspaceRouter.popOut(target);
    if (res.opened) {
      showToast('Opened workspace in new window', `?workspace=${target}`);
    } else {
      void copyTextReliable(res.url);
      showToast('Pop-up blocked — workspace URL copied', res.url);
    }
  };

  let toolkitPopoutInstance: import('./components/ToolkitPopoutView').ToolkitPopoutView | null = null;
  let toolkitPopoutPromise: Promise<import('./components/ToolkitPopoutView').ToolkitPopoutView> | null = null;
  const ensureToolkitPopoutLoaded = (): Promise<import('./components/ToolkitPopoutView').ToolkitPopoutView> => {
    if (toolkitPopoutInstance) return Promise.resolve(toolkitPopoutInstance);
    if (!toolkitPopoutPromise) {
      toolkitPopoutPromise = import('./components/ToolkitPopoutView')
        .then(({ ToolkitPopoutView }) => {
          const view = new ToolkitPopoutView({
            onLaunchNativeLab: (deepLinkLabId) => {
              const urlPreset = new URLSearchParams(window.location.search).get('preset')?.trim() || null;
              openLabByDeepLinkId(deepLinkLabId, urlPreset);
            },
            onSelectToolkit: (nextToolkitId) => {
              activateToolkitPopout(nextToolkitId);
            },
            onExitPopout: () => {
              activateToolkitPopout(null);
            },
            onToggleTheme: () => {
              const nextTheme: ThemeMode = store.get().theme === 'dark' ? 'light' : 'dark';
              store.patch({ theme: nextTheme });
            },
            onCopyText: (text, label) => {
              void copyTextReliable(text);
              showToast(`Copied ${label}`, 'Ready to paste');
            },
            onOpenBackendSettings: () => {
              openSettingsModal('scientific_backends');
            },
          });
          toolkitPopoutInstance = view;
          root.appendChild(view.el);
          return view;
        })
        .catch((err) => {
          toolkitPopoutPromise = null;
          throw err;
        });
    }
    return toolkitPopoutPromise;
  };

  syncActiveFitsPath = (fitsPath: string | null) => {
    activeFitsPath = fitsPath;
    toolkitPopoutInstance?.setFitsPath(fitsPath);
    if (fitsPath && !workspaceRouter.isApplyingRemoteSync()) {
      workspaceRouter.broadcastState({ fitsPath });
    }
  };

  const runActivateToolkitPopout = createToolkitPopoutActivator({
    loadRegistry: () => import('./lib/toolkitRegistry'),
    ensurePopoutView: () => ensureToolkitPopoutLoaded(),
    getExistingPopoutView: () => toolkitPopoutInstance,
    setActiveToolkit: (tkId, opts) => workspaceRouter.setActiveToolkit(tkId, opts),
    setDatasetToolkit: (tkId) => {
      if (tkId) {
        document.documentElement.dataset.toolkit = tkId;
      } else {
        delete document.documentElement.dataset.toolkit;
      }
    },
    setShellVisible: (visible) => {
      shell.style.display = visible ? '' : 'none';
      if (!visible) {
        viewport.setTelemetrySubscribed(false, 'status-bar');
        viewport.setPaneVisible(false);
        spectra.setPaneVisible(false);
      } else {
        const curWs = workspaceRouter.getActive();
        spectra.setPaneVisible(curWs === 'cgm' || curWs === 'spectra');
        syncViewportActiveState(curWs);
      }
    },
    getActiveFitsPath: () => activeFitsPath,
    onShowShell: () => {
      requestAnimationFrame(() => {
        handleResize();
      });
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('Failed to load toolkit popout view', msg);
    },
  });

  activateToolkitPopout = (
    toolkitId: string | null,
    opts?: { updateUrl?: boolean; pushState?: boolean },
  ) => {
    const shouldPush = opts?.pushState ?? opts?.updateUrl !== false;
    void runActivateToolkitPopout(toolkitId, {
      updateUrl: opts?.updateUrl,
      pushState: shouldPush,
    }).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('Failed to load toolkit popout view', msg);
    });
  };

  const floatingWindowManagerCache = createResilientAsyncCache(() =>
    import('./components/FloatingWindowManager').then((mod) => {
      mod.floatingWindowManager.startSync();
      return mod;
    }),
  );
  const ensureFloatingWindowManager = () => floatingWindowManagerCache.get();

  popOutToolkit = (toolkitId: string) => {
    const canonicalId = normalizeToolkitId(toolkitId) ?? toolkitId;
    // Already this toolkit's own pop-out window: focus it instead of spawning a duplicate.
    if (document.documentElement.dataset.toolkit === canonicalId) {
      window.focus();
      return;
    }
    const res = workspaceRouter.popOutToolkit(canonicalId);
    if (res.opened) {
      void ensureFloatingWindowManager().catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        showToast('Failed to load floating window manager', msg);
      });
      showToast(`Opened ${canonicalId} toolkit`, `?toolkit=${canonicalId}`);
    } else {
      void copyTextReliable(res.url);
      showToast('Pop-up blocked, toolkit URL copied', res.url);
    }
  };

  const initialPopoutMode = isPopoutSearch(window.location.search);
  document.documentElement.dataset.popout = initialPopoutMode ? 'true' : 'false';

  const returnToMainWindow = () => {
    const params = new URLSearchParams(window.location.search);
    const spawnedPopout = (params.get('popout') ?? '').trim().toLowerCase() === '1';
    document.documentElement.dataset.popout = 'false';
    const activeWs = workspaceRouter.getActive();
    try {
      const cleanUrl = buildMainWindowUrl(window.location.href);
      const nextUrl = activeWs !== 'cgm' ? buildWorkspaceUrl(activeWs, cleanUrl) : cleanUrl;
      if (nextUrl !== window.location.href && window.history?.replaceState) {
        window.history.replaceState(window.history.state, '', nextUrl);
      }
    } catch {
      // ignore history errors
    }
    if (spawnedPopout && workspaceRouter.getPeerCount() > 0) {
      try {
        window.opener?.focus?.();
      } catch {
        // ignore cross-window focus errors
      }
      try {
        window.close();
      } catch {
        // fallback to in-place main window mode below
      }
    }
    spectra.setPaneVisible(activeWs === 'cgm' || activeWs === 'spectra');
    syncViewportActiveState(activeWs);
    requestAnimationFrame(() => {
      handleResize();
    });
  };

  const popoutToolbar = new PopoutToolbar({
    onReturnToMain: () => returnToMainWindow(),
  });

  const activeRaySync = () => ({
    ray: { ...store.get().ray },
    rayObjectId: store.get().activeObject.id,
    sightlineId: store.getSelectedSightlineId() ?? undefined,
    customRay: store.isCustomRayActive(),
  });

  // Live BroadcastChannel sync across popped-out workspace windows
  disposers.push(
    store.subscribe((state, changed) => {
    if (workspaceRouter.isApplyingRemoteSync()) return;
    const payload: {
      objectId?: string;
      nativeSnapshot?: CosmicObject;
      scale?: typeof state.activeScale;
      theme?: typeof state.theme;
      colorblindSafe?: boolean;
      ray?: typeof state.ray;
      rayObjectId?: string;
      sightlineId?: string;
      customRay?: boolean;
      fitsPath?: string;
    } = {};
    let shouldSend = false;
    if (
      changed.has('activeObject') ||
      changed.has('activeScale') ||
      changed.has('nativeSnapshots')
    ) {
      payload.objectId = state.activeObject.id;
      payload.scale = state.activeScale;
      const held = store.heldFile();
      if (held) payload.nativeSnapshot = { ...held };
      shouldSend = true;
    }
    if (changed.has('theme')) {
      payload.theme = state.theme;
      shouldSend = true;
    }
    if (changed.has('colorblindSafe')) {
      payload.colorblindSafe = state.colorblindSafe;
      shouldSend = true;
    }
    if (changed.has('ray')) {
      Object.assign(payload, activeRaySync());
      shouldSend = true;
    }
    if (shouldSend) {
      if (activeFitsPath) {
        payload.fitsPath = activeFitsPath;
      }
      workspaceRouter.broadcastState(payload);
    }
  }),
  );

  disposers.push(
    workspaceRouter.onRemoteSync((payload) => {
    const cur = store.get();
    if (payload.fitsPath) {
      activeFitsPath = payload.fitsPath;
    }
    if (payload.theme && payload.theme !== cur.theme) {
      store.patch({ theme: payload.theme });
    }
    if (typeof payload.colorblindSafe === 'boolean' && payload.colorblindSafe !== cur.colorblindSafe) {
      store.patch({ colorblindSafe: payload.colorblindSafe });
    }
    if (
      payload.nativeSnapshot &&
      typeof payload.nativeSnapshot.id === 'string' &&
      payload.nativeSnapshot.id.length > 0 &&
      typeof payload.nativeSnapshot.name === 'string'
    ) {
      // Another tab opened it: the server no longer holds the file on screen here.
      if (!payload.objectId) store.localFileLost(payload.nativeSnapshot.id);
      const existing = store
        .get()
        .nativeSnapshots.filter((o) => o.id !== payload.nativeSnapshot!.id);
      store.patch({ nativeSnapshots: [{ ...payload.nativeSnapshot }, ...existing] });
    }
    const latest = store.get();
    if (payload.objectId && payload.objectId !== latest.activeObject.id) {
      const targetId = payload.objectId;
      const candidate =
        latest.nativeSnapshots.find((o) => o.id === targetId) ??
        CATALOG_OBJECTS.find((o) => o.id === targetId);
      if (candidate) {
        store.selectObject(candidate);
      } else {
        void ensureFullCatalogLoaded()
          .then(() => {
            const late = CATALOG_OBJECTS.find((o) => o.id === targetId);
            if (late && store.get().activeObject.id !== late.id) {
              workspaceRouter.runWithRemoteSyncSuppression(() => {
                store.selectObject(late);
              });
            }
          })
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            showToast('Failed to load full catalog', msg);
          });
      }
    }
    const afterObj = store.get();
    if (payload.scale && payload.scale !== afterObj.activeScale) {
      store.patch({ activeScale: payload.scale });
    }
    if (payload.ray && (payload.rayObjectId ?? afterObj.activeObject.id) === store.get().activeObject.id) {
      const r = store.get().ray;
      if (payload.sightlineId) {
        if (payload.sightlineId !== store.getSelectedSightlineId()) {
          store.selectSightline(payload.sightlineId, payload.ray);
        }
      } else if (
        Math.abs(r.impactB - payload.ray.impactB) > 1e-4 ||
        Math.abs(r.azimuthDeg - payload.ray.azimuthDeg) > 1e-3 ||
        Math.abs(r.inclinationDeg - payload.ray.inclinationDeg) > 1e-3
      ) {
        store.updateRay(payload.customRay ? { ...payload.ray, custom: true } : { ...payload.ray });
      }
    }
  }),
  );

  workspaceRouter.setStateProvider(() => {
    const st = store.get();
    const held = store.heldFile();
    return {
      objectId: st.activeObject.id,
      ...(held ? { nativeSnapshot: { ...held } } : {}),
      scale: st.activeScale,
      theme: st.theme,
      colorblindSafe: st.colorblindSafe,
      ...activeRaySync(),
      ...(activeFitsPath ? { fitsPath: activeFitsPath } : {}),
    };
  });
  workspaceRouter.announcePresence();

  installPopoutSizeMemory();
  installProvenanceLineHook();
  disposers.push(installRailResize(rail.el));
  const onResetDisplay = () => {
    displayPrefs.reset();
    viewport.resetDisplay();
  };
  window.addEventListener(RESET_DISPLAY_EVENT, onResetDisplay);
  disposers.push(() => window.removeEventListener(RESET_DISPLAY_EVENT, onResetDisplay));

  const body = document.createElement('div');
  body.className = 'studio-body';
  bodyElRef = body;
  body.append(rail.el, split.el, fitsPanelPlaceholder, studioPanelPlaceholder);

  shell.append(header.el, popoutToolbar.el, body, statusBar.el);
  root.append(shell);

  installUnifiedTooltip();
  disposers.push(() => unifiedTooltip.dispose());
  disposers.push(installModalFocusTrap());
  disposers.push(installDelegatedRovingTablist());
  if (!isTauriRuntime() || (!getDesktopBackendError() && Boolean(API_BASE))) {
    disposers.push(initLiveRpcSync());
  }
  if (
    initialPopoutMode ||
    Boolean(window.opener) ||
    Boolean(workspaceRouter.getActiveToolkit())
  ) {
    void ensureFloatingWindowManager().catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('Failed to load floating window manager', msg);
    });
  }

  // Lightweight remote compute status probe without eagerly loading RemoteComputeModal chunk
  void fetch(`${API_BASE}/api/remote/status`)
    .then((res) => (res.ok ? res.json() : null))
    .then(
      (
        st: {
          mode?: 'local' | 'remote';
          state?: string;
          remote_node?: string | null;
          profile?: { ssh_host?: string | null } | null;
          allocated_cpus?: number | null;
          allocated_ram_gb?: number | null;
          job_id?: string | null;
        } | null,
      ) => {
        if (!st || !st.mode) return;
        const target = resolveRemoteDisplayTarget(st);
        header.setComputeTarget({
          mode: target.mode,
          host: target.host,
          cpus: st.allocated_cpus,
          ramGb: st.allocated_ram_gb,
          jobId: st.job_id,
        });
        statusBar.setRemoteHost(target.mode === 'remote' ? target.host : null);
      },
    )
    .catch(() => {
      // ignore offline or unconfigured remote compute endpoint
    });

  disposers.push(
    settingsStore.subscribe((s, changed) => {
      if (changed.has('defaultSpectraSplitPct')) {
        const ratio3d = Math.max(0.22, Math.min(0.72, 1 - s.defaultSpectraSplitPct / 100));
        split.setRatio(ratio3d, true);
      }
      if (changed.has('showPerfFooter') || changed.has('uiDensity') || changed.has('fontScale')) {
        requestAnimationFrame(handleResize);
      }
    }),
  );

  const ro = new ResizeObserver(() => handleResize());
  ro.observe(split.el);
  disposers.push(() => ro.disconnect());
  listenWindow('resize', handleResize);
  listenWindow('hashchange', () => {
    if (!store.applyHashNavigation()) return;
    const nextHashLayout = parseWorkspaceHash(window.location.hash).layoutMode;
    if (nextHashLayout === 'spectra' && workspaceRouter.getActive() !== 'spectra') {
      activateWorkspace('spectra', { pushState: false });
    } else if (
      (nextHashLayout === '3d' || nextHashLayout === 'split') &&
      workspaceRouter.getActive() === 'spectra'
    ) {
      activateWorkspace('cgm', { pushState: false });
    }
  });
  listenWindow('popstate', () => {
    const nextToolkit = parseToolkitFromSearch(window.location.search);
    if (nextToolkit !== workspaceRouter.getActiveToolkit()) {
      activateToolkitPopout(nextToolkit, { updateUrl: false });
    }
    const nextWs = parseWorkspaceFromSearch(window.location.search);
    const hasExplicitWs = hasExplicitWorkspaceInSearch(window.location.search);
    const hashLayout = parseWorkspaceHash(window.location.hash).layoutMode;
    store.applyHashNavigation(window.location.hash);
    const targetWs: WorkspaceId =
      nextWs !== 'cgm'
        ? nextWs
        : !hasExplicitWs && hashLayout === 'spectra'
          ? 'spectra'
          : 'cgm';
    if (targetWs !== workspaceRouter.getActive()) {
      activateWorkspace(targetWs, { updateUrl: false });
    } else {
      store.normalizeLayoutForWorkspace(targetWs, { syncHash: false });
      syncViewportActiveState(targetWs);
    }
  });
  window.addEventListener('cgs:open-export-studio', () => {
    openExportStudio('figure');
  }, { signal: bootstrapAc.signal });
  listenWindow('cgs:copy-link', () => {
    void copyShareableLink();
  });
  listenWindow('cgs:open-upstream-spec-pipeline', () => {
    openUpstreamSpecPipeline();
  });
  listenWindow('cgs:open-voigt-lab', (ev) => {
    const detail = (
      ev as CustomEvent<{
        spec?: import('./types').IonSpectrum;
        state?: import('./types').StudioState;
      } | null>
    ).detail;
    if (detail?.spec) {
      void voigtLabModal.openWith((m) => m.openWithIonSpectrum(detail.spec!, detail.state));
    } else {
      openVoigtLab();
    }
  });
  listenWindow('cgs:open-bayesian-lab', (ev) => {
    const detail = (ev as CustomEvent<{ presetId?: string } | null>).detail;
    openBayesianLab(detail?.presetId);
  });
  listenWindow('cgs:roi-mode-state', (ev) => {
    const detail = (ev as CustomEvent<{ active?: boolean } | null>).detail;
    if (detail && typeof detail.active === 'boolean') {
      roiModeActive = detail.active;
    }
  });
  listenWindow('cgs:projection-changed', (ev) => {
    const detail = (ev as CustomEvent<{ mode?: string } | null>).detail;
    if (detail && typeof detail.mode === 'string') {
      activeProjectionMode = detail.mode === 'ortho' ? 'ortho' : 'persp';
      liveRpcClient.pushUiState({
        projection: activeProjectionMode === 'ortho' ? 'ortho' : 'perspective',
      });
    }
  });
  listenWindow('cgs:depth-bounds-changed', (ev) => {
    const detail = (ev as CustomEvent<{ startFrac?: number; endFrac?: number } | null>).detail;
    if (detail && Number.isFinite(detail.startFrac) && Number.isFinite(detail.endFrac)) {
      liveRpcClient.pushUiState({
        start_dist: Number(detail.startFrac),
        dist_max: Number(detail.endFrac),
      });
    }
  });
  listenWindow('cgs:parttype-layer-changed', (ev) => {
    const detail = (ev as CustomEvent<{ layer?: string; enabled?: boolean } | null>).detail;
    if (!detail || typeof detail.enabled !== 'boolean') return;
    if (detail.layer === 'dm') {
      dmHaloOverlayActive = detail.enabled;
    } else if (detail.layer === 'smbh') {
      smbhMarkerActive = detail.enabled;
    }
  });
  listenWindow('cgs:doppler-ray-changed', (ev) => {
    const detail = (ev as CustomEvent<{ enabled?: boolean } | null>).detail;
    if (detail && typeof detail.enabled === 'boolean') {
      dopplerRayActive = detail.enabled;
    }
  });
  listenWindow('cgs:los-profile-updated', (ev) => {
    const detail = (ev as CustomEvent<DopplerRayProfile | null>).detail;
    if (detail && Array.isArray(detail.parcels) && detail.parcels.length >= 2) {
      viewport.setDopplerRayProfile(detail);
    }
  });
  listenWindow('cgs:ion-selected', (ev) => {
    const detail = (ev as CustomEvent<{ ionId?: string; ionKey?: string; label?: string } | null>)
      .detail;
    const ionCandidate = detail?.ionId ?? detail?.ionKey ?? detail?.label;
    if (typeof ionCandidate === 'string' && ionCandidate.trim().length > 0) {
      spectra.setAnalysisSelectedIon(ionCandidate);
      const ionLookup = detail?.ionKey ?? ionCandidate;
      void import('./lib/fitsWorkspaceSync')
        .then(({ mapIonToStoreField }) => {
          const mappedField = mapIonToStoreField(ionLookup);
          if (mappedField && store.get().activeField !== mappedField) {
            store.patch({ activeField: mappedField });
          }
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          showToast('Failed to sync selected ion to 2D Maps', msg);
        });
    }
  });
  listenWindow('cgs:select-sightline', (ev) => {
    if (history.isNavigating() || undoStack.isRestoring()) return;
    const detail = (ev as CustomEvent<{ index?: number; objectId?: string; id?: string } | null>).detail;
    const idx = detail?.index;
    if (typeof idx !== 'number' || !Number.isFinite(idx)) return;
    const cur = store.get();
    if (detail?.objectId && detail.objectId !== cur.activeObject.id) return;
    history.push({
      scale: cur.activeScale,
      galaxyId: cur.activeObject.id,
      sightlineIdx: Math.trunc(idx),
      label: cur.activeObject.name,
    });
    pushCurrentUndoSnapshot({
      sightlineIdx: Math.trunc(idx),
      sightlineId: detail?.id ?? store.getSelectedSightlineId(),
    });
  });

  // Track right-pane tab switches (spectra / analysis / detectability) into the Undo/Redo stack
  const onSpectraClick = (ev: MouseEvent) => {
    if (undoStack.isRestoring() || suppressRightTabUndoDepth > 0) return;
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-view]');
    if (!btn) return;
    const raw = btn.dataset.view;
    if (raw === 'spectra' || raw === 'analysis' || raw === 'detectability') {
      requestAnimationFrame(() => {
        if (undoStack.isRestoring() || suppressRightTabUndoDepth > 0) return;
        pushCurrentUndoSnapshot({ rightTab: raw });
      });
    }
  };
  spectra.el.addEventListener('click', onSpectraClick);
  disposers.push(() => spectra.el.removeEventListener('click', onSpectraClick));

  disposers.push(
    store.subscribe((state, changed) => {
    if (
      changed.has('railCollapsed') ||
      changed.has('layoutMode') ||
      changed.has('swapPanes') ||
      changed.has('uiMode')
    ) {
      window.setTimeout(handleResize, 175);
    }
    if (changed.has('activeObject') || changed.has('engineMode')) {
      const isLocal =
        state.engineMode === 'rust-local' ||
        Boolean(state.activeObject.hdf5Path) ||
        state.activeObject.id.startsWith('native-');
      if (!isLocal) {
        spectra.setAnalysisLosProfile(null);
      }
      roiBundlePanel.getInstance()?.setActiveObject(state.activeObject, state.engineMode);
    }
    if (changed.has('activeObject') || changed.has('activeScale')) {
      history.push({
        scale: state.activeScale,
        galaxyId: state.activeObject.id,
        label: state.activeObject.name,
      });
      pushCurrentUndoSnapshot();
    } else if (changed.has('layoutMode')) {
      pushCurrentUndoSnapshot();
    }
    if (changed.has('layoutMode')) {
      syncViewportActiveState(workspaceRouter.getActive());
    }
    if (changed.has('telemetry')) {
      perfHudInstance?.updateMemoryMb(state.telemetry.memoryMb);
      perfHudInstance?.updateServerLatencies(
        state.telemetry.rayLatencyMs,
        state.telemetry.voxelizeLatencyMs,
      );
    }
    const storeModalChanged =
      changed.has('paletteOpen') ||
      changed.has('hdf5ModalOpen') ||
      changed.has('helpModalOpen');

    if (changed.has('hdf5ModalOpen') && state.hdf5ModalOpen) {
      void hdf5Modal.ensureLoaded().catch((err) => {
        if (store.get().hdf5ModalOpen) {
          store.patch({ hdf5ModalOpen: false });
          const msg = err instanceof Error ? err.message : String(err);
          showToast('Failed to load HDF5 modal', msg);
        }
      });
    }
    if (changed.has('helpModalOpen') && state.helpModalOpen) {
      void helpModal.ensureLoaded().catch((err) => {
        store.patch({ helpModalOpen: false });
        const msg = err instanceof Error ? err.message : String(err);
        showToast('Failed to load Help modal', msg);
      });
    }
    if (storeModalChanged) {
      const activeStoreModalId =
        changed.has('paletteOpen') && state.paletteOpen
          ? 'palette'
          : changed.has('hdf5ModalOpen') && state.hdf5ModalOpen
            ? 'hdf5'
            : changed.has('helpModalOpen') && state.helpModalOpen
              ? 'help'
              : null;
      if (activeStoreModalId) {
        modalManager.noteOpened(activeStoreModalId, { closeOthers: true });
      }
    }
  }),
  );

  // Native Tauri v2 OS Menu Bar listener (safe no-op in browser mode)
  const tauriListen = (window as unknown as { __TAURI__?: TauriGlobalLike }).__TAURI__?.event?.listen;
  if (typeof tauriListen === 'function') {
    const handleNativeMenuAction = (actionId: string) => {
      header.closeMenu(false);
      const cur = store.get();
      if (cur.uiMode === 'explorer' && isResearchOnlyNativeMenuAction(actionId)) {
        return;
      }
      switch (actionId) {
        case 'menu:open-hdf5':
          void hdf5Modal.open();
          break;
        case 'menu:export-figure':
          openExportStudio('figure');
          break;
        case 'menu:session':
          openExportStudio('session');
          break;
        case 'menu:layout-split':
          uisfx.play('select');
          if (workspaceRouter.getActive() !== 'cgm') activateWorkspace('cgm');
          store.patch({ layoutMode: 'split' });
          break;
        case 'menu:layout-3d':
          uisfx.play('select');
          if (workspaceRouter.getActive() !== 'cgm') activateWorkspace('cgm');
          store.patch({ layoutMode: '3d' });
          break;
        case 'menu:layout-spectra':
          uisfx.play('select');
          if (workspaceRouter.getActive() !== 'spectra') activateWorkspace('spectra');
          break;
        case 'menu:tab-analysis':
          uisfx.play('select');
          ensureSplitWorkspaceVisible('cgm');
          if (cur.layoutMode === '3d') {
            store.patch({ layoutMode: 'split' });
          }
          setActiveRightTab(spectra.el, 'analysis');
          break;
        case 'menu:toggle-theme':
          uisfx.play('click');
          store.patch({ theme: cur.theme === 'dark' ? 'light' : 'dark' });
          break;
        case 'menu:toggle-perf-hud':
          togglePerfHud();
          break;
        case 'menu:scale-ism':
          jumpToScale('ISM');
          break;
        case 'menu:scale-cgm':
          jumpToScale('CGM');
          break;
        case 'menu:scale-icm':
          jumpToScale('ICM');
          break;
        case 'menu:scale-igm':
          jumpToScale('IGM');
          break;
        case 'menu:docs':
          exportModal.close({ silent: true });
          uisfx.play('popover-open');
          openDocsPortal();
          break;
        case 'menu:help':
          exportModal.close({ silent: true });
          uisfx.play('popover-open');
          void helpModal.open('credits');
          break;
        case 'menu:updater':
          exportModal.close({ silent: true });
          uisfx.play('popover-open');
          requestUpdateCheck();
          break;
      }
    };

    const menuTauriBag: TauriListenerBag = { disposed: false, unlisteners: [] };
    bindTauriEventSafe(
      tauriListen,
      'cgs-menu-action',
      (ev) => {
        if (typeof ev?.payload === 'string') {
          handleNativeMenuAction(ev.payload);
        }
      },
      menuTauriBag,
    );
    disposers.push(() => disposeTauriListenerBag(menuTauriBag));
    listenWindow(
      'beforeunload',
      () => {
        disposeTauriListenerBag(menuTauriBag);
      },
      { once: true },
    );
  }

  interface ShortcutKeyInput {
    key: string;
    code: string;
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    target: HTMLElement | null;
    fromIframe: boolean;
    defaultPrevented?: boolean;
    preventDefault: () => void;
    stopPropagation?: () => void;
    stopImmediatePropagation?: () => void;
  }

  const IS_MAC_PLATFORM = isMacPlatform();

  const handleGlobalShortcut = (e: ShortcutKeyInput): void => {
    if (document.documentElement.dataset.toolkit) {
      if (shouldAllowKeyInToolkitPopout(e.key) && !e.defaultPrevented) {
        if (modalManager.dismissTopOnEscape()) {
          consumeEscapeEvent(e);
        }
      }
      return;
    }

    const isCgmWorkspace = isCgmShortcutWorkspace(workspaceRouter.getActive());
    const target = e.target;
    const isInput =
      !e.fromIframe &&
      (target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        Boolean(target?.isContentEditable));
    const lowerKey = shortcutKey(e);
    const editable = isInput || isEditableShortcutTarget(e.target);
    const terminalTarget = !e.fromIframe && isTerminalShortcutTarget(e.target);
    const ptyShellTarget = !e.fromIframe && isPtyShellTarget(e.target);

    const primaryAction = primaryShortcutAction(e, {
      mac: IS_MAC_PLATFORM,
      editable,
      cgm: isCgmWorkspace,
      terminal: terminalTarget,
    });
    // Explorer is a closed set: bound Research shortcuts do nothing there (controlRules.ts).
    if (
      store.get().uiMode === 'explorer' &&
      isResearchOnlyShortcut(e, primaryAction, { mac: IS_MAC_PLATFORM, editable })
    ) {
      // Chords Research claims stay prevented (browser Save, Open, history Back).
      if (primaryAction || e.altKey) e.preventDefault();
      return;
    }
    switch (primaryAction) {
      case null:
        break;
      case 'settings':
        e.preventDefault();
        openSettingsModal();
        return;
      case 'undo':
        e.preventDefault();
        performUndo();
        return;
      case 'redo':
        e.preventDefault();
        performRedo();
        return;
      case 'palette':
        e.preventDefault();
        if (store.get().paletteOpen) {
          modalManager.close('palette');
        } else {
          modalManager.open('palette', () => store.patch({ paletteOpen: true }));
        }
        return;
      case 'labs':
        e.preventDefault();
        if (labsHubModal.isOpen()) {
          modalManager.close('labsHub');
        } else {
          openLabsHub();
        }
        return;
      case 'sightlineFinder':
        e.preventDefault();
        modalManager.closeAll({ except: 'sightlineFinder', silent: true });
        if (store.get().layoutMode === '3d') {
          store.patch({ layoutMode: 'split' });
        }
        spectra.toggleSightlineFinder();
        if (spectra.isSightlineFinderOpen()) {
          modalManager.noteOpened('sightlineFinder');
        }
        return;
      case 'notebook':
        e.preventDefault();
        toggleNotebookConsole();
        return;
      case 'rail':
        e.preventDefault();
        uisfx.play('click');
        store.patch({ railCollapsed: !store.get().railCollapsed });
        return;
      case 'exportFigure':
        e.preventDefault();
        openExportStudio('figure');
        return;
      case 'exportSession':
        e.preventDefault();
        openExportStudio('session');
        return;
      case 'openHdf5':
        e.preventDefault();
        void hdf5Modal.open();
        return;
      case 'terminal':
        e.preventDefault();
        toggleTerminalDrawer();
        return;
    }

    if (e.key === 'Escape') {
      if (e.defaultPrevented || ptyShellTarget) return;
      if (modalManager.dismissTopOnEscape()) {
        consumeEscapeEvent(e);
        return;
      }
      if (header.hasOpenMenu() && !hasOpenModalOverlay()) {
        consumeEscapeEvent(e);
        header.closeMenuAndRestoreFocus();
        return;
      }
      if (e.fromIframe) {
        const zoomClose = document.querySelector<HTMLButtonElement>(
          '.ion-zoom-backdrop.open [data-action="close"]',
        );
        if (zoomClose) {
          consumeEscapeEvent(e);
          zoomClose.click();
          return;
        }
      }
      if (viewport.isHandsFreeActiveOrOpen()) {
        viewport.stopHandsFree();
        consumeEscapeEvent(e);
        return;
      }
      return;
    }

    const st = store.get();
    const menuOpen =
      header.hasOpenMenu() ||
      hasOpenMenuOverlay() ||
      Boolean(!e.fromIframe && target?.closest('[role="menu"]'));
    const noCommandMods = !e.metaKey && !e.ctrlKey && !e.altKey;
    // Typed key only: on QWERTZ Shift+Slash types '_'.
    const isQuestionKey = noCommandMods && e.key === '?';
    if (isQuestionKey && !isInput && !terminalTarget && !menuOpen) {
      const otherModalOpen =
        modalManager.shouldSuppressGlobalShortcuts({ except: 'shortcuts' }) ||
        getOpenModalBackdrops().some((el) => el !== shortcutsModal.getInstance()?.el);
      if (shortcutsModal.isOpen() || !otherModalOpen) {
        e.preventDefault();
        toggleShortcutsModal();
        return;
      }
    }

    const hasOpenOverlay = getOpenModalBackdrops().length > 0;
    if (
      isInput ||
      isEditableShortcutTarget(e.target) ||
      terminalTarget ||
      modalManager.shouldSuppressGlobalShortcuts() ||
      hasOpenOverlay ||
      menuOpen ||
      Boolean(!e.fromIframe && target?.closest('[role="dialog"]'))
    ) {
      return;
    }

    // Before the Alt block: DE, FR, ES and Nordic layouts type [ ] \ with Option or AltGr.
    if ((lowerKey === '\\' || lowerKey === '[' || lowerKey === ']') && isTypedCharChord(e, IS_MAC_PLATFORM)) {
      if (lowerKey === '\\') {
        e.preventDefault();
        uisfx.play('click');
        store.patch({ railCollapsed: !st.railCollapsed });
        return;
      }
      if (!isCgmWorkspace) return;
      e.preventDefault();
      const delta: -1 | 1 = lowerKey === '[' ? -1 : 1;
      window.dispatchEvent(
        new CustomEvent<{ delta: -1 | 1 }>('cgs:step-sightline', { detail: { delta } }),
      );
      return;
    }

    if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey) {
      if (e.code === 'Digit1') {
        e.preventDefault();
        activateWorkspace('cgm');
        return;
      }
      if (e.code === 'Digit2') {
        e.preventDefault();
        activateWorkspace('fits');
        return;
      }
      if (e.code === 'Digit3') {
        e.preventDefault();
        activateWorkspace('spectra');
        return;
      }
      if (e.code === 'Digit4') {
        e.preventDefault();
        activateWorkspace('studio');
        return;
      }
    }

    if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      if (e.code === 'KeyB' || lowerKey === 'b') {
        e.preventDefault();
        const next = !settingsStore.get().showPerfFooter;
        uisfx.play(next ? 'toggle-on' : 'toggle-off');
        settingsStore.update({ showPerfFooter: next });
        return;
      }
      if (!isCgmWorkspace) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        navigateHistoryBack();
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        navigateHistoryForward();
        return;
      }
      if (e.code === 'Digit1' || e.key === '1') {
        e.preventDefault();
        if (st.layoutMode !== 'split' || workspaceRouter.getActive() !== 'cgm') uisfx.play('select');
        if (workspaceRouter.getActive() !== 'cgm') activateWorkspace('cgm');
        store.patch({ layoutMode: 'split' });
        return;
      }
      if (e.code === 'Digit2' || e.key === '2') {
        e.preventDefault();
        if (st.layoutMode !== '3d' || workspaceRouter.getActive() !== 'cgm') uisfx.play('select');
        if (workspaceRouter.getActive() !== 'cgm') activateWorkspace('cgm');
        store.patch({ layoutMode: '3d' });
        return;
      }
      if (e.code === 'Digit3' || e.key === '3') {
        e.preventDefault();
        if (workspaceRouter.getActive() !== 'spectra') {
          uisfx.play('select');
          activateWorkspace('spectra');
        }
        return;
      }
      if (e.code === 'KeyS' || lowerKey === 's') {
        e.preventDefault();
        const swapped = store.toggleSwapPanes();
        uisfx.play(swapped ? 'toggle-on' : 'toggle-off');
        return;
      }
      if (e.code === 'Digit0' || e.key === '0') {
        e.preventDefault();
        uisfx.play('click');
        split.resetRatio();
        return;
      }
      return;
    }

    const noModifiers = !e.metaKey && !e.ctrlKey && !e.altKey;

    if (noModifiers && !e.shiftKey && lowerKey === 't') {
      e.preventDefault();
      uisfx.play('click');
      store.patch({ theme: st.theme === 'dark' ? 'light' : 'dark' });
      return;
    }
    // Shift+E, A, E and L do what their header buttons do on every tab.
    if (noModifiers && e.shiftKey && lowerKey === 'e') {
      e.preventDefault();
      uisfx.play('select');
      setUiMode(st.uiMode === 'explorer' ? 'research' : 'explorer');
      return;
    }
    if (noModifiers && !e.shiftKey && lowerKey === 'a') {
      e.preventDefault();
      toggleAskDrawer();
      return;
    }
    if (noModifiers && !e.shiftKey && lowerKey === 'l') {
      e.preventDefault();
      void copyShareableLink();
      return;
    }
    if (noModifiers && !e.shiftKey && lowerKey === 'e') {
      e.preventDefault();
      openExportStudio('figure');
      return;
    }

    if (!isCgmWorkspace) {
      return;
    }

    if (e.code === 'Space' && noModifiers && !e.shiftKey) {
      if (!e.fromIframe && isInteractiveSpaceTarget(target)) {
        return;
      }
      e.preventDefault();
      uisfx.play('ray');
      void spectra.castRay();
    } else if (noModifiers && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      const delta: -1 | 1 = e.key === 'ArrowLeft' ? -1 : 1;
      window.dispatchEvent(
        new CustomEvent<{ delta: -1 | 1 }>('cgs:step-sightline', { detail: { delta } }),
      );
    } else if (noModifiers && e.shiftKey && (e.code === 'Digit1' || e.key === '!' || e.key === '1')) {
      e.preventDefault();
      jumpToScale('ISM');
    } else if (noModifiers && e.shiftKey && (e.code === 'Digit2' || e.key === '@' || e.key === '2')) {
      e.preventDefault();
      jumpToScale('CGM');
    } else if (noModifiers && e.shiftKey && (e.code === 'Digit3' || e.key === '#' || e.key === '3')) {
      e.preventDefault();
      jumpToScale('ICM');
    } else if (noModifiers && e.shiftKey && (e.code === 'Digit4' || e.key === '$' || e.key === '4')) {
      e.preventDefault();
      jumpToScale('IGM');
    } else if (noModifiers && !e.shiftKey && (e.key === '1' || e.code === 'Digit1')) {
      e.preventDefault();
      applyCameraPreset('face-on');
    } else if (noModifiers && !e.shiftKey && (e.key === '2' || e.code === 'Digit2')) {
      e.preventDefault();
      applyCameraPreset('edge-on');
    } else if (noModifiers && !e.shiftKey && (e.key === '3' || e.code === 'Digit3')) {
      e.preventDefault();
      applyCameraPreset('iso');
    } else if (noModifiers && !e.shiftKey && (e.key === '0' || e.code === 'Digit0')) {
      e.preventDefault();
      applyCameraPreset('reset');
    } else if (noModifiers && !e.shiftKey && lowerKey === 'v') {
      if (
        resolveEffectiveSplitLayout(workspaceRouter.getActive(), st.layoutMode) !== '3d' &&
        getActiveRightTab(spectra.el) === 'spectra'
      ) {
        e.preventDefault();
        const nextMode = spectra.toggleSpectraViewMode();
        showToast(
          nextMode === 'stack' ? 'Aligned Velocity Stack' : 'Multi-Ion Spectra Grid',
          'Press V to switch',
        );
      }
    } else if (noModifiers && !e.shiftKey && lowerKey === 'f') {
      e.preventDefault();
      toggleCurrentFavorite();
    } else if (noModifiers && !e.shiftKey && lowerKey === 'p') {
      e.preventDefault();
      if (getPinnedRef()) {
        clearComparisonReference();
      } else {
        pinComparisonReference();
      }
    } else if (noModifiers && !e.shiftKey && lowerKey === 'o') {
      uisfx.play('click');
      store.patch({ autoOrbit: !st.autoOrbit });
    } else if (noModifiers && !e.shiftKey && lowerKey === 'h') {
      uisfx.play('click');
      viewport.toggleHandsFree();
    } else if (noModifiers && !e.shiftKey && lowerKey === 'r') {
      uisfx.play('click');
      viewport.recenterCamera();
    } else if (noModifiers && e.shiftKey && lowerKey === 'b') {
      if (getPinnedRef()) {
        e.preventDefault();
        const mode = cycleCompareMode();
        const lbl = mode === 'overlay' ? 'Overlay' : mode === 'diff' ? 'Δ Diff' : 'Blink';
        uisfx.play('select');
        showToast(`Comparison: ${lbl}`, 'Press Shift+B or B (in Spectra) to cycle');
      }
    } else if (noModifiers && !e.shiftKey && lowerKey === 'b') {
      e.preventDefault();
      // When a comparison reference is pinned and user is in Spectra Focus (or right pane focused),
      // B cycles Overlay -> Δ Diff -> Blink (or toggles blink frame); otherwise B toggles 3D ROI Probe.
      const inRightPane =
        resolveEffectiveSplitLayout(workspaceRouter.getActive(), st.layoutMode) === 'spectra' ||
        Boolean(!e.fromIframe && target?.closest('.spectra-root, .analysis-root'));
      if (getPinnedRef() && inRightPane) {
        if (getCompareMode() === 'blink') {
          const side = toggleBlinkSide();
          uisfx.play('click');
          showToast(`Blink Frame: ${side === 'active' ? 'Active' : 'Reference'}`, 'Shift+B cycles mode');
        } else {
          const mode = cycleCompareMode();
          const lbl = mode === 'overlay' ? 'Overlay' : mode === 'diff' ? 'Δ Diff' : 'Blink';
          uisfx.play('select');
          showToast(`Comparison: ${lbl}`, 'Press B to cycle');
        }
      } else {
        toggleRoiProbe();
      }
    }
  };

  window.addEventListener('keydown', (e) => {
    handleGlobalShortcut({
      key: e.key,
      code: e.code,
      metaKey: e.metaKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      target: e.target as HTMLElement | null,
      fromIframe: false,
      defaultPrevented: e.defaultPrevented,
      preventDefault: () => e.preventDefault(),
      stopPropagation: () => e.stopPropagation(),
      stopImmediatePropagation: () => e.stopImmediatePropagation(),
    });
  }, { signal: bootstrapAc.signal });

  // Forward 3D iframe keyboard shortcuts (cgs:keydown) into the unified host keydown pipeline (single listener)
  window.addEventListener('message', (ev: MessageEvent) => {
    const data = ev.data as
      | {
          type?: unknown;
          url?: unknown;
          key?: unknown;
          code?: unknown;
          metaKey?: unknown;
          ctrlKey?: unknown;
          altKey?: unknown;
          shiftKey?: unknown;
        }
      | null
      | undefined;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'cgs-close-docs-portal' || data.type === 'cgs-open-external-url') {
      let trustedDocsOrigin = ev.origin === window.location.origin;
      if (!trustedDocsOrigin && API_BASE) {
        try {
          trustedDocsOrigin = ev.origin === new URL(API_BASE, window.location.origin).origin;
        } catch {
          trustedDocsOrigin = false;
        }
      }
      if (!trustedDocsOrigin) return;
      if (data.type === 'cgs-close-docs-portal') {
        void ensureFloatingWindowManager()
          .then(({ floatingWindowManager }) => {
            floatingWindowManager.closeWindow('docs-portal');
          })
          .catch((err: unknown) => {
            console.warn('[main] Failed to close docs portal floating window:', err);
          });
      } else if (typeof data.url === 'string') {
        const safeHref = externalHttpsUrl(data.url, window.location.href);
        if (safeHref) {
          if (isTauriRuntime()) {
            void openExternalHttpsUrl(safeHref).catch((err: unknown) => {
              console.warn('[main] Failed to open external docs URL:', err);
            });
          } else {
            window.open(safeHref, '_blank', 'noopener,noreferrer');
          }
        }
      }
      return;
    }
    if (data.type !== 'cgs:keydown') return;
    const iframe = viewport.el.querySelector<HTMLIFrameElement>('iframe');
    if (
      !isTrustedViewportKeydownMessage(
        ev,
        iframe?.contentWindow,
        window.location.origin,
        iframe?.src,
        API_BASE,
      )
    ) {
      return;
    }
    const key = typeof data.key === 'string' ? data.key : '';
    const code = typeof data.code === 'string' ? data.code : '';
    if (!key && !code) return;
    handleGlobalShortcut({
      key,
      code,
      metaKey: Boolean(data.metaKey),
      ctrlKey: Boolean(data.ctrlKey),
      altKey: Boolean(data.altKey),
      shiftKey: Boolean(data.shiftKey),
      target: null,
      fromIframe: true,
      preventDefault: () => {},
    });
  }, { signal: bootstrapAc.signal });

  disposers.push(
    installWindowHdf5DropOverlay(
      root,
      () => hdf5Modal.ensureLoaded(),
      showToast,
      {
        onActivateWorkspace: (ws) => activateWorkspace(ws),
        onRouteFitsFile: (file) => ensureFitsWorkspaceLoaded().then((fw) => fw.loadFitsFile(file)),
        onRouteDs9RegionFile: (file) =>
          ensureFitsWorkspaceLoaded().then((fw) => fw.loadDs9RegionsFile(file)),
        onRouteSpectrumTableFile: (file) =>
          import('./lib/fileDropRouter')
            .then(
              async ({
                MAX_DROPPED_TEXT_BYTES,
                parseSpectrumTableText,
                spectrumTableToIonSpectrum,
              }) => {
                if (file.size > MAX_DROPPED_TEXT_BYTES) {
                  activateWorkspace('cgm');
                  void universalImporterModal.openWith((m) => m.openWithFile(file));
                  showToast('Opened Universal Importer', file.name);
                  return;
                }
                const text = await file.text();
                const parsed = parseSpectrumTableText(text, file.name);
                if (parsed) {
                  activateWorkspace('spectra');
                  const spec = spectrumTableToIonSpectrum(parsed);
                  spectra.loadImportedSpectrumTable(parsed, spec);
                  showToast(
                    'Loaded 1D Spectrum Table',
                    `${parsed.filename} (${parsed.rowCount} samples: ${parsed.xLabel} vs ${parsed.yLabel})`,
                  );
                } else {
                  activateWorkspace('cgm');
                  void universalImporterModal.openWith((m) => m.openWithFile(file));
                  showToast('Opened Universal Importer', file.name);
                }
              },
            )
            .catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              showToast('Failed to read spectrum file', msg);
            }),
        onRouteUniversalImporterFile: (file) => {
          void universalImporterModal.openWith((m) => m.openWithFile(file));
          showToast('Opened Universal Importer', file.name);
        },
        onRouteNativeFitsPath: (fullPath) => {
          openIfuViewer(fullPath);
          showToast('Opening FITS in 2D / IFU Inspector', basenameOf(fullPath));
        },
        onRouteNativeUniversalImporterPath: (fullPath) => {
          void universalImporterModal.openWith((m) => m.openWithPath(fullPath));
          showToast('Opened Universal Importer', basenameOf(fullPath));
        },
        onLoadParsedSpectrumTable: (parsed, spec) => {
          spectra.loadImportedSpectrumTable(parsed, spec);
        },
        onLoadNativeDs9RegionText: (text, filename) =>
          ensureFitsWorkspaceLoaded().then((fw) => fw.loadDs9RegionsText(text, filename)),
      },
      () => universalImporterModal.isOpen(),
    ),
  );

  // Activate URL-selected workspace (?workspace=cgm|fits|spectra|studio) on boot
  const initialWs = workspaceRouter.getActive();
  const hasExplicitWs = hasExplicitWorkspaceInSearch(window.location.search);
  const hashLayout = parseWorkspaceHash().layoutMode;
  if (initialWs !== 'cgm') {
    activateWorkspace(initialWs, { updateUrl: false });
  } else if (!hasExplicitWs && hashLayout === 'spectra') {
    activateWorkspace('spectra', { updateUrl: false });
  } else {
    document.documentElement.dataset.workspace = 'cgm';
    syncViewportActiveState('cgm');
  }

  // Activate URL-selected Dual-Engine Toolkit pop-out (?toolkit=<id>) or ?popout=1&window=<id> on boot
  const initialToolkit = workspaceRouter.getActiveToolkit();
  let routedPopoutToolkit = false;
  const bootToolkitPopout = (toolkitId: string): void => {
    activateToolkitPopout(toolkitId, { updateUrl: false });
    void openPoppedOutLab({
      toolkitId,
      search: window.location.search,
      loadRegistry: () => import('./lib/toolkitRegistry'),
      setTitle: (title) => {
        document.title = title;
      },
      openLab: openLabByDeepLinkId,
    });
  };
  if (initialToolkit) {
    bootToolkitPopout(initialToolkit);
  } else if (initialPopoutMode) {
    const initialPopoutWindow = parsePopoutWindowFromSearch(window.location.search);
    if (initialPopoutWindow) {
      const route = resolvePopoutWindowRoute(initialPopoutWindow);
      if (route.kind === 'toolkit') {
        routedPopoutToolkit = true;
        bootToolkitPopout(route.toolkitId);
      } else if (route.kind === 'docs') {
        requestAnimationFrame(() => openDocsPortal());
      } else if (route.kind === 'terminal') {
        requestAnimationFrame(() => toggleTerminalDrawer());
      } else if (route.kind === 'agent-dashboard') {
        requestAnimationFrame(() => {
          void agentDashboardModal.open();
        });
      } else if (route.kind === 'labs-hub') {
        requestAnimationFrame(() => openLabsHub());
      } else if (route.kind === 'settings') {
        requestAnimationFrame(() => openSettingsModal());
      } else if (route.kind === 'lab') {
        const dlPreset = new URLSearchParams(window.location.search).get('preset')?.trim() || null;
        requestAnimationFrame(() => {
          openLabByDeepLinkId(route.labId, dlPreset);
        });
      }
    }
  }

  // Auto-activate URL deep-linked Guided Science Workflow (?workflow=<id>&step=<n> or #workflow=...)
  // or passively remount the active workflow stepper from persisted localStorage state.
  let hasDeepLinkedWorkflow = false;
  let hasPersistedWorkflow = false;
  try {
    const hasWfParam = (raw: string): boolean => {
      const cleaned = raw.replace(/^[?#]/, '').trim();
      return cleaned ? Boolean(new URLSearchParams(cleaned).get('workflow')?.trim()) : false;
    };
    hasDeepLinkedWorkflow =
      !initialToolkit &&
      !routedPopoutToolkit &&
      (hasWfParam(window.location.search) || hasWfParam(window.location.hash));
    if (!initialToolkit && !routedPopoutToolkit && !hasDeepLinkedWorkflow && typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem('cgs.activeWorkflow');
      if (raw) {
        const parsed = JSON.parse(raw) as { activeWorkflowId?: unknown } | null;
        hasPersistedWorkflow =
          typeof parsed?.activeWorkflowId === 'string' && parsed.activeWorkflowId.trim().length > 0;
      }
    }
  } catch {
    hasDeepLinkedWorkflow = false;
    hasPersistedWorkflow = false;
  }
  if (hasDeepLinkedWorkflow) {
    void import('./state/workflowEngine')
      .then(({ workflowEngine }) => {
        const deepLinkedWorkflow = workflowEngine.applyUrlDeepLink();
        if (deepLinkedWorkflow) {
          if (store.get().uiMode !== 'research') {
            setUiMode('research', { silentToast: true });
          }
          requestAnimationFrame(() => {
            launchWorkflowStep(deepLinkedWorkflow.workflow, deepLinkedWorkflow.stepIndex);
          });
          return;
        }
        if (workflowEngine.getActiveWorkflow()) {
          return ensureWorkflowStepperMounted();
        }
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        showToast('Failed to load science workflow', msg);
      });
  } else if (hasPersistedWorkflow) {
    void import('./state/workflowEngine')
      .then(({ workflowEngine }) => {
        if (!workflowEngine.getActiveWorkflow()) return;
        return ensureWorkflowStepperMounted();
      })
      .catch(() => {
        // Non-fatal: stepper mounts on demand when opening Guided Science Workflows
      });
  }

  // Wave 60C Deep-Link Hydration (?mode=&theme=&dataset=&layer=&palette=&lab=&preset=)
  try {
    const deep = parseDeepLinkParams(window.location.search);
    if (deep.mode && store.get().uiMode !== deep.mode) {
      setUiMode(deep.mode, { silentToast: true });
    }
    if (deep.theme && store.get().theme !== deep.theme) {
      store.patch({ theme: deep.theme });
    }
    if (deep.dataset) {
      const dlDataset = deep.dataset;
      const findDataset = () =>
        resolveRetiredPreset(dlDataset) ??
        CATALOG_OBJECTS.find((o) => o.id === dlDataset) ??
        CATALOG_OBJECTS.find((o) => o.id.toLowerCase() === dlDataset.toLowerCase()) ??
        CATALOG_OBJECTS.find((o) => o.rawId?.toLowerCase() === dlDataset.toLowerCase());
      const matched = findDataset();
      if (matched && matched.id !== store.get().activeObject.id) {
        store.selectObject(matched);
      } else if (!matched) {
        void ensureFullCatalogLoaded()
          .then(() => {
            const lateMatched = findDataset();
            if (lateMatched && lateMatched.id !== store.get().activeObject.id) {
              store.selectObject(lateMatched);
            }
          })
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            showToast('Failed to load full catalog', msg);
          });
      }
    }
    if (deep.layer) {
      applyLayerFromParam(deep.layer);
    }
    if (deep.palette) {
      applyPaletteFromParam(deep.palette);
    }
    if (deep.cam || deep.pv || deep.proj || deep.fov !== undefined || deep.oz !== undefined || deep.ot !== undefined) {
      const camParts = deep.cam ? deep.cam.split(',').map(Number) : null;
      const pvParts = deep.pv ? deep.pv.split(',').map(Number) : null;
      viewport.applyCameraPose({
        ...(camParts && camParts.length === 6 && camParts.every(Number.isFinite)
          ? {
              position: [camParts[0], camParts[1], camParts[2]],
              up: [camParts[3], camParts[4], camParts[5]],
            }
          : {}),
        ...(pvParts && pvParts.length === 3 && pvParts.every(Number.isFinite)
          ? { target: [pvParts[0], pvParts[1], pvParts[2]] }
          : {}),
        ...(deep.proj ? { projection: deep.proj } : {}),
        ...(deep.fov !== undefined ? { fov: deep.fov } : {}),
        ...(deep.oz !== undefined ? { orthoZoom: deep.oz } : {}),
        ...(deep.ot !== undefined ? { orthoTop: deep.ot } : {}),
      });
    }
    if (deep.lab && !hasDeepLinkedWorkflow && !initialToolkit && !routedPopoutToolkit) {
      const dlLab = deep.lab;
      const dlPreset = deep.preset ?? null;
      requestAnimationFrame(() => {
        openLabByDeepLinkId(dlLab, dlPreset);
      });
    }
  } catch {
    // ignore malformed URL query parameters
  }

  requestAnimationFrame(handleResize);
  const idleWarmup = scheduleIdleWarmup();
  // Saving the session is wanted most when the server has gone, so its window must already be here.
  const saveWarmup = window.setTimeout(() => {
    void Promise.all([import('./components/ExportModal'), import('./lib/sessionBundleDispatcher')]).catch(() => {});
  }, 5000);
  disposers.push(() => window.clearTimeout(saveWarmup));
  void Promise.all([import('./lib/autoUpdate'), import('./styles/cgs-update.css')])
    .then(([m]) => disposers.push(m.startAutoUpdate()))
    .catch(() => {});
  void checkBackendHealth().then((health) => {
    if (health) {
      store.updateTelemetry({
        connected: true,
        cores: health.cores ?? store.get().telemetry.cores,
        memoryMb: health.memory_mb ?? store.get().telemetry.memoryMb,
      });
    }
  });
  store.setShareableCameraProvider(() => viewport.getCameraPose());

  disposers.push(() => {
    idleWarmup.cancel();
    store.setShareableCameraProvider(null);
    viewport.dispose();
    spectra.destroy();
    rail.destroy();
    split.destroy();
    header.destroy();
    statusBar.destroy();
    popoutToolbar.destroy();
  });

  let cleanedUp = false;
  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;
    for (let i = disposers.length - 1; i >= 0; i -= 1) {
      try {
        disposers[i]();
      } catch {
        // isolate cleanup failures
      }
    }
    disposers.length = 0;
  };
  listenWindow('pagehide', cleanup, { once: true });
  return cleanup;
}

function showDesktopStatusBanner(
  level: 'error' | 'warning',
  message: string,
  onRetry?: () => void,
): void {
  if (typeof document === 'undefined' || !document.body) return;
  const existing = document.getElementById('cgs-desktop-status-banner');
  existing?.remove();

  const banner = document.createElement('div');
  banner.id = 'cgs-desktop-status-banner';
  banner.setAttribute('role', 'alert');
  banner.style.position = 'fixed';
  banner.style.top = '12px';
  banner.style.left = '50%';
  banner.style.transform = 'translateX(-50%)';
  banner.style.zIndex = '99999';
  banner.style.maxWidth = 'min(720px, calc(100vw - 24px))';
  banner.style.padding = '10px 14px';
  banner.style.borderRadius = '8px';
  banner.style.display = 'flex';
  banner.style.alignItems = 'center';
  banner.style.flexWrap = 'wrap';
  banner.style.gap = '10px';
  banner.style.fontSize = '13px';
  banner.style.lineHeight = '1.4';
  banner.style.boxShadow = '0 8px 24px rgba(0, 0, 0, 0.35)';
  banner.style.color = '#ffffff';
  banner.style.background = level === 'error' ? '#7f1d1d' : '#78350f';
  banner.style.border = level === 'error' ? '1px solid #f87171' : '1px solid #fbbf24';

  const text = document.createElement('span');
  text.textContent = sanitizeErrorMessage(message, 'HaloSight desktop status alert.');

  const actions = document.createElement('div');
  actions.style.display = 'flex';
  actions.style.alignItems = 'center';
  actions.style.gap = '6px';
  actions.style.marginLeft = 'auto';

  if (level === 'error' && onRetry) {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Retry';
    retry.dataset.action = 'desktop-banner-retry';
    retry.style.minHeight = '28px';
    retry.style.background = '#ffffff';
    retry.style.color = '#7f1d1d';
    retry.style.border = '1px solid #ffffff';
    retry.style.borderRadius = '6px';
    retry.style.padding = '0 10px';
    retry.style.fontWeight = '600';
    retry.style.cursor = 'pointer';
    retry.addEventListener('click', () => {
      banner.remove();
      onRetry();
    });
    actions.appendChild(retry);
  }

  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.textContent = 'Dismiss';
  dismiss.style.minHeight = '28px';
  dismiss.style.background = level === 'error' ? '#450a0a' : '#451a03';
  dismiss.style.color = '#ffffff';
  dismiss.style.border = level === 'error' ? '1px solid #fca5a5' : '1px solid #fcd34d';
  dismiss.style.borderRadius = '6px';
  dismiss.style.padding = '0 10px';
  dismiss.style.cursor = 'pointer';
  dismiss.addEventListener('click', () => banner.remove());
  actions.appendChild(dismiss);

  banner.append(text, actions);
  document.body.appendChild(banner);
}

if (typeof document !== 'undefined') {
  if (isTauriRuntime()) {
    installDesktopLinkRouting();
    void initDesktopBackend().then((cfg) => {
      bootstrap();
      const startupError = getDesktopBackendError();
      if (startupError) {
        showDesktopStatusBanner(
          'error',
          `HaloSight embedded server failed to start: ${startupError}. Quit and relaunch HaloSight to retry.`,
        );
        return;
      }
      if (cfg) {
        const missing: string[] = [];
        if (cfg.portals_ready === false) missing.push('portals');
        if (cfg.docs_ready === false) missing.push('docs-site');
        if (cfg.toolkits_ready === false) missing.push('toolkits');
        if (cfg.scripts_ready === false) missing.push('scripts');
        if (missing.length > 0) {
          showDesktopStatusBanner(
            'warning',
            `HaloSight desktop bundle is incomplete (missing: ${missing.join(', ')}). Offline portals, docs, or upstream labs may be unavailable.`,
          );
        }
      }
    });
  } else {
    bootstrap();
  }
}
