import './styles/studio.css';
import {
  API_BASE,
  checkBackendHealth,
  formatPhysicalLength,
  getPhysicalRayBounds,
  openNativeSnapshot,
} from './api/client';
import { initLiveRpcSync, liveRpcClient } from './api/liveRpc';
import { volumeDecodeClient } from './workers/volumeDecodeClient';
import {
  AskChatDrawer,
  type AskNavigateAction,
  type AskStudioContext,
} from './components/AskChatDrawer';
import { CommandPalette } from './components/CommandPalette';
import { DiskIsmModal } from './components/DiskIsmModal';
import { ExplorerHud } from './components/ExplorerHud';
import { ExportModal, type ExportContext } from './components/ExportModal';
import {
  FigureComposerModal,
  type FigureComposerContext,
} from './components/FigureComposerModal';
import { Hdf5Modal } from './components/Hdf5Modal';
import { HelpModal } from './components/HelpModal';
import { mountIconSprite } from './components/IconSprite';
import { IfuViewerModal } from './components/IfuViewerModal';
import { LensingPhaseSpaceModal } from './components/LensingPhaseSpaceModal';
import { LyaMcrtModal } from './components/LyaMcrtModal';
import {
  MacroRecorderModal,
  type MacroPreviewTabId,
} from './components/MacroRecorderModal';
import { MergerHistoryModal } from './components/MergerHistoryModal';
import { MorphEnvModal } from './components/MorphEnvModal';
import { ShocksCavitiesModal } from './components/ShocksCavitiesModal';
import { TimeSeriesStudioModal } from './components/TimeSeriesStudioModal';
import { MultiMessengerModal } from './components/MultiMessengerModal';
import { XrismSzModal } from './components/XrismSzModal';
import { GwSmbhModal } from './components/GwSmbhModal';
import { TransientsModal } from './components/TransientsModal';
import { MultiSimCompareModal } from './components/MultiSimCompareModal';
import { PerfHud } from './components/PerfHud';
import { PerfProfilerModal } from './components/PerfProfilerModal';
import { RadioObservatoryModal } from './components/RadioObservatoryModal';
import { MhdTopologyModal } from './components/MhdTopologyModal';
import { DustPolarizationModal } from './components/DustPolarizationModal';
import { FrbTomographyModal } from './components/FrbTomographyModal';
import { VoigtLabModal } from './components/VoigtLabModal';
import { BlindFinderModal } from './components/BlindFinderModal';
import { BayesianAbsorberModal } from './components/BayesianAbsorberModal';
import { JwstAlmaModal } from './components/JwstAlmaModal';
import { MockSpsModal } from './components/MockSpsModal';
import { NotebookConsoleDrawer } from './components/NotebookConsoleDrawer';
import { SubstructureLabModal } from './components/SubstructureLabModal';
import { DmHaloLabModal } from './components/DmHaloLabModal';
import { IgmEorModal } from './components/IgmEorModal';
import { ReionizationModal } from './components/ReionizationModal';
import { NeutronStarModal } from './components/NeutronStarModal';
import { OutflowsLabModal } from './components/OutflowsLabModal';
import { MlPhaseSpaceModal } from './components/MlPhaseSpaceModal';
import { AgnSmbhModal } from './components/AgnSmbhModal';
import { StarforgeGmcModal } from './components/StarforgeGmcModal';
import { ProtoDiskModal } from './components/ProtoDiskModal';
import { ExoplanetSpecModal } from './components/ExoplanetSpecModal';
import { LssBaoModal } from './components/LssBaoModal';
import { CosmicRaysModal } from './components/CosmicRaysModal';
import { ChemEvoModal } from './components/ChemEvoModal';
import { AdaptiveLodModal } from './components/AdaptiveLodModal';
import { RemoteComputeModal } from './components/RemoteComputeModal';
import { UniversalImporterModal } from './components/UniversalImporterModal';
import { ArchiveCollectorModal } from './components/ArchiveCollectorModal';
import { RoiBundlePanel, type RoiBoxPayload } from './components/RoiBundlePanel';
import { ScaleRail } from './components/ScaleRail';
import { ScalingExplorerModal } from './components/ScalingExplorerModal';
import { SettingsModal } from './components/SettingsModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { SpectraPane } from './components/SpectraPane';
import {
  SpectrumExplainerModal,
  type ExplainerCaseId,
} from './components/SpectrumExplainerModal';
import { SplitPane } from './components/SplitPane';
import { StatusBar } from './components/StatusBar';
import { installTooltipManager } from './components/TooltipManager';
import { TopHeader } from './components/TopHeader';
import {
  Viewport3D,
  type CameraPreset,
  type DopplerRayProfile,
  type ProjectionMode,
  type RayPickResult,
  type RoiSelectionResult,
} from './components/Viewport3D';
import { VoInteropModal, type VoInteropTabId } from './components/VoInteropModal';
import { WorkflowStepper } from './components/WorkflowStepper';
import { WorkflowWorkbenchModal } from './components/WorkflowWorkbenchModal';
import { CATALOG_OBJECTS, EMISSION_LINE_MAP } from './data/catalog';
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
import { settingsStore } from './state/settings';
import { store } from './state/store';
import {
  isEditableShortcutTarget,
  UndoHistoryStack,
  type UndoSnapshot,
} from './state/undoHistory';
import {
  getWorkflowById,
  workflowEngine,
  type ScienceWorkflowDef,
  type WorkflowActionId,
  type WorkflowContextSnapshot,
} from './state/workflowEngine';
import {
  getActiveWorkspacePresetId,
  getWorkspacePresetById,
  saveCustomWorkspacePreset,
  setActiveWorkspacePresetId,
} from './state/workspacePresets';
import type {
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
import { uisfx } from './utils/uisfx';

const OPEN_MODAL_SELECTOR =
  '.modal-backdrop.open, .vo-backdrop.open, .ion-zoom-backdrop.open, .palette-backdrop.open';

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
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  return el.getClientRects().length > 0;
}

