/**
 * Modular "DREAMS Project (Globus)" tab mounted inside `Hdf5Modal`.
 *
 * Surfaces The DREAMS Project DM models, simulation codes, Mass-Varied Suite
 * (Garcia, Torrey et al. 2026, arXiv:2612.02576), official Globus data access links,
 * and an interactive sanitized Globus Transfer Command Builder.
 */

import {
  DREAMS_DATA_ACCESS_URL,
  DREAMS_DM_MODELS,
  DREAMS_MASS_VARIED_ARXIV_URL,
  DREAMS_MASS_VARIED_CITATION,
  DREAMS_SIMULATION_CODES,
  DREAMS_SUITES,
  buildOfflineGlobusPlan,
  defaultLocalDestination,
  requestDreamsGlobusPlan,
  type DreamsCodeId,
  type DreamsDmModelId,
  type DreamsGlobusPlanResponse,
  type DreamsSuiteId,
} from '../lib/dreamsProject';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

export interface DreamsProjectTabOptions {
  onOpenLocalDestination?: (localPath: string) => void;
  fetchImpl?: typeof fetch;
}

export class DreamsProjectTab {
  readonly el: HTMLElement;
  private readonly opts: DreamsProjectTabOptions;

  private selectedSuite: DreamsSuiteId = 'mass_varied';
  private selectedDm: DreamsDmModelId = 'cdm';
  private selectedCode: DreamsCodeId = 'illustristng_arepo';
  private customDestTouched = false;
  private planReqSeq = 0;
  private lastPlan: DreamsGlobusPlanResponse;

  private suiteSelect!: HTMLSelectElement;
  private dmSelect!: HTMLSelectElement;
  private codeSelect!: HTMLSelectElement;
  private destInput!: HTMLInputElement;
  private commandOutputEl!: HTMLElement;
  private sourceBadgeEl!: HTMLElement;
  private warningsEl!: HTMLElement;
  private copyBtn!: HTMLButtonElement;
  private feedbackEl!: HTMLElement;

  constructor(opts: DreamsProjectTabOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'sim-pane dreams-pane';
    this.el.setAttribute('data-sim-pane', 'dreams');
    this.el.hidden = true;

    this.lastPlan = buildOfflineGlobusPlan({
      dm_model: this.selectedDm,
      suite: this.selectedSuite,
      code: this.selectedCode,
      local_destination: defaultLocalDestination(this.selectedSuite, this.selectedDm),
    });

    this.render();
    this.bindEvents();
    this.applyPlanToDom(this.lastPlan);
  }

  focusPrimaryInput(): void {
    this.destInput.focus();
  }

  getLastPlan(): DreamsGlobusPlanResponse {
    return this.lastPlan;
  }

  async refreshPlan(useApi = true): Promise<DreamsGlobusPlanResponse> {
    const seq = ++this.planReqSeq;
    const req = {
      dm_model: this.selectedDm,
      suite: this.selectedSuite,
      code: this.selectedCode,
      local_destination: this.destInput.value,
    };

    // Immediately show deterministic offline plan so UI stays instant even offline.
    const immediate = buildOfflineGlobusPlan(req);
    this.lastPlan = immediate;
    this.applyPlanToDom(immediate);

    if (!useApi) {
      return immediate;
    }

    const resolved = await requestDreamsGlobusPlan(req, this.opts.fetchImpl ?? fetch);
    if (seq === this.planReqSeq) {
      this.lastPlan = resolved;
      this.applyPlanToDom(resolved);
    }
    return resolved;
  }

