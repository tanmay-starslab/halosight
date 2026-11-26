import {
  cleanTngApiKey,
  fetchTngCutout,
  fetchTngSimulations,
  fetchTngTree,
  getTngSessionApiKey,
  isTngRememberSessionEnabled,
  searchTngSubhalos,
  setTngRememberSessionEnabled,
  setTngSessionApiKey,
  subscribeTngSessionApiKey,
  verifyTngApiKey,
  type CachedTngCutout,
  type TngFetchCutoutResponse,
  type TngRedshiftPreset,
  type TngSearchRow,
  type TngSimulationInfo,
  type TngSubhaloMeta,
} from '../api/client';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

const FALLBACK_SIMULATIONS: TngSimulationInfo[] = [
  {
    name: 'TNG50-1',
    box_size_mpc_h: 35,
    box_size_mpc: 51.7,
    m_baryon_msun: 8.5e4,
    m_dm_msun: 4.5e5,
    is_dark: false,
    scale: 'CGM',
    description: 'Highest-resolution TNG cosmological box',
  },
  {
    name: 'TNG100-1',
    box_size_mpc_h: 75,
    box_size_mpc: 110.7,
    m_baryon_msun: 1.4e6,
    m_dm_msun: 7.5e6,
    is_dark: false,
    scale: 'CGM',
    description: 'Flagship 110.7 Mpc galaxy population box',
  },
  {
    name: 'TNG300-1',
    box_size_mpc_h: 205,
    box_size_mpc: 302.6,
    m_baryon_msun: 1.1e7,
    m_dm_msun: 5.9e7,
    is_dark: false,
    scale: 'ICM',
    description: 'Large-volume 302.6 Mpc box for groups and clusters',
  },
  {
    name: 'TNG-Cluster',
    box_size_mpc_h: 680,
    box_size_mpc: 1003.8,
    m_baryon_msun: 1.2e7,
    m_dm_msun: 6.1e7,
    is_dark: false,
    scale: 'ICM',
    description: '352 massive galaxy cluster zoom-ins',
  },
];

const FALLBACK_PRESETS: TngRedshiftPreset[] = [
  { snap: 99, redshift: 0.0, label: 'Snap 99 (z=0.0)' },
  { snap: 91, redshift: 0.1, label: 'Snap 91 (z=0.1)' },
  { snap: 67, redshift: 0.5, label: 'Snap 67 (z=0.5)' },
  { snap: 50, redshift: 1.0, label: 'Snap 50 (z=1.0)' },
  { snap: 33, redshift: 2.0, label: 'Snap 33 (z=2.0)' },
  { snap: 25, redshift: 3.0, label: 'Snap 25 (z=3.0)' },
];

export interface TngOpenCutoutPayload {
  path: string;
  sim: string;
  snap: number;
  subhaloId: number;
  meta: TngSubhaloMeta | null;
  cached: boolean;
  bytes: number;
  elapsedMs: number;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function formatLatency(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 ms';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  if (ms < 10) return `${Math.max(0.1, ms).toFixed(1)} ms`;
  return `${Math.round(ms)} ms`;
}

function formatMass(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  return val.toFixed(2);
}

function formatSfr(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  if (val >= 100) return val.toFixed(0);
  if (val >= 10) return val.toFixed(1);
  return val.toFixed(2);
}

/**
 * Modular `"Fetch from TNG API"` tab mounted inside `Hdf5Modal`.
 * Connects to `/api/tng/simulations`, `/api/tng/search`, `/api/tng/fetch-cutout`,
 * and `/api/tng/fetch-tree` with session-only API key handling and offline SSD cache reopen.
 */
export class TngApiTab {
  readonly el: HTMLElement;
  private onOpenCutout: (payload: TngOpenCutoutPayload) => Promise<void>;

  private simSelect!: HTMLSelectElement;
  private snapPresetSelect!: HTMLSelectElement;
  private snapNumInput!: HTMLInputElement;
  private apiKeyInput!: HTMLInputElement;
  private toggleKeyVisBtn!: HTMLButtonElement;
  private verifyKeyBtn!: HTMLButtonElement;
  private rememberSessionCheckbox!: HTMLInputElement;
  private serverKeyBadgeEl!: HTMLElement;
  private keyStatusEl!: HTMLElement;
  private keyVisible = false;

