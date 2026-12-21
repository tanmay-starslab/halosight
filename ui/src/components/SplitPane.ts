import { store } from '../state/store';
import { resolveEffectiveSplitLayout, workspaceRouter } from '../state/workspaceRouter';
import type { StudioState } from '../types';
import { createRafScheduler } from '../utils/canvasPerf';
import { uisfx } from '../utils/uisfx';
import {
  lockGlobalCursor,
  resolveSplitterCursor,
  setElementCursor,
} from '../lib/cursorState';

export const SPLIT_RATIO_STORAGE_KEY = 'cgs_split_ratio_v1';
export const MIN_SPLIT_RATIO = 0.22;
export const MAX_SPLIT_RATIO = 0.72;
export const DEFAULT_SPLIT_RATIO = 0.42;

export function clampSplitRatio(val: number): number {
  if (!Number.isFinite(val)) return DEFAULT_SPLIT_RATIO;
  return Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, val));
}

export function computeSplitDragRatio(
  clientX: number,
  rectLeft: number,
  rectWidth: number,
  swapped: boolean,
): number {
  if (
    !Number.isFinite(clientX) ||
    !Number.isFinite(rectLeft) ||
    !Number.isFinite(rectWidth) ||
    rectWidth <= 0
  ) {
    return DEFAULT_SPLIT_RATIO;
  }
  const raw = swapped
    ? (rectLeft + rectWidth - clientX) / rectWidth
    : (clientX - rectLeft) / rectWidth;
  return clampSplitRatio(raw);
}

function readPersistedSplitRatio(): number {
  try {
    const raw = localStorage.getItem(SPLIT_RATIO_STORAGE_KEY);
    if (raw === null || raw.trim() === '') return DEFAULT_SPLIT_RATIO;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_SPLIT_RATIO;
    return clampSplitRatio(parsed);
  } catch {
    return DEFAULT_SPLIT_RATIO;
  }
}

