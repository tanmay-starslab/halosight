import '../styles/enzo-grackle-toolkit-modal.css';
import { API_BASE } from '../api/client';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { store } from '../state/store';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  McmcSimRealToolsBar,
  type UploadedDatasetInspection,
} from '../lib/mcmcSimRealTools';
export type EnzoGracklePresetId =
  | 'pop3_minihalo'
  | 'dcbh_lw_halo'
  | 'first_galaxy_enriched'
  | 'cgm_milky_way_amr'
  | 'cluster_cool_core';

export type EnzoGrackleTabId = 'cooling' | 'collapse' | 'amr' | 'lab';

export interface PrimordialSpeciesFractions {
  x_e: number;
  x_hi: number;
  x_hii: number;
  x_hei: number;
  x_heii: number;
  x_heiii: number;
  x_hm: number;
  x_h2: number;
  x_h2p: number;
  mu: number;
  gamma_eff: number;
}

export interface CoolingCurvePoint {
  temperature_k: number;
  log10_t_k: number;
  lambda_h_he_atomic: number;
  lambda_h2: number;
  lambda_compton: number;
  lambda_metals: number;
  lambda_total: number;
  gamma_heating: number;
  lambda_net: number;
  t_cool_myr: number;
  mu: number;
  x_h2: number;
  x_e: number;
}

export interface CollapseTrackPoint {
  log10_nh_cm3: number;
  nh_cm3: number;
  temperature_k: number;
  h2_fraction: number;
  e_fraction: number;
  mu: number;
  jeans_mass_msun: number;
  jeans_length_pc: number;
  t_ff_myr: number;
  t_cool_myr: number;
  cool_to_ff_ratio: number;
  dominant_coolant: string;
}

export interface AmrLevelDiagnostic {
  level: number;
  effective_grid_dim: number;
  dx_comoving_kpc: number;
  dx_physical_pc: number;
  overdensity_threshold: number;
  baryon_nh_cm3: number;
  jeans_cells_at_ref_t: number;
  truelove_safe: boolean;
  target_jeans_met: boolean;
  cfl_dt_kyr: number;
}

export interface EnzoGrackleSummary {
  t_cmb_k: number;
  reference_mu: number;
  reference_lambda_total: number;
  reference_gamma_heating: number;
  reference_lambda_net: number;
  reference_t_cool_myr: number;
  reference_t_ff_myr: number;
  reference_jeans_mass_msun: number;
  reference_jeans_length_pc: number;
  collapse_t_min_k: number;
  collapse_loiter_nh_cm3: number;
  collapse_loiter_jeans_mass_msun: number;
  collapse_regime: string;
  finest_dx_physical_pc: number;
  root_dm_mass_msun: number;
  root_baryon_mass_msun: number;
  dynamic_range: number;
  truelove_safe_levels: number;
}

export interface EnzoGrackleResponse {
  preset_id: string | null;
  preset_label: string;
  run_name: string;
  redshift: number;
  log10_z_solar: number;
  log10_nh_cm3: number;
  temperature_k: number;
  j21_lw: number;
  uv_background: boolean;
  primordial_chemistry: number;
  metal_cooling: boolean;
  species_at_ref: PrimordialSpeciesFractions;
  summary: EnzoGrackleSummary;
  cooling_curve: CoolingCurvePoint[];
  collapse_track: CollapseTrackPoint[];
  amr_levels: AmrLevelDiagnostic[];
  enzo_param: string;
  run_grackle_py: string;
  bibtex: string;
}

export interface EnzoGrackleEngineStatus {
  toolkit: string;
  native_engine: string;
  native_available: boolean;
  enzo_available: boolean;
  enzo_version: string | null;
  pygrackle_available: boolean;
  pygrackle_version: string | null;
  yt_available: boolean;
  yt_version: string | null;
  external_bridge_ready: boolean;
  install_command: string;
  mode: string;
}

export interface EnzoGrackleToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

export interface EnzoGrackleOpenOptions {
  presetId?: string | null;
}

export interface EnzoGrackleParams {
  preset: EnzoGracklePresetId | null;
  runName: string;
  redshift: number;
  log10ZSolar: number;
  log10NhCm3: number;
  temperatureK: number;
  j21Lw: number;
  uvBackground: boolean;
  primordialChemistry: number;
  metalCooling: boolean;
  boxSizeMpcH: number;
  rootGridDim: number;
  maxAmrLevel: number;
  jeansRefinementCells: number;
  overdensityRefineFactor: number;
  hubbleH: number;
  omegaM: number;
  omegaB: number;
}

export const ENZO_PRESET_DEFAULTS: Record<EnzoGracklePresetId, EnzoGrackleParams> = {
  pop3_minihalo: {
    preset: 'pop3_minihalo',
    runName: 'pop3_minihalo_z20',
    redshift: 20.0,
    log10ZSolar: -6.0,
    log10NhCm3: 3.0,
    temperatureK: 1000,
    j21Lw: 0.0,
    uvBackground: false,
    primordialChemistry: 2,
    metalCooling: false,
    boxSizeMpcH: 0.3,
    rootGridDim: 128,
    maxAmrLevel: 18,
    jeansRefinementCells: 16,
    overdensityRefineFactor: 4.0,
    hubbleH: 0.6774,
    omegaM: 0.3089,
    omegaB: 0.0486,
  },
  dcbh_lw_halo: {
    preset: 'dcbh_lw_halo',
    runName: 'dcbh_atomic_halo_z15',
    redshift: 15.0,
    log10ZSolar: -6.0,
    log10NhCm3: 3.0,
    temperatureK: 8000,
    j21Lw: 1000.0,
    uvBackground: false,
    primordialChemistry: 2,
    metalCooling: false,
    boxSizeMpcH: 1.0,
    rootGridDim: 128,
    maxAmrLevel: 16,
    jeansRefinementCells: 16,
    overdensityRefineFactor: 4.0,
    hubbleH: 0.6774,
    omegaM: 0.3089,
    omegaB: 0.0486,
  },
  first_galaxy_enriched: {
    preset: 'first_galaxy_enriched',
    runName: 'first_galaxy_z10',
    redshift: 10.0,
    log10ZSolar: -2.0,
    log10NhCm3: 1.0,
    temperatureK: 2000,
    j21Lw: 1.0,
    uvBackground: true,
    primordialChemistry: 2,
    metalCooling: true,
    boxSizeMpcH: 2.0,
    rootGridDim: 128,
    maxAmrLevel: 14,
    jeansRefinementCells: 8,
    overdensityRefineFactor: 4.0,
    hubbleH: 0.6774,
    omegaM: 0.3089,
    omegaB: 0.0486,
  },
  cgm_milky_way_amr: {
    preset: 'cgm_milky_way_amr',
    runName: 'mw_cgm_zoom_z0p2',
    redshift: 0.2,
    log10ZSolar: -0.52,
    log10NhCm3: -3.0,
    temperatureK: 30000,
    j21Lw: 0.0,
    uvBackground: true,
    primordialChemistry: 1,
    metalCooling: true,
    boxSizeMpcH: 40.0,
    rootGridDim: 256,
    maxAmrLevel: 10,
    jeansRefinementCells: 4,
    overdensityRefineFactor: 8.0,
    hubbleH: 0.6774,
    omegaM: 0.3089,
    omegaB: 0.0486,
  },
  cluster_cool_core: {
    preset: 'cluster_cool_core',
    runName: 'cluster_cool_core_z0',
    redshift: 0.0,
    log10ZSolar: -0.3,
    log10NhCm3: -1.5,
    temperatureK: 2e7,
    j21Lw: 0.0,
    uvBackground: true,
    primordialChemistry: 1,
    metalCooling: true,
    boxSizeMpcH: 100.0,
    rootGridDim: 256,
    maxAmrLevel: 8,
    jeansRefinementCells: 4,
    overdensityRefineFactor: 8.0,
    hubbleH: 0.6774,
    omegaM: 0.3089,
    omegaB: 0.0486,
  },
};

export function resolveEnzoPresetId(raw: string | null | undefined): EnzoGracklePresetId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  if (key in ENZO_PRESET_DEFAULTS) {
    return key as EnzoGracklePresetId;
  }
  const aliases: Record<string, EnzoGracklePresetId> = {
    pop3: 'pop3_minihalo',
    minihalo: 'pop3_minihalo',
    dcbh: 'dcbh_lw_halo',
    first_galaxy: 'first_galaxy_enriched',
    mw_cgm: 'cgm_milky_way_amr',
    cluster: 'cluster_cool_core',
  };
  return aliases[key] ?? null;
}


