import '../styles/palette-card-shell.css';
import '../styles/help-modal.css';
import {
  API_BASE,
  checkForUpdates,
  type DesktopUpdateProgress,
  desktopUpdateCheckDetailed,
  desktopUpdateInstall,
  isTauriRuntime,
  pickInstallerAsset,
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
  { id: 'catalog', label: '901-Object Catalog' },
  { id: 'layers', label: '3D Layers' },
  { id: 'transfer', label: 'Transfer & Orbit' },
  { id: 'cloudy', label: 'CLOUDY Emission' },
  { id: 'spectra', label: 'Spectra & Analysis' },
  { id: 'hdf5', label: 'Local HDF5' },
  { id: 'shortcuts', label: 'Shortcuts & Links' },
  { id: 'credits', label: 'Data Credits' },
];

async function copyTextReliable(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback (e.g. non-secure http://127.0.0.1 context)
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
  if (!scales || typeof scales !== 'object') return [];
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
      <section class="help-shortcut-group" data-help-shortcuts-group="${group.id}">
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
  private _updateFocusTrap: ModalFocusTrap | null = null;
  private _unsubStore: (() => void) | null = null;
  readonly el: HTMLElement;
  readonly updateEl: HTMLElement;
  private tabListEl!: HTMLElement;
  private contentEl!: HTMLElement;
  private updateBodyEl!: HTMLElement;
  private cacheSummaryEl!: HTMLElement;
  private cacheScalesEl!: HTMLElement;
  private cacheFeedbackEl!: HTMLElement;
  private cacheClearBtn!: HTMLButtonElement;

  private statsReqId = 0;
  private updateReqId = 0;
  private installInFlight = false;
  private disposed = false;
  private lastStats: CacheStatsPayload | null = null;
  private clearState: 'idle' | 'confirm' | 'clearing' = 'idle';
  private clearConfirmTimer: number | null = null;
  private openingFromMethod = false;

  constructor() {

    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.updateEl = document.createElement('div');
    this.updateEl.className = 'modal-backdrop';
    this.updateEl.setAttribute('aria-hidden', 'true');

    this.renderHelp();
    this.renderUpdate();

    this._unsubStore = store.subscribe((state, changed) => {
      if (changed.has('helpModalOpen') && !state.helpModalOpen) {
        this._focusTrap?.deactivate({ restoreFocus: !state.updateModalOpen });
      }
      if (changed.has('updateModalOpen') && !state.updateModalOpen) {
        this._updateFocusTrap?.deactivate({ restoreFocus: !state.helpModalOpen });
      }
      if (changed.has('helpModalOpen') || changed.has('helpTab')) {
        this.el.classList.toggle('open', state.helpModalOpen);
        this.el.setAttribute('aria-hidden', String(!state.helpModalOpen));
        if (state.helpModalOpen) {
          this.renderActiveTab(state.helpTab);
          (this._focusTrap ??= new ModalFocusTrap(this.el, {
            onEscape: () => this.close(),
          })).activate();
          if (changed.has('helpModalOpen') && !this.openingFromMethod) {
            this.resetClearConfirm();
            void this.refreshCacheStats();
          }
        } else if (changed.has('helpModalOpen')) {
          this.resetClearConfirm();
        }
      }
      if (changed.has('updateModalOpen')) {
        this.updateEl.classList.toggle('open', state.updateModalOpen);
        this.updateEl.setAttribute('aria-hidden', String(!state.updateModalOpen));
        if (state.updateModalOpen) {
          (this._updateFocusTrap ??= new ModalFocusTrap(this.updateEl, {
            onEscape: () => this.closeUpdate(),
          })).activate();
          void this.runUpdateCheck();
        } else if (!this.installInFlight) {
          this.updateReqId += 1;
        }
      }
    });

    const initial = store.get();
    if (initial.helpModalOpen) {
      this.el.classList.add('open');
      this.el.setAttribute('aria-hidden', 'false');
      this.renderActiveTab(initial.helpTab);
      (this._focusTrap ??= new ModalFocusTrap(this.el, {
        onEscape: () => this.close(),
      })).activate();
      this.resetClearConfirm();
      void this.refreshCacheStats();
    }
    if (initial.updateModalOpen) {
      this.updateEl.classList.add('open');
      this.updateEl.setAttribute('aria-hidden', 'false');
      (this._updateFocusTrap ??= new ModalFocusTrap(this.updateEl, {
        onEscape: () => this.closeUpdate(),
      })).activate();
      void this.runUpdateCheck();
    }
  }

  open(tab?: HelpTabId): void {
    this.openingFromMethod = true;
    try {
      store.openHelp(tab ?? store.get().helpTab);
    } finally {
      this.openingFromMethod = false;
    }
    if (store.get().helpModalOpen) {
      this.el.setAttribute('aria-hidden', 'false');
      (this._focusTrap ??= new ModalFocusTrap(this.el, {
        onEscape: () => this.close(),
      })).activate();
    }
    this.resetClearConfirm();
    void this.refreshCacheStats();
  }

  close(opts?: { silent?: boolean }): void {
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.resetClearConfirm();
    store.patch({ helpModalOpen: false });
  }

  private closeUpdate(): void {
    this._updateFocusTrap?.deactivate();
    store.patch({ updateModalOpen: false });
  }

  private renderHelp(): void {
    const logoOpt = getBrandLogoOption(settingsStore.get().brandLogo);
    this.el.innerHTML = `
      <div class="help-card" role="dialog" aria-modal="true" aria-labelledby="cgs-help-title" tabindex="-1">
        <div class="help-header">
          <div class="help-brand">
            <span class="brand-logo"><img class="brand-logo-img" src="${logoOpt.faviconSrc}" srcset="${getBrandLogoSrcSet(logoOpt)}" alt="HaloSight (${logoOpt.label})" width="22" height="22" decoding="async" /></span>
            <div>
              <div id="cgs-help-title" class="help-title">HaloSight <span class="mono" style="font-weight:400;color:var(--text-muted);font-size:11.5px;">v${APP_VERSION}</span></div>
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
        if (store.get().helpTab !== tab.id) uisfx.play('select');
        store.patch({ helpTab: tab.id });
      });
      btn.addEventListener('keydown', (e) => {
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
      void copyTextReliable(store.getShareableUrl()).then((ok) => {
        uisfx.play(ok ? 'select' : 'click');
        headerCopyBtn.textContent = ok ? 'Copied Link ✓' : 'Link Ready';
        window.setTimeout(() => {
          headerCopyBtn.textContent = 'Copy Link';
        }, 2000);
      });
    });

    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        uisfx.play('popover-close');
        this.close();
      }
    });
    this.el.querySelector('[data-action="close-help"]')?.addEventListener('click', () => {
      uisfx.play('popover-close');
      this.close();
    });
  }

  private setCacheFeedback(text: string, tone: 'neutral' | 'ok' | 'error' = 'neutral'): void {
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
    if (this.clearState !== 'clearing') {
      this.clearState = 'idle';
      this.cacheClearBtn.disabled = false;
      this.cacheClearBtn.classList.remove('is-confirm');
      this.cacheClearBtn.textContent = 'Clear SSD Cache';
      this.cacheClearBtn.setAttribute(
        'aria-label',
        'Clear cached simulation and spectrum assets from local SSD',
      );
    }
  }

  async refreshCacheStats(): Promise<CacheStatsPayload | null> {
    const reqId = ++this.statsReqId;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000);

    try {
      const res = await fetch(`${API_BASE}/api/stats`, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const raw = (await res.json()) as Partial<CacheStatsPayload>;
      if (reqId !== this.statsReqId) return null;

      const cacheFiles = Math.max(0, Math.round(Number(raw.cache_files ?? 0)));
      const cacheMb = Math.max(0, Number(raw.cache_mb ?? 0));
      const coreVersion = String(raw.core_version || APP_VERSION).replace(/^v/i, '');
      const stats: CacheStatsPayload = {
        cache_dir: typeof raw.cache_dir === 'string' ? raw.cache_dir : undefined,
        cache_files: Number.isFinite(cacheFiles) ? cacheFiles : 0,
        cache_mb: Number.isFinite(cacheMb) ? cacheMb : 0,
        scales: raw.scales && typeof raw.scales === 'object' ? raw.scales : undefined,
        core_version: coreVersion,
        process_rss_mb: typeof raw.process_rss_mb === 'number' ? raw.process_rss_mb : null,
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
      if (reqId !== this.statsReqId) return null;
      this.lastStats = null;
      this.cacheScalesEl.innerHTML = '';
      this.cacheScalesEl.hidden = true;
      this.cacheSummaryEl.classList.add('is-muted');
      this.cacheSummaryEl.innerHTML = `<span>Local engine offline</span><span class="sep-rule" aria-hidden="true"></span><span>SSD cache stats unavailable</span><span class="sep-rule" aria-hidden="true"></span><span>cgs-core v${escapeHtml(APP_VERSION)}</span>`;
      delete this.cacheSummaryEl.dataset.tooltip;
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  }

  private handleCacheClearClick(): void {
    if (this.clearState === 'clearing') return;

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
        if (this.clearState === 'confirm') {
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
    this.clearState = 'clearing';
    this.cacheClearBtn.disabled = true;
    this.cacheClearBtn.classList.remove('is-confirm');
    this.cacheClearBtn.textContent = 'Clearing…';
    this.setCacheFeedback('');

    const prevStats = this.lastStats;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10000);

    try {
      const res = await fetch(`${API_BASE}/api/cache/clear`, {
        method: 'POST',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      let payload: CacheClearPayload = {};
      try {
        payload = (await res.json()) as CacheClearPayload;
      } catch {
        // Empty or non-JSON 2xx response
      }

      uisfx.play('select');
      const refreshed = await this.refreshCacheStats();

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

      const clearedFiles = Math.max(
        0,
        Math.round(
          explicitFiles ??
            Math.max(0, (prevStats?.cache_files ?? 0) - (refreshed?.cache_files ?? 0)),
        ),
      );
      const clearedMb = Math.max(
        0,
        explicitMb ??
          (explicitBytes !== null
            ? explicitBytes / (1024 * 1024)
            : Math.max(0, (prevStats?.cache_mb ?? 0) - (refreshed?.cache_mb ?? 0))),
      );

      this.setCacheFeedback(`Cleared ${clearedFiles} files (${clearedMb.toFixed(1)} MB)`, 'ok');
    } catch (err) {
      const msg =
        err instanceof Error && err.message.startsWith('HTTP ')
          ? `Cache clear failed (${err.message})`
          : 'Unable to reach local server';
      this.setCacheFeedback(msg, 'error');
    } finally {
      window.clearTimeout(timer);
      this.clearState = 'idle';
      this.cacheClearBtn.disabled = false;
      this.cacheClearBtn.classList.remove('is-confirm');
      this.cacheClearBtn.textContent = 'Clear SSD Cache';
      this.cacheClearBtn.setAttribute(
        'aria-label',
        'Clear cached simulation and spectrum assets from local SSD',
      );
    }
  }

  private renderActiveTab(tab: HelpTabId): void {
    this.tabListEl.querySelectorAll<HTMLButtonElement>('[data-help-tab]').forEach((btn) => {
      const isActive = btn.dataset.helpTab === tab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
      btn.tabIndex = isActive ? 0 : -1;
    });

    this.contentEl.setAttribute('aria-labelledby', `help-tab-${tab}`);
    this.contentEl.innerHTML = this.getTabHtml(tab);
    this.contentEl.scrollTop = 0;
    this.contentEl.classList.remove('help-tab-enter');
    void this.contentEl.offsetWidth;
    this.contentEl.classList.add('help-tab-enter');

    const copyBtn = this.contentEl.querySelector<HTMLButtonElement>('[data-action="copy-bibtex"]');
    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        void copyTextReliable(BIBTEX_ALL).then((ok) => {
          uisfx.play(ok ? 'select' : 'click');
          copyBtn.textContent = ok ? 'Copied BibTeX ✓' : 'Select & Copy Below';
          window.setTimeout(() => {
            copyBtn.textContent = 'Copy All BibTeX';
          }, 2200);
        });
      });
    }

    const copyDeepLinkBtn = this.contentEl.querySelector<HTMLButtonElement>(
      '[data-action="copy-deeplink-inline"]',
    );
    if (copyDeepLinkBtn) {
      copyDeepLinkBtn.addEventListener('click', () => {
        void copyTextReliable(store.getShareableUrl()).then((ok) => {
          uisfx.play(ok ? 'select' : 'click');
          copyDeepLinkBtn.textContent = ok ? 'Copied Link ✓' : 'Copy Link';
          window.setTimeout(() => {
            copyDeepLinkBtn.textContent = 'Copy Shareable Link';
          }, 2000);
        });
      });
    }
  }

  private getTabHtml(tab: HelpTabId): string {
    const liveShareUrl = escapeHtml(store.getShareableUrl());
    switch (tab) {
      case 'quickstart':
        return `
          <h3>Quick Start</h3>
          <p><strong>HaloSight</strong> is a desktop &amp; browser astrophysical workstation spanning 12 orders of magnitude in physical scale — from <strong>31 AU</strong> molecular filaments to <strong>303 Mpc</strong> cosmic web volumes.</p>
          <ul>
            <li><strong>Select a Cosmic Scale &amp; Object:</strong> Use the left Object Rail (toggleable with <kbd>\\</kbd>) or press <kbd>${formatShortcutLabel('Mod+K')}</kbd> to fuzzy-search all <strong>901 catalog objects</strong> immediately. Pin favorite halos with the star icon (<code>★</code>) and filter them via the <strong>Saved</strong> pill.</li>
            <li><strong>Explore in 3D:</strong> Left-drag to orbit, Right-drag or Shift+Left-drag to pan, Scroll/pinch to zoom, Click inside the cube to re-aim the 3D sightline beam, Double-click to zoom into a sub-volume at higher LOD.</li>
            <li><strong>Control Everything from the Bottom Dock:</strong> Switch render modes, 15 physical fields, 12 CLOUDY c17.03 emission lines, 3D layers (Gas, Stars, Dust, R₂₀₀c shell), transfer functions, camera views, auto-orbit (<kbd>O</kbd>), and re-center (<kbd>R</kbd>).</li>
            <li><strong>Synthesize 16-Ion Spectra &amp; Voigt Zoom:</strong> Press <kbd>Space</kbd> to cast a sightline, step hosted sightlines with <kbd>←</kbd>/<kbd>→</kbd>, or click any ion panel to open the full-resolution <strong>Ion Zoom / Voigt Refit</strong> modal.</li>
            <li><strong>Analysis View (Phase Diagram + Clickable Radial Profile):</strong> Switch the right pane to <strong>Analysis</strong> to explore the 2D density–temperature phase diagram alongside interactive radial profiles — click any impact radius to jump the 3D sightline beam directly there.</li>
            <li><strong>Persistent Workspace &amp; Shareable Deep-Links:</strong> Your scale, object, layout, theme, and sound state persist in <code>localStorage</code> and sync automatically to the URL hash. Press <kbd>L</kbd> or use <strong>File → Copy Link (Shareable URL)</strong> to copy a direct link to your exact view.</li>
          </ul>
        `;
      case 'catalog':
        return `
          <h3>901-Object Multi-Scale Catalog &amp; Favorites</h3>
          <p>All <strong>901 real simulated objects</strong> are bundled and immediately browsable with live search, simulation-suite filter pills, <strong>Favorites bookmarking</strong>, and sorting (Default, Mass ↓, Name):</p>
          <ul>
            <li><strong>Favorites (<span class="help-inline-icon" role="img" aria-label="star">${iconSvg('star', 12)}</span>) &amp; Saved Filter:</strong> Hover or focus any object row in the Left Rail and click the star button to bookmark it. Favorites persist across sessions in <code>localStorage</code> (<code>cgs_favorites_v1</code>) and can be isolated with the <strong>Saved</strong> filter pill.</li>
            <li><strong>Shareable Deep-Link URLs:</strong> Every selected object updates the URL hash (e.g. <code>#scale=ICM&amp;obj=icm-tngc_h14258311&amp;layout=split&amp;theme=dark</code>) so bookmarks, page reloads, and shared links open the exact galaxy or cluster automatically.</li>
          </ul>
          <table class="help-table">
            <thead><tr><th>Scale</th><th>Count</th><th>Physical Range</th><th>Included Suites</th></tr></thead>
            <tbody>
              <tr><td><strong>ISM</strong></td><td class="mono">6 regimes</td><td class="mono">31 AU – 1 kpc</td><td>TIGRESS-ISM, RTML-Athena++, STARFORGE / SILCC, Gronke-Oh Cloud Crushing, McCourt-Gronke Mist</td></tr>
              <tr><td><strong>CGM</strong></td><td class="mono">507 galaxies</td><td class="mono">12 pc – 400 kpc</td><td>TNG50-1 (198), SIMBA-25 (85), Auriga (67), CAMELS (48), TNG100-1 (30), FIRE-2 (23), TNG300-1 (20), Illustris-1 (20), SIMBA-100 (15), AGORA-AREPO (1)</td></tr>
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
          <p>Load your own simulation snapshots directly into the native Rust KD-tree engine via <strong>File → Open Simulation / Snapshot…</strong> (<kbd>${formatShortcutLabel('Mod+O')}</kbd>) or by dragging an <code>.hdf5</code> / <code>.h5</code> file onto the window.</p>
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
            <li><strong>ISM / Sub-ISM Suites:</strong> TIGRESS (Kim &amp; Ostriker 2017), STARFORGE (Grudić et al. 2021), RTML-Athena++, Gronke &amp; Oh cloud-crushing, McCourt et al. thermal instability mist.</li>
            <li><strong>CLOUDY c17.03 &amp; ATLAS Portals:</strong> Ferland et al. (2017) with FG11 UVB; ISM-ATLAS, CGM-ATLAS, ICM-ATLAS, and IGM-ATLAS web portals.</li>
          </ul>
          <pre class="bibtex-box mono">${escapeHtml(BIBTEX_ALL)}</pre>
        `;
    }
  }

  private renderUpdate(): void {
    const logoOpt = getBrandLogoOption(settingsStore.get().brandLogo);
    this.updateEl.innerHTML = `
      <div class="palette-card" style="width:min(460px, calc(100vw - 32px));padding:18px;gap:14px;" role="dialog" aria-modal="true" aria-label="Check for Updates" aria-labelledby="cgs-update-title" tabindex="-1">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <div style="display:flex;align-items:center;gap:9px;">
            <span class="brand-logo"><img class="brand-logo-img" src="${logoOpt.faviconSrc}" srcset="${getBrandLogoSrcSet(logoOpt)}" alt="HaloSight (${logoOpt.label})" width="22" height="22" decoding="async" /></span>
            <div>
              <div id="cgs-update-title" style="font-size:14px;font-weight:600;color:var(--text-primary);">Software Update</div>
              <div class="mono" style="font-size:11px;color:var(--text-muted);">HaloSight v${APP_VERSION}</div>
            </div>
          </div>
          <button type="button" class="icon-btn" data-action="close-update" aria-label="Close update dialog">${iconSvg('close', 14)}</button>
        </div>
        <div data-slot="update-body" class="update-body">
          <div class="mono" style="font-size:11.5px;color:var(--text-secondary);">Checking GitHub Releases via GET /api/check-update…</div>
        </div>
      </div>
    `;

    this.updateBodyEl = this.updateEl.querySelector('[data-slot="update-body"]')!;
    this.updateEl.addEventListener('click', (e) => {
      if (e.target === this.updateEl) {
        uisfx.play('popover-close');
        this.closeUpdate();
      }
    });
    this.updateEl.querySelector('[data-action="close-update"]')?.addEventListener('click', () => {
      uisfx.play('popover-close');
      this.closeUpdate();
    });
  }

  private async runUpdateCheck(): Promise<void> {
    if (this.disposed || this.installInFlight) return;
    const reqId = ++this.updateReqId;
    this.updateBodyEl.innerHTML = `<div class="mono" style="font-size:11.5px;color:var(--text-secondary);">Checking release status…</div>`;
    const [res, deskOutcome] = await Promise.all([checkForUpdates(), desktopUpdateCheckDetailed()]);
    if (
      this.disposed ||
      reqId !== this.updateReqId ||
      !store.get().updateModalOpen ||
      this.installInFlight
    ) {
      return;
    }

    const desk = deskOutcome.status;
    const deskError = deskOutcome.error;

    // Signed in-app install only when the shell has an updater key and its manifest offers a newer build.
    const canInstall = Boolean(desk?.enabled && desk.available);
    if (canInstall && desk?.version) {
      res.latest_version = desk.version;
      res.update_available = true;
    }
    if (!res.notes.trim() && desk?.notes?.trim()) {
      res.notes = desk.notes.trim();
    }

    const hasDeskError = Boolean(deskError);
    const signedUpToDate = Boolean(desk?.enabled && !desk.available && !hasDeskError);
    const checkUnverified =
      !res.update_available &&
      !signedUpToDate &&
      (hasDeskError || res.status === 'offline' || res.status === 'releases_page');

    const statusLine = res.update_available
      ? `Update available: v${res.latest_version} (current: v${res.current_version})`
      : hasDeskError
        ? `Could not verify signed update on v${res.current_version} — visit Releases to check manually`
        : res.status === 'offline' && !signedUpToDate
          ? `Running v${res.current_version} (offline preview — visit Releases to check manually)`
          : checkUnverified
            ? `Could not check GitHub Releases from v${res.current_version} — visit Releases to check manually`
            : `You are up to date on v${res.current_version}`;

    const badgeClass = res.update_available
      ? 'update-dot update-dot-available'
      : checkUnverified
        ? 'update-dot update-dot-offline'
        : 'update-dot update-dot-ok';

    // The server reports its own OS, which is the user's machine only inside the desktop app.
    const bestAsset = isTauriRuntime() ? pickInstallerAsset(res.assets, res.platform, res.arch) : undefined;
    const primaryHref = bestAsset?.url || res.release_url;
    const primaryLabel = res.update_available
      ? bestAsset
        ? `Download ${bestAsset.name}`
        : `Download v${res.latest_version}`
      : 'Open Releases Page';

    this.updateBodyEl.innerHTML = `
      <div class="update-status-box" role="status" aria-live="polite">
        <div class="update-status-head">
          <span class="${badgeClass}" aria-hidden="true"></span>
          <span style="font-size:12.5px;font-weight:500;color:var(--text-primary);">${escapeHtml(statusLine)}</span>
        </div>
        <div class="mono" style="display:flex;align-items:center;flex-wrap:wrap;gap:8px;font-size:12px;color:var(--text-muted);margin-top:6px;">
          <span>Current: v${escapeHtml(res.current_version)}</span>
          <span class="sep-rule" aria-hidden="true"></span>
          <span>Latest: v${escapeHtml(res.latest_version)}</span>
          <span class="sep-rule" aria-hidden="true"></span>
          <span>${escapeHtml(res.platform)}/${escapeHtml(res.arch)}</span>
        </div>
        ${res.notes ? `<div class="update-notes">${escapeHtml(res.notes.slice(0, 600))}</div>` : ''}
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:12px;">
        <button class="mini-pill-btn" style="height:30px;padding:0 11px;" data-action="recheck-update">Re-check</button>
        <div style="display:flex;gap:8px;">
          <button class="mini-pill-btn" style="height:30px;padding:0 12px;" data-action="dismiss-update">Close</button>
          ${
            canInstall
              ? `<button class="primary-btn" style="height:30px;padding:0 14px;" data-action="install-update">Install and restart</button>`
              : `<a class="primary-btn" style="height:30px;padding:0 14px;text-decoration:none;" href="${escapeHtml(primaryHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(primaryLabel)}</a>`
          }
        </div>
      </div>
      <div data-slot="update-error" class="mono" role="alert" style="font-size:11.5px;color:var(--text-secondary);margin-top:8px;" hidden></div>
    `;

    const initialErrorText = deskError ? `Signed in-app update check failed: ${deskError}` : '';
    const errEl = this.updateBodyEl.querySelector<HTMLElement>('[data-slot="update-error"]');
    if (errEl && initialErrorText) {
      errEl.hidden = false;
      errEl.textContent = initialErrorText;
    }

    const installBtn = this.updateBodyEl.querySelector<HTMLButtonElement>('[data-action="install-update"]');
    const recheckBtn = this.updateBodyEl.querySelector<HTMLButtonElement>('[data-action="recheck-update"]');
    installBtn?.addEventListener('click', () => {
      if (this.disposed || this.installInFlight || reqId !== this.updateReqId) return;
      uisfx.play('click');
      this.installInFlight = true;
      installBtn.disabled = true;
      installBtn.textContent = 'Installing…';
      if (recheckBtn) recheckBtn.disabled = true;
      const preErrEl = this.updateBodyEl.querySelector<HTMLElement>('[data-slot="update-error"]');
      if (preErrEl) {
        preErrEl.hidden = !initialErrorText;
        preErrEl.textContent = initialErrorText;
      }
      void desktopUpdateInstall(desk?.version ?? undefined, (progress: DesktopUpdateProgress) => {
        if (this.disposed || reqId !== this.updateReqId || !installBtn.isConnected) return;
        if (progress.stage === 'restarting') {
          installBtn.textContent = 'Restarting…';
        } else if (progress.stage === 'installing') {
          installBtn.textContent = 'Installing…';
        } else if (progress.total_bytes && progress.total_bytes > 0) {
          const pct = Math.min(100, Math.round((progress.downloaded_bytes / progress.total_bytes) * 100));
          installBtn.textContent = `Downloading… ${pct}%`;
        } else if (progress.downloaded_bytes > 0) {
          const mb = progress.downloaded_bytes / (1024 * 1024);
          installBtn.textContent =
            mb >= 0.1
              ? `Downloading… ${mb.toFixed(1)} MB`
              : `Downloading… ${Math.max(1, Math.round(progress.downloaded_bytes / 1024))} KB`;
        } else {
          installBtn.textContent = 'Downloading…';
        }
      })
        .then(() => {
          this.installInFlight = false;
          if (this.disposed || reqId !== this.updateReqId || !installBtn.isConnected) return;
          installBtn.disabled = false;
          installBtn.textContent = 'Install and restart';
          if (recheckBtn && recheckBtn.isConnected) recheckBtn.disabled = false;
        })
        .catch((err: unknown) => {
          this.installInFlight = false;
          if (this.disposed || reqId !== this.updateReqId || !installBtn.isConnected) return;
          installBtn.disabled = false;
          installBtn.textContent = 'Install and restart';
          if (recheckBtn && recheckBtn.isConnected) recheckBtn.disabled = false;
          const activeErrEl = this.updateBodyEl.querySelector<HTMLElement>('[data-slot="update-error"]');
          if (!activeErrEl) return;
          activeErrEl.hidden = false;
          activeErrEl.innerHTML = `Install failed: ${escapeHtml(String(err))}. <a style="color:var(--accent-text);" href="${escapeHtml(primaryHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(primaryLabel)}</a>`;
        });
    });

    recheckBtn?.addEventListener('click', () => {
      if (this.disposed || this.installInFlight) return;
      uisfx.play('click');
      void this.runUpdateCheck();
    });

    this.updateBodyEl.querySelector('[data-action="dismiss-update"]')?.addEventListener('click', () => {
      uisfx.play('popover-close');
      this.closeUpdate();
    });
  }

  destroy(): void {
    this.disposed = true;
    this.installInFlight = false;
    this.updateReqId += 1;
    this.statsReqId += 1;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this._updateFocusTrap?.destroy();
    this._updateFocusTrap = null;
    this.resetClearConfirm();
    this._unsubStore?.();
    this._unsubStore = null;
    store.patch({ helpModalOpen: false, updateModalOpen: false });
    this.el.remove();
    this.updateEl.remove();
  }
}
