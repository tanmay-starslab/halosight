import { store } from '../state/store';
import type { StudioState } from '../types';
import { uisfx } from '../utils/uisfx';

export class SplitPane {
  readonly el: HTMLElement;
  private leftPane: HTMLElement;
  private divider: HTMLElement;
  private rightPane: HTMLElement;
  private ratio = 0.52;
  private lastLayout: StudioState['layoutMode'] | null = null;
  private onResizeCb?: () => void;

  constructor(leftChild: HTMLElement, rightChild: HTMLElement, onResize?: () => void) {
    this.onResizeCb = onResize;
    this.el = document.createElement('main');
    this.el.className = 'split-workspace';

    this.leftPane = document.createElement('section');
    this.leftPane.className = 'split-pane';
    this.leftPane.appendChild(leftChild);

    this.divider = document.createElement('div');
    this.divider.className = 'split-divider';
    this.divider.title = 'Drag to resize panes (double-click to reset)';

    this.rightPane = document.createElement('section');
    this.rightPane.className = 'split-pane';
    this.rightPane.appendChild(rightChild);

    this.el.append(this.leftPane, this.divider, this.rightPane);
    this.bindDrag();
    this.sync(store.get());
    store.subscribe((state) => this.sync(state));
  }

  private bindDrag(): void {
    let dragging = false;

    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      const rect = this.el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const next = (e.clientX - rect.left) / rect.width;
      this.ratio = Math.max(0.24, Math.min(0.76, next));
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
      this.onResizeCb?.();
    };

    this.divider.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      dragging = true;
      this.el.classList.add('is-dragging');
      this.divider.classList.add('dragging');
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    this.divider.addEventListener('dblclick', () => {
      uisfx.play('click');
      this.ratio = 0.52;
      this.applySizes(store.get().layoutMode);
      window.setTimeout(() => this.onResizeCb?.(), 270);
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