  private subhaloIdInput!: HTMLInputElement;
  private fieldsPresetSelect!: HTMLSelectElement;
  private fetchOpenBtn!: HTMLButtonElement;
  private fetchTreeBtn!: HTMLButtonElement;
  private statusBoxEl!: HTMLElement;
  private statusTextEl!: HTMLElement;
  private progressBarEl!: HTMLElement;

  private mstarMinInput!: HTMLInputElement;
  private mstarMaxInput!: HTMLInputElement;
  private sfrMinInput!: HTMLInputElement;
  private primaryOnlyCheckbox!: HTMLInputElement;
  private searchBtn!: HTMLButtonElement;
  private searchCountEl!: HTMLElement;
  private searchTableBodyEl!: HTMLElement;

  private cachedCountEl!: HTMLElement;
  private cachedStripEl!: HTMLElement;

  private simulations: TngSimulationInfo[] = FALLBACK_SIMULATIONS;
  private presets: TngRedshiftPreset[] = FALLBACK_PRESETS;
  private cachedCutouts: CachedTngCutout[] = [];
  private searchRows: TngSearchRow[] = [];
  private hasServerKey = false;
  private busy = false;
  private metadataLoaded = false;

  constructor(opts: { onOpenCutout: (payload: TngOpenCutoutPayload) => Promise<void> }) {
    this.onOpenCutout = opts.onOpenCutout;
    this.el = document.createElement('div');
    this.el.className = 'tng-tab-panel';
    this.el.dataset.simPanel = 'tng';
    this.el.hidden = true;
    this.render();
    this.restoreSessionKey();
  }

  async refreshMetadata(): Promise<void> {
    try {
      const data = await fetchTngSimulations();
      this.simulations = data.simulations.length > 0 ? data.simulations : FALLBACK_SIMULATIONS;
      this.presets = data.redshift_presets.length > 0 ? data.redshift_presets : FALLBACK_PRESETS;
      this.hasServerKey = Boolean(data.has_server_key);
      this.cachedCutouts = Array.isArray(data.cached_cutouts) ? data.cached_cutouts : [];
      this.metadataLoaded = true;
      this.populateSimulationsSelect();
      this.populatePresetsSelect();
      this.serverKeyBadgeEl.hidden = !this.hasServerKey;
      this.renderCachedCutouts();
      if (this.searchRows.length > 0) {
        this.syncSearchCacheFlags();
        this.renderSearchRows();
      }
    } catch {
      if (!this.metadataLoaded) {
        this.populateSimulationsSelect();
        this.populatePresetsSelect();
        this.renderCachedCutouts();
      }
    }
  }

