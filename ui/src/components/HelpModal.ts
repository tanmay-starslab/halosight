import '../styles/palette-card-shell.css';
import '../styles/help-modal.css';
import {
  API_BASE,
} from '../api/client';
import { APP_VERSION } from '../data/catalog';
import { getBrandLogoOption, getBrandLogoSrcSet, settingsStore } from '../state/settings';
import { store } from '../state/store';
import type { HelpTabId } from '../types';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { escapeHtml } from '../utils/mathFormat';
import { formatShortcutLabel } from '../lib/shortcutKeys';
import { SHORTCUT_GROUPS, shortcutExplorerNote, shortcutScope } from './ShortcutsModal';
const BIBTEX_ALL = `@article{Nelson2019TNG,
  author  = {{Nelson}, D. and {Springel}, V. and {Pillepich}, A. and {Rodriguez-Gomez}, V. and {Torrey}, P. and {Genel}, S. and {Vogelsberger}, M. and {Pakmor}, R. and {Marinacci}, F. and {Weinberger}, R. and {Kelley}, L. and {Lovell}, M. and {Diemer}, B. and {Hernquist}, L.},
  title   = "{The IllustrisTNG simulations: public data release}",
  journal = {Computational Astrophysics and Cosmology},
  year    = 2019,
  volume  = 6,
  pages   = {2}
}

@article{Nelson2024TNGCluster,
  author  = {{Nelson}, D. and {Pillepich}, A. and {Ayromlou}, M. and {Lee}, W. and {Lehle}, K. and {Rohr}, E. and {Truong}, N.},
  title   = "{Introducing the TNG-Cluster simulation: overview and the physical properties of the gaseous intracluster medium}",
  journal = {\\aap},
  year    = 2024,
  volume  = 686,
  pages   = {A157}
}

@article{Wetzel2023FIRE2,
  author  = {{Wetzel}, A. and {Hayward}, C. C. and {Sanderson}, R. E. and {Ma}, X. and {Angl{\\'e}s-Alc{\\'a}zar}, D. and {Feldmann}, R. and {Chan}, T. K. and {El-Badry}, K. and {Wheeler}, C. and {Garrison-Kimmel}, S. and {Nikakhtar}, F. and {Panithanpaisal}, N. and {Arora}, A. and {Gurvich}, A. B. and {Samuel}, J. and {Sameie}, O. and {Pandya}, V. and {Hafen}, Z. and {Hummels}, C. and {Loebman}, S. and {Boylan-Kolchin}, M. and {Bullock}, J. S. and {Faucher-Gigu{\\\`e}re}, C.-A. and {Kere{\\v{s}}}, D. and {Quataert}, E. and {Hopkins}, P. F.},
  title   = "{Public Data Release of the FIRE-2 Cosmological Zoom-in Simulations of Galaxy Formation}",
  journal = {\\apjs},
  year    = 2023,
  volume  = 265,
  pages   = {44}
}

@article{Dave2019SIMBA,
  author  = {{Dav{\\'e}}, R. and {Angl{\\'e}s-Alc{\\'a}zar}, D. and {Narayanan}, D. and {Li}, Q. and {Rafieferantsoa}, M. H. and {Appleby}, S.},
  title   = "{SIMBA: Cosmological simulations with black hole growth and feedback}",
  journal = {\\mnras},
  year    = 2019,
  volume  = 486,
  pages   = {2827}
}

@article{Schaye2015EAGLE,
  author  = {{Schaye}, J. and {Crain}, R. A. and {Bower}, R. G. and {Furlong}, M. and {Schaller}, M. and {Theuns}, T. and {Dalla Vecchia}, C. and {Frenk}, C. S. and {McCarthy}, I. G. and {Helly}, J. C. and {Jenkins}, A. and {Rosas-Guevara}, Y. M. and {White}, S. D. M. and {Baes}, M. and {Booth}, C. M. and {Camps}, P. and {Navarro}, J. F. and {Qu}, Y. and {Rahmati}, A. and {Sawala}, T. and {Thomas}, P. A. and {Trayford}, J.},
  title   = "{The EAGLE project: simulating the evolution and assembly of galaxies and their environments}",
  journal = {\\mnras},
  year    = 2015,
  volume  = 446,
  pages   = {521}
}

@article{Grand2024Auriga,
  author  = {{Grand}, R. J. J. and {Fragkoudi}, F. and {G{\\'o}mez}, F. A. and {Jenkins}, A. and {Marinacci}, F. and {Pakmor}, R. and {Springel}, V.},
  title   = "{The Auriga project: public data release of cosmological magneto-hydrodynamical zoom-in simulations of Milky Way-mass galaxies}",
  journal = {\\mnras},
  year    = 2024,
  volume  = 532,
  pages   = {1814}
}

@article{VillaescusaNavarro2021CAMELS,
  author  = {{Villaescusa-Navarro}, F. and {Angl{\\'e}s-Alc{\\'a}zar}, D. and {Genel}, S. and {Spergel}, D. N. and {Somerville}, R. S. and {Dave}, R. and {Pillepich}, A. and {Hernquist}, L. and {Nelson}, D. and {Torrey}, P. and {Narayanan}, D. and {Li}, Y. and {Philcox}, O. and {La Torre}, V. and {Delgado}, A. M. and {Ho}, S. and {Hassan}, S. and {Burkhart}, B. and {Wadekar}, D. and {Battaglia}, N. and {Contardo}, G. and {Bryan}, G. L.},
  title   = "{The CAMELS Project: Cosmology and Astrophysics with Machine-learning Simulations}",
  journal = {\\apj},
  year    = 2021,
  volume  = 915,
  pages   = {71}
}

@article{Kim2014AGORA,
  author  = {{Kim}, J.-h. and {Abel}, T. and {Agertz}, O. and {Bryan}, G. L. and {Ceverino}, D. and {Christensen}, C. and {Conroy}, C. and {Dekel}, A. and {Gnedin}, N. Y. and {Goldbaum}, N. J. and {Guedes}, J. and {Hahn}, O. and {Hobbs}, A. and {Hopkins}, P. F. and {Hummels}, C. B. and {Iannuzzi}, F. and {Keres}, D. and {Klypin}, A. and {Kravtsov}, A. V. and {Krumholz}, M. R. and {Kuhlen}, M. and {Leitner}, S. N. and {Madau}, P. and {Mayer}, L. and {Moody}, C. E. and {Nagamine}, K. and {Norman}, M. L. and {Onorbe}, J. and {O'Shea}, B. W. and {Pillepich}, A. and {Primack}, J. R. and {Quinn}, T. and {Read}, J. I. and {Robertson}, B. E. and {Rocha}, M. and {Rudd}, D. H. and {Shen}, S. and {Smith}, B. D. and {Szalay}, A. S. and {Teyssier}, R. and {Thompson}, R. and {Todoroki}, K. and {Turk}, M. J. and {Wadsley}, J. W. and {Wise}, J. H. and {Zolotov}, A.},
  title   = "{The AGORA High-resolution Galaxy Simulations Comparison Project}",
  journal = {\\apjs},
  year    = 2014,
  volume  = 210,
  pages   = {14}
}

@article{KimOstriker2017TIGRESS,
  author  = {{Kim}, C.-G. and {Ostriker}, E. C.},
  title   = "{Three-phase Interstellar Medium in Galaxies Resolving Evolution with Star Formation and Supernova Feedback (TIGRESS)}",
  journal = {\\apj},
  year    = 2017,
  volume  = 846,
  pages   = {133}
}

@article{Grudic2021STARFORGE,
  author  = {{Grudi{\\'c}}, M. Y. and {Guszejnov}, D. and {Hopkins}, P. F. and {Offner}, S. S. R. and {Faucher-Gigu{\\\`e}re}, C.-A.},
  title   = "{STARFORGE: Toward a comprehensive numerical model of star cluster formation and feedback}",
  journal = {\\mnras},
  year    = 2021,
  volume  = 506,
  pages   = {2199}
}

@article{Ferland2017CLOUDY,
  author  = {{Ferland}, G. J. and {Chatzikos}, M. and {Guzm{\\'a}n}, F. and {Lykins}, M. L. and {van Hoof}, P. A. M. and {Williams}, R. J. R. and {Abel}, N. P. and {Badnell}, N. R. and {Keenan}, F. P. and {Porter}, R. L. and {Stancil}, P. C.},
  title   = "{The 2017 Release Cloudy}",
  journal = {\\rmxaa},
  year    = 2017,
  volume  = 53,
  pages   = {385}
}`;