function getOpenModalBackdrops(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(OPEN_MODAL_SELECTOR)).filter(
    isElementVisible,
  );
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
    if (target && !isInsideAnyOpenModal(target) && !target.closest(OPEN_MODAL_SELECTOR)) {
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

  const onPointerDown = (e: PointerEvent) => {
    trackTrigger(e.target);
  };

  const onFocusIn = (e: FocusEvent) => {
    const target = e.target instanceof HTMLElement ? e.target : null;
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
      requestAnimationFrame(syncOpenModals);
    }
  };

  const mo = new MutationObserver(() => {
    syncOpenModals();
  });
  mo.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class', 'hidden', 'style'],
  });

  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('keydown', onKeyDown, true);

  return () => {
    mo.disconnect();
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

function isSimulationFilename(name: string): boolean {
  const trimmed = name.trim();
  return (
    /\.(hdf5|h5|fits|fit|fts|npz|npy|cgs-snap)$/i.test(trimmed) ||
    /(?:^|[\\/])snapdir[_-][^\\/]*$/i.test(trimmed)
  );
}

function basenameOf(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function isAbsoluteFilePath(candidate: string): boolean {
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('/') ||
    trimmed.startsWith('~/') ||
    trimmed.startsWith('\\\\') ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  );
}

function parseFileUri(raw: string): string | null {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  for (const line of lines) {
    if (!/^file:\/\//i.test(line)) continue;
    try {
      const stripped = line.replace(/^file:\/\/(?:localhost)?/i, '');
      let decoded = decodeURIComponent(stripped);
      if (/^\/[A-Za-z]:[\\/]/.test(decoded)) {
        decoded = decoded.slice(1);
      }
      if (isAbsoluteFilePath(decoded)) return decoded;
    } catch {
      // ignore malformed URI
    }
  }
  return null;
}

function hasDraggedFiles(e: DragEvent): boolean {
  const dt = e.dataTransfer;
  if (!dt) return false;
  if (dt.types) {
    for (let i = 0; i < dt.types.length; i++) {
      const t = dt.types[i];
      if (t === 'Files' || t === 'application/x-moz-file') return true;
    }
  }
  return (dt.files?.length ?? 0) > 0;
}

function extractNativePathFromDrop(file: File | null, dt: DataTransfer | null): string | null {
  const maybePath = (file as (File & { path?: unknown }) | null)?.path;
  if (typeof maybePath === 'string' && isAbsoluteFilePath(maybePath)) {
    return maybePath.trim();
  }
  if (dt) {
    try {
      const uriList = dt.getData('text/uri-list');
      const fromUri = uriList ? parseFileUri(uriList) : null;
      if (fromUri) return fromUri;
      const plain = dt.getData('text/plain');
      if (plain) {
        const fromPlainUri = parseFileUri(plain);
        if (fromPlainUri) return fromPlainUri;
        if (isAbsoluteFilePath(plain)) return plain.trim();
      }
    } catch {
      // ignore restricted DataTransfer access
    }
  }
  return null;
}

function installWindowHdf5DropOverlay(
  root: HTMLElement,
  hdf5Modal: Hdf5Modal,
  showToast: (message: string, sub?: string) => void,
): () => void {
  const overlay = document.createElement('div');
  overlay.className = 'cgs-dnd-overlay';
  overlay.dataset.slot = 'window-dnd-overlay';
  overlay.setAttribute('role', 'region');
  overlay.setAttribute(
    'aria-label',
    'Drop simulation snapshot or 3D cube (.hdf5, .h5, .fits, .fit, .npz, .npy)',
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
      <div class="cgs-dnd-title">Drop .hdf5, .h5, .fits, .fit, .npz, or .npy Simulation to Load</div>
      <div class="cgs-dnd-sub">
        Streams snapshots, multi-file snapdirs, cutouts, FITS 3D cubes, and NPZ volumes into the local Rust KD-tree &amp; CLOUDY c17.03 engine
      </div>
      <div class="cgs-dnd-badges mono">
        <span>IllustrisTNG</span>
        <span>FIRE-2</span>
        <span>SIMBA</span>
        <span>EAGLE</span>
        <span>SWIFT</span>
        <span>FITS 3D</span>
        <span>NPZ</span>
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

    const applyFields = () => {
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
      showToast(
        `Loaded ${res.object.name}`,
        `${res.latencyMs.toFixed(1)} ms (${res.source === 'rust-local' ? 'Rust Engine' : 'Preview'})`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      openHdf5ModalPrefilled(fullPath, `Failed to open dropped simulation: ${msg}`);
    }
  };

  const handleNativePaths = (paths: string[]) => {
    const cleaned = paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
    if (cleaned.length === 0) return;
    const target = cleaned.find(isSimulationFilename) ?? cleaned[0];
    if (isSimulationFilename(target)) {
      void loadNativePath(target);
    } else {
      uisfx.play('click');
      showToast('Drop a simulation file (.hdf5, .h5, .fits, .fit, .npz, .npy)', basenameOf(target));
    }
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
    const targetFile = files.find((f) => isSimulationFilename(f.name)) ?? files[0] ?? null;
    const nativePath = extractNativePathFromDrop(targetFile, dt);
    const isFileDrop = hasDraggedFiles(e) || files.length > 0 || nativePath !== null;
    resetOverlay();
    if (!isFileDrop) return;

    e.preventDefault();
    e.stopPropagation();

    if (nativePath) {
      if (isSimulationFilename(nativePath)) {
        void loadNativePath(nativePath);
      } else {
        uisfx.play('click');
        showToast('Drop a simulation file (.hdf5, .h5, .fits, .fit, .npz, .npy)', basenameOf(nativePath));
      }
      return;
    }

    if (targetFile) {
      if (isSimulationFilename(targetFile.name)) {
        uisfx.play('popover-open');
        openHdf5ModalPrefilled(targetFile.name);
        showToast('Simulation file ready to load', targetFile.name);
      } else {
        uisfx.play('click');
        showToast('Drop a simulation file (.hdf5, .h5, .fits, .fit, .npz, .npy)', targetFile.name);
      }
    }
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
  const unlisteners: Array<() => void> = [];
  const tauriListen = (window as unknown as { __TAURI__?: TauriGlobalLike }).__TAURI__?.event?.listen;
  if (typeof tauriListen === 'function') {
    const bindTauri = (eventName: string, handler: (ev: TauriEventLike<unknown>) => void) => {
      try {
        const res = tauriListen(eventName, handler);
        if (typeof res === 'function') {
          unlisteners.push(res);
        } else if (res && typeof res.then === 'function') {
          void res.then((unsub) => {
            if (typeof unsub === 'function') unlisteners.push(unsub);
          });
        }
      } catch {
        // ignore if event bridge unavailable
      }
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
    for (const unsub of unlisteners) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    overlay.remove();
  };
}

const FAVORITES_STORAGE_KEY = 'cgs_favorites_v1';

const EXPORT_ICON_SVG = `
<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M8 2.2v7.2"/>
  <path d="M5.2 5L8 2.2 10.8 5"/>
  <path d="M3 9.5v2.7A1.8 1.8 0 0 0 4.8 14h6.4a1.8 1.8 0 0 0 1.8-1.8V9.5"/>
</svg>
`;

function readFavoriteIds(): string[] {
  try {
    const raw = localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
  } catch {
    return [];
  }
}

function writeFavoriteIds(ids: string[]): void {
  const cleaned = Array.from(
    new Set(ids.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)),
  );
  try {
    const nextRaw = JSON.stringify(cleaned);
    localStorage.setItem(FAVORITES_STORAGE_KEY, nextRaw);
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: FAVORITES_STORAGE_KEY,
        newValue: nextRaw,
      }),
    );
  } catch {
    // ignore storage errors
  }
}

function unitToKpcFactor(unit: CosmicObject['unit']): number {
  if (unit === 'Mpc') return 1000;
  if (unit === 'pc') return 1e-3;
  if (unit === 'AU') return 4.8481368e-9;
  return 1;
}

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
    const modeBtn = spectraEl.querySelector<HTMLButtonElement>(
      `[data-analysis-mode="${raw.mode}"]`,
    );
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
    const phaseBtn = spectraEl.querySelector<HTMLButtonElement>(
      `[data-phase-color="${raw.phaseColor}"]`,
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
  const first = [...st.nativeSnapshots, ...CATALOG_OBJECTS].find((o) => o.scale === scale);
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
  let openMultiMessenger = (): void => {};
  let openShocksCavities = (): void => {};
  let openTimeSeries = (): void => {};
  let openRadioObservatory = (): void => {};
  let openMhdTopology = (): void => {};
  let openDustPolarization = (): void => {};
  let openFrbTomography = (): void => {};
  let openMultiSimCompare = (): void => {};
  let openVoigtLab = (): void => {};
  let openBlindFinder = (): void => {};
  let openBayesianLab = (_presetId?: string): void => {};
  let openVoInterop = (_tab?: VoInteropTabId): void => {};
  let openLensingPhaseSpace = (): void => {};
  let openJwstAlma = (): void => {};
  let openMockSps = (): void => {};
  let openSubstructureLab = (): void => {};
  let openDmHaloLab = (): void => {};
  let openIgmEor = (): void => {};
  let openReionization = (): void => {};
  let openNeutronStar = (): void => {};
  let openOutflowsLab = (): void => {};
  let openMlPhaseSpace = (): void => {};
  let openAgnSmbh = (): void => {};
  let openStarforgeGmc = (): void => {};
  let openProtoDisk = (): void => {};
  let openExoplanetSpec = (): void => {};
  let openLssBao = (): void => {};
  let openCosmicRays = (): void => {};
  let openChemEvo = (): void => {};
  let openXrismSz = (): void => {};
  let openGwSmbh = (): void => {};
  let openTransients = (): void => {};
  let openRemoteCompute = (): void => {};
  let openUniversalImporter = (_demoId?: string): void => {};
  let openAdaptiveLod = (): void => {};
  let toggleNotebookConsole = (_snippetId?: string): void => {};
  let openLyaMcrt = (): void => {};
  let openPerfProfiler = (): void => {};
  let openArchiveCollector = (): void => {};
  let openMacroRecorder = (_tab?: MacroPreviewTabId): void => {};
  let toggleMacroRecording = (): void => {};
  let openWorkflowWorkbench = (): void => {};
  let launchWorkflowById = (_workflowId: string, _stepIndex?: number): void => {};

  const rail = new ScaleRail({
    onOpenScalingExplorer: () => openScalingExplorer(),
    onOpenMergerHistory: () => openMergerHistory(),
    onOpenIfuViewer: () => openIfuViewer(),
    onOpenMorphEnv: () => openMorphEnv(),
    onOpenMultiMessenger: () => openMultiMessenger(),
    onOpenShocksCavities: () => openShocksCavities(),
    onOpenRadioObservatory: () => openRadioObservatory(),
    onOpenJwstAlma: () => openJwstAlma(),
  });
  const viewport = new Viewport3D();
  volumeDecodeClient.warmup();

  const spectra = new SpectraPane({
    onIonFocusChange: (ionId) => {
      spectra.getAnalysisView().setSelectedIon(ionId);
    },
    onOpenExplainer: () => openSpectrumExplainer(),
  });

  let openSettingsModal: () => void = () => {};
  let setUiMode: (mode: UiMode, opts?: { silentToast?: boolean }) => void = (mode) => {
    store.setUiMode(mode);
  };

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
    onOpenOutflowsLab: () => openOutflowsLab(),
    onOpenMlPhaseSpace: () => openMlPhaseSpace(),
    onOpenAgnSmbh: () => openAgnSmbh(),
    onOpenStarforgeGmc: () => openStarforgeGmc(),
    onOpenProtoDisk: () => openProtoDisk(),
    onOpenExoplanetSpec: () => openExoplanetSpec(),
    onOpenLssBao: () => openLssBao(),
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
    onSetUiMode: (mode) => setUiMode(mode),
  });

  const showToast = createToastController(root);
  const modalManager = new ModalManager();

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
    getActiveSpectra: () => spectra.getActiveSpectra(),
  });
  viewport.el.appendChild(explorerHud.el);

  const split = new SplitPane(viewport.el, spectra.el, handleResize);
  const statusBar = new StatusBar();
  const hdf5Modal = new Hdf5Modal({
    onOpenScalingExplorer: (mode) => openScalingExplorer(mode),
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const helpModal = new HelpModal();
  mountIconSprite();
  const multiMessengerModal = new MultiMessengerModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const xrismSzModal = new XrismSzModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const gwSmbhModal = new GwSmbhModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const transientsModal = new TransientsModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const radioObservatoryModal = new RadioObservatoryModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const mhdTopologyModal = new MhdTopologyModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const dustPolarizationModal = new DustPolarizationModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const frbTomographyModal = new FrbTomographyModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const multiSimCompareModal = new MultiSimCompareModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const voigtLabModal = new VoigtLabModal({
    getActiveSpectra: () => spectra.getActiveSpectra(),
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const blindFinderModal = new BlindFinderModal({
    getActiveSpectra: () => spectra.getActiveSpectra(),
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const bayesianAbsorberModal = new BayesianAbsorberModal({
    getActiveSpectra: () => spectra.getActiveSpectra(),
    getActiveObject: () => store.get().activeObject,
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const lensingPhaseSpaceModal = new LensingPhaseSpaceModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const lyaMcrtModal = new LyaMcrtModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const adaptiveLodModal = new AdaptiveLodModal({
    onNotify: (msg, sub) => showToast(msg, sub),
    onSyncViewportLod: (st) => viewport.setAdaptiveLodState(st),
    onInspectHotspot: (_hotspot, st) => {
      viewport.setAdaptiveLodState(st);
    },
  });
  const jwstAlmaModal = new JwstAlmaModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const mockSpsModal = new MockSpsModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const substructureLabModal = new SubstructureLabModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const dmHaloLabModal = new DmHaloLabModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const igmEorModal = new IgmEorModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const outflowsLabModal = new OutflowsLabModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const mlPhaseSpaceModal = new MlPhaseSpaceModal({
    getActiveObject: () => store.get().activeObject,
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const agnSmbhModal = new AgnSmbhModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const starforgeGmcModal = new StarforgeGmcModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const protoDiskModal = new ProtoDiskModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const exoplanetSpecModal = new ExoplanetSpecModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const lssBaoModal = new LssBaoModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const reionizationModal = new ReionizationModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const neutronStarModal = new NeutronStarModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const cosmicRaysModal = new CosmicRaysModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const chemEvoModal = new ChemEvoModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const remoteComputeModal = new RemoteComputeModal({
    onNotify: (msg, sub) => showToast(msg, sub),
    onStatusChange: (st) => {
      header.setComputeTarget({
        mode: st.mode,
        host: st.remote_node || st.profile?.ssh_host || null,
        cpus: st.allocated_cpus,
        ramGb: st.allocated_ram_gb,
        jobId: st.job_id,
      });
    },
  });
  const universalImporterModal = new UniversalImporterModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const archiveCollectorModal = new ArchiveCollectorModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const shortcutsModal = new ShortcutsModal();
  const settingsModal = new SettingsModal({
    onOpenTngApiTab: () => {
      modalManager.open('hdf5', () => {
        hdf5Modal.setActiveTab('tng');
        store.patch({ hdf5ModalOpen: true });
      });
    },
    onOpenShortcuts: () => {
      modalManager.open('shortcuts', () => shortcutsModal.open());
    },
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const perfHud = new PerfHud();
  const perfProfilerModal = new PerfProfilerModal({
    onToggleCompactHud: () => togglePerfHud(),
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const roiBundlePanel = new RoiBundlePanel({
    getActiveObject: () => store.get().activeObject,
    getEngineMode: () => store.get().engineMode,
    getHostedSightlines: () => spectra.getAnalysisView().getActiveCatalogEntries(),
    getActiveSpectra: () => spectra.getActiveSpectra(),
    onClose: () => {
      roiModeActive = false;
      viewport.setRoiMode(false);
    },
  });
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
      activeTab,
      theme: st.theme,
      rUV: st.spectraControls.rUV,
      snr: st.spectraControls.snr,
      azimuthDeg: st.ray.azimuthDeg,
      inclinationDeg: st.ray.inclinationDeg,
      capture3dDataUrl: () => viewport.captureFrameDataUrl(5000),
      captureRightCanvases: () => {
        const curTab = getActiveRightTab(spectra.el);
        if (curTab === 'analysis') {
          return Array.from(spectra.el.querySelectorAll<HTMLCanvasElement>('.analysis-canvas')).filter(
            (c) => !c.hidden && c.width > 0 && c.height > 0,
          );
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
      getCatalogRows: () => spectra.getAnalysisView().getCatalogExportRows(),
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

    if (session.spectraControls && typeof session.spectraControls === 'object') {
      store.updateSpectraControls(session.spectraControls as Partial<typeof st.spectraControls>);
    }
    if (session.layers && typeof session.layers === 'object') {
      store.updateLayers(session.layers as Partial<typeof st.layers>);
    }
    if (session.transfer && typeof session.transfer === 'object') {
      store.updateTransfer(session.transfer as Partial<typeof st.transfer>);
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
        spectra.getAnalysisView().hydrateCatalogForRef(ref, refObj);
      }
    }

    showToast('Restored research session', store.get().activeObject.name);
  };

  const exportModal = new ExportModal({
    getContext: getExportContext,
    onImportSession: handleImportSession,
    onOpenFigureComposer: () => openFigureComposer(),
    onOpenVoInterop: (tab) => openVoInterop(tab),
  });

  const voInteropModal = new VoInteropModal({
    getContext: () => ({
      serializeSession: () => getExportContext().serializeSession(),
      getActiveSpectra: () => spectra.getActiveSpectra(),
      getCatalogRows: () => spectra.getAnalysisView().getCatalogExportRows(),
      getShareableUrl: () => store.getShareableUrl(),
    }),
    onImportSession: handleImportSession,
    onNotify: (msg, sub) => showToast(msg, sub),
  });

  const replayMacroStep = async (step: MacroStep): Promise<void> => {
    const k = step.kind;
    const st = store.get();
    switch (k.type) {
      case 'load_snapshot': {
        const allObjs = [...st.nativeSnapshots, ...CATALOG_OBJECTS];
        const found = k.object_id
          ? (allObjs.find((o) => o.id === k.object_id) ??
            allObjs.find((o) => o.id.toLowerCase() === k.object_id!.toLowerCase()))
          : k.scale
            ? allObjs.find((o) => o.scale === k.scale)
            : undefined;
        if (found) {
          store.selectObject(found);
        }
        break;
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
        break;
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
            ...(typeof k.density_gain === 'number' ? { densityGain: k.density_gain } : {}),
            ...(typeof k.gamma === 'number' ? { gamma: k.gamma } : {}),
          });
        }
        break;
      }
      case 'cast_sightline': {
        const obj = store.get().activeObject;
        const halfBoxKpc = Math.max(1e-3, obj.boxSize * 0.5 * unitToKpcFactor(obj.unit));
        const impactB = Math.max(0, Math.min(0.95, k.impact_kpc / halfBoxKpc));
        store.updateRay({
          impactB,
          azimuthDeg: k.azimuth_deg,
          inclinationDeg: k.inclination_deg,
        });
        store.updateSpectraControls({
          rUV: k.resolving_power,
          snr: k.snr,
        });
        break;
      }
      default:
        break;
    }
  };

  const macroRecorderModal = new MacroRecorderModal({
    onReplayStep: replayMacroStep,
    onNotify: (msg, sub) => showToast(msg, sub),
  });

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
    }
  };

  const launchWorkflowStep = (workflow: ScienceWorkflowDef, stepIndex: number): void => {
    if (store.get().uiMode !== 'research') {
      setUiMode('research', { silentToast: true });
    }
    const clampedIdx = Math.max(0, Math.min(workflow.steps.length - 1, stepIndex));
    if (clampedIdx === 0 && store.get().activeScale !== workflow.targetScale) {
      jumpToScale(workflow.targetScale);
    }
    workflowEngine.startWorkflow(workflow.id, clampedIdx);
    const step = workflow.steps[clampedIdx];
    if (!step) return;
    executeWorkflowStepAction(step.actionId);
    const cleanStepTitle = step.title.replace(/\$/g, '').replace(/\\mathrm\{([^}]*)\}/g, '$1').replace(/\\alpha/g, 'α');
    showToast(
      `Step ${clampedIdx + 1}/${workflow.steps.length}: ${cleanStepTitle}`,
      workflow.title,
    );
  };

  const workflowWorkbenchModal = new WorkflowWorkbenchModal({
    getContext: getWorkflowContext,
    onLaunchWorkflowStep: (wf, stepIdx) => launchWorkflowStep(wf, stepIdx),
    onCopyText: copyTextReliable,
    onNotify: (msg, sub) => showToast(msg, sub),
  });

  const workflowStepper = new WorkflowStepper({
    onLaunchStep: (wf, step, idx) => {
      executeWorkflowStepAction(step.actionId);
      const cleanStepTitle = step.title.replace(/\$/g, '').replace(/\\mathrm\{([^}]*)\}/g, '$1').replace(/\\alpha/g, 'α');
      showToast(`Step ${idx + 1}/${wf.steps.length}: ${cleanStepTitle}`, wf.title);
    },
    onOpenWorkbench: () => openWorkflowWorkbench(),
    onCopyText: copyTextReliable,
    onNotify: (msg, sub) => showToast(msg, sub),
  });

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
    return {
      scale: st.activeScale,
      galaxyLabel: obj.name,
      suite: obj.suite,
      fieldLabel: st.renderMode === 'emission' ? `SB_${st.activeEmissionLine}` : st.activeField,
      bKpc,
      rVirKpc,
      redshift: obj.redshift,
      resolvingPower: st.spectraControls.rUV,
      snr: st.spectraControls.snr,
      theme: st.theme,
      topIons,
      capture3dDataUrl: () => viewport.captureFrameDataUrl(5000),
      captureSpectraCanvas: () => {
        const c = spectra.el.querySelector<HTMLCanvasElement>('.spectra-canvas');
        return c && c.width > 0 && c.height > 0 ? c : null;
      },
      captureAnalysisCanvas: () => {
        const canvases = Array.from(spectra.el.querySelectorAll<HTMLCanvasElement>('.analysis-canvas'));
        return canvases.find((c) => !c.hidden && c.width > 0 && c.height > 0) ?? canvases.find((c) => c.width > 0 && c.height > 0) ?? null;
      },
    };
  };

  const figureComposerModal = new FigureComposerModal({
    getContext: getFigureComposerContext,
    onNotify: (msg, sub) => showToast(msg, sub),
  });

  openFigureComposer = () => {
    modalManager.open('figureComposer', () => figureComposerModal.open());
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

  const explainerModal = new SpectrumExplainerModal({
    onExploreScale: (scale) => {
      jumpToScale(scale);
    },
  });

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
    spectra.getAnalysisView().hydrateCatalogForRef(ref, refObj);
    showToast('Pinned comparison reference', `${refObj.name} (${refObj.suite})`);
  };

  const scalingExplorerModal = new ScalingExplorerModal({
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
      modalManager.open('hdf5', () => {
        hdf5Modal.setActiveTab('catalogs');
        store.patch({ hdf5ModalOpen: true });
      });
    },
    onOpenMergerHistory: () => {
      openMergerHistory();
    },
  });

  const mergerHistoryModal = new MergerHistoryModal({
    onNotify: (msg, sub) => {
      showToast(msg, sub);
    },
  });

  const ifuViewerModal = new IfuViewerModal({
    onNotify: (msg, sub) => {
      showToast(msg, sub);
    },
  });

  const morphEnvModal = new MorphEnvModal({
    onNotify: (msg, sub) => {
      showToast(msg, sub);
    },
  });

  const shocksCavitiesModal = new ShocksCavitiesModal({
    onNotify: (msg, sub) => {
      showToast(msg, sub);
    },
  });

  const timeSeriesModal = new TimeSeriesStudioModal({
    onNotify: (msg, sub) => {
      showToast(msg, sub);
    },
  });

  const diskIsmModal = new DiskIsmModal({
    onNotify: (msg, sub) => {
      showToast(msg, sub);
    },
  });
  openDiskIsmLab = () => {
    modalManager.open('diskIsm', () => diskIsmModal.open());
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
      const entries = spectra.getAnalysisView().getActiveCatalogEntries();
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

    return { ok: false, error: `Tool '${name}' is not supported in this Cosmic Gas Studio view.` };
  };

  const askDrawer = new AskChatDrawer({
    getContext: getAskContext,
    onNavigate: handleAskNavigate,
    onToolCall: handleAskToolCall,
    apiBase: API_BASE,
    onClose: () => {
      header.setAskOpen(false);
    },
  });

  const notebookConsoleDrawer = new NotebookConsoleDrawer({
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
  });

  // Register EVERY studio modal, lab dialog, drawer, and overlay with centralized ModalManager
  // for guaranteed mutual exclusion, LIFO Escape dismissal, shortcut suppression, and focus restoration.
  modalManager.register({
    id: 'sightlineFinder',
    isOpen: () => spectra.isSightlineFinderOpen(),
    close: () => spectra.closeSightlineFinder(),
  });
  modalManager.register({
    id: 'ionZoom',
    el: spectra.getIonZoomElement(),
    isOpen: () => spectra.isIonZoomOpen(),
    close: () => spectra.closeIonZoom(),
  });
  modalManager.register({
    id: 'hdf5',
    el: hdf5Modal.el,
    isOpen: () => store.get().hdf5ModalOpen,
    close: (opts) => {
      if (!store.get().hdf5ModalOpen) return;
      if (!opts?.silent) uisfx.play('popover-close');
      store.patch({ hdf5ModalOpen: false });
    },
  });
  modalManager.register({
    id: 'help',
    el: helpModal.el,
    isOpen: () => store.get().helpModalOpen,
    close: (opts) => {
      if (!store.get().helpModalOpen) return;
      if (!opts?.silent) uisfx.play('popover-close');
      store.patch({ helpModalOpen: false });
    },
  });
  modalManager.register({
    id: 'update',
    el: helpModal.updateEl,
    isOpen: () => store.get().updateModalOpen,
    close: (opts) => {
      if (!store.get().updateModalOpen) return;
      if (!opts?.silent) uisfx.play('popover-close');
      store.patch({ updateModalOpen: false });
    },
  });
  modalManager.register({
    id: 'export',
    el: exportModal.el,
    isOpen: () => exportModal.isOpen(),
    close: (opts) => exportModal.close(opts),
  });
  modalManager.register({
    id: 'figureComposer',
    el: figureComposerModal.el,
    isOpen: () => figureComposerModal.isOpen(),
    close: (opts) => figureComposerModal.close(opts),
  });
  modalManager.register({
    id: 'shortcuts',
    el: shortcutsModal.el,
    isOpen: () => shortcutsModal.isOpen(),
    close: (opts) => shortcutsModal.close(opts),
  });
  modalManager.register({
    id: 'settings',
    el: settingsModal.el,
    isOpen: () => settingsModal.isOpen(),
    close: (opts) => settingsModal.close(opts),
  });
  modalManager.register({
    id: 'explainer',
    el: explainerModal.el,
    isOpen: () => explainerModal.isOpen(),
    close: (opts) => explainerModal.close(opts),
  });
  modalManager.register({
    id: 'scalingExplorer',
    el: scalingExplorerModal.el,
    isOpen: () => scalingExplorerModal.isOpen(),
    close: (opts) => scalingExplorerModal.close(opts),
  });
  modalManager.register({
    id: 'diskIsm',
    el: diskIsmModal.el,
    isOpen: () => diskIsmModal.isModalOpen(),
    close: (opts) => diskIsmModal.close(opts),
  });
  modalManager.register({
    id: 'mergerHistory',
    el: mergerHistoryModal.el,
    isOpen: () => mergerHistoryModal.isOpen(),
    close: (opts) => mergerHistoryModal.close(opts),
  });
  modalManager.register({
    id: 'ifuViewer',
    el: ifuViewerModal.el,
    isOpen: () => ifuViewerModal.isOpen(),
    close: (opts) => ifuViewerModal.close(opts),
  });
  modalManager.register({
    id: 'morphEnv',
    el: morphEnvModal.el,
    isOpen: () => morphEnvModal.isOpen(),
    close: (opts) => morphEnvModal.close(opts),
  });
  modalManager.register({
    id: 'multiMessenger',
    el: multiMessengerModal.el,
    isOpen: () => multiMessengerModal.isOpen(),
    close: (opts) => multiMessengerModal.close(opts),
  });
  modalManager.register({
    id: 'xrismSz',
    el: xrismSzModal.el,
    isOpen: () => xrismSzModal.isOpen(),
    close: (opts) => xrismSzModal.close(opts),
  });
  modalManager.register({
    id: 'gwSmbh',
    el: gwSmbhModal.el,
    isOpen: () => gwSmbhModal.isOpen(),
    close: (opts) => gwSmbhModal.close(opts),
  });
  modalManager.register({
    id: 'transients',
    el: transientsModal.el,
    isOpen: () => transientsModal.isOpen(),
    close: (opts) => transientsModal.close(opts),
  });
  modalManager.register({
    id: 'mockSps',
    el: mockSpsModal.el,
    isOpen: () => mockSpsModal.isOpen(),
    close: (opts) => mockSpsModal.close(opts),
  });
  modalManager.register({
    id: 'protoDisk',
    el: protoDiskModal.el,
    isOpen: () => protoDiskModal.isOpen(),
    close: (opts) => protoDiskModal.close(opts),
  });
  modalManager.register({
    id: 'exoplanetSpec',
    el: exoplanetSpecModal.el,
    isOpen: () => exoplanetSpecModal.isOpen(),
    close: (opts) => exoplanetSpecModal.close(opts),
  });
  modalManager.register({
    id: 'lssBao',
    el: lssBaoModal.el,
    isOpen: () => lssBaoModal.isOpen(),
    close: (opts) => lssBaoModal.close(opts),
  });
  modalManager.register({
    id: 'reionization',
    el: reionizationModal.el,
    isOpen: () => reionizationModal.isOpen(),
    close: (opts) => reionizationModal.close(opts),
  });
  modalManager.register({
    id: 'neutronStar',
    el: neutronStarModal.el,
    isOpen: () => neutronStarModal.isOpen(),
    close: (opts) => neutronStarModal.close(opts),
  });
  modalManager.register({
    id: 'shocksCavities',
    el: shocksCavitiesModal.el,
    isOpen: () => shocksCavitiesModal.isOpen(),
    close: (opts) => shocksCavitiesModal.close(opts),
  });
  modalManager.register({
    id: 'timeSeries',
    el: timeSeriesModal.el,
    isOpen: () => timeSeriesModal.isOpen(),
    close: (opts) => timeSeriesModal.close(opts),
  });
  modalManager.register({
    id: 'radioObservatory',
    el: radioObservatoryModal.el,
    isOpen: () => radioObservatoryModal.isOpen(),
    close: (opts) => radioObservatoryModal.close(opts),
  });
  modalManager.register({
    id: 'mhdTopology',
    el: mhdTopologyModal.el,
    isOpen: () => mhdTopologyModal.isOpen(),
    close: (opts) => mhdTopologyModal.close(opts),
  });
  modalManager.register({
    id: 'dustPolarization',
    el: dustPolarizationModal.el,
    isOpen: () => dustPolarizationModal.isOpen(),
    close: (opts) => dustPolarizationModal.close(opts),
  });
  modalManager.register({
    id: 'frbTomography',
    el: frbTomographyModal.el,
    isOpen: () => frbTomographyModal.isOpen(),
    close: (opts) => frbTomographyModal.close(opts),
  });
  modalManager.register({
    id: 'multiSimCompare',
    el: multiSimCompareModal.el,
    isOpen: () => multiSimCompareModal.isOpen(),
    close: (opts) => multiSimCompareModal.close(opts),
  });
  modalManager.register({
    id: 'voigtLab',
    el: voigtLabModal.el,
    isOpen: () => voigtLabModal.isOpen(),
    close: (opts) => voigtLabModal.close(opts),
  });
  modalManager.register({
    id: 'bayesianLab',
    el: bayesianAbsorberModal.el,
    isOpen: () => bayesianAbsorberModal.isOpen(),
    close: (opts) => bayesianAbsorberModal.close(opts),
  });
  modalManager.register({
    id: 'voInterop',
    el: voInteropModal.el,
    isOpen: () => voInteropModal.isOpen(),
    close: (opts) => voInteropModal.close(opts),
  });
  modalManager.register({
    id: 'lensingPhaseSpace',
    el: lensingPhaseSpaceModal.el,
    isOpen: () => lensingPhaseSpaceModal.isOpen(),
    close: (opts) => lensingPhaseSpaceModal.close(opts),
  });
  modalManager.register({
    id: 'jwstAlma',
    el: jwstAlmaModal.el,
    isOpen: () => jwstAlmaModal.isOpen(),
    close: (opts) => jwstAlmaModal.close(opts),
  });
  modalManager.register({
    id: 'substructureLab',
    el: substructureLabModal.el,
    isOpen: () => substructureLabModal.isOpen(),
    close: (opts) => substructureLabModal.close(opts),
  });
  modalManager.register({
    id: 'dmHaloLab',
    el: dmHaloLabModal.el,
    isOpen: () => dmHaloLabModal.isOpen(),
    close: (opts) => dmHaloLabModal.close(opts),
  });
  modalManager.register({
    id: 'igmEor',
    el: igmEorModal.el,
    isOpen: () => igmEorModal.isOpen(),
    close: (opts) => igmEorModal.close(opts),
  });
  modalManager.register({
    id: 'outflowsLab',
    el: outflowsLabModal.el,
    isOpen: () => outflowsLabModal.isOpen(),
    close: (opts) => outflowsLabModal.close(opts),
  });
  modalManager.register({
    id: 'mlPhaseSpace',
    el: mlPhaseSpaceModal.el,
    isOpen: () => mlPhaseSpaceModal.isOpen(),
    close: (opts) => mlPhaseSpaceModal.close(opts),
  });
  modalManager.register({
    id: 'agnSmbh',
    el: agnSmbhModal.el,
    isOpen: () => agnSmbhModal.isOpen(),
    close: (opts) => agnSmbhModal.close(opts),
  });
  modalManager.register({
    id: 'starforgeGmc',
    el: starforgeGmcModal.el,
    isOpen: () => starforgeGmcModal.isOpen(),
    close: (opts) => starforgeGmcModal.close(opts),
  });
  modalManager.register({
    id: 'cosmicRays',
    el: cosmicRaysModal.el,
    isOpen: () => cosmicRaysModal.isOpen(),
    close: (opts) => cosmicRaysModal.close(opts),
  });
  modalManager.register({
    id: 'chemEvo',
    el: chemEvoModal.el,
    isOpen: () => chemEvoModal.isOpen(),
    close: (opts) => chemEvoModal.close(opts),
  });
  modalManager.register({
    id: 'remoteCompute',
    el: remoteComputeModal.el,
    isOpen: () => remoteComputeModal.isOpen(),
    close: (opts) => remoteComputeModal.close(opts),
  });
  modalManager.register({
    id: 'universalImporter',
    el: universalImporterModal.el,
    isOpen: () => universalImporterModal.isOpen(),
    close: (opts) => universalImporterModal.close(opts),
  });
  modalManager.register({
    id: 'lyaMcrt',
    el: lyaMcrtModal.el,
    isOpen: () => lyaMcrtModal.isOpen(),
    close: (opts) => lyaMcrtModal.close(opts),
  });
  modalManager.register({
    id: 'perfProfiler',
    el: perfProfilerModal.el,
    isOpen: () => perfProfilerModal.isOpen(),
    close: (opts) => perfProfilerModal.close(opts),
  });
  modalManager.register({
    id: 'archiveCollector',
    el: archiveCollectorModal.el,
    isOpen: () => archiveCollectorModal.isOpen(),
    close: (opts) => archiveCollectorModal.close(opts),
  });
  modalManager.register({
    id: 'macroRecorder',
    el: macroRecorderModal.el,
    isOpen: () => macroRecorderModal.isOpen(),
    close: (opts) => macroRecorderModal.close(opts),
  });
  modalManager.register({
    id: 'adaptiveLod',
    el: adaptiveLodModal.el,
    isOpen: () => adaptiveLodModal.isOpen(),
    close: (opts) => adaptiveLodModal.close(opts),
  });
  modalManager.register({
    id: 'blindFinder',
    el: blindFinderModal.el,
    isOpen: () => blindFinderModal.isOpen(),
    close: (opts) => blindFinderModal.close(opts),
  });
  modalManager.register({
    id: 'workflowWorkbench',
    el: workflowWorkbenchModal.el,
    isOpen: () => workflowWorkbenchModal.isOpen(),
    close: (opts) => workflowWorkbenchModal.close(opts),
  });
  modalManager.register({
    id: 'askDrawer',
    el: askDrawer.el,
    isOpen: () => askDrawer.isOpen(),
    close: () => {
      askDrawer.close();
      header.setAskOpen(false);
    },
  });
  modalManager.register({
    id: 'notebookConsole',
    el: notebookConsoleDrawer.el,
    isOpen: () => notebookConsoleDrawer.isOpen(),
    close: (opts) => {
      notebookConsoleDrawer.close(opts);
      header.setNotebookConsoleOpen(false);
    },
  });
  modalManager.register({
    id: 'roiBundle',
    el: roiBundlePanel.el,
    nonExclusive: true,
    suppressShortcuts: false,
    isOpen: () => roiBundlePanel.isVisible(),
    close: (opts) => {
      if (!opts?.silent) uisfx.play('popover-close');
      roiBundlePanel.close();
    },
  });

  openScalingExplorer = (mode?: 'atlas' | 'supplementary') => {
    modalManager.open('scalingExplorer', () => scalingExplorerModal.open(mode));
  };

  openMergerHistory = () => {
    modalManager.open('mergerHistory', () => mergerHistoryModal.open());
  };

  openIfuViewer = (initialPath?: string) => {
    modalManager.open('ifuViewer', () => ifuViewerModal.open(initialPath));
  };

  openMorphEnv = () => {
    modalManager.open('morphEnv', () => morphEnvModal.open());
  };

  openMultiMessenger = () => {
    modalManager.open('multiMessenger', () => multiMessengerModal.open());
  };

  openShocksCavities = () => {
    modalManager.open('shocksCavities', () => shocksCavitiesModal.open());
  };

  openTimeSeries = () => {
    modalManager.open('timeSeries', () => timeSeriesModal.open());
  };

  openRadioObservatory = () => {
    modalManager.open('radioObservatory', () => radioObservatoryModal.open());
  };

  openMhdTopology = () => {
    modalManager.open('mhdTopology', () => mhdTopologyModal.open());
  };

  openDustPolarization = () => {
    modalManager.open('dustPolarization', () => dustPolarizationModal.open());
  };

  openFrbTomography = () => {
    modalManager.open('frbTomography', () => frbTomographyModal.open());
  };

  openMultiSimCompare = () => {
    modalManager.open('multiSimCompare', () => multiSimCompareModal.open());
  };

  openJwstAlma = () => {
    modalManager.open('jwstAlma', () => jwstAlmaModal.open());
  };

  openSubstructureLab = () => {
    modalManager.open('substructureLab', () => substructureLabModal.open());
  };

  openDmHaloLab = () => {
    modalManager.open('dmHaloLab', () => dmHaloLabModal.open());
  };

  openIgmEor = () => {
    modalManager.open('igmEor', () => igmEorModal.open());
  };

  openOutflowsLab = () => {
    modalManager.open('outflowsLab', () => outflowsLabModal.open());
  };

  openMlPhaseSpace = () => {
    modalManager.open('mlPhaseSpace', () => mlPhaseSpaceModal.open());
  };

  openAgnSmbh = () => {
    modalManager.open('agnSmbh', () => agnSmbhModal.open());
  };

  openStarforgeGmc = () => {
    modalManager.open('starforgeGmc', () => starforgeGmcModal.open());
  };

  openCosmicRays = () => {
    modalManager.open('cosmicRays', () => cosmicRaysModal.open());
  };

  openChemEvo = () => {
    modalManager.open('chemEvo', () => chemEvoModal.open());
  };

  openXrismSz = () => {
    modalManager.open('xrismSz', () => xrismSzModal.open());
  };

  openGwSmbh = () => {
    modalManager.open('gwSmbh', () => gwSmbhModal.open());
  };

  openTransients = () => {
    modalManager.open('transients', () => transientsModal.open());
  };

  openMockSps = () => {
    modalManager.open('mockSps', () => mockSpsModal.open());
  };

  openProtoDisk = () => {
    modalManager.open('protoDisk', () => protoDiskModal.open());
  };

  openExoplanetSpec = () => {
    modalManager.open('exoplanetSpec', () => exoplanetSpecModal.open());
  };

  openLssBao = () => {
    modalManager.open('lssBao', () => lssBaoModal.open());
  };

  openReionization = () => {
    modalManager.open('reionization', () => reionizationModal.open());
  };

  openNeutronStar = () => {
    modalManager.open('neutronStar', () => neutronStarModal.open());
  };

  openVoigtLab = () => {
    modalManager.open('voigtLab', () => voigtLabModal.open('demo_cos_ovi'));
  };

  openBlindFinder = () => {
    modalManager.open('blindFinder', () => blindFinderModal.open());
  };

  openBayesianLab = (presetId?: string) => {
    modalManager.open('bayesianLab', () => {
      void bayesianAbsorberModal.open(presetId);
    });
  };

  openVoInterop = (tab: VoInteropTabId = 'votable') => {
    modalManager.open('voInterop', () => voInteropModal.open(tab));
  };

  openLensingPhaseSpace = () => {
    modalManager.open('lensingPhaseSpace', () => lensingPhaseSpaceModal.open());
  };

  openRemoteCompute = () => {
    modalManager.open('remoteCompute', () => remoteComputeModal.open());
  };

  openUniversalImporter = (demoId?: string) => {
    modalManager.open('universalImporter', () => universalImporterModal.open(demoId));
  };

  openLyaMcrt = () => {
    modalManager.open('lyaMcrt', () => lyaMcrtModal.open());
  };

  openPerfProfiler = () => {
    modalManager.open('perfProfiler', () => perfProfilerModal.open());
  };

  openArchiveCollector = () => {
    modalManager.open('archiveCollector', () => archiveCollectorModal.open());
  };

  openMacroRecorder = (tab?: MacroPreviewTabId) => {
    modalManager.open('macroRecorder', () => macroRecorderModal.open(tab));
  };

  openAdaptiveLod = () => {
    modalManager.open('adaptiveLod', () => adaptiveLodModal.open());
  };

  openWorkflowWorkbench = () => {
    modalManager.open('workflowWorkbench', () => workflowWorkbenchModal.open());
  };

  launchWorkflowById = (workflowId: string, stepIndex?: number) => {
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
      });
    }
  });
  openSpectrumExplainer = (initialCase?: ExplainerCaseId) => {
    modalManager.open('explainer', () => explainerModal.open(initialCase));
  };

  toggleAskDrawer = () => {
    if (askDrawer.isOpen()) {
      modalManager.close('askDrawer');
      return;
    }
    modalManager.open('askDrawer', () => {
      askDrawer.open();
      header.setAskOpen(true);
    });
  };

  toggleNotebookConsole = (snippetId?: string) => {
    if (!snippetId && notebookConsoleDrawer.isOpen()) {
      modalManager.close('notebookConsole');
      return;
    }
    modalManager.open('notebookConsole', () => {
      notebookConsoleDrawer.open(snippetId);
      header.setNotebookConsoleOpen(true);
    });
  };

  const openExportStudio = (mode: 'figure' | 'session' = 'figure') => {
    modalManager.open('export', () => exportModal.open(mode));
  };

  const toggleShortcutsModal = () => {
    if (shortcutsModal.isOpen()) {
      modalManager.close('shortcuts');
      return;
    }
    modalManager.open('shortcuts', () => shortcutsModal.open());
  };

  openSettingsModal = () => {
    if (settingsModal.isOpen()) {
      modalManager.close('settings');
      return;
    }
    modalManager.open('settings', () => settingsModal.open());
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
    palette.refreshPresets();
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
        ? spectra.getAnalysisView().pinCurrentAsReference() ?? spectra.pinCurrentAsReference()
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
      roiBundlePanel.setActiveObject(store.get().activeObject, store.get().engineMode);
      roiBundlePanel.setHostedSightlines(spectra.getAnalysisView().getActiveCatalogEntries());
      roiBundlePanel.open();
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
      'v_los blue-to-amber velocity ribbon with absorber beads',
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
        ? 'Ionization Grid: CLOUDY c23.01 / FG20'
        : 'Ionization Grid: CLOUDY c17.03 / FG11',
      model === 'c23-fg20' ? 'CHIANTI v10 + FG20 UVB' : 'THOR / IllustrisTNG baseline',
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

    roiBundlePanel.setActiveObject(obj, st.engineMode);
    roiBundlePanel.setHostedSightlines(spectra.getAnalysisView().getActiveCatalogEntries());
    roiBundlePanel.setRoiBox(payload, { openPanel: true });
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

    const catalogEntries = spectra.getAnalysisView().getActiveCatalogEntries();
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

  const palette = new CommandPalette(
    () => {
      void spectra.castRay();
    },
    {
      onPinCompare: pinComparisonReference,
      onClearCompare: clearComparisonReference,
      onOpenExport: () => openExportStudio('figure'),
      onTogglePerfHud: togglePerfHud,
      onCameraPreset: applyCameraPreset,
      onToggleRoiProbe: toggleRoiProbe,
      onToggleProjection: toggleProjectionMode,
      onResetDepthSlab: resetDepthSlab,
      onCopyLatexTable: copy12IonLatexTable,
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
      onOpenTimeSeries: () => openTimeSeries(),
      onOpenRadioObservatory: () => openRadioObservatory(),
      onOpenMhdTopology: () => openMhdTopology(),
      onOpenDustPolarization: () => openDustPolarization(),
      onOpenFrbTomography: () => openFrbTomography(),
      onOpenMultiSimCompare: () => openMultiSimCompare(),
      onOpenVoigtLab: () => openVoigtLab(),
      onOpenBlindFinder: () => openBlindFinder(),
      onOpenVoInterop: (tab) => openVoInterop(tab),
      onOpenLensingPhaseSpace: () => openLensingPhaseSpace(),
      onOpenJwstAlma: () => openJwstAlma(),
      onOpenMockSps: () => openMockSps(),
      onOpenSubstructureLab: () => openSubstructureLab(),
      onOpenDmHaloLab: () => openDmHaloLab(),
      onOpenIgmEor: () => openIgmEor(),
    onOpenReionization: () => openReionization(),
    onOpenNeutronStar: () => openNeutronStar(),
      onOpenOutflowsLab: () => openOutflowsLab(),
      onOpenMlPhaseSpace: () => openMlPhaseSpace(),
      onOpenAgnSmbh: () => openAgnSmbh(),
      onOpenStarforgeGmc: () => openStarforgeGmc(),
      onOpenProtoDisk: () => openProtoDisk(),
      onOpenExoplanetSpec: () => openExoplanetSpec(),
      onOpenLssBao: () => openLssBao(),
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
      onLaunchWorkflow: (workflowId) => launchWorkflowById(workflowId),
      onSetUiMode: (mode) => setUiMode(mode),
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
    },
  );

  modalManager.register({
    id: 'palette',
    el: palette.el,
    isOpen: () => store.get().paletteOpen,
    close: (opts) => {
      if (!store.get().paletteOpen) return;
      if (!opts?.silent) uisfx.play('popover-close');
      store.patch({ paletteOpen: false });
    },
  });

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
    roiBundlePanel.setHostedSightlines(detail.entries);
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
  perfHud.onVisibilityChange((visible) => {
    viewport.setTelemetrySubscribed(visible);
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

  const body = document.createElement('div');
  body.className = 'studio-body';
  body.append(rail.el, split.el);

  shell.append(header.el, body, statusBar.el);
  root.append(
    shell,
    palette.el,
    hdf5Modal.el,
    helpModal.el,
    helpModal.updateEl,
    exportModal.el,
    figureComposerModal.el,
    shortcutsModal.el,
    settingsModal.el,
    explainerModal.el,
    scalingExplorerModal.el,
    diskIsmModal.el,
    mergerHistoryModal.el,
    ifuViewerModal.el,
    morphEnvModal.el,
    multiMessengerModal.el,
    xrismSzModal.el,
    gwSmbhModal.el,
    transientsModal.el,
    shocksCavitiesModal.el,
    timeSeriesModal.el,
    radioObservatoryModal.el,
    mhdTopologyModal.el,
    dustPolarizationModal.el,
    frbTomographyModal.el,
    multiSimCompareModal.el,
    voigtLabModal.el,
    blindFinderModal.el,
    bayesianAbsorberModal.el,
    voInteropModal.el,
    lensingPhaseSpaceModal.el,
    lyaMcrtModal.el,
    adaptiveLodModal.el,
    jwstAlmaModal.el,
    mockSpsModal.el,
    substructureLabModal.el,
    dmHaloLabModal.el,
    igmEorModal.el,
    reionizationModal.el,
    neutronStarModal.el,
    outflowsLabModal.el,
    mlPhaseSpaceModal.el,
    agnSmbhModal.el,
    starforgeGmcModal.el,
    protoDiskModal.el,
    exoplanetSpecModal.el,
    lssBaoModal.el,
    cosmicRaysModal.el,
    chemEvoModal.el,
    remoteComputeModal.el,
    universalImporterModal.el,
    perfProfilerModal.el,
    archiveCollectorModal.el,
    macroRecorderModal.el,
    workflowWorkbenchModal.el,
    workflowStepper.el,
    askDrawer.el,
    notebookConsoleDrawer.el,
    perfHud.el,
    roiBundlePanel.el,
  );

  installTooltipManager();
  installModalFocusTrap();
  initLiveRpcSync();
  void remoteComputeModal.syncStatusSilently();

  settingsStore.subscribe((_s, changed) => {
    if (changed.has('showPerfFooter') || changed.has('uiDensity')) {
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
  window.addEventListener('cgs:open-voigt-lab', (ev) => {
    const detail = (
      ev as CustomEvent<{
        spec?: import('./types').IonSpectrum;
        state?: import('./types').StudioState;
      } | null>
    ).detail;
    if (detail?.spec) {
      modalManager.open('voigtLab', () => {
        voigtLabModal.openWithIonSpectrum(detail.spec!, detail.state);
      });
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
      spectra.getAnalysisView().setSelectedIon(ionCandidate);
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
    if (changed.has('railCollapsed') || changed.has('layoutMode') || changed.has('uiMode')) {
      window.setTimeout(handleResize, 165);
    }
    if (changed.has('activeObject') || changed.has('engineMode')) {
      const isLocal =
        state.engineMode === 'rust-local' ||
        Boolean(state.activeObject.hdf5Path) ||
        state.activeObject.id.startsWith('native-');
      if (!isLocal) {
        spectra.getAnalysisView().setLosProfile(null);
      }
      roiBundlePanel.setActiveObject(state.activeObject, state.engineMode);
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
    }
    const activeStoreModalId = state.paletteOpen
      ? 'palette'
      : state.hdf5ModalOpen
        ? 'hdf5'
        : state.helpModalOpen
          ? 'help'
          : state.updateModalOpen
            ? 'update'
            : null;
    if (activeStoreModalId) {
      modalManager.noteOpened(activeStoreModalId, { closeOthers: true });
    }
  });

  // Native Tauri v2 OS Menu Bar listener (safe no-op in browser mode)
  const tauriListen = (window as unknown as { __TAURI__?: TauriGlobalLike }).__TAURI__?.event?.listen;
  if (typeof tauriListen === 'function') {
    const handleNativeMenuAction = (actionId: string) => {
      const cur = store.get();
      switch (actionId) {
        case 'menu:open-hdf5':
          modalManager.open('hdf5', () => store.patch({ hdf5ModalOpen: true }));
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
          store.openHelp('credits');
          break;
        case 'menu:updater':
          exportModal.close({ silent: true });
          uisfx.play('popover-open');
          store.openUpdateModal();
          break;
      }
    };

    try {
      void tauriListen('cgs-menu-action', (ev) => {
        if (typeof ev?.payload === 'string') {
          handleNativeMenuAction(ev.payload);
        }
      });
    } catch {
      // ignore if native menu event bridge is unavailable
    }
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
    preventDefault: () => void;
  }

  const handleGlobalShortcut = (e: ShortcutKeyInput): void => {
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
      if (!isInput && !isEditableShortcutTarget(e.target)) {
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
      if (!isInput && !isEditableShortcutTarget(e.target)) {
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

    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && lowerKey === 'j') {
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

    if (
      ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && lowerKey === 'j') ||
      (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.key === '`' || e.code === 'Backquote'))
    ) {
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
      modalManager.open('hdf5', () => store.patch({ hdf5ModalOpen: true }));
      return;
    }

    if (e.key === 'Escape') {
      if (modalManager.dismissTopOnEscape()) {
        return;
      }
      if (e.fromIframe) {
        const zoomClose = document.querySelector<HTMLButtonElement>(
          '.ion-zoom-backdrop.open [data-action="close"]',
        );
        if (zoomClose) {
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
        getOpenModalBackdrops().some((el) => el !== shortcutsModal.el);
      if (shortcutsModal.isOpen() || !otherModalOpen) {
        e.preventDefault();
        toggleShortcutsModal();
        return;
      }
    }

    const hasOpenOverlay = getOpenModalBackdrops().length > 0;
    if (
      isInput ||
      modalManager.shouldSuppressGlobalShortcuts() ||
      hasOpenOverlay ||
      Boolean(!e.fromIframe && target?.closest('[role="dialog"]'))
    ) {
      return;
    }

    if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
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
      return;
    }

    const noModifiers = !e.metaKey && !e.ctrlKey && !e.altKey;

    if (e.code === 'Space' && noModifiers && !e.shiftKey) {
      e.preventDefault();
      uisfx.play('ray');
      void spectra.castRay();
    } else if (noModifiers && !e.shiftKey && (e.key === '\\' || e.code === 'Backslash')) {
      e.preventDefault();
      uisfx.play('click');
      store.patch({ railCollapsed: !st.railCollapsed });
    } else if (noModifiers && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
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
    } else if (noModifiers && !e.shiftKey && lowerKey === 't') {
      e.preventDefault();
      uisfx.play('click');
      store.patch({ theme: st.theme === 'dark' ? 'light' : 'dark' });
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
      preventDefault: () => e.preventDefault(),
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
    if (
      ev.origin &&
      ev.origin !== 'null' &&
      window.location.origin !== 'null' &&
      ev.origin !== window.location.origin
    ) {
      return;
    }
    const iframe = viewport.el.querySelector<HTMLIFrameElement>('iframe');
    if (iframe?.contentWindow && ev.source && ev.source !== iframe.contentWindow) {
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

  installWindowHdf5DropOverlay(root, hdf5Modal, showToast);

  // Auto-activate URL deep-linked Guided Science Workflow (?workflow=<id>&step=<n>)
  const deepLinkedWorkflow = workflowEngine.applyUrlDeepLink();
  if (deepLinkedWorkflow) {
    if (store.get().uiMode !== 'research') {
      setUiMode('research', { silentToast: true });
    }
    requestAnimationFrame(() => {
      launchWorkflowStep(deepLinkedWorkflow.workflow, deepLinkedWorkflow.stepIndex);
    });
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

bootstrap();
