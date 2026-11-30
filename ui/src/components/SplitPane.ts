import { store } from '../state/store';
import type { StudioState } from '../types';
import { uisfx } from '../utils/uisfx';

export const SPLIT_RATIO_STORAGE_KEY = 'cgs_split_ratio_v1';
const MIN_SPLIT_RATIO = 0.22;
const MAX_SPLIT_RATIO = 0.72;
// Spectra are the main element, so they get the larger share by default.
const DEFAULT_SPLIT_RATIO = 0.42;

function clampSplitRatio(val: number): number {
  if (!Number.isFinite(val)) return DEFAULT_SPLIT_RATIO;
  return Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, val));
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
  private onResizeCb?: () => void;

  constructor(leftChild: HTMLElement, rightChild: HTMLElement, onResize?: () => void) {
    this.onResizeCb = onResize;
    this.ratio = readPersistedSplitRatio();
    this.el = document.createElement('main');
    this.el.className = 'split-workspace';

    this.leftPane = document.createElement('section');
    this.leftPane.className = 'split-pane';
    this.leftPane.appendChild(leftChild);

    this.divider = document.createElement('div');
    this.divider.className = 'split-divider';
    this.divider.setAttribute('role', 'separator');
    this.divider.setAttribute('aria-orientation', 'vertical');
    this.divider.setAttribute('aria-label', 'Resize 3D viewport and spectra panes');
    this.divider.setAttribute('aria-valuemin', String(Math.round(MIN_SPLIT_RATIO * 100)));
    this.divider.setAttribute('aria-valuemax', String(Math.round(MAX_SPLIT_RATIO * 100)));
    this.divider.tabIndex = 0;
    this.divider.title = 'Drag to resize panes (double-click to reset to 50/50)';

    this.rightPane = document.createElement('section');
    this.rightPane.className = 'split-pane';
    this.rightPane.appendChild(rightChild);

    this.el.append(this.leftPane, this.divider, this.rightPane);
    this.bindDrag();
    this.sync(store.get());
    store.subscribe((state) => this.sync(state));

    window.addEventListener('storage', (ev) => {
      if (ev.key !== SPLIT_RATIO_STORAGE_KEY) return;
      this.ratio = readPersistedSplitRatio();
      this.applySizes(store.get().layoutMode);
      window.setTimeout(() => this.onResizeCb?.(), 270);
    });
  }

  getRatio(): number {
    return this.ratio;
  }

  setRatio(nextRatio: number, persist = true): void {
    this.ratio = clampSplitRatio(nextRatio);
    if (persist) persistSplitRatio(this.ratio);
    this.applySizes(store.get().layoutMode);
    this.onResizeCb?.();
    window.setTimeout(() => this.onResizeCb?.(), 270);
  }

  private bindDrag(): void {
    let dragging = false;

    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      const rect = this.el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const next = (e.clientX - rect.left) / rect.width;
      this.ratio = clampSplitRatio(next);
      this.applySizes(store.get().layoutMode);
      this.onResizeCb?.();
    };

    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      this.el.classList.remove('is-dragging');
      this.divider.classList.remove('dragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      persistSplitRatio(this.ratio);
      this.onResizeCb?.();
    };

    this.divider.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      dragging = true;
      this.el.classList.add('is-dragging');
      this.divider.classList.add('dragging');
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    this.divider.addEventListener('dblclick', () => {
      uisfx.play('click');
      this.ratio = DEFAULT_SPLIT_RATIO;
      persistSplitRatio(this.ratio);
      this.applySizes(store.get().layoutMode);
      this.onResizeCb?.();
      window.setTimeout(() => this.onResizeCb?.(), 270);
    });

    this.divider.addEventListener('keydown', (e) => {
      if (store.get().layoutMode !== 'split') return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.setRatio(this.ratio - 0.02);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.setRatio(this.ratio + 0.02);
      } else if (e.key === 'Home' || e.key === '0' || e.key === 'Enter') {
        e.preventDefault();
        uisfx.play('click');
        this.setRatio(DEFAULT_SPLIT_RATIO);
      }
    });
  }

  private sync(state: StudioState): void {
    const modeChanged = this.lastLayout !== null && this.lastLayout !== state.layoutMode;
    this.applySizes(state.layoutMode);
    if (modeChanged) {
      this.triggerLayoutTransition(state.layoutMode);
      window.setTimeout(() => this.onResizeCb?.(), 270);
    }
    this.lastLayout = state.layoutMode;
    requestAnimationFrame(() => this.onResizeCb?.());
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

  private applySizes(mode: StudioState['layoutMode']): void {
    this.el.dataset.layout = mode;
    this.el.dataset.splitRatio = this.ratio.toFixed(4);
    this.divider.setAttribute('aria-valuenow', String(Math.round(this.ratio * 100)));
    if (mode === '3d') {
      this.leftPane.classList.remove('hidden');
      this.rightPane.classList.add('hidden');
      this.divider.classList.add('hidden');
      this.leftPane.style.flex = '1 1 100%';
    } else if (mode === 'spectra') {
      this.leftPane.classList.add('hidden');
      this.rightPane.classList.remove('hidden');
      this.divider.classList.add('hidden');
      this.rightPane.style.flex = '1 1 100%';
    } else {
      this.leftPane.classList.remove('hidden');
      this.rightPane.classList.remove('hidden');
      this.divider.classList.remove('hidden');
      this.leftPane.style.flex = `0 0 ${(this.ratio * 100).toFixed(2)}%`;
      this.rightPane.style.flex = '1 1 0%';
    }
  }
}
