import {
  fetchBackendsStatus,
  getCachedBackendsStatus,
  resolveToolkitBackendProvenance,
  subscribeBackendsStatus,
} from '../lib/backendProvenance';
import { triggerBlobDownload } from '../lib/exportUtils';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
  getToolkitRegistry,
  sanitizeDownloadBasename,
  type ExternalToolkitSpec,
} from '../lib/toolkitRegistry';
import { settingsStore } from '../state/settings';
import { store } from '../state/store';
import { workspaceRouter } from '../state/workspaceRouter';
import { escapeHtml } from '../utils/mathFormat';
import { safeFixed } from '../utils/safeFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

export interface ToolkitPopoutViewOptions {
  onLaunchNativeLab?: (deepLinkLabId: string) => void;
  onExitPopout?: () => void;
  onSelectToolkit?: (toolkitId: string) => void;
  onToggleTheme?: () => void;
  onCopyText?: (text: string, label: string) => void;
  onOpenBackendSettings?: (toolkitId: string) => void;
}

let toolkitPopoutStylesInjected = false;

function ensureToolkitPopoutStyles(): void {
  if (toolkitPopoutStylesInjected || typeof document === 'undefined') return;
  toolkitPopoutStylesInjected = true;
  if (document.getElementById('cgs-toolkit-popout-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-toolkit-popout-styles';
  style.textContent = `
    .cgs-toolkit-popout {
      display: none;
      position: fixed;
      inset: 0;
      z-index: 50;
      flex-direction: column;
      background: var(--bg-canvas);
      color: var(--text-primary);
      overflow: hidden;
    }
    .cgs-toolkit-popout.active {
      display: flex;
    }
    .cgs-tk-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 18px;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-hairline);
      flex-wrap: wrap;
    }
    .cgs-tk-title-wrap {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      flex-wrap: wrap;
    }
    .cgs-tk-title {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      color: var(--text-primary);
    }
    .cgs-tk-domain {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--bg-surface-2, var(--bg-hover));
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
    }
    .cgs-tk-sync-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      font-weight: 500;
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      color: var(--text-secondary);
    }
    .cgs-tk-sync-indicator {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #64748b;
      flex-shrink: 0;
    }
    .cgs-tk-sync-pill.synced .cgs-tk-sync-indicator {
      background: #10b981;
    }
    .cgs-tk-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .cgs-tk-select {
      height: 30px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 12px;
    }
    .cgs-tk-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 30px;
      padding: 0 11px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .cgs-tk-btn:hover {
      background: var(--bg-hover);
      border-color: var(--border-strong, var(--border-hairline));
    }
    .cgs-tk-btn:focus-visible,
    .cgs-tk-select:focus-visible {
      outline: 2px solid var(--focus-ring, #38bdf8);
      outline-offset: 2px;
    }
    .cgs-tk-btn.is-primary {
      background: #0f4c81;
      border-color: #0f4c81;
      color: #ffffff;
    }
    .cgs-tk-btn.is-primary:hover {
      background: #135d9e;
      border-color: #135d9e;
    }
    .cgs-tk-main {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 18px;
      display: grid;
      grid-template-columns: minmax(280px, 360px) minmax(0, 1fr);
      gap: 16px;
      align-content: start;
    }
    @media (max-width: 860px) {
      .cgs-tk-main {
        grid-template-columns: 1fr;
      }
    }
    .cgs-tk-panel {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 14px 16px;
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface);
    }
    .cgs-tk-panel-title {
      margin: 0;
      font-size: 12px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-secondary);
    }
    .cgs-tk-summary {
      margin: 0;
      font-size: 13px;
      line-height: 1.45;
      color: var(--text-primary);
    }
    .cgs-tk-engine-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .cgs-tk-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      border-radius: 5px;
      font-size: 11px;
      font-weight: 600;
      border: 1px solid var(--border-hairline);
    }
    .cgs-tk-badge.is-rust {
      background: rgba(16, 185, 129, 0.14);
      border-color: rgba(16, 185, 129, 0.36);
      color: #34d399;
    }
    [data-theme='light'] .cgs-tk-badge.is-rust {
      background: #e6f6ef;
      border-color: #86d3b2;
      color: #065f46;
    }
    .cgs-tk-badge.is-bridge {
      background: rgba(56, 189, 248, 0.14);
      border-color: rgba(56, 189, 248, 0.36);
      color: #7dd3fc;
    }
    [data-theme='light'] .cgs-tk-badge.is-bridge {
      background: #e7f2fc;
      border-color: #93c5fd;
      color: #0c4a6e;
    }
    .cgs-tk-provenance-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 24px;
      padding: 2px 9px;
      border-radius: 999px;
      border: 1px solid var(--border-hairline);
      font-family: inherit;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      background: var(--bg-canvas);
      color: var(--text-secondary);
    }
    .cgs-tk-provenance-pill:focus-visible {
      outline: 2px solid var(--focus-ring, #38bdf8);
      outline-offset: 2px;
    }
    .cgs-tk-provenance-indicator {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #94a3b8;
      flex-shrink: 0;
    }
    .cgs-tk-provenance-pill.is-native {
      background: rgba(16, 185, 129, 0.16);
      border-color: rgba(16, 185, 129, 0.36);
      color: #6ee7b7;
    }
    .cgs-tk-provenance-pill.is-native .cgs-tk-provenance-indicator {
      background: #10b981;
    }
    [data-theme='light'] .cgs-tk-provenance-pill.is-native {
      background: #e6f6ef;
      border-color: #86d3b2;
      color: #065f46;
    }
    .cgs-tk-provenance-pill.is-preview {
      background: var(--bg-canvas);
      color: var(--text-secondary);
    }
    .cgs-tk-kv-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .cgs-tk-kv {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 8px 10px;
      border-radius: 7px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
    }
    .cgs-tk-kv-label {
      font-size: 10.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-secondary);
    }
    .cgs-tk-kv-val {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .cgs-tk-code-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .cgs-tk-filename {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--text-primary);
    }
    .cgs-tk-pre {
      margin: 0;
      padding: 12px 14px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      color: var(--text-primary);
      font-size: 12px;
      line-height: 1.5;
      overflow-x: auto;
      white-space: pre;
    }
    .cgs-tk-install-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
    }
    .cgs-tk-install-cmd {
      font-size: 12px;
      color: var(--text-primary);
      overflow-x: auto;
      white-space: nowrap;
    }
    .cgs-tk-citation {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      font-size: 12px;
      color: var(--text-secondary);
    }
  `;
  document.head.appendChild(style);
}

export class ToolkitPopoutView {
  readonly el: HTMLElement;
  private activeSpec: ExternalToolkitSpec | null = null;
  private renderedToolkitId: string | null = null;
  private fitsPath: string | null = null;
  private peerCount = 0;
  private currentDeck = '';
  private unsubscribers: Array<() => void> = [];

  constructor(private readonly opts: ToolkitPopoutViewOptions = {}) {
    ensureToolkitPopoutStyles();
    this.el = document.createElement('section');
    this.el.className = 'cgs-toolkit-popout';
    this.el.setAttribute('aria-label', 'Dual-Engine Astronomy Toolkit Companion');

    this.peerCount = workspaceRouter.getPeerCount();
    this.unsubscribers.push(
      workspaceRouter.onPeerCountChange((count) => {
        this.peerCount = count;
        if (this.activeSpec) {
          this.updateDynamicSlots();
        }
      }),
      workspaceRouter.onRemoteSync((payload) => {
        if (payload.fitsPath) {
          this.fitsPath = payload.fitsPath;
        }
        if (this.activeSpec) {
          this.updateDynamicSlots();
        }
      }),
      store.subscribe((_state, changed) => {
        if (
          this.activeSpec &&
          (changed.has('activeObject') ||
            changed.has('activeScale') ||
            changed.has('ray') ||
            changed.has('theme'))
        ) {
          this.updateDynamicSlots();
        }
      }),
      subscribeBackendsStatus(() => {
        if (this.activeSpec) {
          this.updateDynamicSlots();
        }
      }),
      settingsStore.subscribe(() => {
        if (this.activeSpec) {
          this.updateDynamicSlots();
        }
      }),
    );
  }

  setToolkit(toolkitId: string | null): boolean {
    const spec = toolkitId ? getToolkitById(toolkitId) : null;
    this.activeSpec = spec;
    this.el.classList.toggle('active', spec !== null);
    if (spec) {
      this.el.dataset.toolkitId = spec.id;
      if (this.renderedToolkitId !== spec.id) {
        this.buildDom(spec);
      } else {
        this.updateDynamicSlots();
      }
      void fetchBackendsStatus();
      return true;
    }
    delete this.el.dataset.toolkitId;
    this.renderedToolkitId = null;
    this.currentDeck = '';
    this.el.innerHTML = '';
    return false;
  }

  getActiveToolkit(): ExternalToolkitSpec | null {
    return this.activeSpec;
  }

  setFitsPath(fitsPath: string | null): void {
    this.fitsPath = fitsPath;
    if (this.activeSpec) {
      this.updateDynamicSlots();
    }
  }

  private computeDeck(spec: ExternalToolkitSpec): string {
    const st = store.get();
    const obj = st.activeObject;
    const ray = st.ray;
    return generateCanonicalDeckPreview(spec, {
      objectName: obj.name,
      objectId: obj.id,
      scale: st.activeScale,
      redshift: obj.redshift,
      impactB: ray.impactB,
      azimuthDeg: ray.azimuthDeg,
      inclinationDeg: ray.inclinationDeg,
      fitsPath: this.fitsPath ?? undefined,
    });
  }

  private buildDom(spec: ExternalToolkitSpec): void {
    const st = store.get();
    const obj = st.activeObject;
    const ray = st.ray;
    const synced = this.peerCount > 0;
    const syncLabel = synced
      ? `Synced (${this.peerCount} ${this.peerCount === 1 ? 'window' : 'windows'})`
      : 'Standalone Companion';

    const deck = this.computeDeck(spec);
    this.currentDeck = deck;
    this.renderedToolkitId = spec.id;

    const prov = resolveToolkitBackendProvenance(
      spec.id,
      getCachedBackendsStatus(),
      settingsStore.get().backendModeByToolkit,
    );
    const provClass = prov.kind === 'native' ? 'is-native' : 'is-preview';

    const switcherOptions = getToolkitRegistry()
      .map(
        (tk) =>
          `<option value="${escapeHtml(tk.id)}"${tk.id === spec.id ? ' selected' : ''}>${escapeHtml(tk.name)} (${escapeHtml(tk.externalCodeName)})</option>`,
      )
      .join('');

    this.el.innerHTML = `
      <header class="cgs-tk-header">
        <div class="cgs-tk-title-wrap">
          <h1 class="cgs-tk-title">${escapeHtml(spec.name)}</h1>
          <span class="cgs-tk-domain">${escapeHtml(spec.domainLabel)}</span>
          <span class="cgs-tk-sync-pill${synced ? ' synced' : ''}" data-slot="sync-status">
            <span class="cgs-tk-sync-indicator" aria-hidden="true"></span>
            <span data-slot="sync-label">${escapeHtml(syncLabel)}</span>
          </span>
        </div>
        <div class="cgs-tk-actions">
          <select class="cgs-tk-select" data-action="switch-toolkit" aria-label="Switch companion toolkit">
            ${switcherOptions}
          </select>
          ${
            spec.deepLinkLabId
              ? `<button type="button" class="cgs-tk-btn is-primary" data-action="launch-native">${iconSvg('explainer', 14)}<span>Launch Native Engine</span></button>`
              : ''
          }
          <button type="button" class="cgs-tk-btn" data-action="toggle-theme" aria-label="Toggle color theme">
            <span data-slot="theme-icon" aria-hidden="true">${iconSvg(st.theme === 'dark' ? 'sun' : 'moon', 14)}</span>
            <span data-slot="theme-label">${st.theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>
          <button type="button" class="cgs-tk-btn" data-action="exit-popout">
            <span>Studio</span>
          </button>
        </div>
      </header>

      <main class="cgs-tk-main">
        <div class="cgs-tk-panel">
          <h2 class="cgs-tk-panel-title">Dual-Engine Architecture</h2>
          <p class="cgs-tk-summary">${escapeHtml(spec.summary)}</p>
          <div class="cgs-tk-engine-row">
            <button
              type="button"
              class="cgs-tk-provenance-pill ${provClass}"
              data-action="open-backend-settings"
              data-slot="provenance-pill"
              data-toolkit-id="${escapeHtml(spec.id)}"
              data-provenance="${prov.kind}"
              aria-label="${escapeHtml(spec.name)} backend provenance: ${escapeHtml(prov.label)}. Open Settings Scientific Backends"
              data-tooltip="${escapeHtml(prov.tooltip)}"
            ><span class="cgs-tk-provenance-indicator" aria-hidden="true"></span><span data-slot="provenance-label">${escapeHtml(prov.label)}</span></button>
            <span class="cgs-tk-badge is-rust">${escapeHtml(spec.nativeEngineLabel)}</span>
            <span class="cgs-tk-badge is-bridge">${escapeHtml(spec.externalCodeName)}</span>
          </div>

          <h2 class="cgs-tk-panel-title">Synced Target Context</h2>
          <div class="cgs-tk-kv-grid">
            <div class="cgs-tk-kv">
              <span class="cgs-tk-kv-label">Target</span>
              <span class="cgs-tk-kv-val" data-slot="kv-target" data-tooltip="${escapeHtml(obj.name)}">${escapeHtml(obj.name)}</span>
            </div>
            <div class="cgs-tk-kv">
              <span class="cgs-tk-kv-label">Scale</span>
              <span class="cgs-tk-kv-val" data-slot="kv-scale">${escapeHtml(st.activeScale)}</span>
            </div>
            <div class="cgs-tk-kv">
              <span class="cgs-tk-kv-label">Impact b/R<sub>vir</sub></span>
              <span class="cgs-tk-kv-val mono" data-slot="kv-impact">${safeFixed(ray.impactB, 2)}</span>
            </div>
            <div class="cgs-tk-kv">
              <span class="cgs-tk-kv-label">Redshift z</span>
              <span class="cgs-tk-kv-val mono" data-slot="kv-redshift">${safeFixed(obj.redshift, 3)}</span>
            </div>
          </div>

          <h2 class="cgs-tk-panel-title">External Code Install</h2>
          <div class="cgs-tk-install-row">
            <code class="cgs-tk-install-cmd mono">${escapeHtml(spec.installCmd)}</code>
            <button type="button" class="cgs-tk-btn" data-action="copy-install">Copy</button>
          </div>
        </div>

        <div class="cgs-tk-panel">
          <div class="cgs-tk-code-head">
            <span class="cgs-tk-filename mono">${escapeHtml(spec.canonicalDeckFilename)}</span>
            <div class="cgs-tk-actions">
              <button type="button" class="cgs-tk-btn" data-action="copy-deck">Copy Deck</button>
              <button type="button" class="cgs-tk-btn" data-action="download-deck">${iconSvg('download', 14)}<span>Download</span></button>
            </div>
          </div>
          <pre class="cgs-tk-pre mono" data-slot="deck-preview">${escapeHtml(deck)}</pre>
          <div class="cgs-tk-citation">
            <span>Citation: ${escapeHtml(spec.citation)}</span>
            <button type="button" class="cgs-tk-btn" data-action="copy-bibtex">Copy BibTeX</button>
          </div>
        </div>
      </main>
    `;

    this.el.querySelector<HTMLSelectElement>('[data-action="switch-toolkit"]')?.addEventListener('change', (e) => {
      const nextId = (e.currentTarget as HTMLSelectElement).value;
      if (nextId && nextId !== spec.id) {
        uisfx.play('select');
        this.opts.onSelectToolkit?.(nextId);
      }
    });

    this.el.querySelector('[data-action="launch-native"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      if (spec.deepLinkLabId) {
        this.opts.onLaunchNativeLab?.(spec.deepLinkLabId);
      }
    });

    this.el.querySelector('[data-action="open-backend-settings"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.opts.onOpenBackendSettings?.(spec.id);
    });

    this.el.querySelector('[data-action="toggle-theme"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.opts.onToggleTheme?.();
    });

    this.el.querySelector('[data-action="exit-popout"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.opts.onExitPopout?.();
    });

    this.el.querySelector('[data-action="copy-install"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.opts.onCopyText?.(spec.installCmd, 'Install command');
    });

    this.el.querySelector('[data-action="copy-deck"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.opts.onCopyText?.(this.currentDeck, spec.canonicalDeckFilename);
    });

    this.el.querySelector('[data-action="copy-bibtex"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.opts.onCopyText?.(spec.bibtex, 'BibTeX citation');
    });

    this.el.querySelector('[data-action="download-deck"]')?.addEventListener('click', () => {
      uisfx.play('click');
      const safeName = sanitizeDownloadBasename(spec.canonicalDeckFilename);
      try {
        const blob = new Blob([this.currentDeck], { type: 'text/plain;charset=utf-8' });
        triggerBlobDownload(blob, safeName);
      } catch {
        this.opts.onCopyText?.(this.currentDeck, safeName);
      }
    });
  }

  private updateDynamicSlots(): void {
    const spec = this.activeSpec;
    if (!spec) return;
    if (this.renderedToolkitId !== spec.id) {
      this.buildDom(spec);
      return;
    }

    const st = store.get();
    const obj = st.activeObject;
    const ray = st.ray;
    const synced = this.peerCount > 0;
    const syncLabel = synced
      ? `Synced (${this.peerCount} ${this.peerCount === 1 ? 'window' : 'windows'})`
      : 'Standalone Companion';

    const syncPill = this.el.querySelector<HTMLElement>('[data-slot="sync-status"]');
    if (syncPill) {
      syncPill.classList.toggle('synced', synced);
    }
    const syncLabelEl = this.el.querySelector<HTMLElement>('[data-slot="sync-label"]');
    if (syncLabelEl) {
      syncLabelEl.textContent = syncLabel;
    }

    const themeIconEl = this.el.querySelector<HTMLElement>('[data-slot="theme-icon"]');
    if (themeIconEl) {
      themeIconEl.innerHTML = iconSvg(st.theme === 'dark' ? 'sun' : 'moon', 14);
    }
    const themeLabelEl = this.el.querySelector<HTMLElement>('[data-slot="theme-label"]');
    if (themeLabelEl) {
      themeLabelEl.textContent = st.theme === 'dark' ? 'Light' : 'Dark';
    }

    const targetEl = this.el.querySelector<HTMLElement>('[data-slot="kv-target"]');
    if (targetEl) {
      targetEl.textContent = obj.name;
      targetEl.dataset.tooltip = obj.name;
    }
    const scaleEl = this.el.querySelector<HTMLElement>('[data-slot="kv-scale"]');
    if (scaleEl) {
      scaleEl.textContent = st.activeScale;
    }
    const impactEl = this.el.querySelector<HTMLElement>('[data-slot="kv-impact"]');
    if (impactEl) {
      impactEl.textContent = safeFixed(ray.impactB, 2);
    }
    const redshiftEl = this.el.querySelector<HTMLElement>('[data-slot="kv-redshift"]');
    if (redshiftEl) {
      redshiftEl.textContent = safeFixed(obj.redshift, 3);
    }

    const prov = resolveToolkitBackendProvenance(
      spec.id,
      getCachedBackendsStatus(),
      settingsStore.get().backendModeByToolkit,
    );
    const provBtn = this.el.querySelector<HTMLButtonElement>('[data-slot="provenance-pill"]');
    if (provBtn) {
      provBtn.className = `cgs-tk-provenance-pill ${prov.kind === 'native' ? 'is-native' : 'is-preview'}`;
      provBtn.dataset.provenance = prov.kind;
      provBtn.setAttribute('data-provenance', prov.kind);
      provBtn.setAttribute(
        'aria-label',
        `${spec.name} backend provenance: ${prov.label}. Open Settings Scientific Backends`,
      );
      provBtn.setAttribute('data-tooltip', prov.tooltip);
    }
    const provLabelEl = this.el.querySelector<HTMLElement>('[data-slot="provenance-label"]');
    if (provLabelEl) {
      provLabelEl.textContent = prov.label;
    }

    const deck = this.computeDeck(spec);
    this.currentDeck = deck;
    const deckPre = this.el.querySelector<HTMLElement>('[data-slot="deck-preview"]');
    if (deckPre) {
      deckPre.textContent = deck;
    }
  }

  destroy(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers = [];
    this.activeSpec = null;
    this.el.remove();
  }
}
