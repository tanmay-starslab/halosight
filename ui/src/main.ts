import './styles/studio.css';
import './styles/tactile-workspaces.css';
import './styles/glass-icons.css';
import {
  API_BASE,
  checkBackendHealth,
  formatPhysicalLength,
  getPhysicalRayBounds,
  initDesktopBackend,
  isTauriRuntime,
  openNativeSnapshot,
} from './api/coreClient';
import { initLiveRpcSync, liveRpcClient } from './api/liveRpc';
import { copyTextToClipboard } from './lib/kinematics';
import { normalizeToolkitId } from './lib/toolkitIds';
import { volumeDecodeClient } from './workers/volumeDecodeClient';
import type { AskNavigateAction, AskStudioContext } from './components/AskChatDrawer';
import { ExplorerHud } from './components/ExplorerHud';
import type { ExportContext } from './components/ExportModal';
import type { FigureComposerContext } from './components/FigureComposerModal';
import type { HodSurveyPresetId } from './components/HalotoolsToolkitModal';
import { mountIconSprite } from './components/IconSprite';
import type { LabsHubActions, LabsHubModalOptions } from './data/labsHubCatalog';
import type { MacroPreviewTabId, MacroReplayStepResult } from './components/MacroRecorderModal';
import { PerfHud } from './components/PerfHud';
import type { CgsProjectBundle, ProjectBundleTabId } from './components/ProjectBundleModal';
import type { RoiBoxPayload } from './components/RoiBundlePanel';
import type { ScaleLadderLabAction } from './components/ScaleLadderModal';
import { ScaleRail } from './components/ScaleRail';
import { SpectraPane } from './components/SpectraPane';
import type { ExplainerCaseId } from './components/SpectrumExplainerModal';
import { SplitPane } from './components/SplitPane';
import { StatusBar } from './components/StatusBar';
import { activityStore } from './state/activityStore';
import { installUnifiedTooltip } from './lib/unifiedTooltip';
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
import type { VoInteropTabId } from './components/VoInteropModal';
import {
  APP_VERSION,
  CATALOG_OBJECTS,
  EMISSION_LINE_MAP,
  ensureFullCatalogLoaded,
  resolveActiveFieldWindow,
} from './data/catalog';
import { completePendingOpenRouterOAuth } from './lib/aiAuth';
import {
  basenameOf,
  extractNativePathFromDrop,
  findFirstObjectForScale,
  hasDraggedFiles,
  readFavoriteIds,
  unitToKpcFactor,
  writeFavoriteIds,
} from './lib/appOrchestration';
import { normalizeDeepLinkLabId } from './lib/deepLinks';
import { createLazyModal } from './lib/lazyModal';
import {
  bindTauriEventSafe,
  disposeTauriListenerBag,
  findButtonByDataset,
  hasModalRelevantMutation,
  isCgmShortcutWorkspace,
  isTrustedViewportKeydownMessage,
  sanitizeLayersImport,
  sanitizeProjectBundleRay,
  sanitizeSessionRenderState,
  sanitizeSpectraControlsImport,
  sanitizeTransferImport,
  shouldAllowKeyInToolkitPopout,
  VALID_COLORMAPS,
  VALID_FIELD_IDS,
  type TauriListenerBag,
} from './lib/mainLifecycleGuards';
import {
  applyWorkspaceSession,
  captureWorkspaceSession,
  type WorkspaceSessionBundleV1,
  type WorkspaceSessionRestoreSummary,
} from './lib/workspaceSession';
import {
  buildMainWindowUrl,
  isPopoutSearch,
  type WorkspaceId,
  workspaceRouter,
} from './state/workspaceRouter';
import { resolveRemoteDisplayTarget } from './lib/remoteQueue';
import { mapIonToStoreField } from './lib/fitsWorkspaceSync';
import { formatGalaxyFrame, recenterLocalGalaxy } from './lib/galaxyFrame';
import {
  formatObservatoryWindow,
  getObservatoryPreset,
  setObservedRedshift,
  setObservatoryPreset,
} from './lib/observatories';
import {
  clearPinnedRef,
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
import { consumeEscapeEvent, isInteractiveSpaceTarget } from './lib/modalOverlayGuard';
import { settingsStore } from './state/settings';
import { store } from './state/store';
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
  getActiveWorkspacePresetId,
  getWorkspacePresetById,
  saveCustomWorkspacePreset,
  setActiveWorkspacePresetId,
} from './state/workspacePresets';
import type {
  ColormapId,
  CosmicObject,
  EmissionLineId,
  FieldId,
  LayoutMode,
  ScaleId,
  SpectraViewMode,
  ThemeMode,
  TransferPresetId,
  UiMode,
} from './types';
import { installDelegatedRovingTablist } from './lib/rovingTablist';
import { uisfx } from './utils/uisfx';

const OPEN_MODAL_SELECTOR =
  '.modal-backdrop.open, .vo-backdrop.open, .ion-zoom-backdrop.open, .palette-backdrop.open, .obs2d-ds9-overlay.open';
const OPEN_MODAL_DIALOG_SELECTOR = '[role="dialog"][aria-modal="true"]';
const MODAL_WATCH_SELECTOR =
  '.modal-backdrop, .vo-backdrop, .ion-zoom-backdrop, .palette-backdrop, .obs2d-ds9-overlay, [role="dialog"]';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function isElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected || el.hidden) return false;
  if (el.closest('[hidden]')) return false;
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

function getModalDialogContainer(backdrop: HTMLElement): HTMLElement {
  return backdrop.querySelector<HTMLElement>('[role="dialog"]') ?? backdrop;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => isElementVisible(el) && el.tabIndex >= 0,
  );
}

function resolveReturnFocusTarget(el: HTMLElement | null): HTMLElement | null {
  if (!el || !el.isConnected || el === document.body || el === document.documentElement) {
    return null;
  }
  const menuWrap = el.closest<HTMLElement>('.menu-item-wrap');
  if (menuWrap && el.closest('.menu-dropdown')) {
    const trigger = menuWrap.querySelector<HTMLElement>('.menu-trigger');
    if (trigger && trigger.isConnected) return trigger;
  }
  return el;
}

interface ActiveModalEntry {
  backdrop: HTMLElement;
  returnFocusTo: HTMLElement | null;
}

/**
 * Reusable keyboard focus-trap & ARIA focus-restoration manager for all open dialogs
 * (`.modal-backdrop.open`, `.ion-zoom-backdrop.open`, `.palette-backdrop.open`).
 * Keeps `Tab` / `Shift+Tab` inside the topmost dialog and restores focus cleanly to
 * the triggering control when the modal closes via `Esc`, backdrop click, or close button.
 */
export function installModalFocusTrap(): () => void {
  const stack: ActiveModalEntry[] = [];
  let lastOutsideTrigger: HTMLElement | null = null;

  const isInsideAnyOpenModal = (el: HTMLElement | null): boolean => {
    if (!el) return false;
    return stack.some((entry) => entry.backdrop.contains(el));
  };

  const trackTrigger = (candidate: EventTarget | null) => {
    if (!(candidate instanceof HTMLElement)) return;
    const interactive = candidate.closest<HTMLElement>(
      'button, a[href], [role="button"], [role="menuitem"], [tabindex]:not([tabindex="-1"]), input, select, textarea',
    );
    const target = resolveReturnFocusTarget(interactive ?? candidate);
    if (
      target &&
      !isInsideAnyOpenModal(target) &&
      !target.closest(OPEN_MODAL_SELECTOR) &&
      !target.closest(OPEN_MODAL_DIALOG_SELECTOR)
    ) {
      lastOutsideTrigger = target;
    }
  };

  const syncOpenModals = () => {
    const openNow = getOpenModalBackdrops();
    const openSet = new Set(openNow);

    // Pop any modals that closed and restore focus if none remain above them
    let restoreTarget: HTMLElement | null = null;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (!openSet.has(stack[i].backdrop)) {
        const [removed] = stack.splice(i, 1);
        if (!restoreTarget && removed.returnFocusTo) {
          restoreTarget = removed.returnFocusTo;
        }
      }
    }

    // Push newly opened modals
    for (const backdrop of openNow) {
      if (stack.some((entry) => entry.backdrop === backdrop)) continue;
      const dialog = getModalDialogContainer(backdrop);
      if (!dialog.hasAttribute('role')) dialog.setAttribute('role', 'dialog');
      if (!dialog.hasAttribute('aria-modal')) dialog.setAttribute('aria-modal', 'true');
      if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');

      const activeEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const captured =
        activeEl && !backdrop.contains(activeEl)
          ? resolveReturnFocusTarget(activeEl) ?? lastOutsideTrigger
          : lastOutsideTrigger;

      stack.push({ backdrop, returnFocusTo: captured });

      requestAnimationFrame(() => {
        if (!isElementVisible(backdrop)) return;
        const cur = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (cur && backdrop.contains(cur)) return;
        const focusables = getFocusableElements(dialog);
        (focusables[0] ?? dialog).focus({ preventScroll: true });
      });
    }

    if (restoreTarget && stack.length === 0) {
      const target = restoreTarget;
      requestAnimationFrame(() => {
        if (getOpenModalBackdrops().length > 0) return;
        if (target.isConnected && isElementVisible(target)) {
          target.focus({ preventScroll: true });
        }
      });
    } else if (restoreTarget && stack.length > 0) {
      const top = stack[stack.length - 1];
      requestAnimationFrame(() => {
        if (!isElementVisible(top.backdrop)) return;
        const cur = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (cur && top.backdrop.contains(cur)) return;
        const dialog = getModalDialogContainer(top.backdrop);
        const focusables = getFocusableElements(dialog);
        (focusables[0] ?? dialog).focus({ preventScroll: true });
      });
    }
  };

  const hasAnyPotentialOpenModal = (): boolean =>
    document.querySelector(OPEN_MODAL_SELECTOR) !== null ||
    document.querySelector(OPEN_MODAL_DIALOG_SELECTOR) !== null;

  let syncRafId: number | null = null;
  const scheduleSyncOpenModals = () => {
    if (syncRafId !== null) return;
    syncRafId = requestAnimationFrame(() => {
      syncRafId = null;
      syncOpenModals();
    });
  };

  const onPointerDown = (e: PointerEvent) => {
    trackTrigger(e.target);
  };

  const onFocusIn = (e: FocusEvent) => {
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (stack.length === 0 && !hasAnyPotentialOpenModal()) {
      trackTrigger(target);
      return;
    }
    syncOpenModals();
    if (stack.length === 0) {
      trackTrigger(target);
      return;
    }
    const top = stack[stack.length - 1];
    if (target && !top.backdrop.contains(target) && !target.closest('[data-workflow-stepper]')) {
      const dialog = getModalDialogContainer(top.backdrop);
      const focusables = getFocusableElements(dialog);
      (focusables[0] ?? dialog).focus({ preventScroll: true });
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Tab' && e.key !== 'Escape') return;
    if (stack.length === 0 && !hasAnyPotentialOpenModal()) return;
    syncOpenModals();
    if (stack.length === 0) return;

    const top = stack[stack.length - 1];
    if (e.key === 'Tab') {
      const dialog = getModalDialogContainer(top.backdrop);
      const focusables = getFocusableElements(dialog);
      if (focusables.length === 0) {
        e.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;

      if (!active || !dialog.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }

      if (focusables.length === 1) {
        e.preventDefault();
        first.focus();
        return;
      }

      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    } else if (e.key === 'Escape') {
      // Ensure return-focus runs even if a modal closes asynchronously on Escape
      scheduleSyncOpenModals();
    }
  };

  const mo = new MutationObserver((records) => {
    if (
      hasModalRelevantMutation(
        records,
        MODAL_WATCH_SELECTOR,
        stack.map((entry) => entry.backdrop),
      )
    ) {
      scheduleSyncOpenModals();
    }
  });
  mo.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class', 'hidden', 'style', 'aria-hidden'],
  });

  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('keydown', onKeyDown, true);

  return () => {
    mo.disconnect();
    if (syncRafId !== null) {
      cancelAnimationFrame(syncRafId);
      syncRafId = null;
    }
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('keydown', onKeyDown, true);
  };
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

function createToastController(root: HTMLElement): (message: string, sub?: string) => void {
  const toastEl = document.createElement('div');
  toastEl.className = 'cgs-toast';
  toastEl.setAttribute('role', 'status');
  toastEl.setAttribute('aria-live', 'polite');
  toastEl.setAttribute('aria-atomic', 'true');
  root.appendChild(toastEl);

  let hideTimer: number | null = null;
  return (message: string, sub?: string) => {
    toastEl.innerHTML = '';
    const dot = document.createElement('span');
    dot.className = 'cgs-toast-dot';
    dot.setAttribute('aria-hidden', 'true');
    const mainSpan = document.createElement('span');
    mainSpan.className = 'cgs-toast-text';
    mainSpan.textContent = message;
    toastEl.append(dot, mainSpan);
    if (sub) {
      const subSpan = document.createElement('span');
      subSpan.className = 'cgs-toast-sub mono';
      subSpan.textContent = sub;
      toastEl.appendChild(subSpan);
    }

    toastEl.classList.add('visible');
    if (hideTimer !== null) window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      toastEl.classList.remove('visible');
      hideTimer = null;
    }, 2400);
  };
}

interface TauriDragPayload {
  paths?: string[];
}

interface TauriEventLike<T = unknown> {
  payload?: T;
}

interface TauriGlobalLike {
  event?: {
    listen?: (
      eventName: string,
      handler: (event: TauriEventLike<unknown>) => void,
    ) => Promise<() => void> | (() => void);
  };
}

interface GlobalDropRouteHandlers {
  onActivateWorkspace: (ws: WorkspaceId) => void;
  onRouteFitsFile: (file: File) => void;
  onRouteDs9RegionFile: (file: File) => void;
  onRouteSpectrumTableFile: (file: File) => void;
  onRouteNativeFitsPath: (fullPath: string) => void;
}