interface HelpTabDef {
  id: HelpTabId;
  label: string;
}

const HELP_TABS: HelpTabDef[] = [
  { id: 'quickstart', label: 'Quick Start' },
  { id: 'catalog', label: '945-Object Catalog' },
  { id: 'layers', label: '3D Layers' },
  { id: 'transfer', label: 'Transfer & Orbit' },
  { id: 'cloudy', label: 'CLOUDY Emission' },
  { id: 'spectra', label: 'Spectra & Analysis' },
  { id: 'hdf5', label: 'Local HDF5' },
  { id: 'shortcuts', label: 'Shortcuts & Links' },
  { id: 'credits', label: 'Data Credits' },
];

function normalizeHelpTab(tab: unknown): HelpTabId {
  if (typeof tab === 'string' && HELP_TABS.some((t) => t.id === tab)) {
    return tab as HelpTabId;
  }
  return 'quickstart';
}

async function copyTextReliable(text: string): Promise<boolean> {
  const safeText = typeof text === 'string' ? text : '';
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(safeText);
      return true;
    } catch {
      // Fall through to execCommand fallback (e.g. non-secure http://127.0.0.1 context)
    }
  }
  if (typeof document === 'undefined' || !document.body) return false;
  const prevActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let ta: HTMLTextAreaElement | null = null;
  try {
    ta = document.createElement('textarea');
    ta.value = safeText;
    ta.setAttribute('readonly', 'true');
    ta.setAttribute('aria-hidden', 'true');
    ta.tabIndex = -1;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    return typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
  } catch {
    return false;
  } finally {
    ta?.remove();
    if (prevActive && prevActive.isConnected && document.activeElement !== prevActive) {
      try {
        prevActive.focus({ preventScroll: true });
      } catch {
        // Ignore focus restoration errors in mock DOMs
      }
    }
  }
}

const SCALE_ORDER = ['ISM', 'CGM', 'ICM', 'IGM'] as const;

interface CacheStatsPayload {
  cache_dir?: string;
  cache_files: number;
  cache_mb: number;
  scales?: Record<string, number | { files?: number; mb?: number }>;
  core_version: string;
  process_rss_mb?: number | null;
}

interface CacheClearPayload {
  ok?: boolean;
  cleared_files?: number;
  removed_files?: number;
  deleted_files?: number;
  files_removed?: number;
  files_cleared?: number;
  files?: number;
  count?: number;
  cleared_mb?: number;
  freed_mb?: number;
  removed_mb?: number;
  mb_freed?: number;
  mb_cleared?: number;
  mb?: number;
  cleared_bytes?: number;
  freed_bytes?: number;
  removed_bytes?: number;
  bytes_freed?: number;
  bytes?: number;
}

function formatCacheMb(mb: number): string {
  const safe = Number.isFinite(mb) ? Math.max(0, mb) : 0;
  if (safe > 0 && safe < 0.1) return safe.toFixed(2);
  return safe.toFixed(1);
}

function firstFiniteNumber(...candidates: unknown[]): number | null {
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c)) return c;
  }
  return null;
}

function extractScaleBreakdown(
  scales: CacheStatsPayload['scales'],
): Array<{ key: string; files: number }> {
  if (!scales || typeof scales !== 'object' || Array.isArray(scales)) return [];
  const entries: Array<{ key: string; files: number }> = [];
  for (const [rawKey, val] of Object.entries(scales)) {
    const count =
      typeof val === 'number'
        ? val
        : val && typeof val === 'object' && typeof val.files === 'number'
          ? val.files
          : NaN;
    if (Number.isFinite(count) && count > 0) {
      entries.push({ key: rawKey, files: Math.round(count) });
    }
  }
  entries.sort((a, b) => {
    const ai = SCALE_ORDER.indexOf(a.key.toUpperCase() as (typeof SCALE_ORDER)[number]);
    const bi = SCALE_ORDER.indexOf(b.key.toUpperCase() as (typeof SCALE_ORDER)[number]);
    if (ai !== -1 && bi !== -1) return ai - bi;
    if (ai !== -1) return -1;
    if (bi !== -1) return 1;
    return a.key.localeCompare(b.key);
  });
  return entries;
}

export function renderHelpShortcutsHtml(): string {
  const groupsHtml = SHORTCUT_GROUPS.map((group) => {
    const rowsHtml = group.items
      .map((item) => {
        const keysHtml = item.keys
          .map((k) => `<kbd>${escapeHtml(formatShortcutLabel(k))}</kbd>`)
          .join(' / ');
        const notes = [shortcutScope(group, item), shortcutExplorerNote(group, item)].filter(Boolean);
        const notesHtml = notes.length
          ? notes.map((n) => `<span class="help-shortcut-tag">${escapeHtml(n)}</span>`).join(' ')
          : '<span class="help-shortcut-tag is-global">All tabs</span>';
        return `<tr><td>${keysHtml}</td><td>${escapeHtml(item.description)}</td><td>${notesHtml}</td></tr>`;
      })
      .join('');
    return `
      <section class="help-shortcut-group" data-help-shortcuts-group="${escapeHtml(group.id)}">
        <h4 class="help-shortcut-group-title">${escapeHtml(group.title)}${
          group.scope ? ` <span class="shortcuts-scope">${escapeHtml(group.scope)}</span>` : ''
        }</h4>
        <table class="help-table">
          <thead><tr><th>Key</th><th>Action</th><th>Scope / Mode</th></tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </section>
    `;
  }).join('');

  return `
    <h3>Keyboard Shortcuts &amp; Shareable Deep-Link URLs</h3>
    <p class="help-shortcuts-note">
      Mirrors the <kbd>?</kbd> reference. Shortcuts marked <strong>Research mode only</strong> are blocked while Explorer mode is active.
    </p>
    ${groupsHtml}
  `;
}