  focusPrimaryInput(): void {
    this.subhaloIdInput?.focus();
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="tng-section-card" data-slot="tng-connection-bar">
        <div class="tng-card-head">
          <span class="tng-card-title">IllustrisTNG Web API Connection</span>
          <div class="tng-card-head-right">
            <span class="tng-key-badge" data-slot="tng-server-key-badge" hidden>
              ${iconSvg('shield-check', 12)}
              <span>Server key active</span>
            </span>
            <a
              class="tng-ext-link"
              href="https://www.tng-project.org/users/register/"
              target="_blank"
              rel="noopener noreferrer"
            >Get free key at tng-project.org</a>
          </div>
        </div>

        <div class="tng-conn-grid">
          <label class="tng-field">
            <span class="tng-label">Simulation</span>
            <select class="studio-select tng-select" data-slot="tng-sim-select" aria-label="IllustrisTNG simulation"></select>
          </label>
          <label class="tng-field">
            <span class="tng-label">Snapshot / Redshift</span>
            <div class="tng-snap-combo">
              <select class="studio-select tng-select" data-slot="tng-snap-preset" aria-label="Snapshot redshift preset"></select>
              <input
                type="number"
                class="studio-input mono tng-snap-num"
                data-slot="tng-snap-num"
                min="0"
                max="99"
                step="1"
                value="99"
                aria-label="Snapshot number 0 to 99"
                title="Snapshot number (0-99)"
              />
            </div>
          </label>
        </div>

        <div class="tng-key-row">
          <div class="tng-field tng-key-field">
            <span class="tng-label">Session API Key <span class="tng-label-sub">(tab session only, never saved to disk)</span></span>
            <div class="tng-key-input-wrap">
              <input
                type="password"
                class="studio-input mono tng-input tng-key-input"
                data-slot="tng-api-key"
                autocomplete="off"
                spellcheck="false"
                placeholder="Paste TNG API key (optional if server key active or cutout cached)"
                aria-label="IllustrisTNG session API key"
              />
              <button
                type="button"
                class="tng-eye-btn"
                data-action="tng-toggle-key-vis"
                aria-label="Show API key"
                aria-pressed="false"
                title="Show / Hide API key"
              >${iconSvg('eye', 14)}</button>
              <button
                type="button"
                class="mini-pill-btn tng-test-key-btn"
                data-action="tng-verify-key"
                title="Verify API key live against IllustrisTNG Web API"
              >
                ${iconSvg('shield-check', 13)}
                <span>Test Key</span>
              </button>
            </div>
          </div>
          <label class="tng-check-label" title="Keep key in browser sessionStorage until tab closes (never saved to disk)">
            <input type="checkbox" data-slot="tng-remember-session" checked />
            <span>Keep in tab session</span>
          </label>
        </div>

        <div class="tng-key-status mono" data-slot="tng-key-status" hidden></div>
      </div>

      <div class="tng-section-card" data-slot="tng-direct-fetch">
        <div class="tng-card-head">
          <span class="tng-card-title">Direct Subhalo Cutout &amp; Merger Tree</span>
          <span class="tng-card-sub mono">Write-through SSD cache</span>
        </div>
        <div class="tng-direct-row">
          <label class="tng-field tng-subhalo-field">
            <span class="tng-label">Subhalo ID</span>
            <input
              type="number"
              class="studio-input mono tng-input"
              data-slot="tng-subhalo-id"
              min="0"
              max="100000000"
              step="1"
              placeholder="e.g. 488530 or 590218"
              aria-label="IllustrisTNG Subhalo ID"
            />
          </label>
          <label class="tng-field tng-preset-field">
            <span class="tng-label">Fields</span>
            <select class="studio-select tng-select" data-slot="tng-fields-preset" aria-label="Cutout particle fields preset">
              <option value="standard" selected>Standard (Gas + Stars + BH)</option>
              <option value="gas_only">Gas Only (CGM / ICM Fast)</option>
              <option value="full">Full Cutout (All + DM)</option>
            </select>
          </label>
          <div class="tng-direct-actions">
            <button type="button" class="primary-btn tng-action-btn" data-action="tng-fetch-open">
              ${iconSvg('download', 13)}
              <span>Fetch &amp; Open Cutout</span>
            </button>
            <button type="button" class="mini-pill-btn tng-tree-btn" data-action="tng-fetch-tree" title="Fetch &amp; cache SubLink Main Progenitor Branch (mpb.hdf5)">
              Fetch MPB Tree
            </button>
          </div>
        </div>

        <div class="tng-status-box" data-slot="tng-status-box" hidden>
          <div class="tng-status-text mono" data-slot="tng-status-text"></div>
          <div class="tng-progress-track" data-slot="tng-progress-bar" hidden>
            <div class="tng-progress-fill"></div>
          </div>
        </div>
      </div>

      <div class="tng-section-card" data-slot="tng-search-panel">
        <div class="tng-card-head">
          <span class="tng-card-title">Search TNG Catalog</span>
          <span class="tng-card-sub mono" data-slot="tng-search-count">Filter by M*, SFR, Central</span>
        </div>

        <div class="tng-search-filters">
          <label class="tng-field">
            <span class="tng-label">log M* min</span>
            <input type="number" class="studio-input mono tng-num-input" data-slot="tng-mstar-min" step="0.1" value="10.2" placeholder="10.0" aria-label="Minimum log stellar mass" />
          </label>
          <label class="tng-field">
            <span class="tng-label">log M* max</span>
            <input type="number" class="studio-input mono tng-num-input" data-slot="tng-mstar-max" step="0.1" value="11.2" placeholder="11.5" aria-label="Maximum log stellar mass" />
          </label>
          <label class="tng-field">
            <span class="tng-label">SFR min (Msun/yr)</span>
            <input type="number" class="studio-input mono tng-num-input" data-slot="tng-sfr-min" step="0.1" min="0" placeholder="0.5" aria-label="Minimum star formation rate" />
          </label>
          <label class="tng-check-label tng-primary-check">
            <input type="checkbox" data-slot="tng-primary-only" checked />
            <span>Central only</span>
          </label>
          <button type="button" class="mini-pill-btn tng-search-btn" data-action="tng-search">
            ${iconSvg('search', 13)}
            <span>Search</span>
          </button>
        </div>

        <div class="tng-table-wrap">
          <table class="tng-results-table" aria-label="IllustrisTNG catalog search results">
            <thead>
              <tr>
                <th>SubhaloID</th>
                <th>log M*</th>
                <th>SFR</th>
                <th>Cache</th>
                <th class="tng-col-act">Action</th>
              </tr>
            </thead>
            <tbody data-slot="tng-search-tbody">
              <tr>
                <td colspan="5" class="tng-table-empty">Set filters and click Search to query the IllustrisTNG subhalo catalog.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="tng-section-card tng-cache-card" data-slot="tng-cached-panel">
        <div class="tng-card-head">
          <span class="tng-card-title">Cached Local Cutouts (Offline Ready)</span>
          <div class="tng-card-head-right">
            <span class="tng-card-sub mono" data-slot="tng-cached-count">0 cached</span>
            <button type="button" class="hdf5-fs-pill" data-action="tng-refresh-cache" title="Refresh cached cutouts list" aria-label="Refresh cached cutouts">
              ${iconSvg('refresh', 12)}
            </button>
          </div>
        </div>
        <div class="tng-cached-strip" data-slot="tng-cached-strip">
          <div class="tng-cached-empty">No TNG cutouts cached yet. Fetched cutouts are stored on SSD for instant offline reopen.</div>
        </div>
      </div>
    `;

    this.simSelect = this.el.querySelector('[data-slot="tng-sim-select"]')!;
    this.snapPresetSelect = this.el.querySelector('[data-slot="tng-snap-preset"]')!;
    this.snapNumInput = this.el.querySelector('[data-slot="tng-snap-num"]')!;
    this.apiKeyInput = this.el.querySelector('[data-slot="tng-api-key"]')!;
    this.toggleKeyVisBtn = this.el.querySelector('[data-action="tng-toggle-key-vis"]')!;
    this.verifyKeyBtn = this.el.querySelector('[data-action="tng-verify-key"]')!;
    this.rememberSessionCheckbox = this.el.querySelector('[data-slot="tng-remember-session"]')!;
    this.serverKeyBadgeEl = this.el.querySelector('[data-slot="tng-server-key-badge"]')!;
    this.keyStatusEl = this.el.querySelector('[data-slot="tng-key-status"]')!;

    this.subhaloIdInput = this.el.querySelector('[data-slot="tng-subhalo-id"]')!;
    this.fieldsPresetSelect = this.el.querySelector('[data-slot="tng-fields-preset"]')!;
    this.fetchOpenBtn = this.el.querySelector('[data-action="tng-fetch-open"]')!;
    this.fetchTreeBtn = this.el.querySelector('[data-action="tng-fetch-tree"]')!;
    this.statusBoxEl = this.el.querySelector('[data-slot="tng-status-box"]')!;
    this.statusTextEl = this.el.querySelector('[data-slot="tng-status-text"]')!;
    this.progressBarEl = this.el.querySelector('[data-slot="tng-progress-bar"]')!;

    this.mstarMinInput = this.el.querySelector('[data-slot="tng-mstar-min"]')!;
    this.mstarMaxInput = this.el.querySelector('[data-slot="tng-mstar-max"]')!;
    this.sfrMinInput = this.el.querySelector('[data-slot="tng-sfr-min"]')!;
    this.primaryOnlyCheckbox = this.el.querySelector('[data-slot="tng-primary-only"]')!;
    this.searchBtn = this.el.querySelector('[data-action="tng-search"]')!;
    this.searchCountEl = this.el.querySelector('[data-slot="tng-search-count"]')!;
    this.searchTableBodyEl = this.el.querySelector('[data-slot="tng-search-tbody"]')!;

    this.cachedCountEl = this.el.querySelector('[data-slot="tng-cached-count"]')!;
    this.cachedStripEl = this.el.querySelector('[data-slot="tng-cached-strip"]')!;

    this.populateSimulationsSelect();
    this.populatePresetsSelect();

    this.snapPresetSelect.addEventListener('change', () => {
      const val = this.snapPresetSelect.value;
      if (val !== 'custom') {
        this.snapNumInput.value = val;
      }
    });

    this.snapNumInput.addEventListener('input', () => {
      const num = Number(this.snapNumInput.value);
      const match = this.presets.find((p) => p.snap === num);
      this.snapPresetSelect.value = match ? String(match.snap) : 'custom';
    });

    const syncApiKey = (normalizeInput: boolean) => {
      const raw = this.apiKeyInput.value;
      const cleaned = this.cleanApiKeyInput(raw);
      if (normalizeInput && raw !== cleaned && (cleaned.length > 0 || raw.trim().length === 0)) {
        this.apiKeyInput.value = cleaned;
      }
      setTngSessionApiKey(cleaned || raw, this.rememberSessionCheckbox.checked);
    };

    this.apiKeyInput.addEventListener('input', () => syncApiKey(false));
    this.apiKeyInput.addEventListener('change', () => syncApiKey(true));
    this.apiKeyInput.addEventListener('paste', () => {
      window.setTimeout(() => syncApiKey(true), 0);
    });
    this.apiKeyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        syncApiKey(true);
        void this.verifyCurrentApiKey();
      }
    });

    this.rememberSessionCheckbox.addEventListener('change', () => {
      setTngRememberSessionEnabled(this.rememberSessionCheckbox.checked);
      syncApiKey(false);
    });

    this.toggleKeyVisBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.keyVisible = !this.keyVisible;
      this.apiKeyInput.type = this.keyVisible ? 'text' : 'password';
      this.toggleKeyVisBtn.innerHTML = iconSvg(this.keyVisible ? 'eye-off' : 'eye', 14);
      this.toggleKeyVisBtn.setAttribute('aria-label', this.keyVisible ? 'Hide API key' : 'Show API key');
      this.toggleKeyVisBtn.setAttribute('aria-pressed', String(this.keyVisible));
    });

    this.verifyKeyBtn.addEventListener('click', () => {
      uisfx.play('click');
      syncApiKey(true);
      void this.verifyCurrentApiKey();
    });

    subscribeTngSessionApiKey((nextKey) => {
      if (this.apiKeyInput.value !== nextKey) {
        this.apiKeyInput.value = nextKey;
      }
    });

    this.fetchOpenBtn.addEventListener('click', () => {
      uisfx.play('select');
      const rawId = this.subhaloIdInput.value.trim();
      const id = Number(rawId);
      if (!rawId || !Number.isInteger(id) || id < 0 || id > 100_000_000) {
        this.setStatus('Enter a valid Subhalo ID (0 to 100,000,000).', 'error');
        return;
      }
      void this.fetchAndOpenSubhalo(this.getSelectedSim(), this.getSelectedSnap(), id);
    });

    this.subhaloIdInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.fetchOpenBtn.click();
      }
    });

    this.fetchTreeBtn.addEventListener('click', () => {
      uisfx.play('click');
      const rawId = this.subhaloIdInput.value.trim();
      const id = Number(rawId);
      if (!rawId || !Number.isInteger(id) || id < 0 || id > 100_000_000) {
        this.setStatus('Enter a valid Subhalo ID before fetching its MPB merger tree.', 'error');
        return;
      }
      void this.fetchSubhaloTree(this.getSelectedSim(), this.getSelectedSnap(), id);
    });

    this.searchBtn.addEventListener('click', () => {
      uisfx.play('click');
      void this.runSearch();
    });

    for (const inp of [this.mstarMinInput, this.mstarMaxInput, this.sfrMinInput]) {
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void this.runSearch();
        }
      });
    }

    this.el.querySelector('[data-action="tng-refresh-cache"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.refreshMetadata();
    });
  }

  private cleanApiKeyInput(raw: string): string {
    return cleanTngApiKey(raw);
  }

  private restoreSessionKey(): void {
    this.rememberSessionCheckbox.checked = isTngRememberSessionEnabled();
    const saved = getTngSessionApiKey();
    if (saved) {
      this.apiKeyInput.value = saved;
    }
  }

  private populateSimulationsSelect(): void {
    const prev = this.simSelect.value || 'TNG50-1';
    const hydro = this.simulations.filter((s) => !s.is_dark);
    const dark = this.simulations.filter((s) => s.is_dark);

    const optHtml = (s: TngSimulationInfo) =>
      `<option value="${escapeHtml(s.name)}">${escapeHtml(s.name)} (${s.box_size_mpc.toFixed(0)} Mpc)</option>`;

    this.simSelect.innerHTML = `
      <optgroup label="Full-Physics Hydrodynamic">
        ${hydro.map(optHtml).join('')}
      </optgroup>
      ${
        dark.length > 0
          ? `<optgroup label="Dark-Matter Only">${dark.map(optHtml).join('')}</optgroup>`
          : ''
      }
    `;
    if (this.simulations.some((s) => s.name === prev)) {
      this.simSelect.value = prev;
    }
  }

  private populatePresetsSelect(): void {
    const currentSnap = Number(this.snapNumInput.value || 99);
    this.snapPresetSelect.innerHTML = `
      ${this.presets
        .map((p) => `<option value="${p.snap}">${escapeHtml(p.label)}</option>`)
        .join('')}
      <option value="custom">Custom (0-99)</option>
    `;
    const matched = this.presets.find((p) => p.snap === currentSnap);
    this.snapPresetSelect.value = matched ? String(matched.snap) : 'custom';
  }

  private getSelectedSim(): string {
    return this.simSelect.value || 'TNG50-1';
  }

  private getSelectedSnap(): number {
    const n = Math.round(Number(this.snapNumInput.value));
    if (!Number.isFinite(n)) return 99;
    return Math.max(0, Math.min(99, n));
  }

  private getSessionApiKey(): string | undefined {
    const raw = this.apiKeyInput.value;
    const cleaned = this.cleanApiKeyInput(raw);
    if (cleaned) return cleaned;
    if (raw.trim().length > 0) return raw.trim();
    return getTngSessionApiKey();
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.fetchOpenBtn.disabled = busy;
    this.fetchTreeBtn.disabled = busy;
    this.searchBtn.disabled = busy;
    this.verifyKeyBtn.disabled = busy;
  }

  private setKeyStatus(
    message: string,
    kind: 'info' | 'loading' | 'success' | 'error' = 'info',
  ): void {
    this.keyStatusEl.hidden = false;
    this.keyStatusEl.dataset.statusKind = kind;
    this.keyStatusEl.classList.toggle('is-success', kind === 'success');
    this.keyStatusEl.classList.toggle('is-error', kind === 'error');
    this.keyStatusEl.classList.toggle('is-loading', kind === 'loading');
    this.keyStatusEl.textContent = message;
  }

  private async verifyCurrentApiKey(): Promise<void> {
    if (this.busy) return;
    const raw = this.apiKeyInput.value;
    const cleaned = this.cleanApiKeyInput(raw);
    if (raw.trim().length > 0 && !cleaned) {
      this.setKeyStatus(
        'API key contains invalid characters. Paste the raw key from tng-project.org/users/profile/.',
        'error',
      );
      return;
    }
    if (cleaned && raw !== cleaned) {
      this.apiKeyInput.value = cleaned;
      setTngSessionApiKey(cleaned, this.rememberSessionCheckbox.checked);
    }

    this.setBusy(true);
    this.setKeyStatus('Testing API key against IllustrisTNG Web API...', 'loading');

    try {
      const res = await verifyTngApiKey(this.getSessionApiKey());
      if (res.valid) {
        const prefix = res.key_source === 'server' ? 'Server key valid' : 'Key valid';
        const simWord = res.simulation_count === 1 ? 'simulation' : 'simulations';
        const samples =
          Array.isArray(res.sample_simulations) && res.sample_simulations.length > 0
            ? `: ${res.sample_simulations.slice(0, 5).join(', ')}${res.simulation_count > 5 ? ', ...' : ''}`
            : '';
        this.setKeyStatus(
          `${prefix} (${res.simulation_count} TNG ${simWord} accessible${samples} | ${formatLatency(res.elapsed_ms)})`,
          'success',
        );
      } else {
        this.setKeyStatus(res.detail || `API key rejected (HTTP ${res.status_code}).`, 'error');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setKeyStatus(msg, 'error');
    } finally {
      this.setBusy(false);
    }
  }

  private setStatus(
    message: string,
    kind: 'info' | 'loading' | 'success' | 'error' = 'info',
  ): void {
    this.statusBoxEl.hidden = false;
    this.statusBoxEl.dataset.statusKind = kind;
    this.statusBoxEl.classList.toggle('is-error', kind === 'error');
    this.statusBoxEl.classList.toggle('is-success', kind === 'success');
    this.statusTextEl.textContent = message;
    this.progressBarEl.hidden = kind !== 'loading';
  }

  private parseOptionalNum(input: HTMLInputElement): number | undefined {
    const raw = input.value.trim();
    if (!raw) return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  }

  private async runSearch(): Promise<void> {
    if (this.busy) return;
    const sim = this.getSelectedSim();
    const snap = this.getSelectedSnap();

    const logMstarMin = this.parseOptionalNum(this.mstarMinInput);
    const logMstarMax = this.parseOptionalNum(this.mstarMaxInput);
    const sfrMin = this.parseOptionalNum(this.sfrMinInput);

    this.setBusy(true);
    this.searchCountEl.textContent = 'Querying TNG API...';
    this.setStatus(`Searching ${sim} Snap ${snap} subhalos...`, 'loading');

    try {
      const res = await searchTngSubhalos(
        {
          sim,
          snap,
          log_mstar_min: logMstarMin,
          log_mstar_max: logMstarMax,
          sfr_min: sfrMin,
          primary_only: this.primaryOnlyCheckbox.checked,
          limit: 20,
          order_by: '-mass_stars',
        },
        this.getSessionApiKey(),
      );
      this.searchRows = res.results;
      this.searchCountEl.textContent = `${res.results.length} shown (${res.count.toLocaleString('en-US')} total) | ${formatLatency(res.elapsed_ms)}`;
      this.renderSearchRows();
      this.setStatus(
        `Found ${res.count.toLocaleString('en-US')} subhalos in ${sim} Snap ${snap} (${formatLatency(res.elapsed_ms)}).`,
        'success',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.searchCountEl.textContent = 'Search failed';
      this.setStatus(msg, 'error');
    } finally {
      this.setBusy(false);
    }
  }

  private syncSearchCacheFlags(): void {
    const cachedKeys = new Set(
      this.cachedCutouts.map((c) => `${c.sim}:${c.snap}:${c.subhalo_id}`),
    );
    for (const row of this.searchRows) {
      row.cached = cachedKeys.has(`${row.sim}:${row.snap}:${row.id}`);
    }
  }

  private renderSearchRows(): void {
    this.searchTableBodyEl.innerHTML = '';
    if (this.searchRows.length === 0) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="5" class="tng-table-empty">No subhalos matched these filters. Try widening log M* or clearing SFR min.</td>`;
      this.searchTableBodyEl.appendChild(tr);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const row of this.searchRows) {
      const tr = document.createElement('tr');
      tr.dataset.tngSubhaloId = String(row.id);

      const mstarText =
        row.log_mstar !== null
          ? formatMass(row.log_mstar)
          : row.mass_log_msun !== null
            ? `${formatMass(row.mass_log_msun)} (tot)`
            : 'N/A';

      const cachePill = row.cached
        ? `<span class="tng-cache-pill is-hit">SSD</span>`
        : `<span class="tng-cache-pill">API</span>`;

      tr.innerHTML = `
        <td class="mono tng-id-cell">${row.id}</td>
        <td class="mono">${escapeHtml(mstarText)}</td>
        <td class="mono">${escapeHtml(formatSfr(row.sfr))}</td>
        <td>${cachePill}</td>
        <td class="tng-col-act">
          <button type="button" class="hdf5-fs-inline-btn tng-row-open-btn" data-action="tng-row-open">Open</button>
        </td>
      `;

      tr.querySelector<HTMLButtonElement>('[data-action="tng-row-open"]')?.addEventListener(
        'click',
        () => {
          uisfx.play('select');
          this.subhaloIdInput.value = String(row.id);
          void this.fetchAndOpenSubhalo(row.sim, row.snap, row.id);
        },
      );

      frag.appendChild(tr);
    }
    this.searchTableBodyEl.appendChild(frag);
  }

