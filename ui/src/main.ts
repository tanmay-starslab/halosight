import './styles/studio.css';
import {
  API_BASE,
  checkBackendHealth,
  formatPhysicalLength,
  getPhysicalRayBounds,
  openNativeSnapshot,
} from './api/client';
import { initLiveRpcSync, liveRpcClient } from './api/liveRpc';
import {
  AskChatDrawer,
  type AskNavigateAction,
  type AskStudioContext,
} from './components/AskChatDrawer';
import { CommandPalette } from './components/CommandPalette';
import { DiskIsmModal } from './components/DiskIsmModal';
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
import { MergerHistoryModal } from './components/MergerHistoryModal';
import { MorphEnvModal } from './components/MorphEnvModal';
import { ShocksCavitiesModal } from './components/ShocksCavitiesModal';
import { TimeSeriesStudioModal } from './components/TimeSeriesStudioModal';
import { MultiMessengerModal } from './components/MultiMessengerModal';
import { MultiSimCompareModal } from './components/MultiSimCompareModal';
import { PerfHud } from './components/PerfHud';
import { RadioObservatoryModal } from './components/RadioObservatoryModal';
import { VoigtLabModal } from './components/VoigtLabModal';
import { BayesianAbsorberModal } from './components/BayesianAbsorberModal';
import { JwstAlmaModal } from './components/JwstAlmaModal';
import { RemoteComputeModal } from './components/RemoteComputeModal';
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
import { CATALOG_OBJECTS } from './data/catalog';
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
import { settingsStore } from './state/settings';
import { store } from './state/store';
import {
  isEditableShortcutTarget,
  UndoHistoryStack,
  type UndoSnapshot,
} from './state/undoHistory';
import {
  getActiveWorkspacePresetId,
  getWorkspacePresetById,
  saveCustomWorkspacePreset,
  setActiveWorkspacePresetId,
} from './state/workspacePresets';
import type {
  CosmicObject,
  FieldId,
  LayoutMode,
  ScaleId,
  SpectraViewMode,
  ThemeMode,
  TransferPresetId,
} from './types';
import { uisfx } from './utils/uisfx';