interface PlotPalette {
  bg: string;
  grid: string;
  border: string;
  text: string;
  textMuted: string;
  total: string;
  atomic: string;
  h2: string;
  compton: string;
  metals: string;
  heating: string;
  accent: string;
  cmbFloor: string;
}

function getPlotPalette(): PlotPalette {
  const isLight = store.get().theme === 'light';
  if (isLight) {
    return {
      bg: '#fcfcf9',
      grid: 'rgba(17, 19, 24, 0.11)',
      border: 'rgba(17, 19, 24, 0.24)',
      text: '#111318',
      textMuted: '#4b515e',
      total: '#111318',
      atomic: '#1d4ed8',
      h2: '#047857',
      compton: '#0891b2',
      metals: '#c2410c',
      heating: '#9333ea',
      accent: '#0369a1',
      cmbFloor: '#b91c1c',
    };
  }
  return {
    bg: '#0c0d12',
    grid: 'rgba(255, 255, 255, 0.09)',
    border: 'rgba(255, 255, 255, 0.22)',
    text: '#f4f5f7',
    textMuted: '#a1a8b8',
    total: '#f8fafc',
    atomic: '#60a5fa',
    h2: '#34d399',
    compton: '#22d3ee',
    metals: '#fb923c',
    heating: '#c084fc',
    accent: '#38bdf8',
    cmbFloor: '#f87171',
  };
}

function toSuperscript(n: number): string {
  const map: Record<string, string> = {
    '-': '⁻',
    '0': '⁰',
    '1': '¹',
    '2': '²',
    '3': '³',
    '4': '⁴',
    '5': '⁵',
    '6': '⁶',
    '7': '⁷',
    '8': '⁸',
    '9': '⁹',
  };
  return String(n)
    .split('')
    .map((ch) => map[ch] ?? ch)
    .join('');
}

export function fmtSciHtml(val: number, digits = 2): string {
  if (!Number.isFinite(val) || val === 0) return '0';
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);
  const exp = Math.floor(Math.log10(abs));
  const mant = abs / Math.pow(10, exp);
  return `${sign}${mant.toFixed(digits)} × 10<sup>${exp}</sup>`;
}

export function fmtFinite(val: number, digits = 2, suffix = ''): string {
  if (!Number.isFinite(val)) return '--';
  return suffix ? `${val.toFixed(digits)} ${suffix}` : val.toFixed(digits);
}

export function fmtLengthPc(pc: number): string {
  if (!Number.isFinite(pc) || pc <= 0) return '--';
  if (pc >= 1e6) return `${(pc / 1e6).toFixed(2)} Mpc`;
  if (pc >= 1e3) return `${(pc / 1e3).toFixed(2)} kpc`;
  if (pc >= 1) return `${pc.toFixed(2)} pc`;
  if (pc >= 1e-3) return `${(pc * 1e3).toFixed(2)} mpc`;
  const au = pc * 206264.8;
  return `${au.toFixed(1)} AU`;
}

export class EnzoGrackleToolkitModal {
  readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private openFlag = false;
  private activeTab: EnzoGrackleTabId = 'cooling';
  private activeExportKind: 'enzo' | 'grackle' = 'enzo';
  private labView: LabView | null = null;
  private params: EnzoGrackleParams = { ...ENZO_PRESET_DEFAULTS.pop3_minihalo };
  private data: EnzoGrackleResponse | null = null;
  private lastUpload: UploadedDatasetInspection | null = null;
  private lastEnvReady: boolean | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;
  private runAbort: AbortController | null = null;
  private statusAbort: AbortController | null = null;
  private engineChecked = false;
  private previouslyFocused: HTMLElement | null = null;

  private dialogEl!: HTMLElement;
  private canvas!: HTMLCanvasElement;
  private statusEl!: HTMLElement;
  private provenancePillEl!: HTMLElement;
  private engineEl!: HTMLElement;
  private realToolsBar: McmcSimRealToolsBar | null = null;
  private kpiEl!: HTMLElement;
  private speciesBodyEl!: HTMLElement;
  private amrBodyEl!: HTMLElement;
  private exportPreEl!: HTMLPreElement;
  private tabButtons: HTMLButtonElement[] = [];
  private resizeObserver: ResizeObserver | null = null;
  private unsubscribeStore: (() => void) | null = null;
  private readonly boundKeydown: (e: KeyboardEvent) => void;