export class HelpModal {
  private _focusTrap: ModalFocusTrap | null = null;
  private _unsubStore: (() => void) | null = null;
  readonly el: HTMLElement;
  private tabListEl!: HTMLElement;
  private contentEl!: HTMLElement;
  private cacheSummaryEl!: HTMLElement;
  private cacheScalesEl!: HTMLElement;
  private cacheFeedbackEl!: HTMLElement;
  private cacheClearBtn!: HTMLButtonElement;

  private statsReqId = 0;
  private clearReqId = 0;
  private statsAbortCtrl: AbortController | null = null;
  private clearAbortCtrl: AbortController | null = null;
  private copyTimers = new Map<HTMLButtonElement, number>();
  private lastStats: CacheStatsPayload | null = null;
  private clearState: 'idle' | 'confirm' | 'clearing' = 'idle';
  private clearConfirmTimer: number | null = null;
  private isOpening = false;
  private isClosing = false;
  private destroyed = false;

  constructor() {

    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop';
    this.el.setAttribute('aria-hidden', 'true');

    this.renderHelp();

    this._unsubStore = store.subscribe((state, changed) => {
      if (this.destroyed) return;
      if (changed.has('helpModalOpen') && !state.helpModalOpen) {
        this._focusTrap?.deactivate({ restoreFocus: true });
        this.cancelStatsRequest();
        this.resetClearConfirm();
        this.setCacheFeedback('');
        this.clearCopyTimers(true);
      }
      if (changed.has('helpModalOpen') || changed.has('helpTab')) {
        this.el.classList.toggle('open', state.helpModalOpen);
        this.el.setAttribute('aria-hidden', String(!state.helpModalOpen));
        if (state.helpModalOpen) {
          this.renderActiveTab(state.helpTab);
          this.ensureFocusTrap().activate();
          if (changed.has('helpModalOpen') && !this.isOpening) {
            this.resetClearConfirm();
            void this.refreshCacheStats();
          }
        }
      }
    });

    const initial = store.get();
    if (initial.helpModalOpen) {
      this.el.classList.add('open');
      this.el.setAttribute('aria-hidden', 'false');
      this.renderActiveTab(initial.helpTab);
      this.ensureFocusTrap().activate();
      this.resetClearConfirm();
      void this.refreshCacheStats();
    }
  }