const OPEN_MODAL_SELECTOR =
  '.modal-backdrop.open, .ion-zoom-backdrop.open, .palette-backdrop.open';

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
    if (target && !top.backdrop.contains(target)) {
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
  let openMultiSimCompare = (): void => {};
  let openVoigtLab = (): void => {};
  let openBayesianLab = (_presetId?: string): void => {};
  let openVoInterop = (_tab?: VoInteropTabId): void => {};
  let openLensingPhaseSpace = (): void => {};
  let openJwstAlma = (): void => {};
  let openRemoteCompute = (): void => {};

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

  const spectra = new SpectraPane({
    onIonFocusChange: (ionId) => {
      spectra.getAnalysisView().setSelectedIon(ionId);
    },
    onOpenExplainer: () => openSpectrumExplainer(),
  });

  let openSettingsModal: () => void = () => {};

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
    onOpenShocksCavities: () => openShocksCavities(),
    onOpenTimeSeries: () => openTimeSeries(),
    onOpenRadioObservatory: () => openRadioObservatory(),
    onOpenMultiSimCompare: () => openMultiSimCompare(),
    onOpenVoigtLab: () => openVoigtLab(),
    onOpenBayesianLab: () => openBayesianLab(),
    onOpenVoInterop: (tab) => openVoInterop(tab),
    onOpenLensingPhaseSpace: () => openLensingPhaseSpace(),
    onOpenJwstAlma: () => openJwstAlma(),
    onOpenRemoteCompute: () => openRemoteCompute(),
  });

  const showToast = createToastController(root);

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
  const radioObservatoryModal = new RadioObservatoryModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const multiSimCompareModal = new MultiSimCompareModal({
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const voigtLabModal = new VoigtLabModal({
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
  const jwstAlmaModal = new JwstAlmaModal({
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
  const shortcutsModal = new ShortcutsModal();
  const settingsModal = new SettingsModal({
    onOpenTngApiTab: () => {
      store.closeAllModals();
      hdf5Modal.setActiveTab('tng');
      store.patch({ hdf5ModalOpen: true });
    },
    onOpenShortcuts: () => {
      shortcutsModal.open();
    },
    onNotify: (msg, sub) => showToast(msg, sub),
  });
  const perfHud = new PerfHud();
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
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (diskIsmModal.isModalOpen()) diskIsmModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    store.closeAllModals();
    figureComposerModal.open();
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
      scalingExplorerModal.close({ silent: true });
      store.closeAllModals();
      hdf5Modal.setActiveTab('catalogs');
      store.patch({ hdf5ModalOpen: true });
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
    store.closeAllModals();
    scalingExplorerModal.close({ silent: true });
    ifuViewerModal.close({ silent: true });
    morphEnvModal.close({ silent: true });
    diskIsmModal.open();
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
    const VALID_TF_PRESETS: ReadonlySet<string> = new Set([
      'ramp',
      'thor',
      'nelson16',
      'iso',
      'clouds',
    ]);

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
      if (typeof input.species === 'string') {
        const sp = input.species.trim();
        if (VALID_3D_FIELDS.has(sp)) {
          store.patch({ activeField: sp as FieldId });
          applied.species = sp;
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
      return { ok: true, ...applied, activeField: store.get().activeField };
    }

    if (name === 'list_galaxies') {
      const all = [...store.get().nativeSnapshots, ...CATALOG_OBJECTS];
      let rows = all.slice();
      if (typeof input.sim === 'string' && input.sim.trim()) {
        const simLower = input.sim.trim().toLowerCase();
        rows = rows.filter((o) => o.suite.toLowerCase().includes(simLower));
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

  openScalingExplorer = (mode?: 'atlas' | 'supplementary') => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (diskIsmModal.isModalOpen()) diskIsmModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    scalingExplorerModal.open(mode);
  };

  openMergerHistory = () => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    mergerHistoryModal.open();
  };

  openIfuViewer = (initialPath?: string) => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (diskIsmModal.isModalOpen()) diskIsmModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    store.closeAllModals();
    ifuViewerModal.open(initialPath);
  };

  openMorphEnv = () => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    store.closeAllModals();
    morphEnvModal.open();
  };

  openMultiMessenger = () => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    store.closeAllModals();
    multiMessengerModal.open();
  };

  openShocksCavities = () => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (diskIsmModal.isModalOpen()) diskIsmModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    store.closeAllModals();
    shocksCavitiesModal.open();
  };

  openTimeSeries = () => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (diskIsmModal.isModalOpen()) diskIsmModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    store.closeAllModals();
    timeSeriesModal.open();
  };

  openRadioObservatory = () => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (diskIsmModal.isModalOpen()) diskIsmModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (settingsModal.isOpen()) settingsModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (voInteropModal.isOpen()) voInteropModal.close({ silent: true });
    if (jwstAlmaModal.isOpen()) jwstAlmaModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    radioObservatoryModal.open();
  };

  openMultiSimCompare = () => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (diskIsmModal.isModalOpen()) diskIsmModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (settingsModal.isOpen()) settingsModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (jwstAlmaModal.isOpen()) jwstAlmaModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    multiSimCompareModal.open();
  };

  openJwstAlma = () => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (diskIsmModal.isModalOpen()) diskIsmModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (settingsModal.isOpen()) settingsModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (voInteropModal.isOpen()) voInteropModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    jwstAlmaModal.open();
  };

  openVoigtLab = () => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (diskIsmModal.isModalOpen()) diskIsmModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (settingsModal.isOpen()) settingsModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (voInteropModal.isOpen()) voInteropModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    voigtLabModal.open('demo_cos_ovi');
  };

  openBayesianLab = (presetId?: string) => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (diskIsmModal.isModalOpen()) diskIsmModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (settingsModal.isOpen()) settingsModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (voInteropModal.isOpen()) voInteropModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (jwstAlmaModal.isOpen()) jwstAlmaModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    void bayesianAbsorberModal.open(presetId);
  };

  openVoInterop = (tab: VoInteropTabId = 'votable') => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (diskIsmModal.isModalOpen()) diskIsmModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (settingsModal.isOpen()) settingsModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    voInteropModal.open(tab);
  };

  openLensingPhaseSpace = () => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (diskIsmModal.isModalOpen()) diskIsmModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (settingsModal.isOpen()) settingsModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (voInteropModal.isOpen()) voInteropModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (jwstAlmaModal.isOpen()) jwstAlmaModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    lensingPhaseSpaceModal.open();
  };

  openRemoteCompute = () => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (diskIsmModal.isModalOpen()) diskIsmModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (settingsModal.isOpen()) settingsModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (voInteropModal.isOpen()) voInteropModal.close({ silent: true });
    if (jwstAlmaModal.isOpen()) jwstAlmaModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    remoteComputeModal.open();
  };

  openSpectrumExplainer = (initialCase?: ExplainerCaseId) => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    explainerModal.open(initialCase);
  };

  toggleAskDrawer = () => {
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
      return;
    }
    if (explainerModal.isOpen()) {
      explainerModal.close({ silent: true });
    }
    if (scalingExplorerModal.isOpen()) {
      scalingExplorerModal.close({ silent: true });
    }
    if (mergerHistoryModal.isOpen()) {
      mergerHistoryModal.close({ silent: true });
    }
    if (ifuViewerModal.isOpen()) {
      ifuViewerModal.close({ silent: true });
    }
    if (morphEnvModal.isOpen()) {
      morphEnvModal.close({ silent: true });
    }
    if (multiMessengerModal.isOpen()) {
      multiMessengerModal.close({ silent: true });
    }
    if (shocksCavitiesModal.isOpen()) {
      shocksCavitiesModal.close({ silent: true });
    }
    if (timeSeriesModal.isOpen()) {
      timeSeriesModal.close({ silent: true });
    }
    if (radioObservatoryModal.isOpen()) {
      radioObservatoryModal.close({ silent: true });
    }
    if (lensingPhaseSpaceModal.isOpen()) {
      lensingPhaseSpaceModal.close({ silent: true });
    }
    if (multiSimCompareModal.isOpen()) {
      multiSimCompareModal.close({ silent: true });
    }
    if (voigtLabModal.isOpen()) {
      voigtLabModal.close({ silent: true });
    }
    if (remoteComputeModal.isOpen()) {
      remoteComputeModal.close({ silent: true });
    }
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    askDrawer.open();
    header.setAskOpen(true);
  };

  const openExportStudio = (mode: 'figure' | 'session' = 'figure') => {
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (voInteropModal.isOpen()) voInteropModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    shortcutsModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    exportModal.open(mode);
  };

  const toggleShortcutsModal = () => {
    if (shortcutsModal.isOpen()) {
      shortcutsModal.close();
      return;
    }
    if (settingsModal.isOpen()) settingsModal.close({ silent: true });
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (lensingPhaseSpaceModal.isOpen()) lensingPhaseSpaceModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (remoteComputeModal.isOpen()) remoteComputeModal.close({ silent: true });
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    exportModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    shortcutsModal.open();
  };

  openSettingsModal = () => {
    if (settingsModal.isOpen()) {
      settingsModal.close();
      return;
    }
    if (explainerModal.isOpen()) explainerModal.close({ silent: true });
    if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
    if (diskIsmModal.isModalOpen()) diskIsmModal.close({ silent: true });
    if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
    if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
    if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
    if (multiMessengerModal.isOpen()) multiMessengerModal.close({ silent: true });
    if (shocksCavitiesModal.isOpen()) shocksCavitiesModal.close({ silent: true });
    if (timeSeriesModal.isOpen()) timeSeriesModal.close({ silent: true });
    if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
    if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
    if (voigtLabModal.isOpen()) voigtLabModal.close({ silent: true });
    if (bayesianAbsorberModal.isOpen()) bayesianAbsorberModal.close({ silent: true });
    if (askDrawer.isOpen()) {
      askDrawer.close();
      header.setAskOpen(false);
    }
    shortcutsModal.close({ silent: true });
    exportModal.close({ silent: true });
    figureComposerModal.close({ silent: true });
    store.closeAllModals();
    settingsModal.open();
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
      cameraPreset: lastCameraPreset,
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
      onOpenShocksCavities: () => openShocksCavities(),
      onOpenSettings: () => openSettingsModal(),
      onOpenTimeSeries: () => openTimeSeries(),
      onOpenRadioObservatory: () => openRadioObservatory(),
      onOpenMultiSimCompare: () => openMultiSimCompare(),
      onOpenVoigtLab: () => openVoigtLab(),
      onOpenVoInterop: (tab) => openVoInterop(tab),
      onOpenLensingPhaseSpace: () => openLensingPhaseSpace(),
      onOpenJwstAlma: () => openJwstAlma(),
      onOpenRemoteCompute: () => openRemoteCompute(),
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
    perfToggleBtn.setAttribute('aria-pressed', 'false');
    perfToggleBtn.title = 'Toggle GPU / FPS Performance Telemetry HUD';
    perfToggleBtn.textContent = 'Perf';
    perfToggleBtn.addEventListener('click', () => {
      togglePerfHud();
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
    shocksCavitiesModal.el,
    timeSeriesModal.el,
    radioObservatoryModal.el,
    multiSimCompareModal.el,
    voigtLabModal.el,
    bayesianAbsorberModal.el,
    voInteropModal.el,
    lensingPhaseSpaceModal.el,
    jwstAlmaModal.el,
    remoteComputeModal.el,
    askDrawer.el,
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
      if (askDrawer.isOpen()) {
        askDrawer.close();
        header.setAskOpen(false);
      }
      if (radioObservatoryModal.isOpen()) radioObservatoryModal.close({ silent: true });
      store.closeAllModals();
      voigtLabModal.openWithIonSpectrum(detail.spec, detail.state);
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
    if (changed.has('railCollapsed') || changed.has('layoutMode')) {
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
    if (
      state.paletteOpen ||
      state.hdf5ModalOpen ||
      state.helpModalOpen ||
      state.updateModalOpen
    ) {
      if (exportModal.isOpen()) exportModal.close({ silent: true });
      if (figureComposerModal.isOpen()) figureComposerModal.close({ silent: true });
      if (shortcutsModal.isOpen()) shortcutsModal.close({ silent: true });
      if (settingsModal.isOpen()) settingsModal.close({ silent: true });
      if (explainerModal.isOpen()) explainerModal.close({ silent: true });
      if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
      if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
      if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
      if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
      if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
      if (askDrawer.isOpen()) {
        askDrawer.close();
        header.setAskOpen(false);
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
          exportModal.close({ silent: true });
          store.closeAllModals();
          store.patch({ hdf5ModalOpen: true });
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
      const next = !store.get().paletteOpen;
      exportModal.close({ silent: true });
      figureComposerModal.close({ silent: true });
      shortcutsModal.close({ silent: true });
      settingsModal.close({ silent: true });
      if (explainerModal.isOpen()) explainerModal.close({ silent: true });
      if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
      if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
      if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
      if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
      if (voInteropModal.isOpen()) voInteropModal.close({ silent: true });
      if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
      if (askDrawer.isOpen()) {
        askDrawer.close();
        header.setAskOpen(false);
      }
      store.closeAllModals();
      store.patch({ paletteOpen: next });
      return;
    }

    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && lowerKey === 'j') {
      e.preventDefault();
      exportModal.close({ silent: true });
      shortcutsModal.close({ silent: true });
      if (explainerModal.isOpen()) explainerModal.close({ silent: true });
      if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
      if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
      if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
      if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
      if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
      if (askDrawer.isOpen()) {
        askDrawer.close();
        header.setAskOpen(false);
      }
      store.closeAllModals();
      if (store.get().layoutMode === '3d') {
        store.patch({ layoutMode: 'split' });
      }
      spectra.toggleSightlineFinder();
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
      exportModal.close({ silent: true });
      shortcutsModal.close({ silent: true });
      if (explainerModal.isOpen()) explainerModal.close({ silent: true });
      if (scalingExplorerModal.isOpen()) scalingExplorerModal.close({ silent: true });
      if (mergerHistoryModal.isOpen()) mergerHistoryModal.close({ silent: true });
      if (ifuViewerModal.isOpen()) ifuViewerModal.close({ silent: true });
      if (morphEnvModal.isOpen()) morphEnvModal.close({ silent: true });
      if (voInteropModal.isOpen()) voInteropModal.close({ silent: true });
      if (multiSimCompareModal.isOpen()) multiSimCompareModal.close({ silent: true });
      if (askDrawer.isOpen()) {
        askDrawer.close();
        header.setAskOpen(false);
      }
      store.closeAllModals();
      store.patch({ hdf5ModalOpen: true });
      return;
    }

    if (e.key === 'Escape') {
      if (spectra.isSightlineFinderOpen()) {
        spectra.closeSightlineFinder();
        return;
      }
      if (morphEnvModal.isOpen()) {
        morphEnvModal.close();
        return;
      }
      if (jwstAlmaModal.isOpen()) {
        jwstAlmaModal.close();
        return;
      }
      if (bayesianAbsorberModal.isOpen()) {
        bayesianAbsorberModal.close();
        return;
      }
      if (remoteComputeModal.isOpen()) {
        remoteComputeModal.close();
        return;
      }
      if (voInteropModal.isOpen()) {
        voInteropModal.close();
        return;
      }
      if (shocksCavitiesModal.isOpen()) {
        shocksCavitiesModal.close();
        return;
      }
      if (timeSeriesModal.isOpen()) {
        timeSeriesModal.close();
        return;
      }
      if (radioObservatoryModal.isOpen()) {
        radioObservatoryModal.close();
        return;
      }
      if (lensingPhaseSpaceModal.isOpen()) {
        lensingPhaseSpaceModal.close();
        return;
      }
      if (multiSimCompareModal.isOpen()) {
        multiSimCompareModal.close();
        return;
      }
      if (mergerHistoryModal.isOpen()) {
        mergerHistoryModal.close();
        return;
      }
      if (scalingExplorerModal.isOpen()) {
        scalingExplorerModal.close();
        return;
      }
      if (diskIsmModal.isModalOpen()) {
        diskIsmModal.close();
        return;
      }
      if (explainerModal.isOpen()) {
        explainerModal.close();
        return;
      }
      if (ifuViewerModal.isOpen()) {
        ifuViewerModal.close();
        return;
      }
      if (askDrawer.isOpen()) {
        askDrawer.close();
        header.setAskOpen(false);
        return;
      }
      if (settingsModal.isOpen()) {
        settingsModal.close();
        return;
      }
      if (shortcutsModal.isOpen()) {
        shortcutsModal.close();
        return;
      }
      if (exportModal.isOpen()) {
        exportModal.close();
        return;
      }
      if (figureComposerModal.isOpen()) {
        figureComposerModal.close();
        return;
      }
      if (roiBundlePanel.isVisible()) {
        uisfx.play('popover-close');
        roiBundlePanel.close();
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
      const st = store.get();
      if (st.paletteOpen || st.hdf5ModalOpen || st.helpModalOpen || st.updateModalOpen) {
        uisfx.play('popover-close');
        store.closeAllModals();
      }
      return;
    }

    const st = store.get();
    const noCommandMods = !e.metaKey && !e.ctrlKey && !e.altKey;
    const isQuestionKey = noCommandMods && (e.key === '?' || (e.shiftKey && e.code === 'Slash'));
    if (isQuestionKey && !isInput) {
      const otherModalOpen =
        st.paletteOpen ||
        st.hdf5ModalOpen ||
        st.helpModalOpen ||
        st.updateModalOpen ||
        exportModal.isOpen() ||
        figureComposerModal.isOpen() ||
        explainerModal.isOpen() ||
        scalingExplorerModal.isOpen() ||
        diskIsmModal.isModalOpen() ||
        mergerHistoryModal.isOpen() ||
        ifuViewerModal.isOpen() ||
        morphEnvModal.isOpen() ||
        multiSimCompareModal.isOpen() ||
        askDrawer.isOpen() ||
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
      spectra.isSightlineFinderOpen() ||
      st.paletteOpen ||
      st.hdf5ModalOpen ||
      st.helpModalOpen ||
      st.updateModalOpen ||
      exportModal.isOpen() ||
      figureComposerModal.isOpen() ||
      shortcutsModal.isOpen() ||
      settingsModal.isOpen() ||
      explainerModal.isOpen() ||
      scalingExplorerModal.isOpen() ||
      diskIsmModal.isModalOpen() ||
      mergerHistoryModal.isOpen() ||
      morphEnvModal.isOpen() ||
      askDrawer.isOpen() ||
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
