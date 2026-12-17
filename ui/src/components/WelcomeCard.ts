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
  private readonly offStore: () => void;
  private readonly startId = store.get().activeObject.id;

  constructor(private readonly actions: WelcomeActions) {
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
    this.el.addEventListener('click', (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-action]')?.dataset.action;
      if (!id) return;
      this.dismiss();
      if (id === 'open-galaxy') this.actions.onOpenGalaxy();
      else if (id === 'load-file') this.actions.onLoadFile();
      else if (id === 'try-example') this.actions.onTryExample();
    });
    this.el.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      this.dismiss();
    });
    this.offStore = store.subscribe(() => {
      if (store.get().activeObject.id !== this.startId) this.dismiss();
    });
  }

  dismiss(): void {
    dismissWelcome();
    this.destroy();
  }

  destroy(): void {
    this.offStore();
    this.el.remove();
  }
}