function installWindowHdf5DropOverlay(
  root: HTMLElement,
  ensureHdf5Modal: () => Promise<{ el: HTMLElement }>,
  showToast: (message: string, sub?: string) => void,
  handlers: GlobalDropRouteHandlers,
): () => void {
  const overlay = document.createElement('div');
  overlay.className = 'cgs-dnd-overlay';
  overlay.dataset.slot = 'window-dnd-overlay';
  overlay.setAttribute('role', 'region');
  overlay.setAttribute(
    'aria-label',
    'Drop astronomy data file (.fits, .fits.gz, .hdf5, .h5, .csv, .tsv, .reg)',
  );
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <div class="cgs-dnd-card">
      <div class="cgs-dnd-icon" aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 3v11"/>
          <path d="M7.5 9.5L12 14l4.5-4.5"/>
          <path d="M4 15.5v2.2A2.3 2.3 0 0 0 6.3 20h11.4a2.3 2.3 0 0 0 2.3-2.3v-2.2"/>
        </svg>
      </div>
      <div class="cgs-dnd-title">Drop FITS, HDF5, Spectrum Table, or DS9 Region</div>
      <div class="cgs-dnd-sub">
        Auto-routes to 2D Maps, Spectra, or 3D View workspace
      </div>
      <div class="cgs-dnd-badges mono">
        <span>.fits / .fits.gz</span>
        <span>.hdf5 / .h5</span>
        <span>.csv / .tsv</span>
        <span>.reg</span>
        <span>.npz / .npy</span>
      </div>
    </div>
  `;
  root.appendChild(overlay);

  let dragDepth = 0;
  let visible = false;

  const setVisible = (next: boolean) => {
    if (visible === next) return;
    visible = next;
    overlay.classList.toggle('visible', next);
    overlay.setAttribute('aria-hidden', String(!next));
  };

  const resetOverlay = () => {
    dragDepth = 0;
    setVisible(false);
  };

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
        const msg = err instanceof Error ? err.message : String(err);
        showToast('Failed to load HDF5 modal', msg);
      });
  };

  const loadNativePath = async (fullPath: string) => {
    const fileLabel = basenameOf(fullPath);
    uisfx.play('select');
    showToast('Loading simulation…', fileLabel);
    try {
      const res = await openNativeSnapshot(fullPath);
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
      showToast(`Loaded ${res.object.name}`, `${res.latencyMs.toFixed(1)} ms (Rust Engine)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      openHdf5ModalPrefilled(fullPath, `Failed to open dropped simulation: ${msg}`);
    }
  };

  const handleNativePaths = (paths: string[]) => {
    const cleaned = paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
    if (cleaned.length === 0) return;
    void import('./lib/fileDropRouter').then(({ pickPrimaryDroppedFile }) => {
      const primary = pickPrimaryDroppedFile(cleaned);
      if (!primary) return;
      const targetPath = cleaned.find((p) => basenameOf(p) === primary.filename) ?? cleaned[0];

      if (primary.category === 'fits') {
        handlers.onActivateWorkspace('fits');
        handlers.onRouteNativeFitsPath(targetPath);
        return;
      }
      if (primary.category === 'hdf5' || primary.category === 'numpy-volume') {
        handlers.onActivateWorkspace('cgm');
        void loadNativePath(targetPath);
        return;
      }
      if (primary.category === 'spectrum-table') {
        handlers.onActivateWorkspace('spectra');
        showToast('Routed to Spectra workspace', primary.filename);
        return;
      }
      if (primary.category === 'ds9-region') {
        handlers.onActivateWorkspace('fits');
        showToast('Routed to 2D Maps workspace', primary.filename);
        return;
      }
      uisfx.play('click');
      showToast('Drop a supported file (.fits, .hdf5, .h5, .csv, .tsv, .reg)', basenameOf(targetPath));
    });
  };

  const onDragEnter = (e: DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepth += 1;
    setVisible(true);
  };

  const onDragOver = (e: DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
    if (!visible) setVisible(true);
  };

  const onDragLeave = (e: DragEvent) => {
    if (!visible && dragDepth === 0) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 || e.relatedTarget === null) {
      resetOverlay();
    }
  };

  const onDrop = (e: DragEvent) => {
    const dt = e.dataTransfer;
    const files = Array.from(dt?.files ?? []);
    const dtNativePath = extractNativePathFromDrop(null, dt);
    const isFileDrop = hasDraggedFiles(e) || files.length > 0 || dtNativePath !== null;
    resetOverlay();
    if (!isFileDrop) return;

    e.preventDefault();
    e.stopPropagation();

    if (files.length === 0) {
      if (dtNativePath) {
        handleNativePaths([dtNativePath]);
      }
      return;
    }

    void import('./lib/fileDropRouter').then(({ classifyDroppedFile, pickPrimaryDroppedFile }) => {
      const primaryRoute = pickPrimaryDroppedFile(files.map((f) => f.name));
      const targetFile = primaryRoute
        ? files.find((f) => f.name === primaryRoute.filename) ?? files[0] ?? null
        : files[0] ?? null;
      const nativePath = extractNativePathFromDrop(targetFile, null) ?? dtNativePath;
      if (nativePath) {
        handleNativePaths([nativePath]);
        return;
      }
      if (!targetFile) return;

      const route = classifyDroppedFile(targetFile.name);
      if (!route.supported) {
        uisfx.play('click');
        showToast('Drop a supported file (.fits, .hdf5, .h5, .csv, .tsv, .reg)', targetFile.name);
        return;
      }

      if (route.category === 'fits') {
        uisfx.play('select');
        handlers.onActivateWorkspace('fits');
        handlers.onRouteFitsFile(targetFile);
      } else if (route.category === 'ds9-region') {
        uisfx.play('select');
        handlers.onActivateWorkspace('fits');
        handlers.onRouteDs9RegionFile(targetFile);
      } else if (route.category === 'spectrum-table') {
        uisfx.play('select');
        handlers.onActivateWorkspace('spectra');
        handlers.onRouteSpectrumTableFile(targetFile);
      } else {
        uisfx.play('popover-open');
        handlers.onActivateWorkspace('cgm');
        openHdf5ModalPrefilled(targetFile.name);
        showToast('Simulation file ready to load', targetFile.name);
      }
    });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && visible) {
      resetOverlay();
    }
  };

  window.addEventListener('dragenter', onDragEnter, true);
  window.addEventListener('dragover', onDragOver, true);
  window.addEventListener('dragleave', onDragLeave, true);
  window.addEventListener('drop', onDrop, true);
  window.addEventListener('dragend', resetOverlay, true);
  window.addEventListener('blur', resetOverlay);
  window.addEventListener('keydown', onKeyDown, true);

  // Optional Tauri v2/v1 desktop native file-drop event integration (no npm package required)
  const tauriBag: TauriListenerBag = { disposed: false, unlisteners: [] };
  const tauriListen = (window as unknown as { __TAURI__?: TauriGlobalLike }).__TAURI__?.event?.listen;
  if (typeof tauriListen === 'function') {
    const bindTauri = (eventName: string, handler: (ev: TauriEventLike<unknown>) => void) => {
      bindTauriEventSafe(tauriListen, eventName, handler, tauriBag);
    };

    bindTauri('tauri://drag-enter', () => setVisible(true));
    bindTauri('tauri://drag-over', () => setVisible(true));
    bindTauri('tauri://drag-leave', () => resetOverlay());
    bindTauri('tauri://drag-drop', (ev) => {
      resetOverlay();
      const payload = ev.payload as TauriDragPayload | string[] | undefined;
      const paths = Array.isArray(payload) ? payload : Array.isArray(payload?.paths) ? payload.paths : [];
      handleNativePaths(paths);
    });
    // Tauri v1 event aliases
    bindTauri('tauri://file-drop-hover', () => setVisible(true));
    bindTauri('tauri://file-drop-cancelled', () => resetOverlay());
    bindTauri('tauri://file-drop', (ev) => {
      resetOverlay();
      const paths = Array.isArray(ev.payload) ? (ev.payload as string[]) : [];
      handleNativePaths(paths);
    });
  }

  return () => {
    window.removeEventListener('dragenter', onDragEnter, true);
    window.removeEventListener('dragover', onDragOver, true);
    window.removeEventListener('dragleave', onDragLeave, true);
    window.removeEventListener('drop', onDrop, true);
    window.removeEventListener('dragend', resetOverlay, true);
    window.removeEventListener('blur', resetOverlay);
    window.removeEventListener('keydown', onKeyDown, true);
    disposeTauriListenerBag(tauriBag);
    overlay.remove();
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

function setActiveRightTab(spectraEl: HTMLElement, tab: SpectraViewMode): void {
  const target = spectraEl.querySelector<HTMLButtonElement>(`[data-view="${tab}"]`);
  if (target && !target.classList.contains('active')) {
    target.click();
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
    cloudyModel: cloudyModelSel?.value ?? 'c17-fg11',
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
  if (first) {
    store.selectObject(first);
  } else {
    store.patch({ activeScale: scale, suiteFilter: 'ALL' });
  }
}

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) return;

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
  let openHaloxToolkit = (): void => {};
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
  let openSmartToolkit = (_opts?: { popout?: boolean }): void => {};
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
  let openCambClassToolkit = (_opts?: { presetId?: string | null }): void => {};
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
  let openArchiveCollector = (): void => {};
  let openMacroRecorder = (_tab?: MacroPreviewTabId): void => {};
  let toggleMacroRecording = (): void => {};
  let openWorkflowWorkbench = (): void => {};
  let openScaleLadder = (_initialRungId?: string): void => {};
  let openProjectBundler = (_tab?: ProjectBundleTabId): void => {};
  let openLabsHub = (): void => {};
  let launchWorkflowById = (_workflowId: string, _stepIndex?: number): void => {};
  let activateWorkspace = (_ws: WorkspaceId, _opts?: { updateUrl?: boolean }): void => {};
  let popOutWorkspace = (_ws?: WorkspaceId): void => {};
  let popOutToolkit = (_toolkitId: string): void => {};
  let activateToolkitPopout = (_toolkitId: string | null, _opts?: { updateUrl?: boolean }): void => {};

  const openIonZoomFromHub = (): void => {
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
  let setUiMode: (mode: UiMode, opts?: { silentToast?: boolean }) => void = (mode) => {
    store.setUiMode(mode);
  };
  let statusBarRef: StatusBar | null = null;
  let fitsWorkspaceRef: import('./components/FitsWorkspace').FitsWorkspace | null = null;

  const openDocsPortal = (): void => {
    const theme = store.get().theme === 'light' ? 'light' : 'dark';
    const docsUrl = `/docs/?theme=${theme}`;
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
          popOutUrl: docsUrl,
        });
      })
      .catch(() => {
        window.open(docsUrl, '_blank', 'noopener,noreferrer');
      });
  };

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
    onSelectWorkspace: (ws) => activateWorkspace(ws),
  });
  const viewport = new Viewport3D();
  volumeDecodeClient.warmup();

  const initialWsForSpectra = workspaceRouter.getActive();
  const spectra = new SpectraPane({
    onIonFocusChange: (ionId) => {
      spectra.setAnalysisSelectedIon(ionId);
      statusBarRef?.setSpectraState({ activeIon: ionId });
    },
    onOpenExplainer: () => openSpectrumExplainer(),
    onClearSalsaSightlines: () => viewport.clearSalsaSightlines(),
    deferInitialCast:
      isPopoutSearch() || (initialWsForSpectra !== 'cgm' && initialWsForSpectra !== 'spectra'),
  });

  const header = new TopHeader({
    onRecenter: () => viewport.recenterCamera(),
    onExportCsv: () => spectra.exportCsv(),
    onSavePng: () => viewport.exportSnapshotPng(),
    onToggleHandsFree: () => viewport.toggleHandsFree(),
    onToggleAsk: () => toggleAskDrawer(),
    onOpenSettings: () => openSettingsModal(),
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
    onOpenTimeSeries: () => openTimeSeries(),
    onOpenRadioObservatory: () => openRadioObservatory(),
    onOpenMhdTopology: () => openMhdTopology(),
    onOpenDustPolarization: () => openDustPolarization(),
    onOpenFrbTomography: () => openFrbTomography(),
    onOpenMultiSimCompare: () => openMultiSimCompare(),
    onOpenVoigtLab: () => openVoigtLab(),
    onOpenUpstreamSpecPipeline: () => openUpstreamSpecPipeline(),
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
    onOpenWorkflowWorkbench: () => openWorkflowWorkbench(),
    onOpenScaleLadder: () => openScaleLadder(),
    onOpenProjectBundler: () => openProjectBundler(),
    onOpenLabsHub: () => openLabsHub(),
    onOpenIonZoom: () => openIonZoomFromHub(),
    onSetUiMode: (mode) => setUiMode(mode),
    onResetSplitRatio: () => split.resetRatio(),
    onSelectWorkspace: (ws) => activateWorkspace(ws),
    onPopOutWorkspace: (ws) => popOutWorkspace(ws),
  });

  const showToast = createToastController(root);
  const modalManager = new ModalManager();

  // Complete any pending OpenRouter OAuth PKCE redirect before lazy modals are created.
  void completePendingOpenRouterOAuth({
    apiBase: API_BASE,
    onNotify: (msg, sub) => showToast(msg, sub),
  });

  const copyShareableLink = async () => {
    const url = store.getShareableUrl();
    const hash = store.getShareableHash();
    const ok = await copyTextReliable(url);
    uisfx.play(ok ? 'select' : 'click');
    if (ok) {
      showToast('Copied workspace link', hash);
    } else {
      showToast('Deep-link ready in address bar', hash);
    }
  };

  const handleResize = () => {
    viewport.resize();
    spectra.resize();
  };

  setUiMode = (mode: UiMode, opts?: { silentToast?: boolean }) => {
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
          ? 'Full-bleed 3D universe discovery | Shift+E to switch'
          : 'Full astrophysics observatory restored | Shift+E to switch',
      );
    }
  };

  const explorerHud = new ExplorerHud({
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
    getActiveSpectra: () => spectra.getActiveSpectra(),
  });
  viewport.el.appendChild(explorerHud.el);

  const split = new SplitPane(viewport.el, spectra.el, handleResize);
  activityStore.setApiBase(API_BASE);
  const statusBar = new StatusBar({
    onSaveSnapshot: () => viewport.exportSnapshotPng(),
    onCycleProjectionAxis: (nextAxis) => {
      const axisSelect = fitsWorkspaceRef?.el.querySelector<HTMLSelectElement>(
        'select[data-slot="axis-select"], [data-fits-axis]',
      );
      if (axisSelect) {
        axisSelect.value = nextAxis.toLowerCase();
        axisSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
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
  });
  statusBarRef = statusBar;
  viewport.onTelemetry(({ fps, renderer }) => {
    statusBar.setTelemetry({ fps, renderer });
  });
  viewport.setTelemetrySubscribed(true, 'status-bar');
  let bgActivityDrawerLoaded = false;
  let bgActivityDrawerLoading = false;
  let bgActivityDrawerEl: HTMLElement | undefined;
  const ensureBgActivityDrawer = () => {
    if (bgActivityDrawerLoaded || bgActivityDrawerLoading) return;
    bgActivityDrawerLoading = true;
    void import('./components/BackgroundActivityDrawer')
      .then(({ BackgroundActivityDrawer }) => {
        const drawer = new BackgroundActivityDrawer(activityStore);
        drawer.attachTrigger(statusBar.getActivityTriggerEl());
        root.appendChild(drawer.el);
        bgActivityDrawerEl = drawer.el;
        bgActivityDrawerLoaded = true;
      })
      .catch((err: unknown) => {
        bgActivityDrawerLoading = false;
        const msg = err instanceof Error ? err.message : String(err);
        showToast('Failed to load background activity drawer', msg);
      });
  };
  const unsubBgActivityLazy = activityStore.subscribe((snap) => {
    if (snap.isOpen) {
      unsubBgActivityLazy();
      ensureBgActivityDrawer();
    }
  });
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
            store.patch({ hdf5ModalOpen: false, layoutMode: 'spectra' });
            spectra.loadExternalSalsaSpectrum(event.payload, { mode: 'spectra_only' });
            showToast(
              `Loaded TNG SALSA ${event.payload.sim} ${event.payload.ion}`,
              `${event.payload.instrument} | Ray #${event.payload.ray_index ?? '?'}`,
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
              entries.length > 0
                ? `${entries.length} rays overlaid in 3D | Ray #${event.payload.ray_index ?? '?'}`
                : `${event.payload.instrument} | Ray #${event.payload.ray_index ?? '?'}`,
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
      const inst = new m.HelpModal();
      if (!inst.updateEl.isConnected) {
        root.appendChild(inst.updateEl);
      }
      return inst;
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
        onPopOut: () => popOutToolkit('trident'),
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
        onPopOut: () => popOutToolkit('galapy'),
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
        onPopOut: () => popOutToolkit('galax'),
      }),
    lazyModalBase,
  );
  const haloxToolkitModal = createLazyModal(
    'haloxToolkit',
    () => import('./components/HaloxToolkitModal'),
    (m) =>
      new m.HaloxToolkitModal({
        onPopOut: () => popOutToolkit('halox'),
      }),
    lazyModalBase,
  );
  const dspsToolkitModal = createLazyModal(
    'dspsToolkit',
    () => import('./components/DspsToolkitModal'),
    (m) =>
      new m.DspsToolkitModal({
        onPopOut: () => popOutToolkit('dsps'),
      }),
    lazyModalBase,
  );
  const powderdayToolkitModal = createLazyModal(
    'powderdayToolkit',
    () => import('./components/PowderdayToolkitModal'),
    (m) =>
      new m.PowderdayToolkitModal({
        onPopOut: () => popOutToolkit('powderday'),
      }),
    lazyModalBase,
  );
  const grizliToolkitModal = createLazyModal(
    'grizliToolkit',
    () => import('./components/GrizliToolkitModal'),
    (m) =>
      new m.GrizliToolkitModal({
        onPopOut: () => popOutToolkit('grizli'),
      }),
    lazyModalBase,
  );
  const msaexpToolkitModal = createLazyModal(
    'msaexpToolkit',
    () => import('./components/MsaexpToolkitModal'),
    (m) =>
      new m.MsaexpToolkitModal({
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
        onPopOut: () => popOutToolkit('pyigm'),
      }),
    lazyModalBase,
  );
  const pianistpyToolkitModal = createLazyModal(
    'pianistpyToolkit',
    () => import('./components/PianistpyToolkitModal'),
    (m) =>
      new m.PianistpyToolkitModal({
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
        onInspectHotspot: (_hotspot, st) => {
          viewport.setAdaptiveLodState(st);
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
    (m) => new m.BagpipesToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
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
    (m) => new m.ProspectorToolkitModal({ onNotify: (msg, sub) => showToast(msg, sub) }),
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
  const perfHud = new PerfHud();
  const perfProfilerModal = createLazyModal(
    'perfProfiler',
    () => import('./components/PerfProfilerModal'),
    (m) =>
      new m.PerfProfilerModal({
        onToggleCompactHud: () => togglePerfHud(),
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
    lazyModalBase,
  );
  const roiBundlePanel = createLazyModal(
    'roiBundle',
    () => import('./components/RoiBundlePanel'),
    (m) =>
      new m.RoiBundlePanel({
        getActiveObject: () => store.get().activeObject,
        getEngineMode: () => store.get().engineMode,
        getHostedSightlines: () => spectra.getActiveAnalysisCatalogEntries(),
        getActiveSpectra: () => spectra.getActiveSpectra(),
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
  header.syncActivePreset(getActiveWorkspacePresetId());

  const getExportContext = (): ExportContext => {
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = unitToKpcFactor(obj.unit);
    const halfBoxPhys = obj.boxSize * 0.5;
    const bKpc = Math.max(0, st.ray.impactB * halfBoxPhys * toKpc);
    const rVirKpc = (obj.r200c ?? halfBoxPhys) * toKpc;
    const activeTab = getActiveRightTab(spectra.el);

    return {
      scale: st.activeScale,
      objectId: obj.id,
      galaxyLabel: obj.name,
      suite: obj.suite,
      bKpc,
      rVirKpc,
      redshift: obj.redshift,
      activeField: st.activeField,
      activeTab,
      theme: st.theme,
      rUV: st.spectraControls.rUV,
      snr: st.spectraControls.snr,
      azimuthDeg: st.ray.azimuthDeg,
      inclinationDeg: st.ray.inclinationDeg,
      capture3dDataUrl: () => viewport.captureFrameDataUrl(5000),
      captureRightCanvases: (themeOverride?: 'dark' | 'light') => {
        const curTab = getActiveRightTab(spectra.el);
        if (curTab === 'analysis') {
          const rendered = spectra.renderAnalysisExportCanvas(themeOverride);
          if (rendered && rendered.width > 0 && rendered.height > 0) {
            return [rendered];
          }
          return Array.from(spectra.el.querySelectorAll<HTMLCanvasElement>('.analysis-canvas')).filter(
            (c) => !c.hidden && c.width > 0 && c.height > 0,
          );
        }
        const rendered = spectra.renderExportCanvas(themeOverride);
        if (rendered && rendered.width > 0 && rendered.height > 0) {
          return [rendered];
        }
        const specCanvas = spectra.el.querySelector<HTMLCanvasElement>('.spectra-canvas');
        if (specCanvas && !specCanvas.hidden && specCanvas.width > 0 && specCanvas.height > 0) {
          return [specCanvas];
        }
        return [];
      },
      serializeSession: () => {
        const cur = store.get();
        const pinned = getPinnedRef();
        return {
          schema: 'cgs-session',
          schemaVersion: 1,
          scale: cur.activeScale,
          objectId: cur.activeObject.id,
          galaxyLabel: cur.activeObject.name,
          suite: cur.activeObject.suite,
          theme: cur.theme,
          layoutMode: cur.layoutMode,
          railCollapsed: cur.railCollapsed,
          splitRatio: Number(split.getRatio().toFixed(4)),
          activeTab: getActiveRightTab(spectra.el),
          ray: { ...cur.ray },
          selectedSightlineId: store.getSelectedSightlineId(),
          customRayActive: store.isCustomRayActive(),
          spectraControls: { ...cur.spectraControls },
          layers: { ...cur.layers },
          transfer: { ...cur.transfer },
          activeField: cur.activeField,
          renderMode: cur.renderMode,
          activeEmissionLine: cur.activeEmissionLine,
          favorites: readFavoriteIds(),
          analysis: readAnalysisSessionState(spectra.el),
          pinnedReference: pinned
            ? {
                id: pinned.id,
                label: pinned.label,
                suite: pinned.suite,
                scale: pinned.scale,
                bKpc: pinned.bKpc,
                rayLabel: pinned.rayLabel,
              }
            : null,
        };
      },
      getCatalogRows: () => spectra.getAnalysisCatalogExportRows(),
    };
  };

  const handleImportSession = async (session: Record<string, unknown>): Promise<void> => {
    const st = store.get();
    const patch: Partial<typeof st> = {};

    if (session.theme === 'dark' || session.theme === 'light') {
      patch.theme = session.theme as ThemeMode;
    }
    if (session.layoutMode === 'split' || session.layoutMode === '3d' || session.layoutMode === 'spectra') {
      patch.layoutMode = session.layoutMode as LayoutMode;
    }
    if (typeof session.railCollapsed === 'boolean') {
      patch.railCollapsed = session.railCollapsed;
    }
    if (Object.keys(patch).length > 0) {
      store.patch(patch);
    }

    if (typeof session.splitRatio === 'number' && Number.isFinite(session.splitRatio)) {
      const normalized = session.splitRatio > 1 ? session.splitRatio / 100 : session.splitRatio;
      split.setRatio(normalized, true);
    }

    if (Array.isArray(session.favorites)) {
      writeFavoriteIds(session.favorites.filter((x): x is string => typeof x === 'string'));
    }

    const allObjs = [...store.get().nativeSnapshots, ...CATALOG_OBJECTS];
    const reqObjId = typeof session.objectId === 'string' ? session.objectId.trim() : '';
    const reqScale =
      typeof session.scale === 'string' ? (session.scale.trim().toUpperCase() as ScaleId) : null;
    let targetObj = reqObjId
      ? allObjs.find((o) => o.id === reqObjId || o.rawId === reqObjId) ?? null
      : null;
    if (!targetObj && reqScale && (reqScale === 'ISM' || reqScale === 'CGM' || reqScale === 'ICM' || reqScale === 'IGM')) {
      targetObj = allObjs.find((o) => o.scale === reqScale) ?? null;
    }
    if (targetObj && targetObj.id !== store.get().activeObject.id) {
      store.selectObject(targetObj);
    }

    if (session.ray && typeof session.ray === 'object') {
      const r = session.ray as Record<string, unknown>;
      const impactB = Number(r.impactB);
      const azimuthDeg = Number(r.azimuthDeg);
      const inclinationDeg = Number(r.inclinationDeg);
      const rayPatch: Partial<typeof st.ray> = {};
      if (Number.isFinite(impactB)) rayPatch.impactB = impactB;
      if (Number.isFinite(azimuthDeg)) rayPatch.azimuthDeg = azimuthDeg;
      if (Number.isFinite(inclinationDeg)) rayPatch.inclinationDeg = inclinationDeg;

      const sid = typeof session.selectedSightlineId === 'string' ? session.selectedSightlineId : null;
      if (session.customRayActive === true) {
        store.updateRay({ ...rayPatch, custom: true });
      } else if (sid) {
        store.selectSightline(sid, rayPatch);
      } else if (Object.keys(rayPatch).length > 0) {
        store.updateRay(rayPatch);
      }
    }

    const safeSpectraControls = sanitizeSpectraControlsImport(session.spectraControls);
    if (Object.keys(safeSpectraControls).length > 0) {
      store.updateSpectraControls(safeSpectraControls);
    }
    const safeLayers = sanitizeLayersImport(session.layers);
    if (Object.keys(safeLayers).length > 0) {
      store.updateLayers(safeLayers);
    }
    const safeTransfer = sanitizeTransferImport(session.transfer);
    if (Object.keys(safeTransfer).length > 0) {
      store.updateTransfer(safeTransfer);
    }
    const safeRenderState = sanitizeSessionRenderState(session, EMISSION_LINE_MAP);
    if (Object.keys(safeRenderState).length > 0) {
      store.patch(safeRenderState);
    }

    const tabRaw = typeof session.activeTab === 'string' ? session.activeTab.toLowerCase() : '';
    if (tabRaw === 'analysis' || tabRaw === 'detectability' || tabRaw === 'spectra') {
      setActiveRightTab(spectra.el, tabRaw);
    }

    if (session.analysis && typeof session.analysis === 'object') {
      requestAnimationFrame(() => {
        applyAnalysisSessionState(spectra.el, session.analysis as Record<string, unknown>);
      });
    }

    const rawPinned = session.pinnedReference;
    if (rawPinned === null) {
      clearPinnedRef();
    } else if (rawPinned && typeof rawPinned === 'object') {
      const p = rawPinned as Record<string, unknown>;
      const refId = typeof p.id === 'string' ? p.id : '';
      const refObj = refId ? allObjs.find((o) => o.id === refId) ?? null : null;
      if (refObj) {
        const ref: PinnedComparisonRef = {
          id: refObj.id,
          label: typeof p.label === 'string' ? p.label : refObj.name,
          suite: typeof p.suite === 'string' ? p.suite : refObj.suite,
          scale: refObj.scale,
          bKpc: typeof p.bKpc === 'number' && Number.isFinite(p.bKpc) ? p.bKpc : 50,
          rayLabel: typeof p.rayLabel === 'string' ? p.rayLabel : undefined,
          catalog: [],
          spectrum: null,
          pinnedAt: Date.now(),
          unit: refObj.unit,
          object: { ...refObj },
        };
        setPinnedRef(ref);
        spectra.hydrateAnalysisCatalogForRef(ref, refObj);
      }
    }

    showToast('Restored research session', store.get().activeObject.name);
  };

  const exportModal = createLazyModal(
    'export',
    () => import('./components/ExportModal'),
    (m) =>
      new m.ExportModal({
        getContext: getExportContext,
        onImportSession: handleImportSession,
        onOpenFigureComposer: () => openFigureComposer(),
        onOpenVoInterop: (tab) => openVoInterop(tab),
      }),
    lazyModalBase,
  );

  const voInteropModal = createLazyModal(
    'voInterop',
    () => import('./components/VoInteropModal'),
    (m) =>
      new m.VoInteropModal({
        getContext: () => ({
          serializeSession: () => getExportContext().serializeSession(),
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
    if (changed) {
      const ready = await viewport.waitForReady(8000, signal);
      if (!ready) return false;
    }
    return !signal?.aborted;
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
        if (
          k.preset === 'face-on' ||
          k.preset === 'edge-on' ||
          k.preset === 'iso' ||
          k.preset === 'reset'
        ) {
          viewport.setCameraPreset(k.preset as CameraPreset);
        }
        if (typeof k.azimuth_deg === 'number' || typeof k.elevation_deg === 'number') {
          store.updateRay({
            ...(typeof k.azimuth_deg === 'number' && Number.isFinite(k.azimuth_deg)
              ? { azimuthDeg: k.azimuth_deg }
              : {}),
            ...(typeof k.elevation_deg === 'number' && Number.isFinite(k.elevation_deg)
              ? { inclinationDeg: 90 - k.elevation_deg }
              : {}),
          });
        }
        return { applied: true };
      }
      case 'set_rendering': {
        const renderMode =
          k.render_mode === 'absorption' ||
          k.render_mode === 'emission' ||
          k.render_mode === 'volume' ||
          k.render_mode === 'slice'
            ? k.render_mode
            : st.renderMode;
        store.patch({
          renderMode,
          activeField: k.field as FieldId,
          ...(k.emission_line
            ? { activeEmissionLine: k.emission_line as EmissionLineId }
            : {}),
        });
        if (k.colormap || typeof k.density_gain === 'number' || typeof k.gamma === 'number') {
          store.updateTransfer({
            ...(k.colormap ? { colormap: k.colormap as import('./types').ColormapId } : {}),
            ...(typeof k.density_gain === 'number' && Number.isFinite(k.density_gain)
              ? { densityGain: k.density_gain }
              : {}),
            ...(typeof k.gamma === 'number' && Number.isFinite(k.gamma)
              ? { gamma: k.gamma }
              : {}),
          });
        }
        return { applied: true };
      }
      case 'cast_sightline': {
        if (k.object_id) {
          const targetObj = findReplayObject(k.object_id);
          if (!targetObj) {
            return { applied: false, detail: `Object "${k.object_id}" not found` };
          }
          const ok = await selectAndAwaitObject(targetObj, signal);
          if (!ok) {
            return {
              applied: false,
              detail: signal?.aborted ? 'Cancelled' : `Object "${k.object_id}" failed to load`,
            };
          }
        }
        const obj = store.get().activeObject;
        const halfBoxKpc = Math.max(1e-3, obj.boxSize * 0.5 * unitToKpcFactor(obj.unit));
        const impactB = Number.isFinite(k.impact_kpc)
          ? Math.max(0, Math.min(0.95, k.impact_kpc / halfBoxKpc))
          : store.get().ray.impactB;
        store.updateRay({
          impactB,
          azimuthDeg: k.azimuth_deg,
          inclinationDeg: k.inclination_deg,
        });
        store.updateSpectraControls({
          rUV: k.resolving_power,
          uvLsf: k.lsf ?? undefined,
          snr: k.snr,
        });
        await spectra.castRay();
        return { applied: !signal?.aborted };
      }
      case 'fit_voigt_multiplet': {
        const velWin = Math.max(Math.abs(k.v_min_kms), Math.abs(k.v_max_kms));
        store.updateSpectraControls({
          rUV: k.resolving_power,
          snr: k.snr,
          ...(Number.isFinite(velWin) && velWin > 0 ? { velWindow: velWin } : {}),
        });
        openVoigtLab();
        return { applied: true, detail: k.ion };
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
        if (k.object_id) {
          const ok = await selectAndAwaitObject(findReplayObject(k.object_id), signal);
          if (!ok) {
            return {
              applied: false,
              detail: signal?.aborted ? 'Cancelled' : `Object "${k.object_id}" unavailable`,
            };
          }
        }
        openDiskIsmLab();
        return { applied: true };
      }
      case 'run_bayesian_absorber': {
        openBayesianLab();
        return { applied: true, detail: k.ion };
      }
      case 'run_outflow_analysis': {
        if (k.object_id) {
          const ok = await selectAndAwaitObject(findReplayObject(k.object_id), signal);
          if (!ok) {
            return {
              applied: false,
              detail: signal?.aborted ? 'Cancelled' : `Object "${k.object_id}" unavailable`,
            };
          }
        }
        openOutflowsLab();
        return { applied: true };
      }
      case 'run_dm_halo_fit': {
        if (k.object_id) {
          const ok = await selectAndAwaitObject(findReplayObject(k.object_id), signal);
          if (!ok) {
            return {
              applied: false,
              detail: signal?.aborted ? 'Cancelled' : `Object "${k.object_id}" unavailable`,
            };
          }
        }
        openDmHaloLab();
        return { applied: true, detail: k.profile_model };
      }
      case 'run_igm_p1d': {
        openIgmEor();
        return { applied: true };
      }
      case 'run_mhd_topology': {
        if (k.object_id) {
          const ok = await selectAndAwaitObject(findReplayObject(k.object_id), signal);
          if (!ok) {
            return {
              applied: false,
              detail: signal?.aborted ? 'Cancelled' : `Object "${k.object_id}" unavailable`,
            };
          }
        }
        openMhdTopology();
        return { applied: true };
      }
      case 'export_fits': {
        activateWorkspace('fits');
        return { applied: true, detail: k.output_path };
      }
      case 'export_votable': {
        openVoInterop(k.broadcast_samp ? 'samp' : 'votable');
        return { applied: true, detail: k.output_path };
      }
      case 'generate_bibtex': {
        openProjectBundler('reproducibility');
        return { applied: true, detail: k.suite };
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
      apiBase: API_BASE,
    };
  };

  const executeWorkflowStepAction = (actionId: WorkflowActionId): void => {
    if (store.get().uiMode !== 'research') {
      setUiMode('research', { silentToast: true });
    }
    switch (actionId) {
      case 'spectra': {
        modalManager.closeAll({ silent: true });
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
    void Promise.all([import('./state/workflowEngine'), ensureWorkflowStepperMounted()]).then(
      ([{ workflowEngine }]) => {
        workflowEngine.startWorkflow(workflow.id, clampedIdx);
      },
    );
    const step = workflow.steps[clampedIdx];
    if (!step) return;
    executeWorkflowStepAction(step.actionId);
    const cleanStepTitle = step.title.replace(/\$/g, '').replace(/\\mathrm\{([^}]*)\}/g, '$1').replace(/\\alpha/g, 'α');
    showToast(
      `Step ${clampedIdx + 1}/${workflow.steps.length}: ${cleanStepTitle}`,
      workflow.title,
    );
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
      explorerHud.selectLayer(expLayer);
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
      case 'colossus-studio':
        openColossusToolkit({ presetId: presetId ?? undefined });
        return true;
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
      case 'pluto':
        openAthenaToolkit({ presetId: presetId ?? null });
        return true;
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
        openHaloxToolkit();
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
        openSmartToolkit();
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
        openCambClassToolkit({ presetId: presetId ?? undefined });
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

  const captureCurrentProjectBundle = (): CgsProjectBundle => {
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = unitToKpcFactor(obj.unit);
    const halfBoxPhys = obj.boxSize * 0.5;
    const impactKpc = Math.max(0, Number((st.ray.impactB * halfBoxPhys * toKpc).toFixed(3)));
    const zoomKpc = Math.max(1e-6, Number((st.zoomHalfExtent * toKpc).toFixed(4)));
    const activeIons = spectra
      .getActiveSpectra()
      .filter((s) => Number.isFinite(s.logNTotal) && s.logNTotal > 0)
      .slice(0, 6)
      .map((s) => s.ionId.split('_')[0]);
    const ions = activeIons.length > 0 ? Array.from(new Set(activeIons)) : ['HI', 'MgII', 'OVI'];

    return {
      schema_version: '1.0',
      app_version: APP_VERSION,
      title: `${obj.name} (${obj.scale}) Session`,
      author: '',
      notes: `Captured from HaloSight v${APP_VERSION} in ${st.uiMode} mode.`,
      created_utc: new Date().toISOString(),
      ui_mode: st.uiMode,
      theme: st.theme,
      dataset: {
        id: obj.id,
        simulation_code: obj.suite,
        halo_id: obj.name,
        redshift: obj.redshift,
      },
      viewport: {
        layer: st.activeField,
        palette: st.transfer.colormap,
        stretch: 'log',
        azimuth_deg: Number(st.ray.azimuthDeg.toFixed(2)),
        elevation_deg: Number((90 - st.ray.inclinationDeg).toFixed(2)),
        zoom_kpc: zoomKpc,
        adaptive_svo_enabled: adaptiveLodModal.isOpen(),
      },
      sightline: {
        enabled: st.layers.sightline,
        impact_kpc: impactKpc,
        angle_deg: Number(st.ray.azimuthDeg.toFixed(2)),
        ions,
      },
      active_lab: null,
      tags: [obj.scale.toLowerCase(), obj.suite.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')].filter(Boolean),
      fingerprint: '',
    };
  };

  const applyProjectBundle = (bundle: CgsProjectBundle, opts?: { openLab?: boolean }) => {
    if (!bundle || typeof bundle !== 'object') return;
    const modeRaw = typeof bundle.ui_mode === 'string' ? bundle.ui_mode.trim().toLowerCase() : '';
    if (modeRaw === 'explorer' || modeRaw === 'research') {
      setUiMode(modeRaw, { silentToast: true });
    }
    const themeRaw = typeof bundle.theme === 'string' ? bundle.theme.trim().toLowerCase() : '';
    if (themeRaw === 'dark' || themeRaw === 'light') {
      store.patch({ theme: themeRaw as ThemeMode });
    }

    const dsId = typeof bundle.dataset?.id === 'string' ? bundle.dataset.id.trim() : '';
    if (dsId) {
      const allObjs = [...store.get().nativeSnapshots, ...CATALOG_OBJECTS];
      const targetObj =
        allObjs.find((o) => o.id === dsId) ??
        allObjs.find((o) => o.id.toLowerCase() === dsId.toLowerCase()) ??
        allObjs.find((o) => o.rawId?.toLowerCase() === dsId.toLowerCase()) ??
        null;
      if (targetObj && targetObj.id !== store.get().activeObject.id) {
        store.selectObject(targetObj);
      }
    }

    if (typeof bundle.viewport?.layer === 'string') {
      applyLayerFromParam(bundle.viewport.layer);
    }
    if (typeof bundle.viewport?.palette === 'string') {
      applyPaletteFromParam(bundle.viewport.palette);
    }

    const objNow = store.get().activeObject;
    const halfBoxKpc = Math.max(1e-6, objNow.boxSize * 0.5 * unitToKpcFactor(objNow.unit));
    const { sightlineEnabled, rayPatch } = sanitizeProjectBundleRay(bundle, halfBoxKpc);
    if (typeof sightlineEnabled === 'boolean') {
      store.updateLayers({ sightline: sightlineEnabled });
    }
    if (Object.keys(rayPatch).length > 0) {
      store.updateRay(rayPatch);
    }

    if (opts?.openLab && typeof bundle.active_lab?.lab_id === 'string' && bundle.active_lab.lab_id.trim()) {
      const labId = bundle.active_lab.lab_id;
      const presetId =
        typeof bundle.active_lab.preset_id === 'string' ? bundle.active_lab.preset_id : undefined;
      requestAnimationFrame(() => {
        openLabByDeepLinkId(labId, presetId);
      });
    }
  };

  const captureCurrentWorkspaceSession = (): WorkspaceSessionBundleV1 => {
    const st = store.get();
    const s = settingsStore.get();
    return captureWorkspaceSession({
      appVersion: APP_VERSION,
      activeObject: st.activeObject,
      workspaceTab: workspaceRouter.getActive(),
      layoutMode: st.layoutMode,
      swapPanes: st.swapPanes,
      theme: st.theme,
      themePreference: s.themePreference,
      accentTheme: s.accentTheme,
      iconStyle: s.iconStyle,
      brandLogo: s.brandLogo,
      sightlineEnabled: st.layers.sightline,
      ray: st.ray,
      colormap: st.transfer.colormap,
      activeField: st.activeField,
      backendModeByToolkit: s.backendModeByToolkit,
    });
  };

  const resolveSessionObject = (objectId: string): CosmicObject | null => {
    const clean = objectId.trim();
    if (!clean) return null;
    const allObjs = [...store.get().nativeSnapshots, ...CATALOG_OBJECTS];
    return (
      allObjs.find((o) => o.id === clean) ??
      allObjs.find((o) => o.id.toLowerCase() === clean.toLowerCase()) ??
      allObjs.find((o) => o.rawId?.toLowerCase() === clean.toLowerCase()) ??
      null
    );
  };

  const applyCurrentWorkspaceSession = async (
    session: WorkspaceSessionBundleV1,
  ): Promise<WorkspaceSessionRestoreSummary> => {
    if (!resolveSessionObject(session.object.id)) {
      try {
        await ensureFullCatalogLoaded();
      } catch {
        // Proceed with scale fallback if deferred catalog hydration fails.
      }
    }
    return applyWorkspaceSession(session, {
      resolveObject: resolveSessionObject,
      selectObject: (obj) => {
        if (obj.id !== store.get().activeObject.id) {
          store.selectObject(obj);
        }
      },
      setScale: (scale) => {
        const st = store.get();
        const fallbackObj = findFirstObjectForScale(scale, st.nativeSnapshots, CATALOG_OBJECTS);
        if (fallbackObj) {
          if (fallbackObj.id !== st.activeObject.id) {
            store.selectObject(fallbackObj);
          } else if (st.activeScale !== scale) {
            store.patch({ activeScale: scale, suiteFilter: 'ALL' });
          }
        } else {
          store.patch({ activeScale: scale, suiteFilter: 'ALL' });
        }
      },
      setWorkspaceTab: (tab) => {
        activateWorkspace(tab);
      },
      setLayoutMode: (layoutMode, swapPanes) => {
        const activeWs = workspaceRouter.getActive();
        const effectiveLayoutMode = activeWs === 'spectra' ? 'spectra' : layoutMode;
        if (effectiveLayoutMode !== 'spectra') {
          prevCgmLayoutMode = effectiveLayoutMode;
        }
        store.patch({
          layoutMode: effectiveLayoutMode,
          ...(typeof swapPanes === 'boolean' ? { swapPanes } : {}),
        });
      },
      setTheme: (theme, themePreference, accentTheme) => {
        store.patch({ theme });
        settingsStore.update({
          theme,
          themePreference: themePreference ?? theme,
          ...(accentTheme !== undefined ? { accentTheme } : {}),
        });
      },
      setIconAndLogoStyle: (iconStyle, brandLogo) => {
        settingsStore.update({ iconStyle, brandLogo });
      },
      setSightline: (sightline) => {
        store.updateLayers({ sightline: sightline.enabled });
        store.updateRay({
          impactB: sightline.impactB,
          azimuthDeg: sightline.azimuthDeg,
          inclinationDeg: sightline.inclinationDeg,
        });
      },
      setColormap: (colormap, activeField) => {
        if (activeField) {
          applyLayerFromParam(activeField);
        }
        applyPaletteFromParam(colormap);
      },
      setBackendModeOverrides: (overrides) => {
        settingsStore.update({ backendModeByToolkit: overrides });
      },
    });
  };

  const projectBundleModal = createLazyModal(
    'projectBundle',
    () => import('./components/ProjectBundleModal'),
    (m) =>
      new m.ProjectBundleModal({
        captureCurrentBundle: captureCurrentProjectBundle,
        applyProjectBundle,
        captureWorkspaceSession: captureCurrentWorkspaceSession,
        applyWorkspaceSession: applyCurrentWorkspaceSession,
        onCopyText: copyTextReliable,
        onNotify: (msg, sub) => showToast(msg, sub),
      }),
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

  const getAskContext = (): AskStudioContext => {
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = unitToKpcFactor(obj.unit);
    const halfBoxPhys = obj.boxSize * 0.5;
    const bKpc = Math.max(0, st.ray.impactB * halfBoxPhys * toKpc);
    const activeTab = getActiveRightTab(spectra.el);
    const topIons = spectra
      .getActiveSpectra()
      .filter((s) => Number.isFinite(s.logNTotal) && s.logNTotal > 0)
      .sort((a, b) => b.logNTotal - a.logNTotal)
      .slice(0, 8)
      .map((s) => ({
        name:
          (s.label || s.ionId)
            .replace(/\s+\d+(?:\.\d+)?(?:\s*Å)?$/u, '')
            .replace(/_.*$/, '')
            .trim() || s.ionId,
        logN: s.logNTotal,
      }));

    return {
      scale: st.activeScale,
      galaxyName: obj.name,
      suite: obj.suite,
      redshift: obj.redshift,
      bKpc,
      activeTab,
      topIons,
      sightlineId: store.getSelectedSightlineId(),
      azimuthDeg: st.ray.azimuthDeg,
      inclinationDeg: st.ray.inclinationDeg,
      activeField: st.activeField,
      renderMode: st.renderMode,
      mstar: obj.mstar,
      m200c: obj.m200c,
      r200c: obj.r200c,
      sfr: obj.sfr,
      nSightlines: obj.nRays,
      rUV: st.spectraControls.rUV,
      rEUV: st.spectraControls.rEUV,
      rXray: st.spectraControls.rXray,
      snr: st.spectraControls.snr,
      velWindow: st.spectraControls.velWindow,
    };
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
  const handleAskNavigate = (action: AskNavigateAction): void => {
    if (action.scale) {
      const upper = action.scale.trim().toUpperCase();
      if (upper === 'ISM' || upper === 'CGM' || upper === 'ICM' || upper === 'IGM') {
        jumpToScale(upper);
      }
    }
    if (action.tab) {
      const lower = action.tab.trim().toLowerCase();
      if (lower === 'spectra' || lower === 'analysis' || lower === 'detectability') {
        if (store.get().layoutMode === '3d') {
          store.patch({ layoutMode: 'split' });
        }
        setActiveRightTab(spectra.el, lower);
      }
    }
    if (action.openExplainer) {
      openSpectrumExplainer();
    }
  };

  const handleAskToolCall = async (
    name: string,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    const VALID_3D_FIELDS: ReadonlySet<string> = new Set([
      'nH',
      'T',
      'Z',
      'Pth',
      'K',
      'EM',
      'tcool',
      'Mach',
      'HI',
      'MgII',
      'CIV',
      'OVI',
      'NeVIII',
      'OVII',
      'OVIII',
    ]);
    const VORONOI_MULTIPHYSICS_FIELDS: ReadonlySet<string> = new Set([
      'Bmag',
      'PlasmaBeta',
      'ComptonY',
      'Ksz',
      'H2',
      'SFR',
      'ShockMach',
      'ShockDissipation',
      'RamPressureRatio',
    ]);
    const VALID_TF_PRESETS: ReadonlySet<string> = new Set([
      'ramp',
      'thor',
      'nelson16',
      'iso',
      'clouds',
    ]);

    if (name === 'open_lab') {
      const lab = typeof input.lab === 'string' ? input.lab.trim().toLowerCase() : '';
      const tabHint = typeof input.tab === 'string' ? input.tab.trim().toLowerCase() : undefined;
      switch (lab) {
        case 'disk_ism':
          openDiskIsmLab();
          return { ok: true, lab, opened: 'Disk & ISM HI/H2 Lab' };
        case 'multi_messenger':
          openMultiMessenger();
          return { ok: true, lab, opened: 'Multi-Messenger X-ray / SZ / FRB Lab' };
        case 'morph_env':
          openMorphEnv();
          return { ok: true, lab, opened: 'Optical Morphology & Cosmic Web Lab' };
        case 'ifu':
          openIfuViewer();
          return { ok: true, lab, opened: '3D FITS IFU Moment-Map Viewer' };
        case 'shocks_cavities':
          openShocksCavities();
          return { ok: true, lab, opened: 'Shocks, AGN Cavities & RPS Lab' };
        case 'radio':
          openRadioObservatory();
          return { ok: true, lab, opened: 'Radio / HI 21cm & Synchrotron Observatory' };
        case 'timeseries':
          openTimeSeries();
          return { ok: true, lab, opened: 'Time-Series Cosmic Evolution Studio' };
        case 'composer':
          openFigureComposer();
          return { ok: true, lab, opened: 'Publication Figure Composer' };
        case 'lensing':
          openLensingPhaseSpace();
          return { ok: true, lab, opened: 'Gravitational Lensing & Cluster Phase-Space Lab' };
        case 'voigt_lab':
          openVoigtLab();
          return { ok: true, lab, opened: 'Interactive Voigt Lab' };
        case 'jwst_alma':
          openJwstAlma();
          return { ok: true, lab, opened: 'JWST & ALMA Nebular / SED Observatory' };
        case 'cosmic_rays':
          openCosmicRays();
          return { ok: true, lab, opened: 'Cosmic Ray Transport & Non-Thermal Feedback Studio' };
        case 'multisim_compare':
          openMultiSimCompare();
          return { ok: true, lab, opened: 'Multi-Simulation Side-by-Side Comparator' };
        case 'remote_compute':
          openRemoteCompute();
          return { ok: true, lab, opened: 'Remote SSH & HPC Cluster Compute' };
        case 'universal_importer':
          openUniversalImporter();
          return { ok: true, lab, opened: 'Universal Multi-Code Simulation Importer' };
        case 'vo_interop': {
          const validVoTabs: ReadonlySet<VoInteropTabId> = new Set([
            'votable',
            'samp',
            'session',
            'bibtex',
          ]);
          const voTab: VoInteropTabId =
            tabHint && validVoTabs.has(tabHint as VoInteropTabId)
              ? (tabHint as VoInteropTabId)
              : 'votable';
          openVoInterop(voTab);
          return { ok: true, lab, tab: voTab, opened: 'Virtual Observatory Interoperability' };
        }
        case 'settings':
          openSettingsModal();
          return { ok: true, lab, opened: 'Studio Settings' };
        case 'scaling_explorer': {
          const mode = tabHint === 'supplementary' ? 'supplementary' : 'atlas';
          openScalingExplorer(mode);
          return { ok: true, lab, mode, opened: 'Catalog Scaling Explorer' };
        }
        case 'merger_history':
          openMergerHistory();
          return { ok: true, lab, opened: 'Cosmic History & Merger Tree' };
        case 'notebook_console':
        case 'python_console':
        case 'jupyter':
          toggleNotebookConsole(tabHint);
          return { ok: true, lab, opened: 'Live Python & Jupyter Console' };
        case 'starforge':
        case 'starforge_gmc':
          openStarforgeGmc();
          return { ok: true, lab, opened: 'STARFORGE Sub-pc GMC & Star Formation Lab' };
        case 'ml_phase_space':
          openMlPhaseSpace();
          return { ok: true, lab, opened: 'ML Phase-Space & Bayesian Anomaly Studio' };
        default:
          return { ok: false, error: `Unknown studio lab '${lab}'` };
      }
    }

    if (name === 'get_page_state') {
      const ctx = getAskContext();
      return { ok: true, state: ctx };
    }

    if (name === 'set_view') {
      const tab = typeof input.tab === 'string' ? input.tab.trim().toLowerCase() : 'spectra';
      if (tab === '3d') {
        store.patch({ layoutMode: '3d' });
        return { ok: true, tab: '3d', layoutMode: '3d' };
      }
      if (store.get().layoutMode === '3d') {
        store.patch({ layoutMode: 'split' });
      }
      if (tab === 'analysis' || tab === 'detectability' || tab === 'spectra') {
        setActiveRightTab(spectra.el, tab);
      } else {
        setActiveRightTab(spectra.el, 'spectra');
      }
      return { ok: true, tab: getActiveRightTab(spectra.el), layoutMode: store.get().layoutMode };
    }

    if (name === 'show_3d') {
      if (store.get().layoutMode === 'spectra') {
        store.patch({ layoutMode: 'split' });
      }
      const applied: Record<string, unknown> = {};
      if (typeof input.emission_line === 'string') {
        const lineId = input.emission_line.trim() as EmissionLineId;
        if (lineId in EMISSION_LINE_MAP) {
          store.patch({ renderMode: 'emission', activeEmissionLine: lineId });
          applied.emission_line = lineId;
          applied.mode = 'emission';
        } else {
          applied.emission_line_note = `Unknown emission line '${lineId}'`;
        }
      }
      if (typeof input.species === 'string') {
        const sp = input.species.trim();
        if (VALID_3D_FIELDS.has(sp)) {
          store.patch({ activeField: sp as FieldId });
          applied.species = sp;
        } else if (VORONOI_MULTIPHYSICS_FIELDS.has(sp)) {
          // Local Voronoi/MHD/SZ/shock fields can also be inspected via local HDF5 Voronoi render or dedicated labs
          applied.species = sp;
          applied.species_scope = 'voronoi-multiphysics';
          applied.species_note =
            `${sp} is supported in local Voronoi 3D snapshots and dedicated multi-messenger/shocks/disk labs; keeping clipmap field ${store.get().activeField}.`;
        } else {
          applied.species_note = `${sp} is not a native 3D volume field; keeping ${store.get().activeField}`;
        }
      }
      if (typeof input.tf === 'string' && VALID_TF_PRESETS.has(input.tf)) {
        store.applyTransferPreset(input.tf as TransferPresetId);
        store.patch({ renderMode: 'volume' });
        applied.tf = input.tf;
        applied.mode = 'volume';
      } else if (input.mode === 'volume') {
        store.patch({ renderMode: 'volume' });
        applied.mode = 'volume';
      } else if (input.mode === 'integral') {
        store.patch({ renderMode: 'absorption' });
        applied.mode = 'absorption';
      } else if (input.mode === 'emission') {
        store.patch({ renderMode: 'emission' });
        applied.mode = 'emission';
      } else if (input.mode === 'slice') {
        store.patch({ renderMode: 'slice' });
        applied.mode = 'slice';
      }
      if (typeof input.preset === 'string') {
        const presetMap: Record<string, CameraPreset> = {
          'face-on': 'face-on',
          'edge-on': 'edge-on',
          sightline: 'iso',
        };
        const mapped = presetMap[input.preset];
        if (mapped) {
          viewport.setCameraPreset(mapped);
          applied.preset = input.preset;
        }
      }
      return {
        ok: true,
        ...applied,
        activeField: store.get().activeField,
        renderMode: store.get().renderMode,
        activeEmissionLine: store.get().activeEmissionLine,
      };
    }

    if (name === 'list_galaxies') {
      const all = [...store.get().nativeSnapshots, ...CATALOG_OBJECTS];
      let rows = all.slice();
      if (typeof input.sim === 'string' && input.sim.trim()) {
        const simLower = input.sim.trim().toLowerCase();
        rows = rows.filter((o) => {
          const suiteLower = o.suite.toLowerCase();
          return (
            suiteLower.includes(simLower) ||
            (simLower === 'fire-2' && suiteLower.includes('fire')) ||
            (simLower === 'tng-cluster' && suiteLower.includes('cluster'))
          );
        });
      }
      if (typeof input.scale === 'string' && input.scale.trim()) {
        const scaleUpper = input.scale.trim().toUpperCase();
        rows = rows.filter((o) => o.scale.toUpperCase() === scaleUpper);
      }
      if (typeof input.central === 'boolean') {
        rows = rows.filter((o) => o.central === input.central);
      }
      if (typeof input.logMstar_min === 'number') {
        rows = rows.filter((o) => typeof o.mstar === 'number' && o.mstar >= (input.logMstar_min as number));
      }
      if (typeof input.logMstar_max === 'number') {
        rows = rows.filter((o) => typeof o.mstar === 'number' && o.mstar <= (input.logMstar_max as number));
      }
      if (typeof input.logM200c_min === 'number') {
        rows = rows.filter((o) => typeof o.m200c === 'number' && o.m200c >= (input.logM200c_min as number));
      }
      if (typeof input.logM200c_max === 'number') {
        rows = rows.filter((o) => typeof o.m200c === 'number' && o.m200c <= (input.logM200c_max as number));
      }
      if (typeof input.sfr_min === 'number') {
        rows = rows.filter((o) => typeof o.sfr === 'number' && o.sfr >= (input.sfr_min as number));
      }
      if (typeof input.sfr_max === 'number') {
        rows = rows.filter((o) => typeof o.sfr === 'number' && o.sfr <= (input.sfr_max as number));
      }
      if (typeof input.query === 'string' && input.query.trim()) {
        const tokens = input.query.trim().toLowerCase().split(/\s+/);
        rows = rows.filter((o) => {
          const hay = `${o.id} ${o.rawId ?? ''} ${o.name} ${o.suite} ${o.scale}`.toLowerCase();
          return tokens.every((tok) => hay.includes(tok));
        });
      }
      const sortKey = typeof input.sort === 'string' ? input.sort : 'Mstar';
      const asc = input.order === 'asc';
      rows.sort((a, b) => {
        if (sortKey === 'id') {
          return asc ? a.id.localeCompare(b.id) : b.id.localeCompare(a.id);
        }
        const av =
          sortKey === 'M200c'
            ? (a.m200c ?? -Infinity)
            : sortKey === 'SFR'
              ? (a.sfr ?? -Infinity)
              : (a.mstar ?? -Infinity);
        const bv =
          sortKey === 'M200c'
            ? (b.m200c ?? -Infinity)
            : sortKey === 'SFR'
              ? (b.sfr ?? -Infinity)
              : (b.mstar ?? -Infinity);
        return asc ? av - bv : bv - av;
      });
      const limit =
        typeof input.limit === 'number' && Number.isFinite(input.limit)
          ? Math.max(1, Math.min(20, Math.trunc(input.limit)))
          : 10;
      return {
        ok: true,
        total_matched: rows.length,
        galaxies: rows.slice(0, limit).map((o) => ({
          id: o.rawId ?? o.id,
          name: o.name,
          scale: o.scale,
          suite: o.suite,
          logMstar: o.mstar ?? null,
          logM200c: o.m200c ?? null,
          R200c_kpc: o.r200c ?? null,
          SFR: o.sfr ?? null,
          n_sightlines: o.nRays ?? null,
        })),
      };
    }

    if (name === 'select_galaxy') {
      const needle = String(input.id ?? '').trim();
      const needleLower = needle.toLowerCase();
      const all = [...store.get().nativeSnapshots, ...CATALOG_OBJECTS];
      const found =
        all.find((o) => o.id === needle || o.rawId === needle) ??
        all.find(
          (o) =>
            o.id.toLowerCase() === needleLower ||
            o.rawId?.toLowerCase() === needleLower ||
            o.name.toLowerCase() === needleLower ||
            o.name.toLowerCase().includes(needleLower),
        ) ??
        null;
      if (!found) {
        return { ok: false, error: `Galaxy or object '${needle}' not found in studio catalog` };
      }
      store.selectObject(found);
      showToast('Assistant selected target', `${found.name} (${found.suite})`);
      return {
        ok: true,
        galaxy: {
          id: found.rawId ?? found.id,
          name: found.name,
          scale: found.scale,
          suite: found.suite,
          redshift: found.redshift,
          logMstar: found.mstar ?? null,
          logM200c: found.m200c ?? null,
          R200c_kpc: found.r200c ?? null,
          SFR: found.sfr ?? null,
          n_sightlines: found.nRays ?? null,
        },
        sightline: store.getSelectedSightlineId(),
      };
    }

    if (name === 'search_sightlines') {
      const q = (input.query ?? {}) as Record<string, unknown>;
      const ion = typeof q.ion === 'string' ? q.ion.trim() : 'OVI';
      const entries = spectra.getActiveAnalysisCatalogEntries();
      if (entries.length === 0) {
        return {
          ok: true,
          ion,
          matches: [],
          note: 'No hosted sightline catalog is loaded for the current object yet.',
        };
      }
      let filtered = entries.map((e) => {
        const logN =
          (typeof e.logN?.[ion] === 'number' && Number.isFinite(e.logN[ion])
            ? e.logN[ion]
            : undefined) ??
          (typeof e.logN_aod?.[ion] === 'number' && Number.isFinite(e.logN_aod[ion])
            ? e.logN_aod[ion]
            : undefined);
        return {
          id: e.id,
          b_kpc: e.b_kpc,
          orientation: e.orientation ?? 'random',
          logN: logN ?? null,
        };
      });
      if (typeof q.logN_min === 'number') {
        filtered = filtered.filter((r) => r.logN !== null && r.logN >= (q.logN_min as number));
      }
      if (typeof q.logN_max === 'number') {
        filtered = filtered.filter((r) => r.logN !== null && r.logN <= (q.logN_max as number));
      }
      if (Array.isArray(q.b_kpc) && q.b_kpc.length === 2) {
        const [bLo, bHi] = q.b_kpc.map(Number);
        filtered = filtered.filter((r) => r.b_kpc >= bLo && r.b_kpc <= bHi);
      }
      if (typeof q.orientation === 'string' && q.orientation.trim()) {
        const ori = q.orientation.trim().toLowerCase();
        filtered = filtered.filter((r) => r.orientation.toLowerCase() === ori);
      }
      const sortMode = typeof q.sort === 'string' ? q.sort : 'score';
      if (sortMode === 'b_kpc') {
        filtered.sort((a, b) => a.b_kpc - b.b_kpc);
      } else {
        filtered.sort((a, b) => (b.logN ?? -Infinity) - (a.logN ?? -Infinity));
      }
      const limit =
        typeof q.limit === 'number' && Number.isFinite(q.limit)
          ? Math.max(1, Math.min(15, Math.trunc(q.limit)))
          : 8;
      return {
        ok: true,
        ion,
        total_matched: filtered.length,
        matches: filtered.slice(0, limit),
      };
    }

    if (name === 'select_sightline') {
      const sid = typeof input.id === 'string' ? input.id.trim() : '';
      if (!sid) return { ok: false, error: 'Missing sightline id' };
      spectra.selectHostedSightline({ sid }, { dispatchEvent: true });
      return { ok: true, id: sid, selected: store.getSelectedSightlineId() };
    }

    if (name === 'set_instrument') {
      const patch: Partial<ReturnType<typeof store.get>['spectraControls']> = {};
      if (input.R && typeof input.R === 'object') {
        const rObj = input.R as Record<string, unknown>;
        const firstNum = (v: unknown): number | undefined => {
          if (typeof v === 'number' && Number.isFinite(v)) return v;
          if (Array.isArray(v) && typeof v[0] === 'number' && Number.isFinite(v[0])) return v[0];
          return undefined;
        };
        const uv = firstNum(rObj.uv);
        const euv = firstNum(rObj.euv);
        const xray = firstNum(rObj.xray);
        if (uv !== undefined) patch.rUV = uv;
        if (euv !== undefined) patch.rEUV = euv;
        if (xray !== undefined) patch.rXray = xray;
      }
      if (typeof input.snr === 'number' && Number.isFinite(input.snr)) {
        patch.snr = input.snr;
      } else if (Array.isArray(input.snr) && typeof input.snr[0] === 'number') {
        patch.snr = input.snr[0];
      }
      if (typeof input.vhw === 'number' && Number.isFinite(input.vhw)) {
        patch.velWindow = input.vhw;
      }
      if (typeof input.fit === 'boolean') {
        patch.showVoigtFit = input.fit;
      }
      if (Object.keys(patch).length > 0) {
        store.updateSpectraControls(patch);
      }
      return { ok: true, spectraControls: store.get().spectraControls };
    }

    if (name === 'request_sightline') {
      const st = store.get();
      const obj = st.activeObject;
      const toKpc = unitToKpcFactor(obj.unit);
      const halfBoxKpc = Math.max(1e-3, obj.boxSize * 0.5 * toKpc);
      const bKpc = typeof input.b_kpc === 'number' && Number.isFinite(input.b_kpc) ? input.b_kpc : 50;
      const az =
        typeof input.azimuth_deg === 'number' && Number.isFinite(input.azimuth_deg)
          ? input.azimuth_deg
          : st.ray.azimuthDeg;
      const inc =
        input.orientation === 'face-on' ? 10 : input.orientation === 'edge-on' ? 88 : st.ray.inclinationDeg;
      const impactB = Math.max(0, Math.min(0.95, bKpc / halfBoxKpc));
      store.updateRay({ impactB, azimuthDeg: az, inclinationDeg: inc });
      return {
        ok: true,
        b_kpc: Number((impactB * halfBoxKpc).toFixed(2)),
        azimuth_deg: az,
        inclination_deg: inc,
      };
    }

    return { ok: false, error: `Tool '${name}' is not supported in this HaloSight view.` };
  };

  const agentDashboardModal = createLazyModal(
    'agentDashboard',
    () => import('./components/AgentDashboardModal'),
    (m) =>
      new m.AgentDashboardModal({
        apiBase: API_BASE,
        onNotify: (title, sub) => showToast(title, sub),
      }),
    lazyModalBase,
  );

  const askDrawer = createLazyModal(
    'askDrawer',
    () => import('./components/AskChatDrawer'),
    (m) =>
      new m.AskChatDrawer({
        getContext: getAskContext,
        onNavigate: handleAskNavigate,
        onToolCall: handleAskToolCall,
        onOpenWorkspace: () => {
          void agentDashboardModal.open();
        },
        apiBase: API_BASE,
        onClose: () => {
          header.setAskOpen(false);
        },
      }),
    lazyModalBase,
  );

  const notebookConsoleDrawer = createLazyModal(
    'notebookConsole',
    () => import('./components/NotebookConsoleDrawer'),
    (m) =>
      new m.NotebookConsoleDrawer({
        getContext: () => {
          const ctx = getAskContext();
          const st = store.get();
          return {
            object_id: st.activeObject.id,
            object_name: ctx.galaxyName,
            scale: ctx.scale,
            suite: ctx.suite,
            redshift: ctx.redshift,
            b_kpc: ctx.bKpc,
            sightline_id: ctx.sightlineId ?? null,
            active_field: ctx.activeField,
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
    id: 'update',
    get el() {
      return helpModal.getInstance()?.updateEl;
    },
    isOpen: () => store.get().updateModalOpen,
    close: (opts) => {
      if (!store.get().updateModalOpen) return;
      if (!opts?.silent) uisfx.play('popover-close');
      store.patch({ updateModalOpen: false });
    },
  });
  modalManager.register({
    id: 'bgActivity',
    get el() {
      return bgActivityDrawerEl;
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

  openHaloxToolkit = () => {
    void haloxToolkitModal.open();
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

  openSmartToolkit = (opts?: { popout?: boolean }) => {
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

  openCambClassToolkit = (opts?: { presetId?: string | null }) => {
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
    void voigtLabModal.open('demo_cos_ovi');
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
    void import('./state/workflowEngine').then(({ getWorkflowById, workflowEngine }) => {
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
        redshift: obj.redshift,
        ...(state.spectraControls.uvLsf ? { lsf: state.spectraControls.uvLsf } : {}),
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
      } else if (entry.scale !== st.activeScale) {
        jumpToScale(entry.scale);
      }
      if (typeof entry.sightlineIdx === 'number' && Number.isFinite(entry.sightlineIdx)) {
        spectra.selectHostedSightline({ index: entry.sightlineIdx }, { dispatchEvent: false });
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
    undoStack.push({
      scale: extra?.scale ?? st.activeScale,
      objectId: extra?.objectId ?? st.activeObject.id,
      objectLabel: extra?.objectLabel ?? st.activeObject.name,
      sightlineIdx: extra?.sightlineIdx,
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
        } else if (snap.scale !== st.activeScale) {
          jumpToScale(snap.scale);
        }
        if (snap.splitMode !== store.get().layoutMode) {
          store.patch({ layoutMode: snap.splitMode });
        }
        if (snap.rightTab !== getActiveRightTab(spectra.el)) {
          setActiveRightTab(spectra.el, snap.rightTab);
        }
        if (typeof snap.sightlineIdx === 'number' && Number.isFinite(snap.sightlineIdx)) {
          spectra.selectHostedSightline({ index: snap.sightlineIdx }, { dispatchEvent: false });
        } else if (snap.sightlineId) {
          spectra.selectHostedSightline({ sid: snap.sightlineId }, { dispatchEvent: false });
        }
      });
    });
    uisfx.play('select');
    const prefix = kind === 'undo' ? 'Undid' : 'Redid';
    showToast(`${prefix} -> ${snap.objectLabel}`, `${snap.scale} | ${snap.rightTab} | ${snap.splitMode}`);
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
        if (preset.preferredScale && preset.preferredScale !== st.activeScale) {
          jumpToScale(preset.preferredScale);
        }
        const patch: Partial<typeof st> = {
          layoutMode: preset.layoutMode,
          theme: preset.theme,
          railCollapsed: preset.railCollapsed,
        };
        if (preset.activeField) patch.activeField = preset.activeField;
        if (typeof preset.autoOrbit === 'boolean') patch.autoOrbit = preset.autoOrbit;
        store.patch(patch);
        if (preset.layoutMode === 'split') {
          split.setRatio(preset.splitRatio, true);
        }
        setActiveRightTab(spectra.el, preset.rightTab);
        lastCameraPreset = preset.cameraPreset;
        viewport.setCameraPreset(preset.cameraPreset);
        setActiveWorkspacePresetId(preset.id);
        header.syncActivePreset(preset.id);
      })
      .then(() => {
        pushCurrentUndoSnapshot({
          rightTab: preset.rightTab,
          splitMode: preset.layoutMode,
        });
      });
    showToast(`Workspace: ${preset.name}`, `${preset.layoutMode} | ${preset.rightTab} | ${preset.theme}`);
  };

  saveCurrentWorkspaceLayout = () => {
    const st = store.get();
    const curTab = getActiveRightTab(spectra.el);
    const saved = saveCustomWorkspacePreset({
      name: `Saved ${st.activeScale} (${curTab})`,
      description: `${st.layoutMode} (${Math.round(split.getRatio() * 100)}%) | ${curTab} | ${st.theme} | ${lastCameraPreset}`,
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
    header.syncActivePreset(saved.id);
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

  const togglePerfHud = () => {
    const next = perfHud.toggle();
    uisfx.play(next ? 'toggle-on' : 'toggle-off');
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
      next === 'voronoi' ? 'Exact Voronoi Inspector' : '60 FPS Adaptive Clipmap',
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
        inst.setHostedSightlines(spectra.getActiveAnalysisCatalogEntries());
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
        ? 'Ionization Grid: FG20 approx.'
        : 'Ionization Grid: CLOUDY c17.03 / FG11',
      model === 'c23-fg20' ? 'c17.03 + offsets' : 'THOR / IllustrisTNG baseline',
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
      inst.setHostedSightlines(spectra.getActiveAnalysisCatalogEntries());
      inst.setRoiBox(payload, { openPanel: true });
    });
    uisfx.play('popover-open');
    showToast(
      'ROI Probe updated',
      `${wSpan.toFixed(0)} × ${hSpan.toFixed(0)} ${obj.unit}`,
    );
  };

  const copy12IonLatexTable = () => {
    void spectra.copyLatexTable().then(() => {
      showToast('Copied LaTeX kinematics table', store.get().activeObject.name);
    });
  };

  const copyCitationsBibtex = () => {
    const snap = store.get();
    void import('./data/literatureRegistry').then(({ buildContextCitationsBibtex }) => {
      const bibtex = buildContextCitationsBibtex({
        suite: snap.activeObject.suite,
        scale: snap.activeObject.scale,
      });
      return copyTextToClipboard(bibtex).then(() => {
        showToast('Copied verified NASA ADS BibTeX', snap.activeObject.name);
      });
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
          const msg = err instanceof Error ? err.message : String(err);
          showToast('Failed to load command palette', msg);
          throw err;
        });
    }
    return palettePromise;
  };

  store.subscribe((st, changed) => {
    if (changed.has('paletteOpen') && st.paletteOpen) {
      void ensurePaletteLoaded();
    }
  });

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
      activateWorkspace('cgm');
      store.setUiMode('explorer');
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
      void ensureFloatingWindowManager().then(
        ({ floatingWindowManager, openFloatingToolkitWindow }) => {
          openFloatingToolkitWindow(toolkitId, floatingWindowManager, {
            onOpenBackendSettings: () => openSettingsModal('scientific_backends'),
          });
        },
      );
    },
    onOpenBackendSettings: () => {
      openSettingsModal('scientific_backends');
    },
    onOpenToolkit: (toolkitId: string) => {
      void import('./lib/toolkitRegistry').then(({ getToolkitById }) => {
        const spec = getToolkitById(toolkitId);
        if (spec?.deepLinkLabId && openLabByDeepLinkId(spec.deepLinkLabId)) {
          return;
        }
        activateToolkitPopout(toolkitId);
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

  window.addEventListener('cgs:local-survey-ready', (ev) => {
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
    roiBundlePanel.getInstance()?.setHostedSightlines(detail.entries);
    const nRays = detail.nRays ?? detail.entries.length;
    const ms = detail.elapsedMs ?? 0;
    const timeStr = ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)}s`;
    const modelTag = detail.model ?? 'c17-fg11';
    showToast(`Cast ${nRays} SALSA survey rays`, `${timeStr} (${modelTag})`);
  });

  window.addEventListener('cgs:local-survey-error', (ev) => {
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
    const themeBtn = headerRight.querySelector('[data-action="toggle-theme"]');
    if (themeBtn) {
      headerRight.insertBefore(exportBtn, themeBtn);
    } else {
      headerRight.appendChild(exportBtn);
    }
  }

  // Inject Publication Figure Export, Session & Copy Shareable Link into File dropdown
  const fileMenu = header.el.querySelector<HTMLElement>('[data-dropdown="file"]');
  if (fileMenu) {
    const divider = fileMenu.querySelector('.menu-divider');
    const insertIntoFileMenu = (el: HTMLElement) => {
      if (divider) {
        fileMenu.insertBefore(el, divider);
      } else {
        fileMenu.appendChild(el);
      }
    };

    if (!fileMenu.querySelector('[data-cmd="export-figure"]')) {
      const figBtn = document.createElement('button');
      figBtn.type = 'button';
      figBtn.className = 'menu-option';
      figBtn.setAttribute('role', 'menuitem');
      figBtn.dataset.cmd = 'export-figure';
      figBtn.innerHTML = `
        <span>Export Publication Figure…</span>
        <span class="menu-kbd">⌘⇧E</span>
      `;
      figBtn.addEventListener('click', () => openExportStudio('figure'));
      insertIntoFileMenu(figBtn);
    }

    if (!fileMenu.querySelector('[data-cmd="export-session"]')) {
      const sessBtn = document.createElement('button');
      sessBtn.type = 'button';
      sessBtn.className = 'menu-option';
      sessBtn.setAttribute('role', 'menuitem');
      sessBtn.dataset.cmd = 'export-session';
      sessBtn.innerHTML = `
        <span>Save / Load Research Session…</span>
        <span class="menu-kbd">⌘S</span>
      `;
      sessBtn.addEventListener('click', () => openExportStudio('session'));
      insertIntoFileMenu(sessBtn);
    }

    if (!fileMenu.querySelector('[data-cmd="copy-link"]')) {
      const copyLinkBtn = document.createElement('button');
      copyLinkBtn.type = 'button';
      copyLinkBtn.className = 'menu-option';
      copyLinkBtn.setAttribute('role', 'menuitem');
      copyLinkBtn.dataset.cmd = 'copy-link';
      copyLinkBtn.innerHTML = `
        <span>Copy Link (Shareable URL)</span>
        <span class="menu-kbd">L</span>
      `;
      copyLinkBtn.addEventListener('click', () => {
        void copyShareableLink();
      });
      insertIntoFileMenu(copyLinkBtn);
    }
  }

  // Inject Keyboard Shortcuts (?) item into Help dropdown
  const helpMenu = header.el.querySelector<HTMLElement>('[data-dropdown="help"]');
  if (helpMenu && !helpMenu.querySelector('[data-action="open-shortcuts"]')) {
    const shortcutsBtn = document.createElement('button');
    shortcutsBtn.type = 'button';
    shortcutsBtn.className = 'menu-option';
    shortcutsBtn.setAttribute('role', 'menuitem');
    shortcutsBtn.dataset.action = 'open-shortcuts';
    shortcutsBtn.innerHTML = `
      <span>Keyboard Shortcuts</span>
      <span class="menu-kbd">?</span>
    `;
    shortcutsBtn.addEventListener('click', () => {
      toggleShortcutsModal();
    });
    const firstDivider = helpMenu.querySelector('.menu-divider');
    if (firstDivider) {
      helpMenu.insertBefore(shortcutsBtn, firstDivider);
    } else {
      helpMenu.appendChild(shortcutsBtn);
    }
  }

  // Inject subtle Perf HUD toggle button into StatusBar right group next to engine/cores readout
  let perfToggleBtn: HTMLButtonElement | null = null;
  const statusRightGroup = statusBar.el.querySelector<HTMLElement>('.status-group:last-child');
  if (statusRightGroup && !statusRightGroup.querySelector('[data-toggle-perf-hud]')) {
    const sep = document.createElement('span');
    sep.className = 'status-sep';
    perfToggleBtn = document.createElement('button');
    perfToggleBtn.type = 'button';
    perfToggleBtn.className = 'status-link-btn status-perf-btn mono';
    perfToggleBtn.setAttribute('data-toggle-perf-hud', '');
    perfToggleBtn.setAttribute('data-open-perf-profiler', '');
    perfToggleBtn.setAttribute('aria-pressed', 'false');
    perfToggleBtn.dataset.tipTitle = 'Performance & Memory Profiler Studio';
    perfToggleBtn.dataset.tip =
      'Click to open Performance & Memory Profiler Studio (Shift+Click toggles compact GPU/FPS HUD).';
    perfToggleBtn.textContent = 'Perf';
    perfToggleBtn.addEventListener('click', (e) => {
      if (e.shiftKey) {
        togglePerfHud();
      } else {
        openPerfProfiler();
      }
    });

    const engineLabel = statusRightGroup.querySelector('[data-slot="engine-label"]');
    if (engineLabel && engineLabel.nextSibling) {
      statusRightGroup.insertBefore(sep, engineLabel.nextSibling);
      statusRightGroup.insertBefore(perfToggleBtn, sep.nextSibling);
    } else {
      statusRightGroup.append(sep, perfToggleBtn);
    }
  }

  let perfTelemetryTimer: number | null = null;
  let perfTelemetryAbort: AbortController | null = null;

  const pollServerTelemetryForHud = async () => {
    if (!perfHud.isVisible()) return;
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
        perfHud.updateMemoryMb(memMb);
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

  perfHud.updateMemoryMb(store.get().telemetry.memoryMb);
  perfHud.updateServerLatencies(
    store.get().telemetry.rayLatencyMs,
    store.get().telemetry.voxelizeLatencyMs,
  );
  perfHud.onVisibilityChange((visible) => {
    viewport.setTelemetrySubscribed(visible, 'perf-hud');
    if (perfToggleBtn) {
      perfToggleBtn.classList.toggle('active', visible);
      perfToggleBtn.setAttribute('aria-pressed', String(visible));
    }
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
  viewport.onTelemetry((data) => {
    perfHud.updateGpuTelemetry(data);
  });

  let activeFitsPath: string | null = null;
  let syncActiveFitsPath = (fitsPath: string | null): void => {
    activeFitsPath = fitsPath;
  };

  let bodyElRef: HTMLElement | null = null;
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
            onStatusChange: (mapState) => statusBar.setMap2DState(mapState),
          });
          fitsWorkspaceInstance = fw;
          fitsWorkspaceRef = fw;
          statusBar.setMap2DState(fw.getStatusSnapshot());
          if (bodyElRef && !fw.el.isConnected) {
            bodyElRef.appendChild(fw.el);
          }
          return fw;
        })
        .catch((err) => {
          fitsWorkspacePromise = null;
          const msg = err instanceof Error ? err.message : String(err);
          showToast('Failed to load 2D Maps workspace', msg);
          throw err;
        });
    }
    return fitsWorkspacePromise;
  };

  let studioWorkspaceInstance: import('./components/StudioWorkspace').StudioWorkspace | null = null;
  let studioWorkspacePromise: Promise<import('./components/StudioWorkspace').StudioWorkspace> | null = null;
  const ensureStudioWorkspaceLoaded = (): Promise<import('./components/StudioWorkspace').StudioWorkspace> => {
    if (studioWorkspaceInstance) return Promise.resolve(studioWorkspaceInstance);
    if (!studioWorkspacePromise) {
      studioWorkspacePromise = import('./components/StudioWorkspace')
        .then(({ StudioWorkspace }) => {
          const sw = new StudioWorkspace({
            actions: labsHubModalOptions,
          });
          studioWorkspaceInstance = sw;
          if (bodyElRef && !sw.el.isConnected) {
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

  let prevCgmLayoutMode: 'split' | '3d' | 'spectra' = store.get().layoutMode;

  activateWorkspace = (ws: WorkspaceId, opts?: { updateUrl?: boolean }) => {
    const st = store.get();
    if (ws !== 'cgm' && st.uiMode === 'explorer') {
      setUiMode('research', { silentToast: true });
    }
    const prevWs = workspaceRouter.getActive();
    if (prevWs === 'cgm' && ws !== 'cgm') {
      prevCgmLayoutMode = store.get().layoutMode;
    }

    const isPopoutActive = document.documentElement.dataset.popout === 'true';
    workspaceRouter.setActive(ws, {
      updateUrl: opts?.updateUrl,
      popout: isPopoutActive,
    });
    document.documentElement.dataset.workspace = ws;

    const showSplit = ws === 'cgm' || ws === 'spectra';
    split.el.style.display = showSplit ? '' : 'none';
    spectra.setPaneVisible(showSplit);

    if (ws === 'fits') {
      if (fitsWorkspaceInstance) {
        fitsWorkspaceInstance.setActive(true);
      } else {
        void ensureFitsWorkspaceLoaded().then((fw) => {
          fw.setActive(workspaceRouter.getActive() === 'fits');
          requestAnimationFrame(() => handleResize());
        });
      }
    } else {
      fitsWorkspaceInstance?.setActive(false);
    }

    if (ws === 'studio') {
      if (studioWorkspaceInstance) {
        studioWorkspaceInstance.setActive(true);
      } else {
        void ensureStudioWorkspaceLoaded().then((sw) => {
          sw.setActive(workspaceRouter.getActive() === 'studio');
          requestAnimationFrame(() => handleResize());
        });
      }
    } else {
      studioWorkspaceInstance?.setActive(false);
    }

    if (ws === 'spectra') {
      if (store.get().layoutMode !== 'spectra') {
        store.patch({ layoutMode: 'spectra' });
      }
      setActiveRightTab(spectra.el, 'spectra');
    } else if (ws === 'cgm') {
      const targetLayout = prevCgmLayoutMode === 'spectra' ? 'split' : prevCgmLayoutMode;
      if (store.get().layoutMode !== targetLayout) {
        store.patch({ layoutMode: targetLayout });
      }
    }

    requestAnimationFrame(() => {
      handleResize();
    });
  };

  store.subscribe((st) => {
    const activeWs = workspaceRouter.getActive();
    const isPopoutActive = document.documentElement.dataset.popout === 'true';
    if (activeWs === 'cgm' && st.layoutMode === 'spectra') {
      if (prevCgmLayoutMode === 'spectra') {
        prevCgmLayoutMode = 'split';
      }
      workspaceRouter.setActive('spectra', { updateUrl: false, popout: isPopoutActive });
      document.documentElement.dataset.workspace = 'spectra';
    } else if (activeWs === 'spectra' && st.layoutMode !== 'spectra') {
      prevCgmLayoutMode = st.layoutMode;
      workspaceRouter.setActive('cgm', { updateUrl: false, popout: isPopoutActive });
      document.documentElement.dataset.workspace = 'cgm';
    }
  });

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
          });
          toolkitPopoutInstance = view;
          root.appendChild(view.el);
          return view;
        })
        .catch((err) => {
          toolkitPopoutPromise = null;
          const msg = err instanceof Error ? err.message : String(err);
          showToast('Failed to load toolkit popout view', msg);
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

  activateToolkitPopout = (toolkitId: string | null, opts?: { updateUrl?: boolean }) => {
    if (!toolkitId) {
      workspaceRouter.setActiveToolkit(null, opts);
      delete document.documentElement.dataset.toolkit;
      toolkitPopoutInstance?.setToolkit(null);
      shell.style.display = '';
      requestAnimationFrame(() => {
        handleResize();
      });
      return;
    }
    void Promise.all([import('./lib/toolkitRegistry'), ensureToolkitPopoutLoaded()]).then(
      ([{ getToolkitById }, popoutView]) => {
        const spec = getToolkitById(toolkitId);
        workspaceRouter.setActiveToolkit(spec?.id ?? null, opts);
        if (spec) {
          document.documentElement.dataset.toolkit = spec.id;
          shell.style.display = 'none';
          popoutView.setFitsPath(activeFitsPath);
          popoutView.setToolkit(spec.id);
        } else {
          delete document.documentElement.dataset.toolkit;
          popoutView.setToolkit(null);
          shell.style.display = '';
          requestAnimationFrame(() => {
            handleResize();
          });
        }
      },
    );
  };

  let floatingWindowManagerPromise: Promise<typeof import('./components/FloatingWindowManager')> | null = null;
  const ensureFloatingWindowManager = () => {
    if (!floatingWindowManagerPromise) {
      floatingWindowManagerPromise = import('./components/FloatingWindowManager').then((mod) => {
        mod.floatingWindowManager.startSync();
        return mod;
      });
    }
    return floatingWindowManagerPromise;
  };

  popOutToolkit = (toolkitId: string) => {
    const canonicalId = normalizeToolkitId(toolkitId) ?? toolkitId;
    const res = workspaceRouter.popOutToolkit(canonicalId);
    if (res.opened) {
      void ensureFloatingWindowManager();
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
    try {
      const cleanUrl = buildMainWindowUrl(window.location.href);
      if (cleanUrl !== window.location.href && window.history?.replaceState) {
        window.history.replaceState(window.history.state, '', cleanUrl);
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
    requestAnimationFrame(() => {
      handleResize();
    });
  };

  const popoutToolbar = new PopoutToolbar({
    onReturnToMain: () => returnToMainWindow(),
  });

  // Live BroadcastChannel sync across popped-out workspace windows
  store.subscribe((state, changed) => {
    if (workspaceRouter.isApplyingRemoteSync()) return;
    const payload: {
      objectId?: string;
      nativeSnapshot?: CosmicObject;
      scale?: typeof state.activeScale;
      theme?: typeof state.theme;
      colorblindSafe?: boolean;
      ray?: typeof state.ray;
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
      if (state.nativeSnapshots.some((o) => o.id === state.activeObject.id)) {
        payload.nativeSnapshot = { ...state.activeObject };
      }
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
      payload.ray = { ...state.ray };
      shouldSend = true;
    }
    if (shouldSend) {
      if (activeFitsPath) {
        payload.fitsPath = activeFitsPath;
      }
      workspaceRouter.broadcastState(payload);
    }
  });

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
        void ensureFullCatalogLoaded().then(() => {
          const late = CATALOG_OBJECTS.find((o) => o.id === targetId);
          if (late && store.get().activeObject.id !== late.id) {
            store.selectObject(late);
          }
        });
      }
    }
    const afterObj = store.get();
    if (payload.scale && payload.scale !== afterObj.activeScale) {
      store.patch({ activeScale: payload.scale });
    }
    if (payload.ray) {
      const r = afterObj.ray;
      if (
        Math.abs(r.impactB - payload.ray.impactB) > 1e-4 ||
        Math.abs(r.azimuthDeg - payload.ray.azimuthDeg) > 1e-3 ||
        Math.abs(r.inclinationDeg - payload.ray.inclinationDeg) > 1e-3
      ) {
        store.patch({ ray: { ...payload.ray } });
      }
    }
  });

  workspaceRouter.setStateProvider(() => {
    const st = store.get();
    const activeIsNative = st.nativeSnapshots.some((o) => o.id === st.activeObject.id);
    return {
      objectId: st.activeObject.id,
      ...(activeIsNative ? { nativeSnapshot: { ...st.activeObject } } : {}),
      scale: st.activeScale,
      theme: st.theme,
      colorblindSafe: st.colorblindSafe,
      ray: { ...st.ray },
      ...(activeFitsPath ? { fitsPath: activeFitsPath } : {}),
    };
  });
  workspaceRouter.announcePresence();

  const body = document.createElement('div');
  body.className = 'studio-body';
  bodyElRef = body;
  body.append(rail.el, split.el);

  shell.append(header.el, popoutToolbar.el, body, statusBar.el);
  root.append(shell, perfHud.el);

  installUnifiedTooltip();
  installModalFocusTrap();
  installDelegatedRovingTablist();
  initLiveRpcSync();
  if (
    initialPopoutMode ||
    Boolean(window.opener) ||
    Boolean(workspaceRouter.getActiveToolkit())
  ) {
    void ensureFloatingWindowManager();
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

  settingsStore.subscribe((s, changed) => {
    if (changed.has('defaultSpectraSplitPct')) {
      const ratio3d = Math.max(0.22, Math.min(0.72, 1 - s.defaultSpectraSplitPct / 100));
      split.setRatio(ratio3d, true);
    }
    if (changed.has('showPerfFooter') || changed.has('uiDensity') || changed.has('fontScale')) {
      requestAnimationFrame(handleResize);
    }
  });

  const ro = new ResizeObserver(() => handleResize());
  ro.observe(split.el);
  window.addEventListener('resize', handleResize);
  window.addEventListener('hashchange', () => {
    store.applyHashNavigation();
  });
  window.addEventListener('cgs:copy-link', () => {
    void copyShareableLink();
  });
  window.addEventListener('cgs:open-upstream-spec-pipeline', () => {
    openUpstreamSpecPipeline();
  });
  window.addEventListener('cgs:open-voigt-lab', (ev) => {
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
  window.addEventListener('cgs:open-bayesian-lab', (ev) => {
    const detail = (ev as CustomEvent<{ presetId?: string } | null>).detail;
    openBayesianLab(detail?.presetId);
  });
  window.addEventListener('cgs:roi-mode-state', (ev) => {
    const detail = (ev as CustomEvent<{ active?: boolean } | null>).detail;
    if (detail && typeof detail.active === 'boolean') {
      roiModeActive = detail.active;
    }
  });
  window.addEventListener('cgs:projection-changed', (ev) => {
    const detail = (ev as CustomEvent<{ mode?: string } | null>).detail;
    if (detail && typeof detail.mode === 'string') {
      activeProjectionMode = detail.mode === 'ortho' ? 'ortho' : 'persp';
      liveRpcClient.pushUiState({
        projection: activeProjectionMode === 'ortho' ? 'ortho' : 'perspective',
      });
    }
  });
  window.addEventListener('cgs:depth-bounds-changed', (ev) => {
    const detail = (ev as CustomEvent<{ startFrac?: number; endFrac?: number } | null>).detail;
    if (detail && Number.isFinite(detail.startFrac) && Number.isFinite(detail.endFrac)) {
      liveRpcClient.pushUiState({
        start_dist: Number(detail.startFrac),
        dist_max: Number(detail.endFrac),
      });
    }
  });
  window.addEventListener('cgs:parttype-layer-changed', (ev) => {
    const detail = (ev as CustomEvent<{ layer?: string; enabled?: boolean } | null>).detail;
    if (!detail || typeof detail.enabled !== 'boolean') return;
    if (detail.layer === 'dm') {
      dmHaloOverlayActive = detail.enabled;
    } else if (detail.layer === 'smbh') {
      smbhMarkerActive = detail.enabled;
    }
  });
  window.addEventListener('cgs:doppler-ray-changed', (ev) => {
    const detail = (ev as CustomEvent<{ enabled?: boolean } | null>).detail;
    if (detail && typeof detail.enabled === 'boolean') {
      dopplerRayActive = detail.enabled;
    }
  });
  window.addEventListener('cgs:los-profile-updated', (ev) => {
    const detail = (ev as CustomEvent<DopplerRayProfile | null>).detail;
    if (detail && Array.isArray(detail.parcels) && detail.parcels.length >= 2) {
      viewport.setDopplerRayProfile(detail);
    }
  });
  window.addEventListener('cgs:ion-selected', (ev) => {
    const detail = (ev as CustomEvent<{ ionId?: string; ionKey?: string; label?: string } | null>)
      .detail;
    const ionCandidate = detail?.ionId ?? detail?.ionKey ?? detail?.label;
    if (typeof ionCandidate === 'string' && ionCandidate.trim().length > 0) {
      spectra.setAnalysisSelectedIon(ionCandidate);
      const mappedField = mapIonToStoreField(detail?.ionKey ?? ionCandidate);
      if (mappedField && store.get().activeField !== mappedField) {
        store.patch({ activeField: mappedField });
      }
    }
  });
  window.addEventListener('cgs:select-sightline', (ev) => {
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
  spectra.el.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-view]');
    if (!btn) return;
    const raw = btn.dataset.view;
    if (raw === 'spectra' || raw === 'analysis' || raw === 'detectability') {
      requestAnimationFrame(() => {
        pushCurrentUndoSnapshot({ rightTab: raw });
      });
    }
  });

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
    if (changed.has('telemetry')) {
      perfHud.updateMemoryMb(state.telemetry.memoryMb);
      perfHud.updateServerLatencies(
        state.telemetry.rayLatencyMs,
        state.telemetry.voxelizeLatencyMs,
      );
    }
    const storeModalChanged =
      changed.has('paletteOpen') ||
      changed.has('hdf5ModalOpen') ||
      changed.has('helpModalOpen') ||
      changed.has('updateModalOpen');

    if (changed.has('hdf5ModalOpen') && state.hdf5ModalOpen) {
      void hdf5Modal.ensureLoaded().catch((err) => {
        store.patch({ hdf5ModalOpen: false });
        const msg = err instanceof Error ? err.message : String(err);
        showToast('Failed to load HDF5 modal', msg);
      });
    }
    if (
      (changed.has('helpModalOpen') && state.helpModalOpen) ||
      (changed.has('updateModalOpen') && state.updateModalOpen)
    ) {
      void helpModal.ensureLoaded().catch((err) => {
        store.patch({ helpModalOpen: false, updateModalOpen: false });
        const msg = err instanceof Error ? err.message : String(err);
        showToast('Failed to load Help / Updater modal', msg);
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
              : changed.has('updateModalOpen') && state.updateModalOpen
                ? 'update'
                : null;
      if (activeStoreModalId) {
        modalManager.noteOpened(activeStoreModalId, { closeOthers: true });
      }
    }
  });

  // Native Tauri v2 OS Menu Bar listener (safe no-op in browser mode)
  const tauriListen = (window as unknown as { __TAURI__?: TauriGlobalLike }).__TAURI__?.event?.listen;
  if (typeof tauriListen === 'function') {
    const handleNativeMenuAction = (actionId: string) => {
      const cur = store.get();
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
          store.patch({ layoutMode: 'split' });
          break;
        case 'menu:layout-3d':
          uisfx.play('select');
          store.patch({ layoutMode: '3d' });
          break;
        case 'menu:layout-spectra':
          uisfx.play('select');
          store.patch({ layoutMode: 'spectra' });
          break;
        case 'menu:tab-analysis':
          uisfx.play('select');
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
        case 'menu:help':
          exportModal.close({ silent: true });
          uisfx.play('popover-open');
          void helpModal.open('credits');
          break;
        case 'menu:updater':
          exportModal.close({ silent: true });
          uisfx.play('popover-open');
          modalManager.open('update', () => store.openUpdateModal());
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
    window.addEventListener(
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
    const lowerKey = typeof e.key === 'string' ? e.key.toLowerCase() : '';

    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === ',' || e.code === 'Comma')) {
      e.preventDefault();
      openSettingsModal();
      return;
    }

    if ((e.metaKey || e.ctrlKey) && !e.altKey && lowerKey === 'z') {
      if (isCgmWorkspace && !isInput && !isEditableShortcutTarget(e.target)) {
        e.preventDefault();
        if (e.shiftKey) {
          performRedo();
        } else {
          performUndo();
        }
      }
      return;
    }

    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && lowerKey === 'y') {
      if (isCgmWorkspace && !isInput && !isEditableShortcutTarget(e.target)) {
        e.preventDefault();
        performRedo();
      }
      return;
    }

    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && lowerKey === 'k') {
      e.preventDefault();
      if (store.get().paletteOpen) {
        modalManager.close('palette');
      } else {
        modalManager.open('palette', () => store.patch({ paletteOpen: true }));
      }
      return;
    }

    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && lowerKey === 'l') {
      e.preventDefault();
      if (labsHubModal.isOpen()) {
        modalManager.close('labsHub');
      } else {
        openLabsHub();
      }
      return;
    }

    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && lowerKey === 'j') {
      if (!isCgmWorkspace) return;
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
    }

    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && lowerKey === 'j') {
      e.preventDefault();
      toggleNotebookConsole();
      return;
    }

    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && lowerKey === 'b') {
      if (!isInput) {
        e.preventDefault();
        uisfx.play('click');
        store.patch({ railCollapsed: !store.get().railCollapsed });
      }
      return;
    }

    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && lowerKey === 'e') {
      e.preventDefault();
      openExportStudio('figure');
      return;
    }

    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && lowerKey === 's') {
      e.preventDefault();
      openExportStudio('session');
      return;
    }

    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && lowerKey === 'o') {
      e.preventDefault();
      void hdf5Modal.open();
      return;
    }

    if (
      e.ctrlKey &&
      !e.metaKey &&
      !e.shiftKey &&
      !e.altKey &&
      (e.key === '`' || e.code === 'Backquote')
    ) {
      e.preventDefault();
      toggleTerminalDrawer();
      return;
    }

    if (e.key === 'Escape') {
      if (e.defaultPrevented) return;
      if (modalManager.dismissTopOnEscape()) {
        consumeEscapeEvent(e);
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
      return;
    }

    const st = store.get();
    const noCommandMods = !e.metaKey && !e.ctrlKey && !e.altKey;
    const isQuestionKey = noCommandMods && (e.key === '?' || (e.shiftKey && e.code === 'Slash'));
    if (isQuestionKey && !isInput) {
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
      modalManager.shouldSuppressGlobalShortcuts() ||
      hasOpenOverlay ||
      Boolean(!e.fromIframe && target?.closest('[role="dialog"]'))
    ) {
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
        if (st.layoutMode !== 'split') uisfx.play('select');
        store.patch({ layoutMode: 'split' });
        return;
      }
      if (e.code === 'Digit2' || e.key === '2') {
        e.preventDefault();
        if (st.layoutMode !== '3d') uisfx.play('select');
        store.patch({ layoutMode: '3d' });
        return;
      }
      if (e.code === 'Digit3' || e.key === '3') {
        e.preventDefault();
        if (st.layoutMode !== 'spectra') uisfx.play('select');
        store.patch({ layoutMode: 'spectra' });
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

    if (noModifiers && !e.shiftKey && (e.key === '\\' || e.code === 'Backslash')) {
      e.preventDefault();
      uisfx.play('click');
      store.patch({ railCollapsed: !st.railCollapsed });
      return;
    }
    if (noModifiers && !e.shiftKey && lowerKey === 't') {
      e.preventDefault();
      uisfx.play('click');
      store.patch({ theme: st.theme === 'dark' ? 'light' : 'dark' });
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
    } else if (noModifiers && !e.shiftKey && (e.key === '[' || e.key === ']')) {
      e.preventDefault();
      const delta: -1 | 1 = e.key === '[' ? -1 : 1;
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
      if (st.layoutMode !== '3d' && getActiveRightTab(spectra.el) === 'spectra') {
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
    } else if (noModifiers && e.shiftKey && lowerKey === 'e') {
      e.preventDefault();
      uisfx.play('select');
      setUiMode(st.uiMode === 'explorer' ? 'research' : 'explorer');
    } else if (noModifiers && !e.shiftKey && lowerKey === 'e') {
      e.preventDefault();
      openExportStudio('figure');
    } else if (noModifiers && !e.shiftKey && lowerKey === 'o') {
      uisfx.play('click');
      store.patch({ autoOrbit: !st.autoOrbit });
    } else if (noModifiers && !e.shiftKey && lowerKey === 'h') {
      uisfx.play('click');
      viewport.toggleHandsFree();
    } else if (noModifiers && !e.shiftKey && lowerKey === 'r') {
      uisfx.play('click');
      viewport.recenterCamera();
    } else if (noModifiers && !e.shiftKey && lowerKey === 'l') {
      e.preventDefault();
      void copyShareableLink();
    } else if (noModifiers && !e.shiftKey && lowerKey === 'a') {
      e.preventDefault();
      toggleAskDrawer();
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
        st.layoutMode === 'spectra' ||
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
  });

  // Forward 3D iframe keyboard shortcuts (cgs:keydown) into the unified host keydown pipeline (single listener)
  window.addEventListener('message', (ev: MessageEvent) => {
    const data = ev.data as
      | {
          type?: unknown;
          key?: unknown;
          code?: unknown;
          metaKey?: unknown;
          ctrlKey?: unknown;
          altKey?: unknown;
          shiftKey?: unknown;
        }
      | null
      | undefined;
    if (!data || typeof data !== 'object' || data.type !== 'cgs:keydown') return;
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
  });

  installWindowHdf5DropOverlay(root, () => hdf5Modal.ensureLoaded(), showToast, {
    onActivateWorkspace: (ws) => activateWorkspace(ws),
    onRouteFitsFile: (file) => {
      void ensureFitsWorkspaceLoaded().then((fw) => fw.loadFitsFile(file));
    },
    onRouteDs9RegionFile: (file) => {
      void ensureFitsWorkspaceLoaded().then((fw) => fw.loadDs9RegionsFile(file));
    },
    onRouteSpectrumTableFile: (file) => {
      void import('./lib/fileDropRouter')
        .then(
          async ({ MAX_DROPPED_TEXT_BYTES, parseSpectrumTableText, spectrumTableToIonSpectrum }) => {
            if (file.size > MAX_DROPPED_TEXT_BYTES) {
              const limitMb = Math.round(MAX_DROPPED_TEXT_BYTES / (1024 * 1024));
              showToast('Spectrum table too large', `${file.name} exceeds ${limitMb} MB limit`);
              return;
            }
            const text = await file.text();
            const parsed = parseSpectrumTableText(text, file.name);
            if (parsed) {
              const spec = spectrumTableToIonSpectrum(parsed);
              spectra.loadImportedSpectrumTable(parsed, spec);
              showToast(
                'Loaded 1D Spectrum Table',
                `${parsed.filename} (${parsed.rowCount} samples: ${parsed.xLabel} vs ${parsed.yLabel})`,
              );
            } else {
              openUniversalImporter();
              showToast('Opened Universal Importer', file.name);
            }
          },
        )
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          showToast('Failed to read spectrum file', msg);
        });
    },
    onRouteNativeFitsPath: (fullPath) => {
      openIfuViewer(fullPath);
      showToast('Opening FITS in 2D / IFU Inspector', basenameOf(fullPath));
    },
  });

  // Activate URL-selected workspace (?workspace=cgm|fits|spectra|studio) on boot
  const initialWs = workspaceRouter.getActive();
  if (initialWs !== 'cgm') {
    activateWorkspace(initialWs, { updateUrl: false });
  } else {
    document.documentElement.dataset.workspace = 'cgm';
  }

  // Activate URL-selected Dual-Engine Toolkit pop-out (?toolkit=<id>) on boot
  const initialToolkit = workspaceRouter.getActiveToolkit();
  if (initialToolkit) {
    activateToolkitPopout(initialToolkit, { updateUrl: false });
  }

  // Auto-activate URL deep-linked Guided Science Workflow (?workflow=<id>&step=<n>)
  let hasDeepLinkedWorkflow = false;
  try {
    hasDeepLinkedWorkflow =
      !initialToolkit && Boolean(new URLSearchParams(window.location.search).get('workflow')?.trim());
  } catch {
    hasDeepLinkedWorkflow = false;
  }
  if (hasDeepLinkedWorkflow) {
    void import('./state/workflowEngine').then(({ workflowEngine }) => {
      const deepLinkedWorkflow = workflowEngine.applyUrlDeepLink();
      if (deepLinkedWorkflow) {
        if (store.get().uiMode !== 'research') {
          setUiMode('research', { silentToast: true });
        }
        requestAnimationFrame(() => {
          launchWorkflowStep(deepLinkedWorkflow.workflow, deepLinkedWorkflow.stepIndex);
        });
      }
    });
  }

  // Wave 60C Deep-Link Hydration (?mode=&theme=&dataset=&layer=&palette=&lab=&preset=)
  try {
    const deepParams = new URLSearchParams(window.location.search);
    const dlMode = (deepParams.get('mode') ?? '').trim().toLowerCase();
    if (dlMode === 'explorer' || dlMode === 'research') {
      if (store.get().uiMode !== dlMode) {
        setUiMode(dlMode, { silentToast: true });
      }
    }
    const dlTheme = (deepParams.get('theme') ?? '').trim().toLowerCase();
    if (dlTheme === 'dark' || dlTheme === 'light') {
      if (store.get().theme !== dlTheme) {
        store.patch({ theme: dlTheme as ThemeMode });
      }
    }
    const dlDataset = (
      deepParams.get('dataset') ??
      deepParams.get('obj') ??
      deepParams.get('object') ??
      deepParams.get('objectId') ??
      ''
    ).trim();
    if (dlDataset) {
      const findDataset = () =>
        CATALOG_OBJECTS.find((o) => o.id === dlDataset) ??
        CATALOG_OBJECTS.find((o) => o.id.toLowerCase() === dlDataset.toLowerCase()) ??
        CATALOG_OBJECTS.find((o) => o.rawId?.toLowerCase() === dlDataset.toLowerCase());
      const matched = findDataset();
      if (matched && matched.id !== store.get().activeObject.id) {
        store.selectObject(matched);
      } else if (!matched) {
        void ensureFullCatalogLoaded().then(() => {
          const lateMatched = findDataset();
          if (lateMatched && lateMatched.id !== store.get().activeObject.id) {
            store.selectObject(lateMatched);
          }
        });
      }
    }
    const dlLayer = (deepParams.get('layer') ?? deepParams.get('field') ?? '').trim();
    if (dlLayer) {
      applyLayerFromParam(dlLayer);
    }
    const dlPalette = (deepParams.get('palette') ?? deepParams.get('colormap') ?? '').trim();
    if (dlPalette) {
      applyPaletteFromParam(dlPalette);
    }
    const dlLab = normalizeDeepLinkLabId(deepParams.get('lab')) ?? '';
    const dlPreset = deepParams.get('preset')?.trim() ?? null;
    if (dlLab && !hasDeepLinkedWorkflow && !initialToolkit) {
      requestAnimationFrame(() => {
        openLabByDeepLinkId(dlLab, dlPreset);
      });
    }
  } catch {
    // ignore malformed URL query parameters
  }

  requestAnimationFrame(handleResize);
  void checkBackendHealth().then((health) => {
    if (health) {
      store.updateTelemetry({
        connected: true,
        cores: health.cores ?? store.get().telemetry.cores,
        memoryMb: health.memory_mb ?? store.get().telemetry.memoryMb,
      });
    }
  });
}

if (isTauriRuntime()) {
  void initDesktopBackend().finally(() => {
    bootstrap();
  });
} else {
  bootstrap();
}
