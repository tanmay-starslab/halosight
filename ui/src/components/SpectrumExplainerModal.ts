import '../styles/spectrum-explainer-modal.css';
import { toServerAssetUrl } from '../api/client';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { settingsStore } from '../state/settings';
import { store } from '../state/store';
import type { ScaleId } from '../types';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

export type StoryCaseId = 'full' | 'clean' | 'multiphase' | 'damped' | 'empty' | 'hot';
export type LegacyScaleCaseId = 'ism' | 'cgm' | 'icm' | 'igm' | 'voronoi';
export type ExplainerCaseId = StoryCaseId | LegacyScaleCaseId;

export interface SpectrumExplainerModalOptions {
  onClose?: () => void;
  onExploreScale?: (scale: ScaleId, caseId: ExplainerCaseId) => void;
}

const STORY_BASE_PATH = '/portals/learn/how-a-spectrum-is-made';
const STORY_CASES: ReadonlySet<StoryCaseId> = new Set<StoryCaseId>([
  'full',
  'clean',
  'multiphase',
  'damped',
  'empty',
  'hot',
]);

const STYLE_ELEMENT_ID = 'cgs-spectrum-explainer-modal-styles';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function normalizeStoryCase(caseId?: ExplainerCaseId): StoryCaseId {
  if (caseId && STORY_CASES.has(caseId as StoryCaseId)) {
    return caseId as StoryCaseId;
  }
  return 'full';
}

function buildStoryUrl(caseId: StoryCaseId, theme: 'dark' | 'light'): string {
  const params = new URLSearchParams();
  if (caseId !== 'full') {
    params.set('story', caseId);
  }
  params.set('embed', '1');
  params.set('theme', theme);
  if (!settingsStore.get().tooltipsEnabled) {
    params.set('tooltips', '0');
  }
  return toServerAssetUrl(`${STORY_BASE_PATH}/index.html?${params.toString()}`);
}

function resolveStoryFrameOrigin(): string {
  if (typeof window === 'undefined') return '';
  try {
    return new URL(
      toServerAssetUrl(`${STORY_BASE_PATH}/index.html`),
      window.location.href || 'http://localhost/',
    ).origin;
  } catch {
    return window.location.origin;
  }
}

function ensureExplainerModalStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
    .explainer-modal-backdrop {
      z-index: var(--z-modal, 200);
      padding: 18px;
    }

    .explainer-modal-backdrop.is-fullscreen,
    .explainer-modal-backdrop:fullscreen {
      padding: 0;
    }

    .explainer-card {
      width: min(94vw, 1520px);
      height: min(90vh, 960px);
      max-width: calc(100vw - 24px);
      max-height: calc(var(--vh, 100vh) - 24px);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      border-radius: 14px;
      border: 1px solid var(--border-strong);
      background: var(--bg-glass-strong);
      backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur);
      box-shadow: var(--shadow-modal), var(--glass-specular);
      color: var(--text-primary);
      font-family: var(--font-sans);
    }

    [data-theme='light'] .explainer-card {
      background: rgba(252, 252, 249, 0.96);
      border-color: rgba(17, 19, 24, 0.22);
      color: #111318;
    }

    .explainer-modal-backdrop.is-fullscreen .explainer-card,
    .explainer-modal-backdrop:fullscreen .explainer-card,
    .explainer-card.is-fullscreen,
    .explainer-card:fullscreen {
      width: 100vw;
      height: var(--vh, 100vh);
      max-width: 100vw;
      max-height: var(--vh, 100vh);
      border-radius: 0;
      border: 0;
      box-shadow: none;
    }

    .modal-backdrop.open .explainer-card {
      animation: modalIn 180ms cubic-bezier(0.22, 1, 0.36, 1) both;
    }

    .explainer-header {
      flex: 0 0 40px;
      height: 40px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 0 12px;
      border-bottom: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface-1) 88%, transparent);
    }

    [data-theme='light'] .explainer-header {
      background: rgba(246, 246, 241, 0.96);
      border-bottom-color: rgba(17, 19, 24, 0.14);
    }

    .explainer-title-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    .explainer-sr-status {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    .explainer-beam-badge {
      width: 24px;
      height: 24px;
      border-radius: 7px;
      flex: 0 0 auto;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
    }

    .explainer-title {
      margin: 0;
      font-size: 13px;
      font-weight: 600;
      letter-spacing: -0.01em;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .explainer-header-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex: 0 0 auto;
    }

    .explainer-fullscreen-btn {
      min-width: 24px;
      min-height: 24px;
      height: 26px;
      padding: 0 9px;
      border-radius: 7px;
      border: 1px solid var(--border-subtle);
      background: color-mix(in srgb, var(--bg-surface-2) 72%, transparent);
      color: var(--text-secondary);
      font-family: var(--font-sans);
      font-size: 11.5px;
      font-weight: 500;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      white-space: nowrap;
      cursor: pointer;
      transition: border-color 140ms ease, background 140ms ease, color 140ms ease;
    }

    .explainer-fullscreen-btn:hover {
      border-color: var(--accent-border);
      background: var(--accent-soft);
      color: var(--text-primary);
    }

    .explainer-fullscreen-btn.active {
      border-color: var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-text);
    }

    [data-theme='light'] .explainer-fullscreen-btn {
      background: rgba(255, 255, 253, 0.92);
      border-color: rgba(17, 19, 24, 0.18);
      color: #272b36;
    }

    [data-theme='light'] .explainer-fullscreen-btn:hover,
    [data-theme='light'] .explainer-fullscreen-btn.active {
      background: rgba(154, 101, 8, 0.12);
      border-color: rgba(154, 101, 8, 0.48);
      color: #5c3b00;
    }

    .explainer-close-btn {
      min-width: 24px;
      min-height: 24px;
      width: 26px;
      height: 26px;
      border-radius: 7px;
      border: 1px solid var(--border-subtle);
      background: transparent;
      color: var(--text-secondary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: border-color 140ms ease, background 140ms ease, color 140ms ease;
    }

    .explainer-close-btn:hover {
      border-color: var(--border-strong);
      background: var(--bg-hover);
      color: var(--text-primary);
    }

    .explainer-frame-wrap {
      flex: 1 1 auto;
      min-height: 0;
      position: relative;
      background: #04050a;
    }

    [data-theme='light'] .explainer-frame-wrap,
    [data-theme='light'] .explainer-story-frame {
      background: #f8f7f3;
    }

    .explainer-skeleton-overlay {
      position: absolute;
      inset: 0;
      z-index: 15;
      display: flex;
      flex-direction: column;
      justify-content: center;
      padding: 24px;
      background: #04050a;
      pointer-events: none;
    }

    .explainer-skeleton-overlay[hidden] {
      display: none !important;
    }

    [data-theme='light'] .explainer-skeleton-overlay {
      background: #f8f7f3;
    }

    .explainer-story-frame {
      display: block;
      width: 100%;
      height: 100%;
      border: 0;
      background: #04050a;
    }

    .explainer-card button:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 2px;
    }

    @media (prefers-reduced-motion: reduce) {
      .explainer-card,
      .modal-backdrop.open .explainer-card,
      .explainer-fullscreen-btn,
      .explainer-close-btn {
        animation: none !important;
        transition: none !important;
      }
    }
  `;
  document.head.appendChild(style);
}

/**
 * Local Offline "How an Absorption Spectrum Is Made" Modal.
 * Hosts the authentic interactive story bundle locally under `/portals/learn/how-a-spectrum-is-made/`
 * with Full Story as the default, all 5 original cases accessible through its native picker/routes,
 * live theme synchronization, and true Full Screen mode with seamless full-viewport fallback.
 */
export class SpectrumExplainerModal {
  readonly el: HTMLElement;
  private readonly opts: SpectrumExplainerModalOptions;

  private cardEl!: HTMLElement;
  private fullscreenBtnEl!: HTMLButtonElement;
  private closeBtnEl!: HTMLButtonElement;
  private frameWrapEl!: HTMLElement;
  private frameEl!: HTMLIFrameElement;
  private loadingHairlineEl!: HTMLElement;
  private computingPillEl!: HTMLElement;
  private computingTextEl!: HTMLElement;
  private skeletonEl!: HTMLElement;
  private statusEl!: HTMLElement;

  private openState = false;
  private fullscreenState = false;
  private frameLoadedOnce = false;
  private activeCase: StoryCaseId = 'full';
  private previousFocus: HTMLElement | null = null;
  private themeObserver: MutationObserver | null = null;
  private unsubscribeStore: (() => void) | null = null;
  private unsubscribeSettings: (() => void) | null = null;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onFullscreenChangeBound: () => void;
  private readonly onWindowMessageBound: (e: MessageEvent) => void;

  constructor(opts: SpectrumExplainerModalOptions = {}) {
    this.opts = opts;
    ensureExplainerModalStyles();

    this.el = document.createElement('div');
    this.el.id = 'spectrum-explainer-modal';
    this.el.className = 'modal-backdrop explainer-modal-backdrop';
    this.el.setAttribute('data-explainer-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.onKeyDownBound = (e) => this.handleKeyDown(e);
    this.onFullscreenChangeBound = () => this.handleNativeFullscreenChange();
    this.onWindowMessageBound = (e) => this.handleWindowMessage(e);

    this.renderShell();
    this.bindEvents();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div
        class="explainer-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-explainer-title"
        tabindex="-1"
        data-explainer-dialog
      >
        <div class="explainer-header">
          <div class="explainer-title-group">
            <span class="explainer-beam-badge" aria-hidden="true">
              ${iconSvg('explainer', 14)}
            </span>
            <h2 id="cgs-explainer-title" class="explainer-title">How an Absorption Spectrum Is Made</h2>
            <span class="explainer-sr-status" role="status" aria-live="polite" data-explainer-status></span>
          </div>

          <div class="explainer-header-actions">
            <button
              type="button"
              class="explainer-fullscreen-btn"
              data-explainer-fullscreen
              data-cursor="pointer"
              aria-pressed="false"
              data-tooltip="Toggle Full Screen (F)"
            >
              ${iconSvg('fullscreen', 13)}
              <span>Full Screen</span>
            </button>
            <button
              type="button"
              class="explainer-close-btn"
              data-explainer-close
              data-cursor="pointer"
              aria-label="Close spectrum explainer"
              data-tooltip="Close (Esc)"
            >${iconSvg('close', 13)}</button>
          </div>
        </div>

        <div class="explainer-frame-wrap cgs-stale-surface" data-explainer-frame-wrap>
          <div class="cgs-loading-hairline" data-explainer-loading-hairline hidden></div>
          <div
            class="cgs-computing-pill"
            data-explainer-computing-pill
            role="status"
            aria-live="polite"
            hidden
          >
            <span class="cgs-computing-dot" aria-hidden="true"></span>
            <span data-explainer-computing-text>Loading spectrum story…</span>
          </div>
          <div
            class="explainer-skeleton-overlay"
            data-explainer-skeleton
            role="status"
            aria-busy="false"
            aria-label="Loading spectrum explainer story"
            hidden
          >
            <div class="cgs-skeleton-stack">
              <div class="cgs-skeleton-card">
                <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:46%"></div>
                <div class="cgs-skeleton-line" style="width:82%"></div>
                <div class="cgs-skeleton-line cgs-skeleton-line--sm" style="width:64%"></div>
              </div>
              <div class="cgs-skeleton-card">
                <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:34%"></div>
                <div class="cgs-skeleton-line" style="width:94%;height:140px"></div>
                <div class="cgs-skeleton-line cgs-skeleton-line--sm" style="width:52%"></div>
              </div>
            </div>
          </div>
          <iframe
            class="explainer-story-frame"
            data-explainer-frame
            title="How an absorption spectrum is made interactive story"
            referrerpolicy="same-origin"
            allow="fullscreen"
          ></iframe>
        </div>
      </div>
    `;

    this.cardEl = this.el.querySelector<HTMLElement>('[data-explainer-dialog]')!;
    this.fullscreenBtnEl = this.el.querySelector<HTMLButtonElement>('[data-explainer-fullscreen]')!;
    this.closeBtnEl = this.el.querySelector<HTMLButtonElement>('[data-explainer-close]')!;
    this.frameWrapEl = this.el.querySelector<HTMLElement>('[data-explainer-frame-wrap]')!;
    this.frameEl = this.el.querySelector<HTMLIFrameElement>('[data-explainer-frame]')!;
    this.loadingHairlineEl = this.el.querySelector<HTMLElement>('[data-explainer-loading-hairline]')!;
    this.computingPillEl = this.el.querySelector<HTMLElement>('[data-explainer-computing-pill]')!;
    this.computingTextEl = this.el.querySelector<HTMLElement>('[data-explainer-computing-text]')!;
    this.skeletonEl = this.el.querySelector<HTMLElement>('[data-explainer-skeleton]')!;
    this.statusEl = this.el.querySelector<HTMLElement>('[data-explainer-status]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el && !this.fullscreenState) {
        this.close();
      }
    });

    this.closeBtnEl.addEventListener('click', () => {
      this.close();
    });

    this.fullscreenBtnEl.addEventListener('click', () => {
      void this.toggleFullscreen();
    });

    this.frameEl.addEventListener('load', () => {
      const currentSrc = this.frameEl.getAttribute('src') ?? '';
      if (!this.openState || currentSrc === '' || currentSrc === 'about:blank') {
        return;
      }
      this.frameLoadedOnce = true;
      this.setLoadingState(false);
      this.syncThemeToFrame();
      this.syncSettingsToFrame();
    });

    document.addEventListener('fullscreenchange', this.onFullscreenChangeBound);
    window.addEventListener('message', this.onWindowMessageBound);

    this.unsubscribeStore = store.subscribe((_state, changed) => {
      if (changed.has('theme') && this.openState) {
        this.syncThemeToFrame();
      }
    });

    this.unsubscribeSettings = settingsStore.subscribe(() => {
      if (this.openState) {
        this.syncSettingsToFrame();
      }
    });

    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      this.themeObserver = new MutationObserver(() => {
        if (this.openState) {
          this.syncThemeToFrame();
        }
      });
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    }
  }

  private currentTheme(): 'dark' | 'light' {
    return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  }

  private syncSettingsToFrame(): void {
    try {
      const targetOrigin = resolveStoryFrameOrigin() || window.location.origin;
      this.frameEl.contentWindow?.postMessage(
        settingsStore.getIframeSyncPayload(),
        targetOrigin,
      );
    } catch {
      // Ignore cross-frame timing errors before navigation completes
    }
  }

  private syncThemeToFrame(): void {
    const theme = this.currentTheme();
    try {
      localStorage.setItem('tngsight.theme', theme);
    } catch {
      // Ignore restricted storage environments
    }
    try {
      const targetOrigin = resolveStoryFrameOrigin() || window.location.origin;
      this.frameEl.contentWindow?.postMessage(
        { type: 'cgs:set-theme', theme },
        targetOrigin,
      );
    } catch {
      // Ignore cross-frame timing errors before navigation completes
    }
  }

  private updateFullscreenChrome(): void {
    this.el.classList.toggle('is-fullscreen', this.fullscreenState);
    this.cardEl.classList.toggle('is-fullscreen', this.fullscreenState);
    this.fullscreenBtnEl.classList.toggle('active', this.fullscreenState);
    this.fullscreenBtnEl.setAttribute('aria-pressed', this.fullscreenState ? 'true' : 'false');
    this.fullscreenBtnEl.dataset.tooltip = this.fullscreenState
      ? 'Exit Full Screen (F or Esc)'
      : 'Full Screen (F)';
    this.fullscreenBtnEl.innerHTML = this.fullscreenState
      ? `${iconSvg('exit-fullscreen', 13)}<span>Exit Full Screen</span>`
      : `${iconSvg('fullscreen', 13)}<span>Full Screen</span>`;
    if (this.statusEl) {
      this.statusEl.textContent = this.fullscreenState
        ? 'Spectrum explainer entered full screen.'
        : 'Spectrum explainer exited full screen.';
    }
  }

  private handleNativeFullscreenChange(): void {
    const nativeActive =
      document.fullscreenElement === this.cardEl || document.fullscreenElement === this.el;
    if (!nativeActive && this.fullscreenState && this.usedNativeFullscreen) {
      this.usedNativeFullscreen = false;
      this.fullscreenState = false;
      this.updateFullscreenChrome();
    } else if (nativeActive && !this.fullscreenState) {
      this.usedNativeFullscreen = true;
      this.fullscreenState = true;
      this.updateFullscreenChrome();
    }
  }

  private usedNativeFullscreen = false;

  async toggleFullscreen(): Promise<void> {
    if (!this.openState) return;
    if (this.fullscreenState) {
      await this.exitFullscreen();
    } else {
      await this.enterFullscreen();
    }
  }

  async enterFullscreen(): Promise<void> {
    if (this.fullscreenState) return;
    this.fullscreenState = true;
    this.usedNativeFullscreen = false;
    this.updateFullscreenChrome();
    uisfx.play('toggle-on');

    try {
      if (typeof this.el.requestFullscreen === 'function') {
        await this.el.requestFullscreen();
        this.usedNativeFullscreen = document.fullscreenElement === this.el;
      }
    } catch {
      // Seamless CSS full-viewport fallback remains active
      this.usedNativeFullscreen = false;
    }
  }

  async exitFullscreen(): Promise<void> {
    if (!this.fullscreenState) return;
    const shouldExitNative =
      document.fullscreenElement === this.cardEl || document.fullscreenElement === this.el;
    this.fullscreenState = false;
    this.usedNativeFullscreen = false;
    this.updateFullscreenChrome();
    uisfx.play('toggle-off');

    if (shouldExitNative && typeof document.exitFullscreen === 'function') {
      try {
        await document.exitFullscreen();
      } catch {
        // Already exited or unsupported
      }
    }
  }

  private handleWindowMessage(e: MessageEvent): void {
    const allowedOrigin = resolveStoryFrameOrigin();
    if (!this.openState || (e.origin !== window.location.origin && e.origin !== allowedOrigin)) {
      return;
    }
    if (this.frameEl.contentWindow && e.source !== this.frameEl.contentWindow) return;
    const data = e.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'cgs:explainer-return-studio' || data.type === 'cgs:explainer-close') {
      this.close();
    } else if (data.type === 'cgs:explainer-escape') {
      if (this.fullscreenState) {
        void this.exitFullscreen();
      } else {
        this.close();
      }
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  isFullscreen(): boolean {
    return this.fullscreenState;
  }

  getActiveCase(): ExplainerCaseId {
    return this.activeCase;
  }

  setCase(caseId: ExplainerCaseId): void {
    const target = normalizeStoryCase(caseId);
    this.activeCase = target;
    if (this.openState) {
      this.loadStoryIntoFrame(target);
    }
  }

  private setLoadingState(loading: boolean, label = 'Loading spectrum story…'): void {
    this.loadingHairlineEl.hidden = !loading;
    this.computingPillEl.hidden = !loading;
    this.computingTextEl.textContent = label;
    const showColdSkeleton = loading && !this.frameLoadedOnce;
    this.skeletonEl.hidden = !showColdSkeleton;
    this.skeletonEl.setAttribute('aria-busy', showColdSkeleton ? 'true' : 'false');
    this.frameWrapEl.classList.toggle('is-stale-loading', loading && this.frameLoadedOnce);
  }

  private loadStoryIntoFrame(storyCase: StoryCaseId): void {
    const theme = this.currentTheme();
    try {
      localStorage.setItem('tngsight.theme', theme);
    } catch {
      // Ignore storage errors
    }
    const url = buildStoryUrl(storyCase, theme);
    if (this.frameEl.getAttribute('src') !== url) {
      this.setLoadingState(
        true,
        this.frameLoadedOnce
          ? `Switching story (${storyCase})…`
          : `Loading spectrum story (${storyCase})…`,
      );
      this.frameEl.src = url;
    }
    if (this.statusEl) {
      this.statusEl.textContent = `Loaded spectrum explainer story (${storyCase}).`;
    }
  }

  private focusTrap: ModalFocusTrap | null = null;

  open(initialCase?: ExplainerCaseId): void {
    const targetCase = normalizeStoryCase(initialCase);
    this.activeCase = targetCase;

    if (!this.el.isConnected && typeof document !== 'undefined' && document.body) {
      document.body.appendChild(this.el);
    }

    if (this.openState) {
      this.loadStoryIntoFrame(targetCase);
      return;
    }

    this.previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    this.openState = true;
    this.fullscreenState = false;
    this.usedNativeFullscreen = false;
    this.updateFullscreenChrome();

    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate({ focusFirst: false });
    this.loadStoryIntoFrame(targetCase);

    uisfx.play('popover-open');
    document.addEventListener('keydown', this.onKeyDownBound, true);

    requestAnimationFrame(() => {
      if (!this.openState) return;
      (this.fullscreenBtnEl ?? this.closeBtnEl ?? this.cardEl).focus({ preventScroll: true });
    });
  }

  close(opts: { silent?: boolean } = {}): void {
    if (!this.openState) return;

    if (this.fullscreenState) {
      const shouldExitNative =
        document.fullscreenElement === this.cardEl || document.fullscreenElement === this.el;
      this.fullscreenState = false;
      this.usedNativeFullscreen = false;
      this.updateFullscreenChrome();
      if (shouldExitNative && typeof document.exitFullscreen === 'function') {
        void document.exitFullscreen().catch(() => {});
      }
    }

    this.openState = false;
    this.focusTrap?.deactivate({ restoreFocus: false });
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', this.onKeyDownBound, true);

    // Unload embedded page cleanly so WebGL/audio stops immediately on close
    this.frameLoadedOnce = false;
    this.setLoadingState(false);
    this.frameEl.src = 'about:blank';

    if (!opts.silent) {
      uisfx.play('popover-close');
    }

    const target = this.previousFocus;
    this.previousFocus = null;
    if (target && target.isConnected) {
      requestAnimationFrame(() => {
        if (!this.openState && target.isConnected) {
          target.focus({ preventScroll: true });
        }
      });
    }

    this.opts.onClose?.();
  }

  toggle(initialCase?: ExplainerCaseId): void {
    if (this.openState) {
      this.close();
    } else {
      this.open(initialCase);
    }
  }

  dispose(): void {
    this.close({ silent: true });
    this.focusTrap?.destroy();
    this.focusTrap = null;
    document.removeEventListener('keydown', this.onKeyDownBound, true);
    document.removeEventListener('fullscreenchange', this.onFullscreenChangeBound);
    window.removeEventListener('message', this.onWindowMessageBound);
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = null;
    this.el.remove();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (!this.openState) return;

    if (e.key === 'Escape' && !e.defaultPrevented) {
      consumeEscapeEvent(e);
      if (this.fullscreenState) {
        void this.exitFullscreen();
      } else {
        this.close();
      }
      return;
    }

    if (
      (e.key === 'f' || e.key === 'F') &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    ) {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag !== 'input' && tag !== 'textarea' && tag !== 'select' && !target?.isContentEditable) {
        e.preventDefault();
        e.stopPropagation();
        void this.toggleFullscreen();
        return;
      }
    }

    if (e.key === 'Tab') {
      const focusables = this.getFocusableElements();
      if (focusables.length === 0) {
        e.preventDefault();
        this.cardEl.focus({ preventScroll: true });
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;

      if (!active || !this.cardEl.contains(active)) {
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
    }
  }

  private getFocusableElements(): HTMLElement[] {
    return Array.from(this.cardEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (el) => {
        if (!el.isConnected || el.hidden || el.closest('[hidden]')) return false;
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && el.tabIndex >= 0;
      },
    );
  }

  destroy(): void {
    this.dispose();
  }
}
