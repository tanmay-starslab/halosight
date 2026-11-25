import './styles/studio.css';
import { checkBackendHealth } from './api/client';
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

  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
    }
  });
  window.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file && /\.(hdf5|h5)$/i.test(file.name)) {
      e.preventDefault();
      store.patch({ hdf5ModalOpen: true });
    }
  });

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