  private render(): void {
    const dmChipsHtml = DREAMS_DM_MODELS.map(
      (m) =>
        `<span class="dreams-chip" data-dreams-dm-badge="${escapeHtml(m.id)}" data-tip="${escapeHtml(m.summary)}">${escapeHtml(m.label)}</span>`,
    ).join('');

    const codeChipsHtml = DREAMS_SIMULATION_CODES.map(
      (c) =>
        `<span class="dreams-chip dreams-chip-code" data-dreams-code-badge="${escapeHtml(c.id)}" data-tip="${escapeHtml(c.importerNote)}">${escapeHtml(c.label)}</span>`,
    ).join('');

    const suiteOptionsHtml = DREAMS_SUITES.map(
      (s) =>
        `<option value="${escapeHtml(s.id)}"${s.id === this.selectedSuite ? ' selected' : ''}>${escapeHtml(s.label)}</option>`,
    ).join('');

    const dmOptionsHtml = DREAMS_DM_MODELS.map(
      (m) =>
        `<option value="${escapeHtml(m.id)}"${m.id === this.selectedDm ? ' selected' : ''}>${escapeHtml(m.label)}</option>`,
    ).join('');

    const codeOptionsHtml = DREAMS_SIMULATION_CODES.map(
      (c) =>
        `<option value="${escapeHtml(c.id)}"${c.id === this.selectedCode ? ' selected' : ''}>${escapeHtml(c.label)}</option>`,
    ).join('');

    this.el.innerHTML = `
      <div class="dreams-hero-card" data-slot="dreams-overview">
        <div class="dreams-hero-head">
          <div>
            <div class="dreams-hero-title">The DREAMS Project (Globus Data Access)</div>
            <div class="dreams-hero-sub">
              DaRk mattEr and Astrophysics with Machine learning and Simulations: cosmological zoom-ins and boxes across alternative dark matter physics and hydrodynamical codes.
            </div>
          </div>
          <div class="dreams-links-row">
            <a
              class="mini-pill-btn dreams-ext-link"
              href="${escapeHtml(DREAMS_DATA_ACCESS_URL)}"
              target="_blank"
              rel="noopener noreferrer"
              data-slot="dreams-docs-link"
              data-tip="Open official DREAMS ReadTheDocs Globus data access request form and documentation"
            >Globus Request &amp; Docs</a>
            <a
              class="mini-pill-btn dreams-ext-link"
              href="${escapeHtml(DREAMS_MASS_VARIED_ARXIV_URL)}"
              target="_blank"
              rel="noopener noreferrer"
              data-slot="dreams-arxiv-link"
              data-tip="Open Garcia, Torrey et al. 2026 Mass-Varied Suite paper on arXiv"
            >arXiv:2612.02576</a>
          </div>
        </div>

        <div class="dreams-meta-grid">
          <div class="dreams-meta-row">
            <span class="dreams-meta-label">DM Models</span>
            <div class="dreams-chip-list">${dmChipsHtml}</div>
          </div>
          <div class="dreams-meta-row">
            <span class="dreams-meta-label">Sim Codes</span>
            <div class="dreams-chip-list">${codeChipsHtml}</div>
          </div>
        </div>

        <div class="dreams-featured-suite" data-slot="dreams-mass-varied-banner">
          <span class="dreams-featured-tag">Featured Suite</span>
          <span>
            <strong>Mass-Varied Suite</strong> (${escapeHtml(DREAMS_MASS_VARIED_CITATION)}): spans dwarf-to-group halos with joint cosmological and baryonic feedback parameter sweeps.
          </span>
        </div>
      </div>

      <div class="dreams-builder-card" data-slot="dreams-globus-builder">
        <div class="dreams-builder-head">
          <div class="dreams-builder-title">Interactive Globus Transfer Command Builder</div>
          <span class="sim-region-summary-badge mono" data-slot="dreams-plan-source">Offline Plan</span>
        </div>

        <div class="dreams-builder-controls">
          <label class="dreams-field">
            <span class="dreams-field-label">Suite</span>
            <select class="studio-input dreams-select" data-slot="dreams-suite-select" aria-label="DREAMS simulation suite">
              ${suiteOptionsHtml}
            </select>
          </label>
          <label class="dreams-field">
            <span class="dreams-field-label">DM Model</span>
            <select class="studio-input dreams-select" data-slot="dreams-dm-select" aria-label="DREAMS dark matter model">
              ${dmOptionsHtml}
            </select>
          </label>
          <label class="dreams-field">
            <span class="dreams-field-label">Simulation Code</span>
            <select class="studio-input dreams-select" data-slot="dreams-code-select" aria-label="DREAMS simulation code">
              ${codeOptionsHtml}
            </select>
          </label>
        </div>

        <div class="dreams-dest-row">
          <label class="dreams-field dreams-field-grow">
            <span class="dreams-field-label">Local Destination Path</span>
            <input
              type="text"
              class="studio-input mono"
              data-slot="dreams-dest-input"
              aria-label="Local destination directory for Globus transfer"
              value="${escapeHtml(defaultLocalDestination(this.selectedSuite, this.selectedDm))}"
              placeholder="~/dreams-data/mass_varied/cdm/"
            />
          </label>
          <button
            type="button"
            class="primary-btn dreams-generate-btn"
            data-action="dreams-generate-plan"
            data-tip="Generate sanitized Globus CLI transfer command via backend API or deterministic offline builder"
          >Generate Plan</button>
        </div>

        <div class="dreams-warnings" data-slot="dreams-warnings" role="status" aria-live="polite" hidden></div>

        <div class="dreams-cmd-box">
          <pre class="mono dreams-cmd-pre" data-slot="dreams-cmd-output"></pre>
          <div class="dreams-cmd-actions">
            <button
              type="button"
              class="mini-pill-btn"
              data-action="dreams-copy-cmd"
              data-tip="Copy sanitized Globus transfer command to clipboard"
            >${iconSvg('file', 12)} <span>Copy Command</span></button>
            <button
              type="button"
              class="mini-pill-btn"
              data-action="dreams-open-local"
              data-tip="Switch to Local Files tab and prefill this destination path"
            >${iconSvg('folder', 12)} <span>Open Folder in Local Files</span></button>
          </div>
        </div>
      </div>

      <div class="dreams-compat-note" data-slot="dreams-importer-note">
        <strong>Direct HaloSight Compatibility:</strong> Downloaded DREAMS IllustrisTNG/Arepo snapshots
        (<code class="mono">snap_*.hdf5</code>, <code class="mono">fof_subhalo_tab_*.hdf5</code>)
        and <code class="mono">RAMSES</code> snapshots open directly in HaloSight's
        <strong>Local Files / Universal Importer</strong> and <strong>Supplementary Catalogs</strong> tabs with zero format conversion.
      </div>

      <div class="mono hdf5-feedback" data-slot="dreams-feedback" role="status" aria-live="polite"></div>
    `;

    this.suiteSelect = this.el.querySelector('[data-slot="dreams-suite-select"]')!;
    this.dmSelect = this.el.querySelector('[data-slot="dreams-dm-select"]')!;
    this.codeSelect = this.el.querySelector('[data-slot="dreams-code-select"]')!;
    this.destInput = this.el.querySelector('[data-slot="dreams-dest-input"]')!;
    this.commandOutputEl = this.el.querySelector('[data-slot="dreams-cmd-output"]')!;
    this.sourceBadgeEl = this.el.querySelector('[data-slot="dreams-plan-source"]')!;
    this.warningsEl = this.el.querySelector('[data-slot="dreams-warnings"]')!;
    this.copyBtn = this.el.querySelector('[data-action="dreams-copy-cmd"]')!;
    this.feedbackEl = this.el.querySelector('[data-slot="dreams-feedback"]')!;
  }