function persistSplitRatio(ratio: number): void {
  try {
    localStorage.setItem(SPLIT_RATIO_STORAGE_KEY, clampSplitRatio(ratio).toFixed(4));
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

export class SplitPane {
  readonly el: HTMLElement;
  private leftPane: HTMLElement;
  private divider: HTMLElement;
  private rightPane: HTMLElement;
  private ratio: number;
  private lastLayout: StudioState['layoutMode'] | null = null;
  private lastSwapped: boolean | null = null;
  private onResizeCb?: () => void;
  private unsubStore: (() => void) | null = null;
  private unsubWorkspace: (() => void) | null = null;
  private resizeTimer: number | null = null;
  private resizeRaf: number | null = null;
  private abortActiveDrag: (() => void) | null = null;
  private destroyed = false;
  private readonly onWindowStorage = (ev: StorageEvent): void => {
    if (this.destroyed || ev.key !== SPLIT_RATIO_STORAGE_KEY) return;
    this.ratio = readPersistedSplitRatio();
    const cur = store.get();
    const effectiveMode = resolveEffectiveSplitLayout(workspaceRouter.getActive(), cur.layoutMode);
    this.applySizes(effectiveMode, cur.swapPanes);
    this.scheduleResizeTimeout();
  };
  private readonly onWindowResize = (): void => {
    if (this.destroyed) return;
    this.syncDividerOrientation();
  };

  constructor(leftChild: HTMLElement, rightChild: HTMLElement, onResize?: () => void) {
    this.onResizeCb = onResize;
    this.ratio = readPersistedSplitRatio();
    this.el = document.createElement('main');
    this.el.className = 'split-workspace';

    this.leftPane = document.createElement('section');
    this.leftPane.id = 'cgs-ws-panel-cgm';
    this.leftPane.className = 'split-pane';
    this.leftPane.setAttribute('role', 'tabpanel');
    this.leftPane.setAttribute('aria-labelledby', 'cgs-ws-tab-cgm');
    this.leftPane.dataset.pane = '3d';
    this.leftPane.appendChild(leftChild);

    this.divider = document.createElement('div');
    this.divider.className = 'split-divider';
    this.divider.setAttribute('role', 'separator');
    this.divider.setAttribute('aria-orientation', 'vertical');
    setElementCursor(this.divider, resolveSplitterCursor('vertical'));
    this.divider.setAttribute('aria-label', 'Resize 3D viewport and spectra panes');
    this.divider.setAttribute('aria-valuemin', String(Math.round(MIN_SPLIT_RATIO * 100)));
    this.divider.setAttribute('aria-valuemax', String(Math.round(MAX_SPLIT_RATIO * 100)));
    this.divider.tabIndex = 0;
    this.divider.setAttribute('data-tooltip', 'Drag to resize panes (double-click to reset to default 42/58 split)');

    this.rightPane = document.createElement('section');
    this.rightPane.id = 'cgs-ws-panel-spectra';
    this.rightPane.className = 'split-pane';
    this.rightPane.setAttribute('role', 'tabpanel');
    this.rightPane.setAttribute('aria-labelledby', 'cgs-ws-tab-spectra');
    this.rightPane.dataset.pane = 'spectra';
    this.rightPane.appendChild(rightChild);

    this.el.append(this.leftPane, this.divider, this.rightPane);
    this.bindDrag();
    this.sync(store.get());
    this.unsubStore = store.subscribe((state) => this.sync(state));
    this.unsubWorkspace = workspaceRouter.subscribe(() => this.sync(store.get()));

    window.addEventListener('storage', this.onWindowStorage);
    window.addEventListener('resize', this.onWindowResize);
  }

  private isVerticalStack(): boolean {
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      try {
        const dir = window.getComputedStyle(this.el).flexDirection;
        if (dir === 'column' || dir === 'column-reverse') return true;
        if (dir === 'row' || dir === 'row-reverse') return false;
      } catch {
        // Fallback for non-DOM test shims
      }
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(max-width: 820px)').matches;
    }
    return false;
  }

  private syncDividerOrientation(): void {
    this.divider.setAttribute('aria-orientation', this.isVerticalStack() ? 'horizontal' : 'vertical');
    setElementCursor(
      this.divider,
      resolveSplitterCursor(this.isVerticalStack() ? 'horizontal' : 'vertical'),
    );
  }

  private clearResizeTimer(): void {
    if (this.resizeTimer !== null) {
      if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(this.resizeTimer);
      } else {
        globalThis.clearTimeout(this.resizeTimer);
      }
      this.resizeTimer = null;
    }
  }

  private clearResizeRaf(): void {
    if (this.resizeRaf !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.resizeRaf);
      }
      this.resizeRaf = null;
    }
  }

  private scheduleResizeTimeout(): void {
    if (this.destroyed) return;
    this.clearResizeTimer();
    this.resizeTimer = window.setTimeout(() => {
      this.resizeTimer = null;
      if (!this.destroyed) this.onResizeCb?.();
    }, 180);
  }

  private scheduleResizeRaf(): void {
    if (this.destroyed) return;
    this.clearResizeRaf();
    this.resizeRaf = requestAnimationFrame(() => {
      this.resizeRaf = null;
      if (!this.destroyed) this.onResizeCb?.();
    });
  }

  getRatio(): number {
    return this.ratio;
  }

  setRatio(nextRatio: number, persist = true): void {
    if (this.destroyed) return;
    this.ratio = clampSplitRatio(nextRatio);
    if (persist) persistSplitRatio(this.ratio);
    const cur = store.get();
    const effectiveMode = resolveEffectiveSplitLayout(workspaceRouter.getActive(), cur.layoutMode);
    this.applySizes(effectiveMode, cur.swapPanes);
    this.onResizeCb?.();
    this.scheduleResizeTimeout();
  }

  resetRatio(): void {
    this.setRatio(DEFAULT_SPLIT_RATIO, true);
  }

  private bindDrag(): void {
    let dragging = false;
    let dragRect: DOMRect | null = null;
    let dragVertical = false;
    let dragStartRatio = this.ratio;
    let activePointerId: number | null = null;
    let didMutateRatio = false;

    const dragFrameScheduler = createRafScheduler(() => {
      if (!dragging || this.destroyed) return;
      const cur = store.get();
      const effectiveMode = resolveEffectiveSplitLayout(workspaceRouter.getActive(), cur.layoutMode);
      this.applySizes(effectiveMode, cur.swapPanes);
      this.onResizeCb?.();
    });

    const isMatchingPointer = (e: Event): boolean => {
      if (activePointerId === null) return true;
      const pid = (e as Partial<PointerEvent>).pointerId;
      return typeof pid !== 'number' || pid === activePointerId;
    };

    const onMove = (e: PointerEvent) => {
      if (!dragging || this.destroyed || !isMatchingPointer(e)) return;
      const cur = store.get();
      const rect = dragRect ?? this.el.getBoundingClientRect();
      if (dragVertical) {
        if (!Number.isFinite(rect.height) || rect.height <= 0) return;
        if (!Number.isFinite(e.clientY) || !Number.isFinite(rect.top)) return;
        const next = computeSplitDragRatio(e.clientY, rect.top, rect.height, cur.swapPanes);
        if (next !== this.ratio) {
          this.ratio = next;
          didMutateRatio = true;
        }
      } else {
        if (!Number.isFinite(rect.width) || rect.width <= 0) return;
        if (!Number.isFinite(e.clientX) || !Number.isFinite(rect.left)) return;
        const next = computeSplitDragRatio(e.clientX, rect.left, rect.width, cur.swapPanes);
        if (next !== this.ratio) {
          this.ratio = next;
          didMutateRatio = true;
        }
      }
      dragFrameScheduler.schedule();
    };

    const detachDrag = () => {
      dragFrameScheduler.cancel();
      dragging = false;
      dragRect = null;
      activePointerId = null;
      didMutateRatio = false;
      this.el.classList.remove('is-dragging');
      this.divider.classList.remove('dragging');
      lockGlobalCursor(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onUp);
    };

    const onUp = (e: Event) => {
      if (!dragging || this.destroyed) return;
      if (e.type !== 'blur' && !isMatchingPointer(e)) return;
      const hadPendingFrame = dragFrameScheduler.isPending();
      dragFrameScheduler.flush();
      if (!dragging) return;
      detachDrag();
      persistSplitRatio(this.ratio);
      if (!hadPendingFrame) {
        this.onResizeCb?.();
      }
    };

    const onCancel = (e: Event) => {
      if (!dragging || this.destroyed || !isMatchingPointer(e)) return;
      const shouldRestore = didMutateRatio || this.ratio !== dragStartRatio;
      const restoreRatio = dragStartRatio;
      detachDrag();
      if (shouldRestore) {
        this.ratio = clampSplitRatio(restoreRatio);
        const cur = store.get();
        const effectiveMode = resolveEffectiveSplitLayout(workspaceRouter.getActive(), cur.layoutMode);
        this.applySizes(effectiveMode, cur.swapPanes);
        this.onResizeCb?.();
      }
    };

    this.abortActiveDrag = () => {
      detachDrag();
    };

    this.divider.addEventListener('pointerdown', (e) => {
      if (this.destroyed) return;
      if (typeof e.button === 'number' && e.button !== 0) return;
      e.preventDefault();
      if (dragging) detachDrag();
      dragRect = this.el.getBoundingClientRect();
      dragVertical = this.isVerticalStack();
      dragStartRatio = this.ratio;
      activePointerId = typeof e.pointerId === 'number' ? e.pointerId : null;
      didMutateRatio = false;
      dragging = true;
      this.el.classList.add('is-dragging');
      this.divider.classList.add('dragging');
      const dragCursor = resolveSplitterCursor(dragVertical ? 'horizontal' : 'vertical');
      setElementCursor(this.divider, dragCursor);
      lockGlobalCursor(dragCursor);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('blur', onUp);
    });

    this.divider.addEventListener('dblclick', () => {
      uisfx.play('click');
      this.resetRatio();
    });

    this.divider.addEventListener('keydown', (e) => {
      const cur = store.get();
      if (resolveEffectiveSplitLayout(workspaceRouter.getActive(), cur.layoutMode) !== 'split') return;
      const vertical = this.isVerticalStack();
      const step = cur.swapPanes ? -0.02 : 0.02;
      const decKey = vertical ? 'ArrowUp' : 'ArrowLeft';
      const incKey = vertical ? 'ArrowDown' : 'ArrowRight';
      if (e.key === decKey) {
        e.preventDefault();
        this.setRatio(this.ratio - step);
      } else if (e.key === incKey) {
        e.preventDefault();
        this.setRatio(this.ratio + step);
      } else if (e.key === 'Home' || e.key === '0' || e.key === 'Enter') {
        e.preventDefault();
        uisfx.play('click');
        this.resetRatio();
      }
    });
  }

  private sync(state: StudioState): void {
    if (this.destroyed) return;
    const effectiveMode = resolveEffectiveSplitLayout(workspaceRouter.getActive(), state.layoutMode);
    const modeChanged = this.lastLayout !== null && this.lastLayout !== effectiveMode;
    const swapChanged = this.lastSwapped !== null && this.lastSwapped !== state.swapPanes;
    this.applySizes(effectiveMode, state.swapPanes);
    if (modeChanged || swapChanged) {
      this.triggerLayoutTransition(effectiveMode);
      this.scheduleResizeTimeout();
    }
    this.lastLayout = effectiveMode;
    this.lastSwapped = state.swapPanes;
    this.scheduleResizeRaf();
  }

  private triggerLayoutTransition(mode: StudioState['layoutMode']): void {
    const targets =
      mode === '3d'
        ? [this.leftPane]
        : mode === 'spectra'
          ? [this.rightPane]
          : [this.leftPane, this.rightPane];
    for (const pane of targets) {
      pane.classList.remove('pane-enter');
      void pane.offsetWidth;
      pane.classList.add('pane-enter');
    }
  }

  private applySizes(mode: StudioState['layoutMode'], swapped: boolean): void {
    this.syncDividerOrientation();
    this.el.dataset.layout = mode;
    this.el.dataset.swapped = String(swapped);
    this.el.dataset.splitRatio = this.ratio.toFixed(4);
    const pct3d = Math.round(this.ratio * 100);
    const pctSpectra = 100 - pct3d;
    this.divider.setAttribute('aria-valuenow', String(pct3d));
    this.divider.setAttribute(
      'aria-valuetext',
      swapped ? `Spectra ${pctSpectra}%, 3D ${pct3d}%` : `3D ${pct3d}%, Spectra ${pctSpectra}%`,
    );
    if (mode === '3d') {
      this.leftPane.classList.remove('hidden');
      this.rightPane.classList.add('hidden');
      this.divider.classList.add('hidden');
      this.leftPane.style.flex = '1 1 100%';
      this.leftPane.setAttribute('role', 'tabpanel');
      this.leftPane.setAttribute('aria-labelledby', 'cgs-ws-tab-cgm');
      this.leftPane.removeAttribute?.('aria-label');
      this.leftPane.removeAttribute?.('aria-hidden');
      this.rightPane.setAttribute('role', 'tabpanel');
      this.rightPane.setAttribute('aria-labelledby', 'cgs-ws-tab-spectra');
      this.rightPane.removeAttribute?.('aria-label');
      this.rightPane.setAttribute('aria-hidden', 'true');
    } else if (mode === 'spectra') {
      this.leftPane.classList.add('hidden');
      this.rightPane.classList.remove('hidden');
      this.divider.classList.add('hidden');
      this.rightPane.style.flex = '1 1 100%';
      this.leftPane.setAttribute('role', 'tabpanel');
      this.leftPane.setAttribute('aria-labelledby', 'cgs-ws-tab-cgm');
      this.leftPane.removeAttribute?.('aria-label');
      this.leftPane.setAttribute('aria-hidden', 'true');
      this.rightPane.setAttribute('role', 'tabpanel');
      this.rightPane.setAttribute('aria-labelledby', 'cgs-ws-tab-spectra');
      this.rightPane.removeAttribute?.('aria-label');
      this.rightPane.removeAttribute?.('aria-hidden');
    } else {
      this.leftPane.classList.remove('hidden');
      this.rightPane.classList.remove('hidden');
      this.divider.classList.remove('hidden');
      this.leftPane.style.flex = `0 0 ${(this.ratio * 100).toFixed(2)}%`;
      this.rightPane.style.flex = '1 1 0%';
      this.leftPane.setAttribute('role', 'tabpanel');
      this.leftPane.setAttribute('aria-labelledby', 'cgs-ws-tab-cgm');
      this.leftPane.removeAttribute?.('aria-label');
      this.leftPane.removeAttribute?.('aria-hidden');
      this.rightPane.setAttribute('role', 'region');
      this.rightPane.removeAttribute?.('aria-labelledby');
      this.rightPane.setAttribute('aria-label', 'Spectra Pane');
      this.rightPane.removeAttribute?.('aria-hidden');
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.abortActiveDrag?.();
    this.abortActiveDrag = null;
    this.clearResizeTimer();
    this.clearResizeRaf();
    this.unsubStore?.();
    this.unsubStore = null;
    this.unsubWorkspace?.();
    this.unsubWorkspace = null;
    window.removeEventListener('storage', this.onWindowStorage);
    window.removeEventListener('resize', this.onWindowResize);
    this.el.remove();
  }
}
