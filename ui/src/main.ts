import './styles/studio.css';
import { checkBackendHealth, openNativeSnapshot } from './api/client';
import { CommandPalette } from './components/CommandPalette';
import { Hdf5Modal } from './components/Hdf5Modal';
import { HelpModal } from './components/HelpModal';
import { ScaleRail } from './components/ScaleRail';
import { SpectraPane } from './components/SpectraPane';
import { SplitPane } from './components/SplitPane';
import { StatusBar } from './components/StatusBar';
import { TopHeader } from './components/TopHeader';
import { Viewport3D } from './components/Viewport3D';
import { store } from './state/store';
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

function isHdf5Filename(name: string): boolean {
  return /\.(hdf5|h5)$/i.test(name.trim());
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
  overlay.setAttribute('aria-label', 'Drop HDF5 simulation snapshot');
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
      <div class="cgs-dnd-title">Drop .hdf5 / .h5 Simulation Snapshot to Load in Rust Engine</div>
      <div class="cgs-dnd-sub">
        Streams Voronoi, SPH, or AMR gas cells directly into the local Rust KD-tree &amp; CLOUDY c17.03 engine
      </div>
      <div class="cgs-dnd-badges mono">
        <span>IllustrisTNG</span>
        <span>FIRE-2</span>
        <span>EAGLE</span>
        <span>SIMBA</span>
        <span>Enzo / FOGGIE</span>
        <span>Athena++</span>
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
    showToast('Loading HDF5 snapshot…', fileLabel);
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
        `${res.latencyMs.toFixed(1)} ms · ${res.source === 'rust-local' ? 'Rust KD-tree' : 'Preview'}`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      openHdf5ModalPrefilled(fullPath, `Failed to open dropped snapshot: ${msg}`);
    }
  };

  const handleNativePaths = (paths: string[]) => {
    const cleaned = paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
    if (cleaned.length === 0) return;
    const target = cleaned.find(isHdf5Filename) ?? cleaned[0];
    if (isHdf5Filename(target)) {
      void loadNativePath(target);
    } else {
      uisfx.play('click');
      showToast('Drop an .hdf5 or .h5 snapshot', basenameOf(target));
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
    const targetFile = files.find((f) => isHdf5Filename(f.name)) ?? files[0] ?? null;
    const nativePath = extractNativePathFromDrop(targetFile, dt);
    const isFileDrop = hasDraggedFiles(e) || files.length > 0 || nativePath !== null;
    resetOverlay();
    if (!isFileDrop) return;

    e.preventDefault();
    e.stopPropagation();

    if (nativePath) {
      if (isHdf5Filename(nativePath)) {
        void loadNativePath(nativePath);
      } else {
        uisfx.play('click');
        showToast('Drop an .hdf5 or .h5 snapshot', basenameOf(nativePath));
      }
      return;
    }

    if (targetFile) {
      if (isHdf5Filename(targetFile.name)) {
        uisfx.play('popover-open');
        openHdf5ModalPrefilled(targetFile.name);
        showToast('HDF5 file ready to load', targetFile.name);
      } else {
        uisfx.play('click');
        showToast('Drop an .hdf5 or .h5 snapshot', targetFile.name);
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

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) return;

  const shell = document.createElement('div');
  shell.className = 'studio-shell';

  const rail = new ScaleRail();
  const viewport = new Viewport3D();
  const spectra = new SpectraPane();

  const header = new TopHeader({
    onRecenter: () => viewport.recenterCamera(),
    onExportCsv: () => spectra.exportCsv(),
    onSavePng: () => viewport.exportSnapshotPng(),
    onToggleHandsFree: () => viewport.toggleHandsFree(),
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

  // Inject "Copy Shareable Link" into File menu cleanly without touching TopHeader.ts
  const fileMenu = header.el.querySelector<HTMLElement>('[data-dropdown="file"]');
  if (fileMenu && !fileMenu.querySelector('[data-cmd="copy-link"]')) {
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
    const divider = fileMenu.querySelector('.menu-divider');
    if (divider) {
      fileMenu.insertBefore(copyLinkBtn, divider);
    } else {
      fileMenu.appendChild(copyLinkBtn);
    }
  }

  const handleResize = () => {
    viewport.resize();
    spectra.resize();
  };

  const split = new SplitPane(viewport.el, spectra.el, handleResize);
  const statusBar = new StatusBar();
  const palette = new CommandPalette(() => {
    void spectra.castRay();
  });
  const hdf5Modal = new Hdf5Modal();
  const helpModal = new HelpModal();

  const body = document.createElement('div');
  body.className = 'studio-body';
  body.append(rail.el, split.el);

  shell.append(header.el, body, statusBar.el);
  root.append(shell, palette.el, hdf5Modal.el, helpModal.el, helpModal.updateEl);

  installModalFocusTrap();

  const ro = new ResizeObserver(() => handleResize());
  ro.observe(split.el);
  window.addEventListener('resize', handleResize);
  window.addEventListener('hashchange', () => {
    store.applyHashNavigation();
  });
  window.addEventListener('cgs:copy-link', () => {
    void copyShareableLink();
  });

  store.subscribe((_, changed) => {
    if (changed.has('railCollapsed') || changed.has('layoutMode')) {
      window.setTimeout(handleResize, 165);
    }
  });

  window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    const isInput =
      target?.tagName === 'INPUT' ||
      target?.tagName === 'TEXTAREA' ||
      target?.tagName === 'SELECT' ||
      target?.isContentEditable;

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      const next = !store.get().paletteOpen;
      store.closeAllModals();
      store.patch({ paletteOpen: next });
      return;
    }

    if (e.key === 'Escape') {
      const st = store.get();
      if (st.paletteOpen || st.hdf5ModalOpen || st.helpModalOpen || st.updateModalOpen) {
        uisfx.play('popover-close');
        store.closeAllModals();
      }
      return;
    }

    const st = store.get();
    const hasOpenOverlay = getOpenModalBackdrops().length > 0;
    if (
      isInput ||
      st.paletteOpen ||
      st.hdf5ModalOpen ||
      st.helpModalOpen ||
      st.updateModalOpen ||
      hasOpenOverlay ||
      Boolean(target?.closest('[role="dialog"]'))
    ) {
      return;
    }

    const noModifiers = !e.metaKey && !e.ctrlKey && !e.altKey;

    if (e.code === 'Space') {
      e.preventDefault();
      uisfx.play('ray');
      void spectra.castRay();
    } else if (noModifiers && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      const delta: -1 | 1 = e.key === 'ArrowLeft' ? -1 : 1;
      window.dispatchEvent(
        new CustomEvent<{ delta: -1 | 1 }>('cgs:step-sightline', { detail: { delta } }),
      );
    } else if (noModifiers && e.key === '1') {
      uisfx.play('select');
      store.patch({ layoutMode: 'split' });
    } else if (noModifiers && e.key === '2') {
      uisfx.play('select');
      store.patch({ layoutMode: '3d' });
    } else if (noModifiers && e.key === '3') {
      uisfx.play('select');
      store.patch({ layoutMode: 'spectra' });
    } else if (noModifiers && e.key === '[') {
      uisfx.play('click');
      store.patch({ railCollapsed: !st.railCollapsed });
    } else if (noModifiers && e.key.toLowerCase() === 't') {
      uisfx.play('click');
      store.patch({ theme: st.theme === 'dark' ? 'light' : 'dark' });
    } else if (noModifiers && e.key.toLowerCase() === 'o') {
      uisfx.play('click');
      store.patch({ autoOrbit: !st.autoOrbit });
    } else if (noModifiers && e.key.toLowerCase() === 'h') {
      uisfx.play('click');
      viewport.toggleHandsFree();
    } else if (noModifiers && e.key.toLowerCase() === 'r') {
      uisfx.play('click');
      viewport.recenterCamera();
    } else if (noModifiers && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      void copyShareableLink();
    }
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