  private ensureFocusTrap(): ModalFocusTrap {
    return (this._focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => this.close(),
    }));
  }

  private cancelStatsRequest(): void {
    this.statsReqId += 1;
    if (this.statsAbortCtrl) {
      const ctrl = this.statsAbortCtrl;
      this.statsAbortCtrl = null;
      ctrl.abort();
    }
  }

  private setTempButtonLabel(
    btn: HTMLButtonElement,
    tempLabel: string,
    defaultLabel: string,
    delayMs: number,
  ): void {
    const prevTimer = this.copyTimers.get(btn);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
      this.copyTimers.delete(btn);
    }
    if (this.destroyed || !btn.isConnected) return;
    btn.textContent = tempLabel;
    btn.dataset.defaultLabel = defaultLabel;
    const timer = window.setTimeout(() => {
      this.copyTimers.delete(btn);
      if (!this.destroyed && btn.isConnected) {
        btn.textContent = defaultLabel;
      }
    }, delayMs);
    this.copyTimers.set(btn, timer);
  }

  private clearCopyTimers(resetLabels: boolean): void {
    for (const [btn, timer] of this.copyTimers.entries()) {
      window.clearTimeout(timer);
      if (resetLabels && btn.isConnected && btn.dataset.defaultLabel) {
        btn.textContent = btn.dataset.defaultLabel;
      }
    }
    this.copyTimers.clear();
  }

  open(tab?: HelpTabId): void {
    if (this.destroyed || this.isOpening || this.isClosing) return;
    const wasOpen = this.el.classList.contains('open') && store.get().helpModalOpen;
    const targetTab = normalizeHelpTab(tab ?? store.get().helpTab);
    this.isOpening = true;
    try {
      store.openHelp(targetTab);
    } finally {
      this.isOpening = false;
    }
    if (this.destroyed || !store.get().helpModalOpen) return;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.ensureFocusTrap().activate();
    if (!wasOpen) {
      this.resetClearConfirm();
      void this.refreshCacheStats();
    }
  }

  close(opts?: { silent?: boolean }): void {
    if (this.destroyed || this.isClosing) return;
    this.isClosing = true;
    try {
      this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
      this.cancelStatsRequest();
      this.resetClearConfirm();
      this.setCacheFeedback('');
      this.clearCopyTimers(true);
      this.el.classList.remove('open');
      this.el.setAttribute('aria-hidden', 'true');
      if (store.get().helpModalOpen) {
        store.patch({ helpModalOpen: false });
      }
    } finally {
      this.isClosing = false;
    }
  }

  private renderHelp(): void {
    const logoOpt = getBrandLogoOption(settingsStore.get().brandLogo);
    this.el.innerHTML = `
      <div class="help-card" role="dialog" aria-modal="true" aria-labelledby="cgs-help-title" tabindex="-1">
        <div class="help-header">
          <div class="help-brand">
            <span class="brand-logo"><img class="brand-logo-img" src="${escapeHtml(logoOpt.faviconSrc)}" srcset="${escapeHtml(getBrandLogoSrcSet(logoOpt))}" alt="HaloSight (${escapeHtml(logoOpt.label)})" width="22" height="22" decoding="async" /></span>
            <div>
              <div id="cgs-help-title" class="help-title">HaloSight <span class="mono" style="font-weight:400;color:var(--text-muted);font-size:11.5px;">v${escapeHtml(APP_VERSION)}</span></div>
              <div class="help-subtitle">Multi-Scale Astrophysical Gas Visualizer &amp; Synthetic Voigt Spectrograph</div>
            </div>
          </div>
          <div class="help-header-actions">
            <button type="button" class="mini-pill-btn" data-action="copy-share-link" data-tooltip="Copy shareable workspace deep-link URL (L)">Copy Link</button>
            <button type="button" class="icon-btn" data-action="close-help" aria-label="Close documentation">${iconSvg('close', 14)}</button>
          </div>
        </div>
        <div class="help-body">
          <aside class="help-sidebar" data-slot="tab-list" role="tablist" aria-label="Documentation sections" aria-orientation="vertical"></aside>
          <div class="help-content" data-slot="tab-content" id="cgs-help-panel" role="tabpanel" tabindex="0"></div>
        </div>
        <section class="help-cache-section" data-cache-stats aria-label="Local SSD Cache and Engine">
          <div class="help-cache-info">
            <div class="help-cache-header-row">
              <span class="help-cache-title">Local SSD Cache &amp; Engine</span>
              <span class="help-cache-scales mono" data-cache-scales hidden></span>
            </div>
            <div class="help-cache-summary mono is-muted" data-cache-summary>
              Checking local SSD cache…
            </div>
          </div>
          <div class="help-cache-actions">
            <span class="help-cache-feedback mono" data-cache-feedback role="status" aria-live="polite" hidden></span>
            <button
              type="button"
              class="mini-pill-btn help-cache-clear-btn"
              data-cache-clear
              data-tooltip="Clear cached simulation and spectrum assets from local SSD"
            >Clear SSD Cache</button>
          </div>
        </section>
      </div>
    `;

    this.tabListEl = this.el.querySelector('[data-slot="tab-list"]')!;
    this.contentEl = this.el.querySelector('[data-slot="tab-content"]')!;
    this.cacheSummaryEl = this.el.querySelector('[data-cache-summary]')!;
    this.cacheScalesEl = this.el.querySelector('[data-cache-scales]')!;
    this.cacheFeedbackEl = this.el.querySelector('[data-cache-feedback]')!;
    this.cacheClearBtn = this.el.querySelector('[data-cache-clear]')!;

    this.cacheClearBtn.addEventListener('click', () => {
      this.handleCacheClearClick();
    });

    HELP_TABS.forEach((tab, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'help-tab-btn';
      btn.id = `help-tab-${tab.id}`;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-controls', 'cgs-help-panel');
      btn.setAttribute('aria-selected', 'false');
      btn.dataset.helpTab = tab.id;
      btn.textContent = tab.label;
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        if (store.get().helpTab !== tab.id) uisfx.play('select');
        store.patch({ helpTab: tab.id });
      });
      btn.addEventListener('keydown', (e) => {
        if (this.destroyed || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.keyCode === 229) return;
        let nextIdx: number | null = null;
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
          nextIdx = (idx + 1) % HELP_TABS.length;
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
          nextIdx = (idx - 1 + HELP_TABS.length) % HELP_TABS.length;
        } else if (e.key === 'Home') {
          nextIdx = 0;
        } else if (e.key === 'End') {
          nextIdx = HELP_TABS.length - 1;
        }
        if (nextIdx !== null) {
          e.preventDefault();
          const nextTab = HELP_TABS[nextIdx];
          uisfx.play('select');
          store.patch({ helpTab: nextTab.id });
          this.tabListEl
            .querySelector<HTMLButtonElement>(`[data-help-tab="${nextTab.id}"]`)
            ?.focus();
        }
      });
      this.tabListEl.appendChild(btn);
    });

    const headerCopyBtn = this.el.querySelector<HTMLButtonElement>('[data-action="copy-share-link"]');
    headerCopyBtn?.addEventListener('click', () => {
      if (this.destroyed) return;
      void copyTextReliable(store.getShareableUrl()).then((ok) => {
        if (this.destroyed || !headerCopyBtn.isConnected) return;
        uisfx.play(ok ? 'select' : 'click');
        this.setTempButtonLabel(
          headerCopyBtn,
          ok ? 'Copied Link ✓' : 'Link Ready',
          'Copy Link',
          2000,
        );
      });
    });

    this.el.addEventListener('click', (e) => {
      if (this.destroyed) return;
      if (e.target === this.el) {
        uisfx.play('popover-close');
        this.close();
      }
    });
    this.el.querySelector('[data-action="close-help"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('popover-close');
      this.close();
    });
  }

  private setCacheFeedback(text: string, tone: 'neutral' | 'ok' | 'error' = 'neutral'): void {
    if (!this.cacheFeedbackEl) return;
    this.cacheFeedbackEl.textContent = text;
    this.cacheFeedbackEl.hidden = text.length === 0;
    this.cacheFeedbackEl.classList.toggle('is-ok', tone === 'ok');
    this.cacheFeedbackEl.classList.toggle('is-error', tone === 'error');
  }

  private resetClearConfirm(): void {
    if (this.clearConfirmTimer !== null) {
      window.clearTimeout(this.clearConfirmTimer);
      this.clearConfirmTimer = null;
    }
    if (this.clearState !== 'clearing' && this.cacheClearBtn) {
      this.clearState = 'idle';
      this.cacheClearBtn.disabled = false;
      this.cacheClearBtn.setAttribute('aria-busy', 'false');
      this.cacheClearBtn.classList.remove('is-confirm');
      this.cacheClearBtn.textContent = 'Clear SSD Cache';
      this.cacheClearBtn.setAttribute(
        'aria-label',
        'Clear cached simulation and spectrum assets from local SSD',
      );
    }
  }

  async refreshCacheStats(): Promise<CacheStatsPayload | null> {
    if (this.destroyed) return null;
    this.cancelStatsRequest();
    const reqId = this.statsReqId;
    const controller = new AbortController();
    this.statsAbortCtrl = controller;
    const timer = window.setTimeout(() => controller.abort(), 5000);

    try {
      const res = await fetch(`${API_BASE}/api/stats`, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const parsed: unknown = await res.json();
      if (this.destroyed || reqId !== this.statsReqId) return null;
      const raw =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Partial<CacheStatsPayload>)
          : {};

      const cacheFilesRaw = firstFiniteNumber(raw.cache_files) ?? 0;
      const cacheFiles = Math.max(0, Math.round(cacheFilesRaw));
      const cacheMbRaw = firstFiniteNumber(raw.cache_mb) ?? 0;
      const cacheMb = Math.max(0, cacheMbRaw);
      const coreVersionRaw =
        typeof raw.core_version === 'string' && raw.core_version.trim().length > 0
          ? raw.core_version.trim()
          : APP_VERSION;
      const coreVersion = coreVersionRaw.replace(/^v/i, '');
      const stats: CacheStatsPayload = {
        cache_dir:
          typeof raw.cache_dir === 'string' && raw.cache_dir.trim().length > 0
            ? raw.cache_dir
            : undefined,
        cache_files: cacheFiles,
        cache_mb: cacheMb,
        scales:
          raw.scales && typeof raw.scales === 'object' && !Array.isArray(raw.scales)
            ? raw.scales
            : undefined,
        core_version: coreVersion,
        process_rss_mb:
          typeof raw.process_rss_mb === 'number' && Number.isFinite(raw.process_rss_mb)
            ? raw.process_rss_mb
            : null,
      };
      this.lastStats = stats;

      this.cacheSummaryEl.classList.remove('is-muted');
      this.cacheSummaryEl.innerHTML = `<span>${stats.cache_files} cached assets</span><span class="sep-rule" aria-hidden="true"></span><span>${formatCacheMb(stats.cache_mb)} MB on SSD</span><span class="sep-rule" aria-hidden="true"></span><span>cgs-core v${escapeHtml(stats.core_version)}</span>`;
      if (stats.cache_dir) this.cacheSummaryEl.dataset.tooltip = stats.cache_dir;
      else delete this.cacheSummaryEl.dataset.tooltip;

      const breakdown = extractScaleBreakdown(stats.scales);
      if (breakdown.length > 0) {
        this.cacheScalesEl.innerHTML = breakdown
          .map(
            (item) =>
              `<span class="help-cache-scale-pill">${escapeHtml(item.key)}: ${item.files}</span>`,
          )
          .join('');
        this.cacheScalesEl.hidden = false;
      } else {
        this.cacheScalesEl.innerHTML = '';
        this.cacheScalesEl.hidden = true;
      }

      return stats;
    } catch {
      if (this.destroyed || reqId !== this.statsReqId) return null;
      this.lastStats = null;
      this.cacheScalesEl.innerHTML = '';
      this.cacheScalesEl.hidden = true;
      this.cacheSummaryEl.classList.add('is-muted');
      this.cacheSummaryEl.innerHTML = `<span>Local engine offline</span><span class="sep-rule" aria-hidden="true"></span><span>SSD cache stats unavailable</span><span class="sep-rule" aria-hidden="true"></span><span>cgs-core v${escapeHtml(APP_VERSION)}</span>`;
      delete this.cacheSummaryEl.dataset.tooltip;
      return null;
    } finally {
      window.clearTimeout(timer);
      if (this.statsAbortCtrl === controller) {
        this.statsAbortCtrl = null;
      }
    }
  }

  private handleCacheClearClick(): void {
    if (this.destroyed || this.clearState === 'clearing') return;

    if (this.clearState === 'idle') {
      uisfx.play('click');
      this.clearState = 'confirm';
      this.cacheClearBtn.textContent = 'Confirm Clear?';
      this.cacheClearBtn.classList.add('is-confirm');
      this.cacheClearBtn.setAttribute('aria-label', 'Confirm clearing local SSD cache');
      this.setCacheFeedback('');
      if (this.clearConfirmTimer !== null) {
        window.clearTimeout(this.clearConfirmTimer);
      }
      this.clearConfirmTimer = window.setTimeout(() => {
        this.clearConfirmTimer = null;
        if (!this.destroyed && this.clearState === 'confirm') {
          this.resetClearConfirm();
        }
      }, 4000);
      return;
    }

    // Second click confirmed: POST /api/cache/clear
    if (this.clearConfirmTimer !== null) {
      window.clearTimeout(this.clearConfirmTimer);
      this.clearConfirmTimer = null;
    }
    void this.executeCacheClear();
  }

  private async executeCacheClear(): Promise<void> {
    if (this.destroyed || !this.cacheClearBtn) return;
    const reqId = ++this.clearReqId;
    this.clearState = 'clearing';
    this.cacheClearBtn.disabled = true;
    this.cacheClearBtn.setAttribute('aria-busy', 'true');
    this.cacheClearBtn.setAttribute('aria-label', 'Clearing local SSD cache');
    this.cacheClearBtn.classList.remove('is-confirm');
    this.cacheClearBtn.textContent = 'Clearing…';
    this.setCacheFeedback('');

    const prevStats = this.lastStats;
    const controller = new AbortController();
    this.clearAbortCtrl = controller;
    const timer = window.setTimeout(() => controller.abort(), 10000);

    try {
      const res = await fetch(`${API_BASE}/api/cache/clear`, {
        method: 'POST',
        signal: controller.signal,
      });
      if (this.destroyed || reqId !== this.clearReqId) return;
      if (!res.ok) {
        const status = Number.isFinite(res.status) ? String(res.status) : 'error';
        throw new Error(`HTTP ${status}`);
      }

      let payload: CacheClearPayload = {};
      try {
        const parsed: unknown = await res.json();
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed as CacheClearPayload;
        }
      } catch {
        // Empty or non-JSON 2xx response
      }
      if (this.destroyed || reqId !== this.clearReqId) return;

      const isOpen = store.get().helpModalOpen;
      if (!isOpen) return;

      uisfx.play('select');
      const refreshed = await this.refreshCacheStats();
      if (this.destroyed || reqId !== this.clearReqId || !store.get().helpModalOpen) return;

      const explicitFiles = firstFiniteNumber(
        payload.cleared_files,
        payload.removed_files,
        payload.deleted_files,
        payload.files_removed,
        payload.files_cleared,
        payload.files,
        payload.count,
      );
      const explicitMb = firstFiniteNumber(
        payload.cleared_mb,
        payload.freed_mb,
        payload.removed_mb,
        payload.mb_freed,
        payload.mb_cleared,
        payload.mb,
      );
      const explicitBytes = firstFiniteNumber(
        payload.cleared_bytes,
        payload.freed_bytes,
        payload.removed_bytes,
        payload.bytes_freed,
        payload.bytes,
      );

      const fallbackFiles = (prevStats?.cache_files ?? 0) - (refreshed?.cache_files ?? 0);
      const rawClearedFiles = explicitFiles ?? (Number.isFinite(fallbackFiles) ? fallbackFiles : 0);
      const clearedFiles = Number.isFinite(rawClearedFiles) ? Math.max(0, Math.round(rawClearedFiles)) : 0;

      const fallbackMb =
        explicitBytes !== null
          ? explicitBytes / (1024 * 1024)
          : (prevStats?.cache_mb ?? 0) - (refreshed?.cache_mb ?? 0);
      const rawClearedMb = explicitMb ?? (Number.isFinite(fallbackMb) ? fallbackMb : 0);
      const clearedMb = Number.isFinite(rawClearedMb) ? Math.max(0, rawClearedMb) : 0;

      this.setCacheFeedback(`Cleared ${clearedFiles} files (${clearedMb.toFixed(1)} MB)`, 'ok');
    } catch (err) {
      if (this.destroyed || reqId !== this.clearReqId || !store.get().helpModalOpen) return;
      const msg =
        err instanceof Error && err.message.startsWith('HTTP ')
          ? `Cache clear failed (${err.message})`
          : 'Unable to reach local server';
      this.setCacheFeedback(msg, 'error');
    } finally {
      window.clearTimeout(timer);
      if (this.clearAbortCtrl === controller) {
        this.clearAbortCtrl = null;
      }
      if (reqId === this.clearReqId) {
        this.clearState = 'idle';
        if (!this.destroyed && this.cacheClearBtn) {
          this.cacheClearBtn.disabled = false;
          this.cacheClearBtn.setAttribute('aria-busy', 'false');
          this.cacheClearBtn.classList.remove('is-confirm');
          this.cacheClearBtn.textContent = 'Clear SSD Cache';
          this.cacheClearBtn.setAttribute(
            'aria-label',
            'Clear cached simulation and spectrum assets from local SSD',
          );
        }
      }
    }
  }

  private renderActiveTab(tab: HelpTabId): void {
    const safeTab = normalizeHelpTab(tab);
    for (const [btn, timer] of this.copyTimers.entries()) {
      if (!btn.isConnected || this.contentEl.contains(btn)) {
        window.clearTimeout(timer);
        this.copyTimers.delete(btn);
      }
    }
    this.tabListEl.querySelectorAll<HTMLButtonElement>('[data-help-tab]').forEach((btn) => {
      const isActive = btn.dataset.helpTab === safeTab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
      btn.tabIndex = isActive ? 0 : -1;
    });

    this.contentEl.setAttribute('aria-labelledby', `help-tab-${safeTab}`);
    this.contentEl.innerHTML = this.getTabHtml(safeTab);
    this.contentEl.scrollTop = 0;
    this.contentEl.classList.remove('help-tab-enter');
    void this.contentEl.offsetWidth;
    this.contentEl.classList.add('help-tab-enter');

    const copyBtn = this.contentEl.querySelector<HTMLButtonElement>('[data-action="copy-bibtex"]');
    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        if (this.destroyed) return;
        void copyTextReliable(BIBTEX_ALL).then((ok) => {
          if (this.destroyed || !copyBtn.isConnected) return;
          uisfx.play(ok ? 'select' : 'click');
          this.setTempButtonLabel(
            copyBtn,
            ok ? 'Copied BibTeX ✓' : 'Select & Copy Below',
            'Copy All BibTeX',
            2200,
          );
        });
      });
    }

    const copyDeepLinkBtn = this.contentEl.querySelector<HTMLButtonElement>(
      '[data-action="copy-deeplink-inline"]',
    );
    if (copyDeepLinkBtn) {
      copyDeepLinkBtn.addEventListener('click', () => {
        if (this.destroyed) return;
        void copyTextReliable(store.getShareableUrl()).then((ok) => {
          if (this.destroyed || !copyDeepLinkBtn.isConnected) return;
          uisfx.play(ok ? 'select' : 'click');
          this.setTempButtonLabel(
            copyDeepLinkBtn,
            ok ? 'Copied Link ✓' : 'Copy Link',
            'Copy Shareable Link',
            2000,
          );
        });
      });
    }
  }

  private getTabHtml(tab: HelpTabId): string {
    const safeTab = normalizeHelpTab(tab);
    const liveShareUrl = escapeHtml(store.getShareableUrl());
    switch (safeTab) {
      case 'quickstart':
        return `
          <h3>Quick Start</h3>
          <p><strong>HaloSight</strong> is a desktop &amp; browser astrophysical workstation spanning 11 orders of magnitude in physical scale — from <strong>1760 AU</strong> molecular-cloud cells to <strong>303 Mpc</strong> cosmic web volumes.</p>
          <ul>
            <li><strong>Select a Cosmic Scale &amp; Object:</strong> Use the left Object Rail (toggleable with <kbd>\\</kbd>) or press <kbd>${formatShortcutLabel('Mod+K')}</kbd> to fuzzy-search all <strong>945 catalog objects</strong> immediately. Pin favorite halos with the star icon (<span class="help-inline-icon" aria-hidden="true">${iconSvg('star', 12)}</span>) and filter them via the <strong>Saved</strong> pill.</li>
            <li><strong>Explore in 3D:</strong> Left-drag to orbit, Right-drag or Shift+Left-drag to pan, Scroll/pinch to zoom, Click inside the cube to re-aim the 3D sightline beam, Double-click to zoom into a sub-volume at higher LOD.</li>
            <li><strong>Control Everything from the Bottom Dock:</strong> Switch render modes, 15 physical fields, 12 CLOUDY c17.03 emission lines, 3D layers (Gas, Stars, Dust, R₂₀₀c shell), transfer functions, camera views, auto-orbit (<kbd>O</kbd>), and re-center (<kbd>R</kbd>).</li>
            <li><strong>Synthesize 16-Ion Spectra &amp; Voigt Zoom:</strong> Press <kbd>Space</kbd> to cast a sightline, step hosted sightlines with <kbd>←</kbd>/<kbd>→</kbd>, or click any ion panel to open the full-resolution <strong>Ion Zoom / Voigt Refit</strong> modal.</li>
            <li><strong>Analysis View (Phase Diagram + Clickable Radial Profile):</strong> Switch the right pane to <strong>Analysis</strong> to explore the 2D density–temperature phase diagram alongside interactive radial profiles — click any impact radius to jump the 3D sightline beam directly there.</li>
            <li><strong>Persistent Workspace &amp; Shareable Deep-Links:</strong> Your scale, object, layout, theme, and sound state persist in <code>localStorage</code> and sync automatically to the URL hash. Press <kbd>L</kbd> or use <strong>File → Copy Link</strong> to copy a direct link to your exact view.</li>
          </ul>
        `;
      case 'catalog':
        return `
          <h3>945-Object Multi-Scale Catalog &amp; Favorites</h3>
          <p>All <strong>945 real simulated objects</strong> are bundled and immediately browsable with live search, simulation-suite filter pills, <strong>Favorites bookmarking</strong>, and sorting (Default, Mass ↓, Name):</p>
          <ul>
            <li><strong>Favorites (<span class="help-inline-icon" role="img" aria-label="star">${iconSvg('star', 12)}</span>) &amp; Saved Filter:</strong> Hover or focus any object row in the Left Rail and click the star button to bookmark it. Favorites persist across sessions in <code>localStorage</code> (<code>cgs_favorites_v1</code>) and can be isolated with the <strong>Saved</strong> filter pill.</li>
            <li><strong>Shareable Deep-Link URLs:</strong> Every selected object updates the URL hash (e.g. <code>#scale=ICM&amp;obj=icm-tngc_h14258311&amp;layout=split&amp;theme=dark</code>) so bookmarks, page reloads, and shared links open the exact galaxy or cluster automatically.</li>
          </ul>
          <table class="help-table">
            <thead><tr><th>Scale</th><th>Count</th><th>Physical Range</th><th>Included Suites</th></tr></thead>
            <tbody>
              <tr><td><strong>ISM</strong></td><td class="mono">38 volumes</td><td class="mono">0.009 pc – 40 kpc</td><td>The Well (5), Wibking &amp; Krumholz 2023 (2), CosmicGrain II (1), Dhandha, Faes &amp; Smith 2024 (2), TIGRESS R8 (6), STARFORGE (7), SILCC (8), FIRE-2 disc patches (7)</td></tr>
              <tr><td><strong>CGM</strong></td><td class="mono">519 galaxies</td><td class="mono">12 pc – 400 kpc</td><td>TNG50-1 (198), SIMBA-25 (85), Auriga (67), CAMELS (48), TNG100-1 (30), FIRE-2 (23), TNG300-1 (20), Illustris-1 (20), SIMBA-100 (15), DREAMS CDM SB5 (7), DREAMS WDM SB4 (5), AGORA-AREPO (1)</td></tr>
              <tr><td><strong>ICM</strong></td><td class="mono">382 clusters</td><td class="mono">15 kpc – 4 Mpc</td><td>TNG-Cluster (352), TNG300-1 (20), SIMBA-100 (10)</td></tr>
              <tr><td><strong>IGM</strong></td><td class="mono">6 volumes</td><td class="mono">25 kpc – 303 Mpc</td><td>TNG300-1, TNG100-1, TNG50-1, Illustris-1, SIMBA-100, CAMELS-TNG</td></tr>
            </tbody>
          </table>
        `;
      case 'layers':
        return `
          <h3>3D Layers (Gas, Stars, Dust, Virial R₂₀₀c Shell)</h3>
          <p>Open the <strong>Controls</strong> drawer in the 3D bottom dock (or the <strong>View</strong> menu) to toggle multi-component astrophysical overlays:</p>
          <ul>
            <li><strong>Gas Volume:</strong> GPU WebGL2 3D ray-marched gas cube (Column Density, CLOUDY Surface Brightness, 3D Volume, or 2D Slice).</li>
            <li><strong>Stars / Stellar Light:</strong> 3D procedural &amp; catalog-scaled stellar bulge, logarithmic spiral disk, and halo/BCG starlight rendered with Lupton asinh RGB mapping. Includes live <em>Brightness</em> and <em>μ₀</em> controls.</li>
            <li><strong>Dust Lanes / Extinction:</strong> 3D filamentary dark dust lanes aligned with the midplane disk / cold ISM filaments across 5 attenuation laws (SKIRT, Temet MW, Calzetti+00, CCM89, Pei+92).</li>
            <li><strong>Virial R₂₀₀c Reference Shell:</strong> Crisp geodesic wireframe sphere marking the virial radius R₂₀₀c.</li>
            <li><strong>3D Sightline Ray &amp; Bounding Box:</strong> Interactive quasar/background sightline beam showing entry/exit nodes and impact parameter vector <em>b</em>.</li>
          </ul>
        `;
      case 'transfer':
        return `
          <h3>Transfer Functions, Colormaps &amp; Camera Orbit</h3>
          <p>Open the <strong>Controls</strong> drawer in the bottom dock to sculpt volume visibility in real time:</p>
          <ul>
            <li><strong>Presets:</strong> <code>Ramp</code>, <code>Thor</code>, <code>Nelson+16</code>, <code>Iso</code>, and <code>Clouds</code> tune opacity gain, floor threshold, 2D gradient weighting, and gamma simultaneously.</li>
            <li><strong>Opacity / Density Gain (0.2–4.0):</strong> Controls optical depth and volumetric integration strength.</li>
            <li><strong>Floor Cut (0.0–0.6):</strong> Clips low-density background noise directly in the GLSL3 shader (<code>uFloor</code>).</li>
            <li><strong>Gamma / Contrast (0.4–2.5):</strong> Non-linear dynamic range curve (<code>uGamma</code>).</li>
            <li><strong>Colormaps:</strong> Perceptually uniform <code>Inferno</code>, <code>Viridis</code>, <code>Plasma</code>, <code>Magma</code>, <code>Cividis</code>, <code>TNG Dusk</code>, <code>Ice</code>, <code>Coolwarm</code>, and <code>Grayscale</code>.</li>
            <li><strong>Z-Slice / Clipping Plane:</strong> Slice through the 3D volume interactively along Z, or switch to <strong>2D Slice</strong> render mode for a crisp cross-section.</li>
            <li><strong>Hands-Free Auto-Orbit (<kbd>O</kbd>) &amp; Re-center (<kbd>R</kbd>):</strong> Continuous smooth turntable orbit that automatically pauses while you drag; view presets (<code>Iso</code>, <code>Face</code>, <code>Edge</code>, <code>Top</code>) snap instantly.</li>
          </ul>
        `;
      case 'cloudy':
        return `
          <h3>CLOUDY c17.03 12-Line Emission (SB)</h3>
          <p>Switch Render Mode to <strong>Emission (SB)</strong> in the 3D Controls drawer to integrate physical line surface brightness in <span class="mono">log₁₀ SB [erg s⁻¹ cm⁻² arcsec⁻²]</span> with cosmological <span class="mono">(1+z)⁻⁴</span> dimming:</p>
          <ul>
            <li><strong>Optical:</strong> Hα 6563 Å, [O II] 3727/29 Å, [O III] 5007 Å, [N II] 6583 Å</li>
            <li><strong>NUV:</strong> Mg II 2796/03 Å</li>
            <li><strong>FUV:</strong> Lyα 1216 Å, C III 977 Å, C IV 1548/51 Å, O VI 1032/38 Å</li>
            <li><strong>X-ray:</strong> O VII 21.6 Å, O VIII 18.97 Å, Fe XXV 1.85 Å</li>
          </ul>
          <p>Emissivity tables are computed with <strong>CLOUDY c17.03</strong> under a Faucher-Giguère (2011) UV background (FG11) including collisional + photoionization equilibrium.</p>
        `;
      case 'spectra':
        return `
          <h3>TEMET Spectra, Ion Zoom / Voigt Refit &amp; Analysis View</h3>
          <p>Inspect 15 physical fields across <strong>Base</strong> (nH, T, Z), <strong>TEMET Thermodynamics</strong> (Thermal Pressure Pth, Entropy K, X-ray Emission Measure EM, Cooling Time tcool, Shock Mach Number), and <strong>7 Ion Densities</strong> (HI, MgII, CIV, OVI, NeVIII, OVII, OVIII).</p>
          <ul>
            <li><strong>16-Ion Voigt Spectra &amp; Sightline Scrubber:</strong> Synthesizes <strong>16 UV / EUV / X-ray absorption lines</strong> with multi-component Voigt profiles, adjustable resolving power <em>R</em> (300–150,000), photon noise (<em>S/N</em> 2–100), velocity window, synchronized 3D ray-parcel velocity crosshairs, and <kbd>←</kbd>/<kbd>→</kbd> sightline scrubbing. Export via <strong>File → Export Spectrum (CSV)</strong>.</li>
            <li><strong>Ion Zoom &amp; Interactive Voigt Refit:</strong> Click any ion panel to launch the full-resolution <strong>Ion Zoom Modal</strong> featuring normalized flux, 1σ/3σ residual panels, per-component Voigt decomposition (<code>v</code>, <code>b</code>, <code>log N</code>, <code>EW</code>, reduced χ²), drag-to-zoom velocity brushing, and live Weideman Faddeeva multi-component refitting.</li>
            <li><strong>Analysis View (Phase Diagram + Clickable Radial Profile):</strong> Toggle the right-pane view selector to <strong>Analysis</strong> to inspect the 2D <code>log nH – log T</code> thermodynamic phase diagram (cold, warm, WHIM, and hot halo gas regimes) paired with an interactive radial profile vs. impact parameter <em>b</em>. Click anywhere on the radial profile to jump the 3D sightline beam and re-cast spectra at that exact radius.</li>
          </ul>
        `;
      case 'hdf5':
        return `
          <h3>Local HDF5 Directory Browser &amp; Snapshot Loading</h3>
          <p>Load your own simulation snapshots directly into the native Rust KD-tree engine via <strong>File → Open Snapshot…</strong> (<kbd>${formatShortcutLabel('Mod+O')}</kbd>) or by dragging an <code>.hdf5</code> / <code>.h5</code> file onto the window.</p>
          <ul>
            <li><strong>Built-In HDF5 Directory Browser:</strong> Navigate your local workstation or cluster directories directly inside the modal via the Rust server (<code>GET /api/fs/list</code>), jump with quick folder shortcut pills (<code>Home</code>, <code>Scratch</code>, parent <code>↑</code>), inspect file sizes, and click any highlighted <code>.hdf5</code> / <code>.h5</code> snapshot to open it immediately.</li>
            <li><strong>Supported Formats:</strong> <strong>IllustrisTNG / Arepo</strong>, <strong>FIRE-2 / GIZMO</strong>, <strong>EAGLE / GADGET</strong>, <strong>SIMBA</strong>, <strong>Auriga</strong>, <strong>Enzo / FOGGIE</strong>, and <strong>Athena++</strong>.</li>
            <li><strong>High-Speed KD-Tree Streaming:</strong> The Rust server (<code>POST /api/snapshot/open</code>) streams PartType0 gas coordinates, density, temperature, and metallicity directly into an in-memory spatial KD-tree for &lt;30 ms ray-casting and 3D voxelization.</li>
          </ul>
        `;
      case 'shortcuts':
        return `
          ${renderHelpShortcutsHtml()}
          <div class="help-deeplink-box">
            <div class="help-deeplink-row">
              <strong>Shareable Deep-Link URL &amp; State Persistence</strong>
              <button type="button" class="primary-btn" style="height:25px;padding:0 10px;" data-action="copy-deeplink-inline">Copy Shareable Link</button>
            </div>
            <p style="margin:0;font-size:11.5px;">
              Workspace state (<code>scale</code>, <code>objectId</code>, <code>theme</code>, <code>layoutMode</code>, <code>soundMuted</code>) is persisted in <code>localStorage</code> (<code>cgs_workspace_v1</code>) and synced live to the URL hash via <code>history.replaceState</code>. On load, URL hash parameters take priority over saved workspace defaults:
            </p>
            <code class="help-deeplink-url mono">${liveShareUrl}</code>
          </div>
        `;
      case 'credits':
        return `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px;">
            <h3 style="margin:0;">Data Credits &amp; Citations</h3>
            <button type="button" class="primary-btn" data-action="copy-bibtex">Copy All BibTeX</button>
          </div>
          <p>HaloSight integrates public simulation data releases, photoionization tables, and analysis pipelines from the astrophysical community:</p>
          <ul>
            <li><strong>IllustrisTNG (TNG50-1, TNG100-1, TNG300-1) &amp; TNG-Cluster:</strong> Nelson et al. (2019), Pillepich et al. (2019), Nelson et al. (2024); <code>temet</code> thermodynamic analysis framework.</li>
            <li><strong>FIRE-2:</strong> Wetzel et al. (2023), Hopkins et al. (2018) Latte &amp; FIRE-2 public data release.</li>
            <li><strong>SIMBA (m25n512, m100n1024):</strong> Davé et al. (2019) cosmological hydrodynamic simulations.</li>
            <li><strong>EAGLE &amp; Swift-EAGLE:</strong> Schaye et al. (2015), Crain et al. (2015).</li>
            <li><strong>Auriga:</strong> Grand et al. (2017, 2024) magnetized Milky Way zoom-in suite.</li>
            <li><strong>CAMELS:</strong> Villaescusa-Navarro et al. (2021) multi-physics simulation suite (IllustrisTNG, SIMBA, Astrid, Swift-EAGLE, CROCODILE, GZ28).</li>
            <li><strong>AGORA:</strong> Kim et al. (2014, 2016) High-Resolution Galaxy Simulations Comparison Project.</li>
            <li><strong>ISM Suites:</strong> The Well (Hirashima et al. 2023; Ohana et al. 2024), Wibking &amp; Krumholz (2023), CosmicGrain II (Huscher, Saydjari &amp; Finlator 2026), Dhandha, Faes &amp; Smith (2024), TIGRESS R8 (Kim &amp; Ostriker 2017), STARFORGE (Grudić et al. 2021), SILCC (Walch et al. 2015), FIRE-2 public release (Wetzel et al. 2023). Licences differ by family; each object shows its own and USEOFDATA.md quotes the terms.</li>
            <li><strong>DREAMS:</strong> Rose et al. (2025) CDM and WDM Milky Way-mass zoom-in suites (derived products only).</li>
            <li><strong>CLOUDY c17.03 &amp; ATLAS Portals:</strong> Ferland et al. (2017) with FG11 UVB; ISM-ATLAS, CGM-ATLAS, ICM-ATLAS, and IGM-ATLAS web portals.</li>
          </ul>
          <pre class="bibtex-box mono">${escapeHtml(BIBTEX_ALL)}</pre>
        `;
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearReqId += 1;
    this.cancelStatsRequest();
    if (this.clearAbortCtrl) {
      const ctrl = this.clearAbortCtrl;
      this.clearAbortCtrl = null;
      ctrl.abort();
    }
    this.clearCopyTimers(false);
    this.setCacheFeedback('');
    this.lastStats = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    if (this.clearConfirmTimer !== null) {
      window.clearTimeout(this.clearConfirmTimer);
      this.clearConfirmTimer = null;
    }
    this.clearState = 'idle';
    this._unsubStore?.();
    this._unsubStore = null;
    if (store.get().helpModalOpen) {
      store.patch({ helpModalOpen: false });
    }
    this.el.remove();
  }
}
