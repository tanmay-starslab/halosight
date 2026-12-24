/**
 * Modular "DREAMS Project (Globus)" tab mounted inside `Hdf5Modal`.
 *
 * Links the DREAMS Globus docs and the Mass-Varied paper (arXiv:2612.02576) and assembles a
 * `globus transfer` command from collection IDs and paths the user copies from those docs.
 * HaloSight hosts no DREAMS snapshots (the CGM tab shows derived products of 12 galaxies); access to the snapshots is granted per user.
 */

import {
  DREAMS_DATA_ACCESS_URL,
  DREAMS_DM_MODELS,
  DREAMS_MASS_VARIED_ARXIV_URL,
  DREAMS_MASS_VARIED_CITATION,
  DREAMS_SIMULATION_CODES,
  DREAMS_SUITES,
  buildOfflineGlobusPlan,
  normalizeCode,
  normalizeDmModel,
  normalizeSuite,
  requestDreamsGlobusPlan,
  type DreamsCodeId,
  type DreamsDmModelId,
  type DreamsGlobusPlanRequest,
  type DreamsGlobusPlanResponse,
  type DreamsSuiteId,
} from '../lib/dreamsProject';
import { sanitizeApiErrorText } from '../api/coreClient';
import { consumeEscapeEvent, hasOpenModalOverlay } from '../lib/modalOverlayGuard';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

let nextDreamsInstanceId = 0;

export interface DreamsProjectTabOptions {
  onOpenLocalDestination?: (localPath: string) => void;
  onBrowseLocalFiles?: (localPath?: string) => void;
  onShowHosted?: () => void;
  fetchImpl?: typeof fetch;
}

export class DreamsProjectTab {
  readonly el: HTMLElement;
  private readonly opts: DreamsProjectTabOptions;

  private selectedSuite: DreamsSuiteId = 'mass_varied';
  private selectedDm: DreamsDmModelId = 'cdm';
  private selectedCode: DreamsCodeId = 'illustristng_arepo';
  private planReqSeq = 0;
  private planAbort: AbortController | null = null;
  private destroyed = false;
  private lastPlan: DreamsGlobusPlanResponse;
  private readonly infoPopoverId: string;
  private readonly onDocClickBound: (ev: MouseEvent) => void;
  private readonly onDocKeyDownBound: (ev: KeyboardEvent) => void;

  private suiteSelect!: HTMLSelectElement;
  private dmSelect!: HTMLSelectElement;
  private codeSelect!: HTMLSelectElement;
  private destInput!: HTMLInputElement;
  private sourceEpInput!: HTMLInputElement;
  private sourcePathInput!: HTMLInputElement;
  private localEpInput!: HTMLInputElement;
  private openBtn!: HTMLButtonElement;
  private openLocalFolderBtn!: HTMLButtonElement;
  private infoBtn!: HTMLButtonElement;
  private infoPopoverEl!: HTMLElement;
  private commandOutputEl!: HTMLElement;
  private sourceBadgeEl!: HTMLElement;
  private warningsEl!: HTMLElement;
  private copyBtn!: HTMLButtonElement;
  private feedbackEl!: HTMLElement;

  constructor(opts: DreamsProjectTabOptions = {}) {
    this.opts = opts;
    this.infoPopoverId = `dreams-info-popover-${++nextDreamsInstanceId}`;
    this.el = document.createElement('div');
    this.el.className = 'sim-pane dreams-pane';
    this.el.setAttribute('data-sim-pane', 'dreams');
    this.el.hidden = true;

    this.lastPlan = buildOfflineGlobusPlan(this.readRequest());

    this.onDocClickBound = (ev: MouseEvent) => {
      if (this.destroyed || !this.infoPopoverEl || this.infoPopoverEl.hidden) return;
      const target = ev.target as Node | null;
      if (target && (this.infoPopoverEl.contains(target) || this.infoBtn?.contains(target))) {
        return;
      }
      this.closeInfoPopover();
    };
    this.onDocKeyDownBound = (ev: KeyboardEvent) => {
      if (
        this.destroyed ||
        ev.key !== 'Escape' ||
        ev.defaultPrevented ||
        !this.isPopoverVisibleForInteraction() ||
        hasOpenModalOverlay(this.getOwnOverlayScope())
      ) {
        return;
      }
      consumeEscapeEvent(ev);
      this.closeInfoPopover();
      this.infoBtn?.focus();
    };

    this.render();
    this.bindEvents();
    this.applyPlanToDom(this.lastPlan);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.planReqSeq += 1;
    this.planAbort?.abort();
    this.planAbort = null;
    if (typeof document !== 'undefined') {
      document.removeEventListener('click', this.onDocClickBound);
      document.removeEventListener('keydown', this.onDocKeyDownBound);
    }
  }