  constructor(private opts: EnzoGrackleToolkitModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop enzo-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.boundKeydown = (e: KeyboardEvent) => this.handleKeydown(e);
    this.renderShell();
    this.bindEvents();

    this.unsubscribeStore = store.subscribe((_state, changed) => {
      if (this.openFlag && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.drawActiveCanvas();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(openOpts?: EnzoGrackleOpenOptions): void {
    const requestedPreset = resolveEnzoPresetId(openOpts?.presetId);
    const shouldApplyPreset = requestedPreset !== null && this.params.preset !== requestedPreset;

    if (shouldApplyPreset && requestedPreset) {
      this.params = { ...ENZO_PRESET_DEFAULTS[requestedPreset] };
      this.syncInputsFromParams();
    }

    if (!this.openFlag) {
      const active = document.activeElement;
      this.previouslyFocused =
        active instanceof HTMLElement && active !== document.body ? active : null;
      this.openFlag = true;
      this.el.classList.add('open');
      this.el.setAttribute('aria-hidden', 'false');
      (this.focusTrap ??= new ModalFocusTrap(this.el)).activate({ focusFirst: false });
      document.addEventListener('keydown', this.boundKeydown);
      uisfx.play('popover-open');
      requestAnimationFrame(() => {
        if (!this.openFlag) return;
        this.dialogEl.focus();
      });
    }

    if (!this.engineChecked) {
      void this.checkEngineStatus(false);
    }
    void this.realToolsBar?.refreshEnvStatus();
    if (!this.data || shouldApplyPreset) {
      void this.runModel();
    } else {
      requestAnimationFrame(() => {
        if (!this.openFlag) return;
        this.drawActiveCanvas();
      });
    }
    if (this.activeTab === 'lab') {
      this.setActiveTab('lab');
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.disposeLabView();
    if (this.focusTrap) {
      this.focusTrap.deactivate({ restoreFocus: !opts?.silent });
    } else if (
      !opts?.silent &&
      this.previouslyFocused &&
      this.previouslyFocused !== document.body &&
      document.contains(this.previouslyFocused)
    ) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
    if (!this.openFlag) return;
    this.openFlag = false;
    this.reqSeq += 1;
    this.clearPendingTimersAndRequests();
    document.removeEventListener('keydown', this.boundKeydown);
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  destroy(): void {
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.close({ silent: true });
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;
    this.realToolsBar?.dispose();
    this.realToolsBar = null;
    this.el.remove();
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#enzo-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('enzo-grackle', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setActiveTab('cooling'),
      });
      void this.labView.load();
    }
    if (this.labView.el.parentElement !== host) {
      host.replaceChildren(this.labView.el);
    }
  }

  private disposeLabView(): void {
    this.labView?.destroy();
    this.labView = null;
  }

  private clearPendingTimersAndRequests(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.runAbort?.abort();
    this.runAbort = null;
    this.statusAbort?.abort();
    this.statusAbort = null;
  }

  private handleKeydown(e: KeyboardEvent): void {
    if (!this.openFlag) return;
    if (!e.defaultPrevented && e.key === 'Escape') {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  }

  private renderShell(): void {
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function' && document.head && !document.getElementById('cgs-enzo-grackle-responsive-styles')) {
      const style = document.createElement('style');
      style.id = 'cgs-enzo-grackle-responsive-styles';
      style.textContent = `
        .enzo-card button,
        .enzo-card select {
          min-height: 24px;
          min-width: 24px;
        }
        .enzo-body.enzo-body-lab {
          grid-template-columns: 1fr;
        }
        .enzo-body.enzo-body-lab .enzo-controls,
        .enzo-body.enzo-body-lab .enzo-kpi-strip,
        .enzo-body.enzo-body-lab .enzo-footer {
          display: none;
        }
        [data-theme="light"] .enzo-kpi,
        [data-theme="light"] .enzo-code-pre {
          background: var(--bg-surface, #f7f7f2);
          color: var(--text-primary, #111318);
          border-color: var(--border-hairline, rgba(17, 19, 24, 0.14));
        }
        @media (prefers-reduced-motion: reduce) {
          .enzo-card *,
          .enzo-card *::before,
          .enzo-card *::after {
            animation-duration: 0.01ms !important;
            animation-iteration-count: 1 !important;
            transition-duration: 0.01ms !important;
          }
        }
        @media (max-width: 1024px) {
          .enzo-amr-grid { grid-template-columns: 1fr !important; }
        }
        @media (max-width: 900px) {
          .enzo-body { grid-template-columns: 1fr !important; overflow-y: auto; }
          .enzo-controls { max-height: 320px; border-right: none !important; border-bottom: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.2)); }
          .enzo-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
        }
      `;
      document.head.appendChild(style);
    }
    this.el.innerHTML = `
      <div class="enzo-card" role="dialog" aria-modal="true" aria-label="Enzo and Grackle Cosmological AMR and Primordial Cooling" tabindex="-1">
        <header class="enzo-header">
          <div class="enzo-title-group">
            <span class="enzo-icon">${iconSvg('morph-web')}</span>
            <div>
              <h2>Enzo / Grackle AMR &amp; Primordial Cooling</h2>
              <span class="enzo-subtitle">Bryan et al. (2014), Smith et al. (2017)\u20039-Species Chemistry, Pop III Collapse, Block-AMR</span>
            </div>
          </div>
          <div class="enzo-header-actions">
            <span class="enzo-provenance-badge" data-role="provenance-pill" aria-live="polite" data-tooltip="Built-in analytical cooling and AMR preview; switches to Real Upstream when PyGrackle or yt executes">Analytical Preview</span>
            <button type="button" class="enzo-btn enzo-btn-primary" data-cursor="pointer" data-action="download-enzo">Export enzo.param</button>
            <button type="button" class="enzo-btn" data-cursor="pointer" data-action="download-grackle">Export run_grackle.py</button>
            <button type="button" class="enzo-btn" data-cursor="pointer" data-action="copy-bibtex">Copy BibTeX</button>
            <button type="button" class="enzo-close" data-cursor="pointer" data-action="close" aria-label="Close Enzo and Grackle">&times;</button>
          </div>
        </header>
        <div data-enzo-realtools-slot></div>

        <div class="enzo-body">
          <aside class="enzo-controls" aria-label="Enzo and Grackle Simulation Parameters">
            <div class="enzo-field">
              <label for="enzo-preset">Cosmological Preset</label>
              <select id="enzo-preset" data-cursor="pointer" data-param="preset">
                <option value="pop3_minihalo">Pop III Minihalo Collapse (z = 20)</option>
                <option value="dcbh_lw_halo">DCBH Atomic-Cooling Halo (z = 15)</option>
                <option value="first_galaxy_enriched">Enriched First Galaxy (z = 10)</option>
                <option value="cgm_milky_way_amr">Milky Way CGM Block-AMR (z = 0.2)</option>
                <option value="cluster_cool_core">Galaxy Cluster Cool Core (z = 0.0)</option>
                <option value="">Custom Parameters</option>
              </select>
            </div>

            <div class="enzo-field">
              <label for="enzo-run-name">Run Identifier</label>
              <input id="enzo-run-name" type="text" maxlength="48" value="pop3_minihalo_z20" data-param="runName" />
            </div>

            <div class="enzo-field">
              <label for="enzo-chem">Grackle Chemistry Network</label>
              <select id="enzo-chem" data-cursor="pointer" data-param="primordialChemistry">
                <option value="2">9-Species Primordial (H, He, H₂)</option>
                <option value="1">6-Species Atomic (H, He)</option>
              </select>
            </div>

            <div class="enzo-toggle-row">
              <label class="enzo-check" data-cursor="pointer">
                <input type="checkbox" id="enzo-metals" data-cursor="pointer" data-param="metalCooling" />
                <span>Metal Cooling</span>
              </label>
              <label class="enzo-check" data-cursor="pointer">
                <input type="checkbox" id="enzo-uvb" data-cursor="pointer" data-param="uvBackground" />
                <span>HM12 UV Background</span>
              </label>
            </div>

            <div class="enzo-slider-group">
              <div class="enzo-slider">
                <div class="enzo-slider-head">
                  <label for="enzo-z">Redshift <em>z</em></label>
                  <span data-val="redshift">20.0</span>
                </div>
                <input id="enzo-z" type="range" data-cursor="pointer" min="0" max="30" step="0.1" value="20" data-param="redshift" />
              </div>

              <div class="enzo-slider">
                <div class="enzo-slider-head">
                  <label for="enzo-logz">Metallicity log<sub>10</sub>(<em>Z</em> / <em>Z</em><sub>☉</sub>)</label>
                  <span data-val="log10ZSolar">-6.00</span>
                </div>
                <input id="enzo-logz" type="range" data-cursor="pointer" min="-6" max="0.5" step="0.1" value="-6" data-param="log10ZSolar" />
              </div>

              <div class="enzo-slider">
                <div class="enzo-slider-head">
                  <label for="enzo-lognh">Density log<sub>10</sub>(<em>n</em><sub>H</sub> / cm<sup>-3</sup>)</label>
                  <span data-val="log10NhCm3">3.00</span>
                </div>
                <input id="enzo-lognh" type="range" data-cursor="pointer" min="-6" max="8" step="0.1" value="3" data-param="log10NhCm3" />
              </div>

              <div class="enzo-slider">
                <div class="enzo-slider-head">
                  <label for="enzo-logt">Reference log<sub>10</sub>(<em>T</em> / K)</label>
                  <span data-val="temperatureK">3.00</span>
                </div>
                <input id="enzo-logt" type="range" data-cursor="pointer" min="1" max="8" step="0.05" value="3" data-param="log10Temp" />
              </div>

              <div class="enzo-slider">
                <div class="enzo-slider-head">
                  <label for="enzo-j21">Lyman-Werner <em>J</em><sub>21</sub></label>
                  <span data-val="j21Lw">0.0</span>
                </div>
                <input id="enzo-j21" type="range" data-cursor="pointer" min="-3" max="5" step="0.1" value="-3" data-param="log10J21" />
              </div>

              <div class="enzo-slider">
                <div class="enzo-slider-head">
                  <label for="enzo-box">Box Size (Mpc/<em>h</em>)</label>
                  <span data-val="boxSizeMpcH">0.30</span>
                </div>
                <input id="enzo-box" type="range" data-cursor="pointer" min="0.05" max="500" step="0.05" value="0.3" data-param="boxSizeMpcH" />
              </div>

              <div class="enzo-slider">
                <div class="enzo-slider-head">
                  <label for="enzo-maxlvl">Max AMR Level</label>
                  <span data-val="maxAmrLevel">18</span>
                </div>
                <input id="enzo-maxlvl" type="range" data-cursor="pointer" min="0" max="24" step="1" value="18" data-param="maxAmrLevel" />
              </div>

              <div class="enzo-slider">
                <div class="enzo-slider-head">
                  <label for="enzo-jeans">Jeans Cells <em>N</em><sub>J</sub></label>
                  <span data-val="jeansRefinementCells">16</span>
                </div>
                <input id="enzo-jeans" type="range" data-cursor="pointer" min="4" max="64" step="1" value="16" data-param="jeansRefinementCells" />
              </div>

              <div class="enzo-slider">
                <div class="enzo-slider-head">
                  <label for="enzo-overdens">Overdensity Refine Factor</label>
                  <span data-val="overdensityRefineFactor">4.0</span>
                </div>
                <input id="enzo-overdens" type="range" data-cursor="pointer" min="2" max="16" step="0.5" value="4" data-param="overdensityRefineFactor" />
              </div>
            </div>

            <div class="enzo-field-grid">
              <div class="enzo-field">
                <label for="enzo-root-grid">Root Grid</label>
                <input id="enzo-root-grid" type="number" min="32" max="1024" step="1" value="128" data-param="rootGridDim" />
              </div>
              <div class="enzo-field">
                <label for="enzo-hubble-h"><em>h</em></label>
                <input id="enzo-hubble-h" type="number" min="0.5" max="0.9" step="0.005" value="0.6774" data-param="hubbleH" />
              </div>
              <div class="enzo-field">
                <label for="enzo-omega-m">Ω<sub>m</sub></label>
                <input id="enzo-omega-m" type="number" min="0.1" max="0.6" step="0.005" value="0.3089" data-param="omegaM" />
              </div>
            </div>
            <div class="enzo-field">
              <label for="enzo-omega-b">Baryon Density Ω<sub>b</sub></label>
              <input id="enzo-omega-b" type="number" min="0.01" max="0.15" step="0.001" value="0.0486" data-param="omegaB" />
            </div>

            <div class="enzo-engine-box" data-role="engine-status">
              Checking local Enzo / PyGrackle / yt bridge...
            </div>
          </aside>

          <section class="enzo-main">
            <div class="enzo-kpi-strip" data-role="kpi-strip"></div>

            <div class="enzo-tabs" role="tablist" aria-label="Enzo and Grackle Diagnostic Views">
              <button type="button" role="tab" id="enzo-tab-cooling" aria-controls="enzo-panel-cooling" aria-selected="true" tabindex="0" class="enzo-tab active" data-cursor="pointer" data-tab="cooling">
                Cooling &amp; 9-Species
              </button>
              <button type="button" role="tab" id="enzo-tab-collapse" aria-controls="enzo-panel-collapse" aria-selected="false" tabindex="-1" class="enzo-tab" data-cursor="pointer" data-tab="collapse">
                Pop III Collapse Track
              </button>
              <button type="button" role="tab" id="enzo-tab-amr" aria-controls="enzo-panel-amr" aria-selected="false" tabindex="-1" class="enzo-tab" data-cursor="pointer" data-tab="amr">
                Block-AMR &amp; Export
              </button>
              <button type="button" role="tab" id="enzo-tab-lab" aria-controls="enzo-panel-lab" aria-selected="false" tabindex="-1" class="enzo-tab" data-cursor="pointer" data-tab="lab" data-tooltip="Runs gracklepy itself on your cooling table or Enzo parameter file">
                Your data
              </button>
            </div>

            <div class="enzo-panel-wrap">
              <div class="enzo-canvas-wrap" data-role="canvas-wrap">
                <canvas role="img" class="enzo-canvas" data-cursor="crosshair" aria-label="Enzo and Grackle Cooling and Collapse Diagnostic Plot"></canvas>
              </div>

              <div id="enzo-panel-cooling" role="tabpanel" aria-labelledby="enzo-tab-cooling" class="enzo-subpanel" data-panel="cooling">
                <div class="enzo-table-head">9-Species Primordial Chemical Fractions at Reference State</div>
                <table class="enzo-table">
                  <thead>
                    <tr>
                      <th>e<sup>-</sup></th>
                      <th>H I</th>
                      <th>H II</th>
                      <th>He I</th>
                      <th>He II</th>
                      <th>He III</th>
                      <th>H<sup>-</sup></th>
                      <th>H<sub>2</sub></th>
                      <th>H<sub>2</sub><sup>+</sup></th>
                    </tr>
                  </thead>
                  <tbody data-role="species-body"></tbody>
                </table>
              </div>

              <div id="enzo-panel-collapse" role="tabpanel" aria-labelledby="enzo-tab-collapse" class="enzo-subpanel" data-panel="collapse" hidden>
                <div class="enzo-collapse-note" data-role="collapse-note">
                  One-zone free-fall Jeans collapse integration from 1 to 10<sup>8</sup> cm<sup>-3</sup>.
                </div>
              </div>

              <div id="enzo-panel-amr" role="tabpanel" aria-labelledby="enzo-tab-amr" class="enzo-subpanel" data-panel="amr" hidden>
                <div class="enzo-amr-grid">
                  <div class="enzo-amr-table-wrap">
                    <div class="enzo-table-head">Cosmological Block-AMR Hierarchy</div>
                    <table class="enzo-table">
                      <thead>
                        <tr>
                          <th>Lvl</th>
                          <th>Grid Dim</th>
                          <th>Δx Phys</th>
                          <th><em>N</em><sub>J</sub></th>
                          <th>Truelove</th>
                          <th>CFL Δt</th>
                        </tr>
                      </thead>
                      <tbody data-role="amr-body"></tbody>
                    </table>
                  </div>
                  <div class="enzo-export-wrap">
                    <div class="enzo-export-bar" role="group" aria-label="Export file preview selector">
                      <button type="button" class="enzo-mini-btn active" data-cursor="pointer" data-export-view="enzo" aria-pressed="true">enzo.param</button>
                      <button type="button" class="enzo-mini-btn" data-cursor="pointer" data-export-view="grackle" aria-pressed="false">run_grackle.py</button>
                    </div>
                    <pre class="enzo-code-pre" data-role="export-pre"></pre>
                  </div>
                </div>
              </div>

              <div id="enzo-panel-lab" role="tabpanel" aria-labelledby="enzo-tab-lab" class="enzo-subpanel" data-panel="lab" hidden></div>
            </div>

            <footer class="enzo-footer">
              <span data-role="status">Ready</span>
            </footer>
          </section>
        </div>
      </div>
    `;

    this.dialogEl = this.el.querySelector('.enzo-card') as HTMLElement;
    this.canvas = this.el.querySelector('.enzo-canvas') as HTMLCanvasElement;
    this.statusEl = this.el.querySelector('[data-role="status"]') as HTMLElement;
    this.provenancePillEl = this.el.querySelector('[data-role="provenance-pill"]') as HTMLElement;
    this.engineEl = this.el.querySelector('[data-role="engine-status"]') as HTMLElement;
    this.kpiEl = this.el.querySelector('[data-role="kpi-strip"]') as HTMLElement;
    this.speciesBodyEl = this.el.querySelector('[data-role="species-body"]') as HTMLElement;
    this.amrBodyEl = this.el.querySelector('[data-role="amr-body"]') as HTMLElement;
    this.exportPreEl = this.el.querySelector('[data-role="export-pre"]') as HTMLPreElement;
    this.tabButtons = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    this.renderColdSkeletons();

    const rtSlot = this.el.querySelector<HTMLElement>('[data-enzo-realtools-slot]');
    if (rtSlot) {
      this.realToolsBar = new McmcSimRealToolsBar({
        toolkit: 'enzo-grackle',
        envGroup: 'cgm',
        upstreamLabel: 'gracklepy / yt',
        acceptExtensions: ['.hdf5', '.h5', '.csv', '.tsv', '.txt', '.dat', '.param', '.json'],
        uploadHint: 'HDF5 / CSV / enzo.param',
        extraNote: 'yt installs via cgm env; pygrackle installs via pip install gracklepy.',
        getParams: () => this.buildRequestPayload(),
        getScriptExport: (upload, upstreamResult) => {
          if (!this.data) return null;
          const lines: string[] = [];
          if (upload) {
            lines.push(`# Uploaded dataset: ${upload.filename} (${upload.format})`);
            if (upload.format === 'hdf5') {
              lines.push(`# Inspect with yt: import yt; ds = yt.load(${JSON.stringify(upload.filename)})`);
            }
          }
          if (upstreamResult?.engine_mode === 'upstream' && upstreamResult.result) {
            lines.push(`# Upstream execution (${String(upstreamResult.result.engine ?? 'pygrackle/yt')}): ${JSON.stringify(upstreamResult.result).slice(0, 240)}`);
          }
          const prefix = lines.length > 0 ? `${lines.join('\n')}\n` : '';
          return { filename: 'run_grackle.py', content: `${prefix}${this.data.run_grackle_py}` };
        },
        getJsonExport: (_provenance, upload, upstreamResult) =>
          this.data
            ? {
                filename: `enzo_grackle_${this.params.runName}.json`,
                data: {
                  ...this.data,
                  uploaded_file: upload
                    ? {
                        filename: upload.filename,
                        format: upload.format,
                        header_cards: upload.header_cards ?? {},
                      }
                    : null,
                  upstream_result: upstreamResult ?? null,
                },
              }
            : null,
        getCsvExport: (_upload, upstreamResult) => {
          const upCurve =
            upstreamResult?.engine_mode === 'upstream' &&
            upstreamResult.result &&
            Array.isArray(upstreamResult.result.cooling_curve)
              ? (upstreamResult.result.cooling_curve as Array<Record<string, unknown>>)
              : null;
          if (upCurve && upCurve.length > 0) {
            return {
              filename: `enzo_grackle_upstream_${this.params.runName}.csv`,
              headers: ['temperature_k', 'cooling_time_myr', 'mu'],
              rows: upCurve.map((pt) => [
                Number(pt.temperature_k),
                Number(pt.cooling_time_myr),
                Number(pt.mu),
              ]),
            };
          }
          if (!this.data) return null;
          return {
            filename: `enzo_grackle_cooling_${this.params.runName}.csv`,
            headers: ['temperature_k', 'log10_t_k', 'lambda_h_he_atomic', 'lambda_h2', 'lambda_compton', 'lambda_metals', 'lambda_total', 'lambda_net', 't_cool_myr', 'x_h2', 'x_e'],
            rows: this.data.cooling_curve.map((pt) => [
              pt.temperature_k,
              pt.log10_t_k,
              pt.lambda_h_he_atomic,
              pt.lambda_h2,
              pt.lambda_compton,
              pt.lambda_metals,
              pt.lambda_total,
              pt.lambda_net,
              pt.t_cool_myr,
              pt.x_h2,
              pt.x_e,
            ]),
          };
        },
        onUploadChanged: (upload) => {
          this.lastUpload = upload;
          if (upload) {
            const applied = this.applyUploadedMetadata(upload);
            if (applied) {
              this.syncInputsFromParams();
              void this.runModel();
            }
          }
        },
        onUpstreamResult: (res) => {
          if (res.engine_mode === 'upstream' && res.result) {
            const eng = String(res.result.engine ?? 'upstream');
            if (this.provenancePillEl) {
              this.provenancePillEl.textContent = `Real Upstream (${eng})`;
            }
            if (eng === 'gracklepy' || eng === 'pygrackle') {
              const medMu = Number(res.result.median_mu);
              const minTc = Number(res.result.min_cooling_time_myr);
              this.statusEl.textContent = `Upstream ${eng}\u2003median mu = ${fmtFinite(medMu, 3)}\u2003min |t_cool| = ${fmtFinite(minTc, 3, 'Myr')}`;
            } else if (eng === 'yt') {
              const z = Number(res.result.current_redshift);
              const fields = Number(res.result.field_count);
              this.statusEl.textContent = `Upstream yt (${uploadNameOrFallback(this.lastUpload)})\u2003z = ${fmtFinite(z, 3)}\u2003${Number.isFinite(fields) ? fields : 0} fields`;
            } else {
              this.statusEl.textContent = `Upstream ${eng} completed`;
            }
            this.drawActiveCanvas();
          } else {
            if (this.provenancePillEl) {
              this.provenancePillEl.textContent = 'Analytical Preview';
            }
            if (res.warnings.length > 0) {
              this.statusEl.textContent = `Analytical Preview: ${res.warnings[0]}`;
            }
          }
        },
        onStatusChanged: (mode, label, envReady) => {
          if (this.provenancePillEl) {
            if (mode === 'upstream') {
              const trimmed = label?.trim() ?? '';
              this.provenancePillEl.textContent = trimmed
                ? (/^Real\b/i.test(trimmed) ? trimmed : `Real ${trimmed}`)
                : 'Real Upstream';
            } else {
              this.provenancePillEl.textContent = 'Analytical Preview';
            }
          }
          if (this.lastEnvReady !== envReady) {
            const wasKnown = this.lastEnvReady !== null;
            this.lastEnvReady = envReady;
            if (wasKnown && this.openFlag) {
              void this.checkEngineStatus(true);
            }
          }
        },
        onNotify: (msg, detail) => this.opts.onNotify?.(msg, detail),
      });
      rtSlot.appendChild(this.realToolsBar.el);
    }

    this.syncInputsFromParams();
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
        return;
      }
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'close') {
        this.close();
      } else if (action === 'download-enzo' && this.data) {
        downloadTextFile(this.data.enzo_param, 'enzo.param');
        this.opts.onNotify?.('Exported enzo.param', this.data.run_name);
      } else if (action === 'download-grackle' && this.data) {
        downloadTextFile(this.data.run_grackle_py, 'run_grackle.py');
        this.opts.onNotify?.('Exported run_grackle.py', this.data.run_name);
      } else if (action === 'copy-bibtex' && this.data) {
        const write = navigator.clipboard?.writeText(this.data.bibtex);
        if (write) {
          void write
            .then(() => {
              this.opts.onNotify?.('Copied BibTeX', 'Bryan+14, Smith+17, Turk+11');
            })
            .catch(() => {
              this.opts.onNotify?.('Clipboard permission denied', 'Copy manually from the BibTeX pane');
            });
        } else {
          this.opts.onNotify?.('Clipboard unavailable', 'Copy manually from the BibTeX pane');
        }
      }
    });