  private async fetchAndOpenSubhalo(sim: string, snap: number, subhaloId: number): Promise<void> {
    if (this.busy) return;
    const preset = (this.fieldsPresetSelect.value || 'standard') as
      | 'standard'
      | 'full'
      | 'gas_only';

    this.setBusy(true);
    this.setStatus(`Fetching cutout.hdf5 for ${sim} Snap ${snap} Subhalo ${subhaloId}...`, 'loading');

    try {
      const res: TngFetchCutoutResponse = await fetchTngCutout(
        {
          sim,
          snap,
          subhalo_id: subhaloId,
          fields_preset: preset,
          auto_open: true,
        },
        this.getSessionApiKey(),
      );

      const summary = res.cached
        ? `Loaded from SSD cache in ${formatLatency(res.elapsed_ms)} (${formatBytes(res.bytes)}). Opening in 3D...`
        : `Downloaded ${formatBytes(res.bytes)} and cached on SSD in ${formatLatency(res.elapsed_ms)}. Opening in 3D...`;
      this.setStatus(summary, 'success');

      await this.refreshMetadata();
      await this.onOpenCutout({
        path: res.cutout_path,
        sim: res.sim,
        snap: res.snap,
        subhaloId: res.subhalo_id,
        meta: res.meta,
        cached: res.cached,
        bytes: res.bytes,
        elapsedMs: res.elapsed_ms,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(msg, 'error');
    } finally {
      this.setBusy(false);
    }
  }

  private async fetchSubhaloTree(sim: string, snap: number, subhaloId: number): Promise<void> {
    if (this.busy) return;
    this.setBusy(true);
    this.setStatus(
      `Fetching SubLink MPB tree (mpb.hdf5) for ${sim} Snap ${snap} Subhalo ${subhaloId}...`,
      'loading',
    );

    try {
      const res = await fetchTngTree(
        { sim, snap, subhalo_id: subhaloId },
        this.getSessionApiKey(),
      );
      const summary = res.cached
        ? `MPB tree hit SSD cache in ${formatLatency(res.elapsed_ms)} (${formatBytes(res.bytes)}): ${res.mpb_path}`
        : `Downloaded SubLink MPB tree (${formatBytes(res.bytes)}) in ${formatLatency(res.elapsed_ms)} and cached on SSD.`;
      this.setStatus(summary, 'success');
      await this.refreshMetadata();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(msg, 'error');
    } finally {
      this.setBusy(false);
    }
  }

  private renderCachedCutouts(): void {
    const n = this.cachedCutouts.length;
    this.cachedCountEl.textContent = `${n} ${n === 1 ? 'cutout' : 'cutouts'}`;
    this.cachedStripEl.innerHTML = '';

    if (n === 0) {
      const empty = document.createElement('div');
      empty.className = 'tng-cached-empty';
      empty.textContent =
        'No TNG cutouts cached yet. Fetched cutouts are stored on SSD for instant offline reopen.';
      this.cachedStripEl.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of this.cachedCutouts) {
      const chip = document.createElement('div');
      chip.className = 'tng-cached-chip';
      chip.dataset.cachedSubhalo = `${item.sim}:${item.snap}:${item.subhalo_id}`;

      const mstarBit =
        item.meta && typeof item.meta.log_mstar === 'number'
          ? ` | log M* ${item.meta.log_mstar.toFixed(2)}`
          : '';
      const mpbBadge = item.has_mpb ? `<span class="tng-mpb-badge">MPB</span>` : '';

      chip.innerHTML = `
        <div class="tng-cached-chip-meta">
          <span class="tng-cached-sim">${escapeHtml(item.sim)}</span>
          <span class="mono tng-cached-sub">Snap ${item.snap} / Sub ${item.subhalo_id}</span>
          ${mpbBadge}
        </div>
        <div class="tng-cached-chip-right">
          <span class="mono tng-cached-size">${escapeHtml(formatBytes(item.size_bytes))}${escapeHtml(mstarBit)}</span>
          <button type="button" class="hdf5-fs-inline-btn tng-row-open-btn" data-action="tng-open-cached">Open</button>
        </div>
      `;

      chip.querySelector<HTMLButtonElement>('[data-action="tng-open-cached"]')?.addEventListener(
        'click',
        () => {
          uisfx.play('select');
          this.setStatus(
            `Opening cached ${item.sim} Snap ${item.snap} Subhalo ${item.subhalo_id} from SSD...`,
            'loading',
          );
          void this.onOpenCutout({
            path: item.path,
            sim: item.sim,
            snap: item.snap,
            subhaloId: item.subhalo_id,
            meta: item.meta,
            cached: true,
            bytes: item.size_bytes,
            elapsedMs: 1.0,
          }).catch((err) => {
            this.setStatus(err instanceof Error ? err.message : String(err), 'error');
          });
        },
      );

      frag.appendChild(chip);
    }
    this.cachedStripEl.appendChild(frag);
  }
}