  focusPrimaryInput(): void {
    if (this.destroyed) return;
    this.sourceEpInput?.focus();
  }

  getLastPlan(): DreamsGlobusPlanResponse {
    return this.lastPlan;
  }

  closeInfoPopover(): void {
    if (!this.infoPopoverEl || this.infoPopoverEl.hidden) return;
    this.infoPopoverEl.hidden = true;
    this.infoBtn?.setAttribute('aria-expanded', 'false');
  }

  dismissInfoPopover(): boolean {
    if (!this.isPopoverVisibleForInteraction()) return false;
    if (hasOpenModalOverlay(this.getOwnOverlayScope())) return false;
    this.closeInfoPopover();
    this.infoBtn?.focus();
    return true;
  }

  private getOwnOverlayScope(): HTMLElement | null {
    const backdrop = this.el.closest<HTMLElement>(
      '.modal-backdrop, .vo-backdrop, .ion-zoom-backdrop, .palette-backdrop, .obs2d-ds9-overlay',
    );
    if (backdrop) return backdrop;
    const dialog = this.el.closest<HTMLElement>('[role="dialog"]');
    return dialog?.getAttribute('aria-modal') === 'true' ? dialog : null;
  }

  private isPopoverVisibleForInteraction(): boolean {
    if (this.destroyed || !this.infoPopoverEl || this.infoPopoverEl.hidden) return false;
    if (!this.el.isConnected) return false;
    const scope = this.getOwnOverlayScope();
    if (scope) {
      if (this.el.hidden) return false;
      if (scope.hidden || scope.getAttribute('aria-hidden') === 'true') return false;
      if (scope.classList.contains('modal-backdrop') && !scope.classList.contains('open')) return false;
    }
    return true;
  }

  private sanitizeDisplayText(raw: string): string {
    return sanitizeApiErrorText(raw);
  }

  private readRequest(): DreamsGlobusPlanRequest {
    const v = (el: HTMLInputElement | undefined) => el?.value ?? '';
    return {
      dm_model: this.selectedDm,
      suite: this.selectedSuite,
      code: this.selectedCode,
      local_destination: v(this.destInput),
      source_endpoint: v(this.sourceEpInput),
      source_path: v(this.sourcePathInput),
      local_endpoint: v(this.localEpInput),
    };
  }

  /** Re-checks in the browser; with `useApi` also asks the server and reports why if it cannot. */
  async refreshPlan(useApi = true): Promise<DreamsGlobusPlanResponse> {
    if (this.destroyed) return this.lastPlan;
    const seq = ++this.planReqSeq;
    this.planAbort?.abort();
    this.planAbort = null;
    const req = this.readRequest();
    const immediate = buildOfflineGlobusPlan(req);
    this.lastPlan = immediate;
    this.applyPlanToDom(immediate);
    if (!useApi) return immediate;

    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    this.planAbort = ctrl;
    const baseFetch = this.opts.fetchImpl ?? fetch;
    const fetchWithAbort: typeof fetch = (input, init) =>
      ctrl ? baseFetch(input, { ...init, signal: init?.signal ?? ctrl.signal }) : baseFetch(input, init);

    let resolved: DreamsGlobusPlanResponse;
    try {
      resolved = await requestDreamsGlobusPlan(req, fetchWithAbort);
    } catch (err) {
      const detail = this.sanitizeDisplayText(err instanceof Error ? err.message : String(err));
      resolved = {
        ...immediate,
        notice: detail ? `Server check failed: ${detail}` : 'Server not reachable.',
      };
    } finally {
      if (this.planAbort === ctrl) this.planAbort = null;
    }
    if (!this.destroyed && seq === this.planReqSeq) {
      this.lastPlan = resolved;
      this.applyPlanToDom(resolved);
    }
    return resolved;
  }