  private bindEvents(): void {
    this.suiteSelect.addEventListener('change', () => {
      this.selectedSuite = this.suiteSelect.value as DreamsSuiteId;
      if (!this.customDestTouched) {
        this.destInput.value = defaultLocalDestination(this.selectedSuite, this.selectedDm);
      }
      uisfx.play('click');
      void this.refreshPlan(false);
    });

    this.dmSelect.addEventListener('change', () => {
      this.selectedDm = this.dmSelect.value as DreamsDmModelId;
      if (!this.customDestTouched) {
        this.destInput.value = defaultLocalDestination(this.selectedSuite, this.selectedDm);
      }
      uisfx.play('click');
      void this.refreshPlan(false);
    });

    this.codeSelect.addEventListener('change', () => {
      this.selectedCode = this.codeSelect.value as DreamsCodeId;
      uisfx.play('click');
      void this.refreshPlan(false);
    });

    this.destInput.addEventListener('input', () => {
      this.customDestTouched = true;
      void this.refreshPlan(false);
    });

    this.el.querySelector('[data-action="dreams-generate-plan"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.refreshPlan(true);
    });

    this.copyBtn.addEventListener('click', async () => {
      uisfx.play('click');
      const cmd = this.lastPlan.globus_command;
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(cmd);
        }
        this.feedbackEl.textContent = 'Copied sanitized Globus transfer command to clipboard.';
        this.feedbackEl.classList.remove('is-error');
      } catch {
        this.feedbackEl.textContent = 'Copy unavailable in this browser context; select the command above.';
        this.feedbackEl.classList.add('is-error');
      }
    });

    this.el.querySelector('[data-action="dreams-open-local"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.opts.onOpenLocalDestination?.(this.lastPlan.local_destination);
    });
  }

  private applyPlanToDom(plan: DreamsGlobusPlanResponse): void {
    this.commandOutputEl.textContent = plan.globus_command;
    this.sourceBadgeEl.textContent = plan.source === 'api' ? 'API Plan' : 'Offline Plan';

    if (plan.warnings.length > 0) {
      this.warningsEl.hidden = false;
      this.warningsEl.textContent = plan.warnings.join(' ');
    } else {
      this.warningsEl.hidden = true;
      this.warningsEl.textContent = '';
    }
  }
}
