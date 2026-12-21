import { dismissWelcome } from '../lib/firstRun';
import { store } from '../state/store';
import '../styles/welcome-card.css';

export interface WelcomeActions {
  onOpenGalaxy: () => void;
  onLoadFile: () => void;
  onTryExample: () => void;
}

const ROWS = [
  ['open-galaxy', 'Open a galaxy'],
  ['load-file', 'Load a file'],
  ['try-example', 'Try an example'],
] as const;

/** Unobtrusive first-run card over the 3D View. Goes away on any action, on Dismiss, or when the user opens an object. */
export class WelcomeCard {
  readonly el: HTMLElement;
  private offStore: (() => void) | null = null;
  private readonly startId: string;
  private destroyed = false;
  private readonly onClick: (e: Event) => void;
  private readonly onKeyDown: (e: KeyboardEvent) => void;

  constructor(private readonly actions: WelcomeActions) {
    this.startId = store.get().activeObject?.id ?? '';
    this.el = document.createElement('section');
    this.el.className = 'welcome-card';
    this.el.setAttribute('aria-label', 'Getting started');
    this.el.innerHTML = `
      <div class="welcome-head">
        <h2 class="welcome-title">Get started</h2>
        <button type="button" class="welcome-close" data-action="dismiss" aria-label="Dismiss" data-tooltip="Dismiss">&times;</button>
      </div>
      <div class="welcome-actions">${ROWS.map(
        ([id, label]) => `<button type="button" class="welcome-action" data-action="${id}">${label}</button>`,
      ).join('')}</div>`;
    this.onClick = (e: Event) => {
      if (this.destroyed) return;
      const target = e.target as { closest?: (selector: string) => Element | null } | null;
      if (!target || typeof target.closest !== 'function') return;
      const actionEl = target.closest('[data-action]') as HTMLElement | null;
      const id = actionEl?.dataset?.action;
      if (id !== 'dismiss' && id !== 'open-galaxy' && id !== 'load-file' && id !== 'try-example') return;
      this.dismiss();
      if (id === 'open-galaxy') this.actions?.onOpenGalaxy?.();
      else if (id === 'load-file') this.actions?.onLoadFile?.();
      else if (id === 'try-example') this.actions?.onTryExample?.();
    };
    this.onKeyDown = (e: KeyboardEvent) => {
      if (this.destroyed || e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      this.dismiss();
    };
    this.el.addEventListener('click', this.onClick);
    this.el.addEventListener('keydown', this.onKeyDown);
    this.offStore = store.subscribe(() => {
      if (this.destroyed) return;
      const currentId = store.get().activeObject?.id ?? '';
      if (currentId !== this.startId) this.dismiss();
    });
  }

  dismiss(): void {
    if (this.destroyed) return;
    dismissWelcome();
    this.destroy();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.el.removeEventListener('click', this.onClick);
    this.el.removeEventListener('keydown', this.onKeyDown);
    const unsub = this.offStore;
    this.offStore = null;
    unsub?.();
    this.el.remove();
  }
}