  private render(): void {
    const opt = (id: string, label: string, sel: string) =>
      `<option value="${escapeHtml(id)}"${id === sel ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    const suiteOptionsHtml = DREAMS_SUITES.map((s) => opt(s.id, s.label, this.selectedSuite)).join('');
    const dmOptionsHtml = DREAMS_DM_MODELS.map((m) => opt(m.id, m.label, this.selectedDm)).join('');
    const codeOptionsHtml = DREAMS_SIMULATION_CODES.map((c) => opt(c.id, c.label, this.selectedCode)).join('');
    const field = (label: string, slot: string, placeholder: string, grow = false) => `
          <label class="dreams-field${grow ? ' dreams-field-grow' : ''}">
            <span class="dreams-field-label">${escapeHtml(label)}</span>
            <input type="text" class="studio-input mono" data-slot="${escapeHtml(slot)}" aria-label="${escapeHtml(label)}" placeholder="${escapeHtml(placeholder)}" autocomplete="off" spellcheck="false" />
          </label>`;

    this.el.innerHTML = `
      <div class="dreams-hero-card" data-slot="dreams-overview">
        <div class="dreams-hero-head">
          <div class="dreams-hero-title-row">
            <div class="dreams-hero-title">DREAMS Project</div>
            <div class="tng-info-wrap">
              <button type="button" class="tng-info-btn" data-action="dreams-info" aria-label="About DREAMS data access" aria-expanded="false" aria-controls="${escapeHtml(this.infoPopoverId)}">i</button>
              <div id="${escapeHtml(this.infoPopoverId)}" class="tng-info-popover" data-slot="dreams-info-popover" role="region" aria-label="About DREAMS data access" hidden>
                Dark matter models: ${escapeHtml(DREAMS_DM_MODELS.map((m) => m.label).join(', '))}. Codes: ${escapeHtml(DREAMS_SIMULATION_CODES.map((c) => c.label).join(', '))}. Mass-Varied Suite: ${escapeHtml(DREAMS_MASS_VARIED_CITATION)}. The snapshots are not public: access is granted per user through the DREAMS Globus collection, and HaloSight hosts no DREAMS snapshots (the CGM tab shows derived products of 12 galaxies). The collection endpoint ID and paths come from the DREAMS documentation. Downloaded snap_*.hdf5, fof_subhalo_tab_*.hdf5 and RAMSES outputs open in Local Files.
              </div>
            </div>
          </div>
          <div class="dreams-links-row">
            <a class="mini-pill-btn dreams-ext-link" href="${escapeHtml(DREAMS_DATA_ACCESS_URL)}" target="_blank" rel="noopener noreferrer" data-slot="dreams-docs-link" data-tooltip="DREAMS data access documentation">Data access</a>
            <a class="mini-pill-btn dreams-ext-link" href="${escapeHtml(DREAMS_MASS_VARIED_ARXIV_URL)}" target="_blank" rel="noopener noreferrer" data-slot="dreams-arxiv-link" data-tooltip="Garcia, Torrey et al. 2026, Mass-Varied Suite">arXiv:2612.02576</a>
          </div>
        </div>
        <div class="dreams-access-notice" data-slot="dreams-access-notice">
          Snapshots need per-user Globus access. HaloSight hosts derived products of 12 galaxies in the CGM tab, not the snapshots.
        </div>
        <div class="dreams-local-row">
          <button
            type="button"
            class="mini-pill-btn dreams-open-local-folder-btn"
            data-action="dreams-open-local-folder"
            data-tooltip="Switch to Local Files to open downloaded DREAMS HDF5 snapshots (snap_*.hdf5, .cgs1) or RAMSES outputs (output_*/info_*.txt)"
          >${iconSvg('folder', 13)} <span>Open Local DREAMS Folder</span></button>
          <button type="button" class="mini-pill-btn" data-action="dreams-show-hosted" data-tooltip="Lists the hosted DREAMS galaxies in the CGM tab">Show the 12 galaxies</button>
          <span class="dreams-local-hint mono">Local Files: snap_*.hdf5, .cgs1, RAMSES output_*/info_*.txt</span>
        </div>
      </div>

      <div class="dreams-builder-card" data-slot="dreams-globus-builder">
        <div class="dreams-builder-head">
          <div class="dreams-builder-title">Globus transfer</div>
          <span class="sim-region-summary-badge mono" data-slot="dreams-plan-source">Checked locally</span>
        </div>

        <div class="dreams-builder-controls">
          <label class="dreams-field"><span class="dreams-field-label">Suite</span>
            <select class="studio-input dreams-select" data-slot="dreams-suite-select" aria-label="DREAMS simulation suite">${suiteOptionsHtml}</select></label>
          <label class="dreams-field"><span class="dreams-field-label">DM model</span>
            <select class="studio-input dreams-select" data-slot="dreams-dm-select" aria-label="DREAMS dark matter model">${dmOptionsHtml}</select></label>
          <label class="dreams-field"><span class="dreams-field-label">Code</span>
            <select class="studio-input dreams-select" data-slot="dreams-code-select" aria-label="DREAMS simulation code">${codeOptionsHtml}</select></label>
        </div>

        <div class="dreams-builder-controls">
          ${field('Collection endpoint ID', 'dreams-src-ep', 'from the DREAMS docs')}
          ${field('Collection path', 'dreams-src-path', '/path/from/the/docs/')}
          ${field('Your endpoint ID', 'dreams-dst-ep', 'your Globus endpoint')}
        </div>

        <div class="dreams-dest-row">
          ${field('Local folder', 'dreams-dest-input', '/scratch/you/dreams', true)}
          <button type="button" class="primary-btn dreams-generate-btn" data-action="dreams-generate-plan" data-tooltip="Validate the folder with the HaloSight server">Check</button>
        </div>

        <div class="dreams-warnings" data-slot="dreams-warnings" role="status" aria-live="polite" hidden></div>

        <div class="dreams-cmd-box">
          <pre class="mono dreams-cmd-pre" data-slot="dreams-cmd-output" tabindex="0" aria-label="Globus transfer command"></pre>
          <div class="dreams-cmd-actions">
            <button type="button" class="mini-pill-btn" data-action="dreams-copy-cmd" data-tooltip="Copy command" disabled>${iconSvg('file', 12)} <span>Copy</span></button>
            <button type="button" class="mini-pill-btn" data-action="dreams-open-local" data-tooltip="Browse this folder in Local Files" disabled>${iconSvg('folder', 12)} <span>Open folder</span></button>
          </div>
        </div>
      </div>

      <div class="mono hdf5-feedback" data-slot="dreams-feedback" role="status" aria-live="polite"></div>
    `;

    const q = <T extends HTMLElement>(slot: string) => this.el.querySelector<T>(`[data-slot="${slot}"]`)!;
    this.suiteSelect = q('dreams-suite-select');
    this.dmSelect = q('dreams-dm-select');
    this.codeSelect = q('dreams-code-select');
    this.sourceEpInput = q('dreams-src-ep');
    this.sourcePathInput = q('dreams-src-path');
    this.localEpInput = q('dreams-dst-ep');
    this.destInput = q('dreams-dest-input');
    this.commandOutputEl = q('dreams-cmd-output');
    this.sourceBadgeEl = q('dreams-plan-source');
    this.warningsEl = q('dreams-warnings');
    this.copyBtn = this.el.querySelector('[data-action="dreams-copy-cmd"]')!;
    this.openBtn = this.el.querySelector('[data-action="dreams-open-local"]')!;
    this.openLocalFolderBtn = this.el.querySelector('[data-action="dreams-open-local-folder"]')!;
    this.feedbackEl = q('dreams-feedback');
    this.infoBtn = this.el.querySelector('[data-action="dreams-info"]')!;
    this.infoPopoverEl = q('dreams-info-popover');
  }

  private bindEvents(): void {
    this.suiteSelect.addEventListener('change', () => {
      if (this.destroyed) return;
      this.selectedSuite = normalizeSuite(this.suiteSelect.value);
      uisfx.play('click');
      void this.refreshPlan(false);
    });
    this.dmSelect.addEventListener('change', () => {
      if (this.destroyed) return;
      this.selectedDm = normalizeDmModel(this.dmSelect.value);
      uisfx.play('click');
      void this.refreshPlan(false);
    });
    this.codeSelect.addEventListener('change', () => {
      if (this.destroyed) return;
      this.selectedCode = normalizeCode(this.codeSelect.value, this.selectedSuite);
      uisfx.play('click');
      void this.refreshPlan(false);
    });
    for (const input of [this.sourceEpInput, this.sourcePathInput, this.localEpInput, this.destInput]) {
      input.addEventListener('input', () => {
        if (!this.destroyed) void this.refreshPlan(false);
      });
    }

    this.el.querySelector('[data-action="dreams-generate-plan"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('click');
      void this.refreshPlan(true);
    });

    this.infoBtn.addEventListener('click', (ev) => {
      if (this.destroyed) return;
      ev.stopPropagation();
      const nextHidden = !this.infoPopoverEl.hidden;
      this.infoPopoverEl.hidden = nextHidden;
      this.infoBtn.setAttribute('aria-expanded', String(!nextHidden));
    });
    this.infoPopoverEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
    });
    if (typeof document !== 'undefined') {
      document.addEventListener('click', this.onDocClickBound);
      document.addEventListener('keydown', this.onDocKeyDownBound);
    }

    this.copyBtn.addEventListener('click', async () => {
      if (this.destroyed) return;
      uisfx.play('click');
      const cmd = this.lastPlan.globus_command;
      if (!cmd) return;
      try {
        if (
          typeof navigator === 'undefined' ||
          !navigator.clipboard ||
          typeof navigator.clipboard.writeText !== 'function'
        ) {
          throw new Error('clipboard unavailable');
        }
        await navigator.clipboard.writeText(cmd);
        if (this.destroyed) return;
        this.feedbackEl.textContent = 'Copied.';
        this.feedbackEl.classList.remove('is-error');
        this.feedbackEl.setAttribute('role', 'status');
        this.feedbackEl.setAttribute('aria-live', 'polite');
      } catch {
        if (this.destroyed) return;
        this.feedbackEl.textContent = 'Copy failed. Select the command and copy it by hand.';
        this.feedbackEl.classList.add('is-error');
        this.feedbackEl.setAttribute('role', 'alert');
        this.feedbackEl.setAttribute('aria-live', 'assertive');
      }
    });

    this.openBtn.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('click');
      if (this.lastPlan.local_destination) this.opts.onOpenLocalDestination?.(this.lastPlan.local_destination);
    });

    this.el.querySelector('[data-action="dreams-show-hosted"]')?.addEventListener('click', () => {
      if (!this.destroyed) this.opts.onShowHosted?.();
    });

    this.openLocalFolderBtn.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('click');
      const localPath = this.lastPlan.local_destination || undefined;
      if (this.opts.onBrowseLocalFiles) {
        this.opts.onBrowseLocalFiles(localPath);
      } else {
        this.opts.onOpenLocalDestination?.(localPath ?? '');
      }
    });
  }

  private applyPlanToDom(plan: DreamsGlobusPlanResponse): void {
    if (this.destroyed) return;
    const missing = Array.isArray(plan?.missing) ? plan.missing : [];
    const cmd = typeof plan?.globus_command === 'string' ? plan.globus_command : '';
    const localDest = typeof plan?.local_destination === 'string' ? plan.local_destination : '';
    this.commandOutputEl.textContent = cmd || `Needed: ${missing.join(', ')}`;
    this.copyBtn.disabled = !cmd;
    this.openBtn.disabled = !localDest;
    this.sourceBadgeEl.textContent = plan?.source === 'api' ? 'Checked by server' : 'Checked locally';

    const warnings = Array.isArray(plan?.warnings) ? plan.warnings : [];
    const notice = typeof plan?.notice === 'string' && plan.notice.trim() ? [plan.notice] : [];
    const lines = [...warnings, ...notice]
      .filter((line): line is string => typeof line === 'string')
      .map((line) => this.sanitizeDisplayText(line))
      .filter(Boolean);
    this.warningsEl.hidden = lines.length === 0;
    this.warningsEl.textContent = lines.join(' ');
  }
}