    // Roving tabindex on tablist (WCAG 2.2 AA)
    const tablist = this.el.querySelector<HTMLElement>('[role="tablist"]');
    if (tablist) {
      bindRovingTablist(tablist, '[role="tab"]');
    }
    for (const tab of this.tabButtons) {
      tab.addEventListener('click', () => {
        const nextTab = (tab.dataset.tab as EnzoGrackleTabId) || 'cooling';
        this.setActiveTab(nextTab);
      });
    }

    // Export preview toggle
    this.el.querySelectorAll<HTMLButtonElement>('[data-export-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeExportKind = btn.dataset.exportView === 'grackle' ? 'grackle' : 'enzo';
        this.el.querySelectorAll<HTMLButtonElement>('[data-export-view]').forEach((b) => {
          const isCurrent = b === btn;
          b.classList.toggle('active', isCurrent);
          b.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
        });
        this.renderExportPreview();
      });
    });

    // Preset selector
    const presetSel = this.el.querySelector<HTMLSelectElement>('[data-param="preset"]');
    presetSel?.addEventListener('change', () => {
      const resolved = resolveEnzoPresetId(presetSel.value);
      this.markPreviewEdited();
      if (resolved) {
        this.params = { ...ENZO_PRESET_DEFAULTS[resolved] };
        this.syncInputsFromParams();
        void this.runModel();
      } else {
        this.params.preset = null;
      }
    });

    // Chemistry mode select
    const chemSel = this.el.querySelector<HTMLSelectElement>('[data-param="primordialChemistry"]');
    chemSel?.addEventListener('change', () => {
      this.markPreviewEdited();
      this.params.preset = null;
      this.params.primordialChemistry = Number(chemSel.value) || 2;
      this.syncPresetDropdown();
      this.scheduleRun();
    });

    // Checkboxes
    const metalsChk = this.el.querySelector<HTMLInputElement>('[data-param="metalCooling"]');
    metalsChk?.addEventListener('change', () => {
      this.markPreviewEdited();
      this.params.preset = null;
      this.params.metalCooling = metalsChk.checked;
      this.syncPresetDropdown();
      this.scheduleRun();
    });

    const uvbChk = this.el.querySelector<HTMLInputElement>('[data-param="uvBackground"]');
    uvbChk?.addEventListener('change', () => {
      this.markPreviewEdited();
      this.params.preset = null;
      this.params.uvBackground = uvbChk.checked;
      this.syncPresetDropdown();
      this.scheduleRun();
    });

    // Text and numeric inputs (runName, rootGridDim, hubbleH, omegaM, omegaB)
    const runNameInput = this.el.querySelector<HTMLInputElement>('[data-param="runName"]');
    runNameInput?.addEventListener('input', () => {
      this.markPreviewEdited();
      this.params.preset = null;
      this.params.runName = runNameInput.value.trim() || 'enzo_grackle_run';
      this.syncPresetDropdown();
      this.scheduleRun();
    });

    this.el.querySelectorAll<HTMLInputElement>('input[type="number"]').forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.param;
        const val = Number(input.value);
        if (!Number.isFinite(val) || !key) return;
        this.markPreviewEdited();
        this.params.preset = null;
        this.syncPresetDropdown();
        switch (key) {
          case 'rootGridDim':
            this.params.rootGridDim = Math.max(32, Math.min(1024, Math.round(val)));
            break;
          case 'hubbleH':
            this.params.hubbleH = Math.max(0.5, Math.min(0.9, val));
            break;
          case 'omegaM':
            this.params.omegaM = Math.max(0.1, Math.min(0.6, val));
            break;
          case 'omegaB':
            this.params.omegaB = Math.max(0.01, Math.min(0.15, val));
            break;
          default:
            break;
        }
        this.scheduleRun();
      });
    });

    // Debounced range sliders: manual edit always clears preset to null
    this.el.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.param;
        const val = Number(input.value);
        if (!Number.isFinite(val) || !key) return;

        this.markPreviewEdited();
        this.params.preset = null;
        this.syncPresetDropdown();

        switch (key) {
          case 'redshift':
            this.params.redshift = val;
            break;
          case 'log10ZSolar':
            this.params.log10ZSolar = val;
            break;
          case 'log10NhCm3':
            this.params.log10NhCm3 = val;
            break;
          case 'log10Temp':
            this.params.temperatureK = Math.pow(10, val);
            break;
          case 'log10J21':
            this.params.j21Lw = val <= -2.99 ? 0 : Math.pow(10, val);
            break;
          case 'boxSizeMpcH':
            this.params.boxSizeMpcH = val;
            break;
          case 'maxAmrLevel':
            this.params.maxAmrLevel = Math.round(val);
            break;
          case 'jeansRefinementCells':
            this.params.jeansRefinementCells = Math.round(val);
            break;
          case 'overdensityRefineFactor':
            this.params.overdensityRefineFactor = val;
            break;
          default:
            break;
        }
        this.updateSliderReadouts();
        this.scheduleRun();
      });
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openFlag && this.data) {
          this.drawActiveCanvas();
        }
      });
      const wrap = this.el.querySelector('[data-role="canvas-wrap"]');
      if (wrap) this.resizeObserver.observe(wrap);
    }
  }

  private setActiveTab(tab: EnzoGrackleTabId): void {
    this.activeTab = tab;
    syncRovingTablistState(this.tabButtons, (btn) => btn.dataset.tab === tab);
    const isLab = tab === 'lab';
    this.el.querySelector('.enzo-body')?.classList.toggle('enzo-body-lab', isLab);
    if (this.provenancePillEl) this.provenancePillEl.hidden = isLab;
    const rtSlot = this.el.querySelector<HTMLElement>('[data-enzo-realtools-slot]');
    if (rtSlot) rtSlot.hidden = isLab;
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.panel !== tab;
    });
    const canvasWrap = this.el.querySelector<HTMLElement>('[data-role="canvas-wrap"]');
    if (canvasWrap) {
      canvasWrap.hidden = tab === 'amr' || isLab;
    }
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (tab !== 'amr') {
      requestAnimationFrame(() => this.drawActiveCanvas());
    }
  }

  private syncPresetDropdown(): void {
    const sel = this.el.querySelector<HTMLSelectElement>('[data-param="preset"]');
    if (sel) sel.value = this.params.preset ?? '';
  }

  private markPreviewEdited(): void {
    this.realToolsBar?.clearUpstreamResult();
  }

  private buildRequestPayload(): Record<string, unknown> {
    return {
      preset: this.params.preset,
      run_name: this.params.runName,
      redshift: this.params.redshift,
      log10_z_solar: this.params.log10ZSolar,
      log10_nh_cm3: this.params.log10NhCm3,
      temperature_k: this.params.temperatureK,
      j21_lw: this.params.j21Lw,
      uv_background: this.params.uvBackground,
      primordial_chemistry: this.params.primordialChemistry,
      metal_cooling: this.params.metalCooling,
      box_size_mpc_h: this.params.boxSizeMpcH,
      root_grid_dim: this.params.rootGridDim,
      max_amr_level: this.params.maxAmrLevel,
      jeans_refinement_cells: this.params.jeansRefinementCells,
      overdensity_refine_factor: this.params.overdensityRefineFactor,
      hubble_h: this.params.hubbleH,
      omega_m: this.params.omegaM,
      omega_b: this.params.omegaB,
    };
  }

  private applyUploadedMetadata(upload: UploadedDatasetInspection): boolean {
    const cards = upload.header_cards ?? {};
    let changed = false;
    const num = (key: string): number | null => {
      const raw = cards[key];
      if (!raw) return null;
      const tok = raw.trim().split(/\s+/)[0];
      const v = Number(tok);
      return Number.isFinite(v) ? v : null;
    };

    const z = num('CosmologyFinalRedshift') ?? num('Cosmology.CosmologyCurrentRedshift');
    if (z !== null) {
      this.params.redshift = Math.max(0, Math.min(30, z));
      changed = true;
    }
    const box = num('CosmologyComovingBoxSize') ?? num('Cosmology.CosmologyComovingBoxSize');
    if (box !== null) {
      this.params.boxSizeMpcH = Math.max(0.05, Math.min(500, box));
      changed = true;
    }
    const dim = num('TopGridDimensions');
    if (dim !== null) {
      this.params.rootGridDim = Math.max(32, Math.min(1024, Math.round(dim)));
      changed = true;
    }
    const maxLvl = num('MaximumRefinementLevel');
    if (maxLvl !== null) {
      this.params.maxAmrLevel = Math.max(0, Math.min(24, Math.round(maxLvl)));
      changed = true;
    }
    const jeansN = num('RefineByJeansLengthSafetyFactor');
    if (jeansN !== null) {
      this.params.jeansRefinementCells = Math.max(4, Math.min(64, Math.round(jeansN)));
      changed = true;
    }
    const overdens = num('MinimumOverDensityForRefinement');
    if (overdens !== null) {
      this.params.overdensityRefineFactor = Math.max(2, Math.min(16, overdens));
      changed = true;
    }
    const h = num('CosmologyHubbleConstantNow') ?? num('Cosmology.CosmologyHubbleConstantNow');
    if (h !== null) {
      this.params.hubbleH = Math.max(0.5, Math.min(0.9, h));
      changed = true;
    }
    const om = num('CosmologyOmegaMatterNow') ?? num('Cosmology.CosmologyOmegaMatterNow');
    if (om !== null) {
      this.params.omegaM = Math.max(0.1, Math.min(0.6, om));
      changed = true;
    }
    const ob = num('CosmologyOmegaBaryonNow') ?? num('Cosmology.CosmologyOmegaBaryonNow');
    if (ob !== null) {
      this.params.omegaB = Math.max(0.01, Math.min(0.15, ob));
      changed = true;
    }
    const chem = num('primordial_chemistry');
    if (chem === 1 || chem === 2) {
      this.params.primordialChemistry = chem;
      changed = true;
    }
    const metals = num('metal_cooling');
    if (metals !== null) {
      this.params.metalCooling = metals !== 0;
      changed = true;
    }
    const uvb = num('UVbackground');
    if (uvb !== null) {
      this.params.uvBackground = uvb !== 0;
      changed = true;
    }
    const lw = num('LWbackground_intensity') ?? num('LW_background_J21');
    if (lw !== null) {
      this.params.j21Lw = Math.max(0, Math.min(1e5, lw));
      changed = true;
    }
    const zMass = num('CosmologySimulationInitialMetallicity');
    if (zMass !== null && zMass > 0) {
      const logZ = Math.log10(zMass / 0.01295);
      if (Number.isFinite(logZ)) {
        this.params.log10ZSolar = Math.max(-6, Math.min(0.5, logZ));
        changed = true;
      }
    }
    const dumpName = cards.DataDumpName?.trim();
    if (dumpName) {
      this.params.runName = dumpName.replace(/_DD$/i, '').slice(0, 48) || this.params.runName;
      changed = true;
    }
    if (changed) {
      this.params.preset = null;
    }
    return changed;
  }

  private syncInputsFromParams(): void {
    this.syncPresetDropdown();
    const setVal = (param: string, v: string) => {
      const el = this.el.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-param="${param}"]`);
      if (el) el.value = v;
    };
    setVal('runName', this.params.runName);
    setVal('primordialChemistry', String(this.params.primordialChemistry));
    setVal('redshift', String(this.params.redshift));
    setVal('log10ZSolar', String(this.params.log10ZSolar));
    setVal('log10NhCm3', String(this.params.log10NhCm3));
    setVal('log10Temp', Math.log10(Math.max(10, this.params.temperatureK)).toFixed(2));
    setVal('log10J21', this.params.j21Lw > 0 ? Math.max(-3, Math.min(5, Math.log10(this.params.j21Lw))).toFixed(2) : '-3');
    setVal('boxSizeMpcH', String(this.params.boxSizeMpcH));
    setVal('rootGridDim', String(this.params.rootGridDim));
    setVal('maxAmrLevel', String(this.params.maxAmrLevel));
    setVal('jeansRefinementCells', String(this.params.jeansRefinementCells));
    setVal('overdensityRefineFactor', String(this.params.overdensityRefineFactor));
    setVal('hubbleH', String(this.params.hubbleH));
    setVal('omegaM', String(this.params.omegaM));
    setVal('omegaB', String(this.params.omegaB));

    const metalsChk = this.el.querySelector<HTMLInputElement>('[data-param="metalCooling"]');
    if (metalsChk) metalsChk.checked = this.params.metalCooling;
    const uvbChk = this.el.querySelector<HTMLInputElement>('[data-param="uvBackground"]');
    if (uvbChk) uvbChk.checked = this.params.uvBackground;

    this.updateSliderReadouts();
  }

  private updateSliderReadouts(): void {
    const setText = (key: string, text: string) => {
      const el = this.el.querySelector(`[data-val="${key}"]`);
      if (el) el.textContent = text;
    };
    setText('redshift', fmtFinite(this.params.redshift, 1));
    setText('log10ZSolar', fmtFinite(this.params.log10ZSolar, 2));
    setText('log10NhCm3', fmtFinite(this.params.log10NhCm3, 2));
    setText('temperatureK', fmtFinite(Math.log10(Math.max(10, this.params.temperatureK)), 2));
    setText(
      'j21Lw',
      this.params.j21Lw <= 0
        ? '0.0'
        : this.params.j21Lw < 0.1
          ? this.params.j21Lw.toFixed(3)
          : this.params.j21Lw < 1
            ? this.params.j21Lw.toFixed(2)
            : this.params.j21Lw < 10
              ? this.params.j21Lw.toFixed(1)
              : this.params.j21Lw.toFixed(0),
    );
    setText('boxSizeMpcH', fmtFinite(this.params.boxSizeMpcH, 2));
    setText('maxAmrLevel', String(this.params.maxAmrLevel));
    setText('jeansRefinementCells', String(this.params.jeansRefinementCells));
    setText('overdensityRefineFactor', fmtFinite(this.params.overdensityRefineFactor, 1));
  }

  private scheduleRun(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
    }
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.runModel();
    }, 120);
  }

  private async checkEngineStatus(forceRefresh = false): Promise<void> {
    this.statusAbort?.abort();
    const ctrl = new AbortController();
    this.statusAbort = ctrl;
    const qs = forceRefresh ? '?refresh=1' : '';
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/enzo-grackle/status${qs}`, {
        signal: ctrl.signal,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const st = (await resp.json()) as EnzoGrackleEngineStatus;
      if (ctrl.signal.aborted || this.statusAbort !== ctrl || !this.openFlag) return;
      this.engineChecked = true;
      const enzoTag = st.enzo_available ? `Enzo ${st.enzo_version ?? ''} detected` : 'Enzo not installed';
      const grackleTag = st.pygrackle_available
        ? `PyGrackle ${st.pygrackle_version ?? ''} detected`
        : 'PyGrackle not installed';
      const ytTag = st.yt_available ? `yt ${st.yt_version ?? ''} detected` : 'yt not installed';
      this.engineEl.innerHTML = `
        <strong>Dual-Engine Status</strong>
        <div>Analytical Preview: Ready</div>
        <div>Exported script: ${escapeHtml(enzoTag)}, ${escapeHtml(grackleTag)}, ${escapeHtml(ytTag)}</div>
      `;
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'AbortError') return;
      if (this.statusAbort !== ctrl || !this.openFlag) return;
      this.engineEl.textContent = 'Analytical Preview: Ready (local bridge check unavailable)';
    }
  }

  private async runModel(): Promise<void> {
    const seq = ++this.reqSeq;
    this.runAbort?.abort();
    const ctrl = new AbortController();
    this.runAbort = ctrl;
    this.statusEl.textContent = 'Solving 9-species chemistry, cooling curves, and block-AMR diagnostics...';
    if (!this.data) {
      this.renderColdSkeletons();
    }

    const payload = this.buildRequestPayload();

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/enzo-grackle/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!resp.ok) {
        const errBody = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${errBody.slice(0, 120)}`);
      }
      const result = (await resp.json()) as EnzoGrackleResponse;
      if (seq !== this.reqSeq || !this.openFlag) return;
      this.realToolsBar?.clearUpstreamResult();
      this.data = result;
      this.renderData();
      this.statusEl.textContent = `${result.preset_label}\u2003Regime: ${result.summary.collapse_regime}`;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || seq !== this.reqSeq) return;
      if (!this.data) {
        this.clearColdSkeletons();
      }
      this.statusEl.textContent = `Solver error: ${(err as Error)?.message ?? 'Unknown error'}`;
    }
  }

  private renderColdSkeletons(): void {
    this.kpiEl.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
      label: 'Loading Enzo and Grackle primordial cooling and AMR KPIs',
      cards: [
        { titleWidth: 42, lineWidths: [76, 58], compact: true },
        { titleWidth: 36, lineWidths: [72, 54], compact: true },
      ],
    })}</div>`;
    this.exportPreEl.innerHTML = renderSkeletonLines({
      label: 'Loading Enzo parameter file and Grackle script preview',
      widths: [54, 84, 72, 60],
      includeTitle: true,
      compact: true,
    });
  }

  private clearColdSkeletons(): void {
    this.kpiEl.innerHTML = '';
    this.exportPreEl.textContent = 'Enzo / Grackle export preview unavailable.';
  }

  private renderData(): void {
    if (!this.data) return;
    const { summary, species_at_ref: sp, amr_levels } = this.data;

    this.kpiEl.innerHTML = `
      <div class="enzo-kpi">
        <span class="enzo-kpi-label">Loitering <em>T</em><sub>min</sub></span>
        <span class="enzo-kpi-val">${fmtFinite(summary.collapse_t_min_k, 0, 'K')}</span>
      </div>
      <div class="enzo-kpi">
        <span class="enzo-kpi-label">Loitering <em>M</em><sub>J</sub></span>
        <span class="enzo-kpi-val">${fmtSciHtml(summary.collapse_loiter_jeans_mass_msun, 1)} M<sub>☉</sub></span>
      </div>
      <div class="enzo-kpi">
        <span class="enzo-kpi-label">Ref. <em>t</em><sub>cool</sub> / <em>t</em><sub>ff</sub></span>
        <span class="enzo-kpi-val">${fmtFinite(summary.reference_t_cool_myr / Math.max(1e-9, summary.reference_t_ff_myr), 2)}</span>
      </div>
      <div class="enzo-kpi">
        <span class="enzo-kpi-label">Mean Mol. Weight μ</span>
        <span class="enzo-kpi-val">${fmtFinite(summary.reference_mu, 3)}</span>
      </div>
      <div class="enzo-kpi">
        <span class="enzo-kpi-label">Finest AMR Δ<em>x</em></span>
        <span class="enzo-kpi-val">${escapeHtml(fmtLengthPc(summary.finest_dx_physical_pc))}</span>
      </div>
      <div class="enzo-kpi">
        <span class="enzo-kpi-label">Truelove Safe Levels</span>
        <span class="enzo-kpi-val">${summary.truelove_safe_levels} / ${amr_levels.length}</span>
      </div>
    `;

    this.speciesBodyEl.innerHTML = `
      <tr>
        <td>${fmtSciHtml(sp.x_e, 1)}</td>
        <td>${fmtSciHtml(sp.x_hi, 2)}</td>
        <td>${fmtSciHtml(sp.x_hii, 1)}</td>
        <td>${fmtSciHtml(sp.x_hei, 2)}</td>
        <td>${fmtSciHtml(sp.x_heii, 1)}</td>
        <td>${fmtSciHtml(sp.x_heiii, 1)}</td>
        <td>${fmtSciHtml(sp.x_hm, 1)}</td>
        <td>${fmtSciHtml(sp.x_h2, 1)}</td>
        <td>${fmtSciHtml(sp.x_h2p, 1)}</td>
      </tr>
    `;

    const collapseNote = this.el.querySelector('[data-role="collapse-note"]');
    if (collapseNote) {
      collapseNote.innerHTML = `Regime: <strong>${escapeHtml(summary.collapse_regime)}</strong>\u2003CMB Floor <em>T</em><sub>CMB</sub> = ${fmtFinite(summary.t_cmb_k, 1, 'K')}\u2003Loitering density <em>n</em><sub>H</sub> = ${fmtSciHtml(summary.collapse_loiter_nh_cm3, 1)} cm<sup>-3</sup>`;
    }

    this.amrBodyEl.innerHTML = amr_levels
      .slice(-10)
      .map(
        (row) => `
          <tr>
            <td>L${row.level}</td>
            <td>${row.effective_grid_dim.toLocaleString()}</td>
            <td>${escapeHtml(fmtLengthPc(row.dx_physical_pc))}</td>
            <td>${fmtFinite(row.jeans_cells_at_ref_t, 1)}</td>
            <td>${row.truelove_safe ? 'Pass' : 'Under'}</td>
            <td>${fmtFinite(row.cfl_dt_kyr, 2, 'kyr')}</td>
          </tr>
        `,
      )
      .join('');

    this.renderExportPreview();
    this.drawActiveCanvas();
  }

  private renderExportPreview(): void {
    if (!this.data) return;
    this.exportPreEl.textContent =
      this.activeExportKind === 'enzo' ? this.data.enzo_param : this.data.run_grackle_py;
  }

  private drawActiveCanvas(): void {
    if (!this.data || this.activeTab === 'amr' || this.activeTab === 'lab') return;
    if (this.activeTab === 'cooling') {
      this.drawCoolingPlot();
    } else {
      this.drawCollapsePlot();
    }
  }

  private prepareCanvas(): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
    const wrap = this.el.querySelector<HTMLElement>('[data-role="canvas-wrap"]');
    if (!wrap) return null;
    const rect = wrap.getBoundingClientRect();
    const w = Math.max(320, Math.floor(rect.width || 640));
    const h = Math.max(240, Math.floor(rect.height || 300));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private drawCoolingPlot(): void {
    if (!this.data) return;
    const prep = this.prepareCanvas();
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = getPlotPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 20;
    const padB = 42;
    const pw = Math.max(40, w - padL - padR);

    // Compute wrapped legend layout before axes so padT adapts on narrow viewports (e.g., 320px)
    const legendItems: [string, string][] = [
      ['Total Λ', pal.total],
      ['H/He Atomic', pal.atomic],
      ['H₂ Rovib', pal.h2],
      ['Compton', pal.compton],
      ['Metals', pal.metals],
      ['Heating Γ', pal.heating],
    ];
    ctx.font = `11px ${UI_SANS}`;
    const legendPositions: Array<{ label: string; color: string; x: number; row: number }> = [];
    let lx = padL + 4;
    let lRow = 0;
    for (const [label, color] of legendItems) {
      const itemW = (typeof ctx.measureText === 'function' ? ctx.measureText(label).width : label.length * 6.5) + 26;
      if (lx > padL + 4 && lx + itemW > padL + pw) {
        lx = padL + 4;
        lRow += 1;
      }
      legendPositions.push({ label, color, x: lx, row: lRow });
      lx += itemW;
    }
    const padT = 24 + lRow * 16;
    const ph = Math.max(40, h - padT - padB);

    const xMin = 1.0;
    const xMax = 8.0;
    const yMin = -28.0;
    const yMax = -20.5;
    const toX = (logT: number) => padL + ((logT - xMin) / (xMax - xMin)) * pw;
    const toY = (logL: number) => padT + (1 - (logL - yMin) / (yMax - yMin)) * ph;

    // Grid & axes
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.fillStyle = pal.textMuted;

    for (let lt = 1; lt <= 8; lt++) {
      const x = toX(lt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(`10${toSuperscript(lt)}`, x, padT + ph + 16);
    }

    for (let ly = -28; ly <= -21; ly += 1) {
      const y = toY(ly);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(`10${toSuperscript(ly)}`, padL - 7, y + 4);
    }

    ctx.strokeStyle = pal.border;
    ctx.strokeRect(padL, padT, pw, ph);

    // Clip all series & reference marker strictly inside the plot frame
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    const drawSeries = (
      selector: (pt: CoolingCurvePoint) => number,
      color: string,
      width: number,
      dashed = false,
    ) => {
      if (!this.data) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dashed ? [5, 4] : []);
      ctx.beginPath();
      let started = false;
      for (const pt of this.data.cooling_curve) {
        const val = selector(pt);
        if (!Number.isFinite(val) || val <= 1e-35) {
          started = false;
          continue;
        }
        const logVal = Math.max(yMin - 0.5, Math.min(yMax + 0.5, Math.log10(val)));
        const x = toX(pt.log10_t_k);
        const y = toY(logVal);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    drawSeries((p) => p.lambda_h_he_atomic, pal.atomic, 1.5);
    drawSeries((p) => p.lambda_h2, pal.h2, 1.8);
    drawSeries((p) => p.lambda_compton, pal.compton, 1.5, true);
    drawSeries((p) => p.lambda_metals, pal.metals, 1.6);
    drawSeries((p) => p.gamma_heating, pal.heating, 1.5, true);
    drawSeries((p) => p.lambda_total, pal.total, 2.3);

    // Reference gas temperature marker
    const refLogT = Math.log10(Math.max(10, this.data.temperature_k));
    if (refLogT >= xMin && refLogT <= xMax) {
      const rx = toX(refLogT);
      ctx.save();
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(rx, padT);
      ctx.lineTo(rx, padT + ph);
      ctx.stroke();
      ctx.fillStyle = pal.accent;
      ctx.textAlign = rx > padL + pw - 52 ? 'right' : 'left';
      drawMathText(ctx, 'T_{ref}', rx > padL + pw - 52 ? rx - 4 : rx + 4, padT + 12, {
        color: pal.accent,
        align: rx > padL + pw - 52 ? 'right' : 'left',
      });
      ctx.restore();
    }

    ctx.restore(); // end plot clip

    // Axis labels
    ctx.fillStyle = pal.text;
    ctx.font = `600 11.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Gas Temperature T (K)', padL + pw / 2, h - 8);
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Cooling Rate Λ (erg cm³ s⁻¹)', 0, 0);
    ctx.restore();

    // Wrapped legend within plot width
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    for (const item of legendPositions) {
      const ry = 8 + item.row * 16;
      ctx.fillStyle = item.color;
      ctx.fillRect(item.x, ry, 12, 3);
      ctx.fillStyle = pal.textMuted;
      ctx.fillText(item.label, item.x + 16, ry + 5);
    }
  }

  private drawCollapsePlot(): void {
    if (!this.data) return;
    const prep = this.prepareCanvas();
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = getPlotPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 20;
    const padT = 26;
    const padB = 42;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const xMin = 0.0;
    const xMax = 8.0;
    const yMin = 1.0;
    const maxTrackLogT = this.data.collapse_track.reduce((mx, pt) => {
      if (!Number.isFinite(pt.temperature_k) || pt.temperature_k <= 0) return mx;
      return Math.max(mx, Math.log10(pt.temperature_k));
    }, 4.2);
    const yMax = Math.max(4.5, Math.ceil((maxTrackLogT + 0.25) * 2) / 2);
    const toX = (logN: number) => padL + ((logN - xMin) / (xMax - xMin)) * pw;
    const toY = (logT: number) => padT + (1 - (logT - yMin) / (yMax - yMin)) * ph;

    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillStyle = pal.textMuted;

    for (let ln = 0; ln <= 8; ln += 1) {
      const x = toX(ln);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(`10${toSuperscript(ln)}`, x, padT + ph + 16);
    }

    for (let lt = 1; lt <= Math.floor(yMax); lt += 1) {
      const y = toY(lt);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(`10${toSuperscript(lt)}`, padL - 7, y + 4);
    }

    ctx.strokeStyle = pal.border;
    ctx.strokeRect(padL, padT, pw, ph);

    // Clip curves and markers strictly inside the plot frame
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // CMB floor line
    const logTcmb = Math.log10(Math.max(2.7, this.data.summary.t_cmb_k));
    if (logTcmb >= yMin && logTcmb <= yMax) {
      const yCmb = toY(logTcmb);
      ctx.save();
      ctx.strokeStyle = pal.cmbFloor;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, yCmb);
      ctx.lineTo(padL + pw, yCmb);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = pal.cmbFloor;
      ctx.textAlign = 'right';
      drawMathText(ctx, `T_{CMB}(z) = ${this.data.summary.t_cmb_k.toFixed(1)} K`, padL + pw - 6, yCmb - 5, {
        color: pal.cmbFloor,
        align: 'right',
      });
    }

    // Collapse track T(n_H)
    ctx.save();
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    let started = false;
    for (const pt of this.data.collapse_track) {
      if (!Number.isFinite(pt.temperature_k) || pt.temperature_k <= 0) continue;
      const x = toX(pt.log10_nh_cm3);
      const y = toY(Math.max(yMin, Math.min(yMax, Math.log10(pt.temperature_k))));
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    // Mark loitering minimum
    const lx = toX(Math.log10(Math.max(1, this.data.summary.collapse_loiter_nh_cm3)));
    const ly = toY(Math.max(yMin, Math.min(yMax, Math.log10(Math.max(10, this.data.summary.collapse_t_min_k)))));
    ctx.fillStyle = pal.h2;
    ctx.beginPath();
    ctx.arc(lx, ly, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = pal.text;
    ctx.textAlign = 'left';
    ctx.fillText(
      `Loiter min: ${this.data.summary.collapse_t_min_k.toFixed(0)} K`,
      Math.min(padL + pw - 125, lx + 8),
      Math.max(padT + 14, ly - 6),
    );

    ctx.restore(); // end plot clip

    ctx.fillStyle = pal.text;
    ctx.font = `600 11.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    drawMathText(ctx, 'Hydrogen Number Density n_{H} (cm^{-3})', padL + pw / 2, h - 8, {
      color: pal.text,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Collapse Temperature T (K)', 0, 0);
    ctx.restore();
  }
}

function uploadNameOrFallback(upload: UploadedDatasetInspection | null): string {
  return upload?.filename ?? 'dataset';
}
