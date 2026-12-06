import { API_BASE } from '../api/client';
import { downloadTextFile } from '../lib/exportUtils';
import { copyTextToClipboard } from '../lib/kinematics';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { escapeHtml } from '../utils/mathFormat';
import { safeFixed } from '../utils/safeFormat';
import { UI_MONO, UI_SANS } from '../utils/typography';
import { iconSvg } from './IconSprite';

import { bindRovingTablist } from '../lib/rovingTablist';
export type UpstreamRtEngineId =
  | 'cloudy'
  | 'pyneb'
  | 'radmc3d'
  | 'rascas'
  | 'powderday'
  | 'thor'
  | 'smart';
type CloudyVersion = 'c25' | 'c23' | 'c17';
type RadiationField = 'hm12' | 'fg20' | 'agn' | 'blackbody' | 'starburst';
type ResultTabId = 'cooling' | 'lines' | 'spectrum' | 'script';

export interface EngineProbeEntry {
  id: UpstreamRtEngineId;
  name: string;
  kind: string;
  available: boolean;
  version: string | null;
  executable: string | null;
  default_mode: 'upstream' | 'builtin_preview';
  install_hint: string;
  deck_filename: string;
}

export interface UpstreamRtStatusResponse {
  engines: EngineProbeEntry[];
  dependencies: Record<string, { available: boolean; version: string | null }>;
  python_available: boolean;
  any_upstream_available: boolean;
  worker_script_ready: boolean;
  message: string;
}

export interface UpstreamRtDeckParams {
  engine: UpstreamRtEngineId;
  cloudy_version: CloudyVersion;
  radiation_field: RadiationField;
  model_name: string;
  log_hden: number;
  log_u: number;
  log_z_solar: number;
  log_nh_stop: number;
  temperature_k: number;
  electron_density_cm3: number;
  redshift: number;
  bb_temp_k: number;
  n_photons: number;
  v_exp_kms: number;
  tau_dust: number;
  dust_to_gas_ratio: number;
  inclination_deg: number;
}

export interface GenerateDeckResponse {
  engine: UpstreamRtEngineId;
  filename: string;
  format: string;
  deck_text: string;
  reproducible_script: string;
  bibtex: string;
  validated_params: UpstreamRtDeckParams;
}

interface CoolingPoint {
  log_t_k: number;
  log_lambda_total: number;
  log_lambda_h_he: number;
  log_lambda_metals: number;
  log_heating: number;
}

interface IonizationRow {
  species: string;
  stage: string;
  fraction: number;
  log_column_cm2: number;
}

interface LineRatioRow {
  line_id: string;
  wavelength_aa: number;
  flux_over_hb: number;
  emissivity_erg_cm3_s: number;
  optical_depth: number;
}

interface EmergentSpectrumPoint {
  coord: number;
  coord_unit: string;
  flux_intrinsic: number;
  flux_emergent: number;
}

export interface RtEngineStepProvenance {
  step: string;
  engine_mode: 'upstream' | 'builtin_preview';
  package: string;
  version: string | null;
}

export interface ObservedLineInput {
  line_id?: string;
  wavelength_aa: number;
  flux: number;
}

export interface RunRtResponse {
  engine: UpstreamRtEngineId;
  engine_mode: 'upstream' | 'builtin_preview';
  engine_label?: string;
  engine_steps?: RtEngineStepProvenance[];
  upstream_version: string | null;
  provenance_note: string;
  diagnostics?: Record<string, unknown> | null;
  elapsed_ms: number;
  deck_filename: string;
  deck_text: string;
  reproducible_script: string;
  bibtex: string;
  summary: {
    equilibrium_temp_k: number;
    electron_density_cm3: number;
    ionization_param_log_u: number;
    total_cooling_erg_cm3_s: number;
    escape_fraction: number;
    line_luminosity_erg_s: number;
    notes: string[];
  };
  cooling_curve: CoolingPoint[];
  ionization_fractions: IonizationRow[];
  line_ratios: LineRatioRow[];
  emergent_spectrum: EmergentSpectrumPoint[];
  stdout_tail: string;
}

interface RtPreset {
  id: string;
  label: string;
  params: UpstreamRtDeckParams;
}

const ENGINE_LABELS: Record<UpstreamRtEngineId, string> = {
  cloudy: 'CLOUDY',
  pyneb: 'PyNeb',
  radmc3d: 'RADMC-3D',
  rascas: 'RASCAS',
  powderday: 'Powderday',
  thor: 'THOR',
  smart: 'SMART',
};

const RT_PRESETS: readonly RtPreset[] = [
  {
    id: 'cgm_hm12',
    label: 'CGM Photoionized Cloud (CLOUDY c23 / HM12)',
    params: {
      engine: 'cloudy',
      cloudy_version: 'c23',
      radiation_field: 'hm12',
      model_name: 'cgm_hm12_z05',
      log_hden: -2.5,
      log_u: -2.0,
      log_z_solar: -0.5,
      log_nh_stop: 19.0,
      temperature_k: 12000,
      electron_density_cm3: 0.0036,
      redshift: 0.5,
      bb_temp_k: 40000,
      n_photons: 50000,
      v_exp_kms: 120,
      tau_dust: 0.05,
      dust_to_gas_ratio: 0.003,
      inclination_deg: 45,
    },
  },
  {
    id: 'hii_orion',
    label: 'Orion H II Region (PyNeb Diagnostics)',
    params: {
      engine: 'pyneb',
      cloudy_version: 'c23',
      radiation_field: 'blackbody',
      model_name: 'orion_hii_nebula',
      log_hden: 2.4,
      log_u: -2.3,
      log_z_solar: -0.05,
      log_nh_stop: 21.0,
      temperature_k: 8500,
      electron_density_cm3: 1500,
      redshift: 0.0,
      bb_temp_k: 39000,
      n_photons: 50000,
      v_exp_kms: 20,
      tau_dust: 0.35,
      dust_to_gas_ratio: 0.01,
      inclination_deg: 30,
    },
  },
  {
    id: 'lya_shell',
    label: 'Ly-alpha Expanding Shell (RASCAS MCRT)',
    params: {
      engine: 'rascas',
      cloudy_version: 'c23',
      radiation_field: 'starburst',
      model_name: 'lya_shell_z3',
      log_hden: -1.0,
      log_u: -2.2,
      log_z_solar: -0.8,
      log_nh_stop: 20.2,
      temperature_k: 10000,
      electron_density_cm3: 10,
      redshift: 3.1,
      bb_temp_k: 45000,
      n_photons: 100000,
      v_exp_kms: 180,
      tau_dust: 0.25,
      dust_to_gas_ratio: 0.005,
      inclination_deg: 45,
    },
  },
  {
    id: 'ulirg_dust',
    label: 'Dusty Starburst SED (Powderday / Hyperion)',
    params: {
      engine: 'powderday',
      cloudy_version: 'c23',
      radiation_field: 'starburst',
      model_name: 'ulirg_dust_rt',
      log_hden: 1.5,
      log_u: -2.5,
      log_z_solar: 0.1,
      log_nh_stop: 22.0,
      temperature_k: 9000,
      electron_density_cm3: 120,
      redshift: 2.0,
      bb_temp_k: 35000,
      n_photons: 200000,
      v_exp_kms: 220,
      tau_dust: 2.4,
      dust_to_gas_ratio: 0.015,
      inclination_deg: 60,
    },
  },
  {
    id: 'thor_lya',
    label: 'CGM Ly-alpha Halo Transfer (THOR)',
    params: {
      engine: 'thor',
      cloudy_version: 'c23',
      radiation_field: 'hm12',
      model_name: 'thor_cgm_lya',
      log_hden: -2.0,
      log_u: -1.8,
      log_z_solar: -0.6,
      log_nh_stop: 19.6,
      temperature_k: 14000,
      electron_density_cm3: 0.02,
      redshift: 2.5,
      bb_temp_k: 42000,
      n_photons: 100000,
      v_exp_kms: 140,
      tau_dust: 0.15,
      dust_to_gas_ratio: 0.004,
      inclination_deg: 50,
    },
  },
  {
    id: 'smart_agn',
    label: 'AGN Dusty Torus & NLR (SMART)',
    params: {
      engine: 'smart',
      cloudy_version: 'c23',
      radiation_field: 'agn',
      model_name: 'smart_agn_torus',
      log_hden: 3.0,
      log_u: -1.2,
      log_z_solar: 0.2,
      log_nh_stop: 23.0,
      temperature_k: 16000,
      electron_density_cm3: 500,
      redshift: 1.2,
      bb_temp_k: 80000,
      n_photons: 150000,
      v_exp_kms: 400,
      tau_dust: 3.2,
      dust_to_gas_ratio: 0.02,
      inclination_deg: 70,
    },
  },
];

function injectUpstreamRtStyles(): void {
  if (document.querySelector('style[data-upstream-rt-style]')) return;
  const style = document.createElement('style');
  style.setAttribute('data-upstream-rt-style', '1');
  style.textContent = `
    .urt-modal-dialog {
      width: min(1180px, 96vw);
      max-height: 92vh;
      display: flex;
      flex-direction: column;
      background: var(--bg-panel, #111622);
      color: var(--text-primary, #f1f5f9);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.24));
      border-radius: 14px;
      box-shadow: 0 24px 64px rgba(2, 6, 23, 0.55);
      overflow: hidden;
    }
    .urt-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 18px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      background: var(--bg-elevated, rgba(15, 23, 42, 0.72));
    }
    .urt-header-left {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .urt-title {
      margin: 0;
      font-size: 16px;
      font-weight: 700;
      color: var(--text-primary, #f8fafc);
    }
    .urt-subtitle {
      font-size: 12px;
      color: var(--text-secondary, #94a3b8);
    }
    .urt-provenance-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.03em;
      text-transform: uppercase;
      border: 1px solid rgba(56, 189, 248, 0.45);
      background: rgba(14, 165, 233, 0.14);
      color: #7dd3fc;
    }
    .urt-provenance-badge.is-upstream {
      border-color: rgba(52, 211, 153, 0.55);
      background: rgba(16, 185, 129, 0.16);
      color: #6ee7b7;
    }
    .urt-body {
      display: grid;
      grid-template-columns: 350px 1fr;
      gap: 16px;
      padding: 16px;
      overflow-y: auto;
      min-height: 580px;
    }
    @media (max-width: 920px) {
      .urt-body { grid-template-columns: 1fr; }
    }
    .urt-sidebar {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 14px;
      border-radius: 10px;
      background: var(--bg-surface, rgba(15, 23, 42, 0.56));
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
    }
    .urt-step-label {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--text-secondary, #94a3b8);
      margin: 2px 0 4px;
    }
    .urt-engine-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 6px;
    }
    .urt-engine-pill {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 2px;
      padding: 7px 8px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.25));
      background: var(--bg-panel, #0f172a);
      color: var(--text-primary, #e2e8f0);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: border-color 140ms ease, background 140ms ease;
    }
    .urt-engine-pill.is-active {
      border-color: #38bdf8;
      background: rgba(56, 189, 248, 0.16);
      color: #f8fafc;
    }
    .urt-engine-pill:focus-visible,
    .urt-btn:focus-visible,
    .urt-tab:focus-visible,
    .urt-field input:focus-visible,
    .urt-field select:focus-visible,
    .urt-deck-textarea:focus-visible {
      outline: 2px solid #38bdf8;
      outline-offset: 2px;
    }
    .urt-pill-state {
      font-size: 10px;
      font-weight: 600;
      color: var(--text-secondary, #94a3b8);
    }
    .urt-pill-state.is-ready {
      color: #34d399;
    }
    .urt-field-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .urt-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 12px;
      color: var(--text-secondary, #cbd5e1);
    }
    .urt-field input,
    .urt-field select {
      width: 100%;
      padding: 6px 8px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: var(--bg-panel, #0f172a);
      color: var(--text-primary, #f8fafc);
      font-size: 12px;
      font-family: ${UI_MONO};
    }
    .urt-check-row {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: var(--text-primary, #e2e8f0);
    }
    .urt-btn-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .urt-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 7px 12px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
      background: var(--bg-elevated, #1e293b);
      color: var(--text-primary, #f8fafc);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .urt-btn-primary {
      background: linear-gradient(135deg, #0284c7, #2563eb);
      border-color: rgba(125, 211, 252, 0.55);
      color: #ffffff;
    }
    .urt-btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .urt-main {
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-width: 0;
    }
    .urt-deck-card,
    .urt-viz-card {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 12px;
      border-radius: 10px;
      background: var(--bg-surface, rgba(15, 23, 42, 0.56));
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
    }
    .urt-deck-textarea {
      width: 100%;
      min-height: 132px;
      resize: vertical;
      padding: 10px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: #090f1d;
      color: #e2e8f0;
      font-family: ${UI_MONO};
      font-size: 12px;
      line-height: 1.45;
    }
    .urt-kpi-row {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    .urt-kpi-card {
      padding: 9px 10px;
      border-radius: 8px;
      background: var(--bg-panel, #0f172a);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
    }
    .urt-kpi-label {
      font-size: 11px;
      color: var(--text-secondary, #94a3b8);
    }
    .urt-kpi-value {
      font-size: 14px;
      font-weight: 700;
      font-family: ${UI_MONO};
      color: var(--text-primary, #f8fafc);
      margin-top: 2px;
    }
    .urt-tabs {
      display: flex;
      gap: 6px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      padding-bottom: 6px;
    }
    .urt-tab {
      padding: 6px 11px;
      border-radius: 7px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary, #cbd5e1);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .urt-tab[aria-selected="true"] {
      background: rgba(56, 189, 248, 0.16);
      border-color: rgba(56, 189, 248, 0.45);
      color: #f8fafc;
    }
    .urt-canvas {
      width: 100%;
      height: 250px;
      display: block;
      border-radius: 8px;
      background: #070d19;
      border: 1px solid rgba(148, 163, 184, 0.2);
    }
    .urt-table-wrap {
      max-height: 175px;
      overflow-y: auto;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
    }
    .urt-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      font-family: ${UI_MONO};
    }
    .urt-table th,
    .urt-table td {
      padding: 6px 8px;
      text-align: left;
      border-bottom: 1px solid rgba(148, 163, 184, 0.14);
    }
    .urt-table th {
      position: sticky;
      top: 0;
      background: #0f172a;
      color: #94a3b8;
      font-family: ${UI_SANS};
      font-size: 11px;
      text-transform: uppercase;
    }
    .urt-script-pre {
      margin: 0;
      padding: 10px;
      max-height: 240px;
      overflow: auto;
      border-radius: 8px;
      background: #070d19;
      color: #e2e8f0;
      font-family: ${UI_MONO};
      font-size: 12px;
      line-height: 1.45;
      border: 1px solid rgba(148, 163, 184, 0.2);
    }
    .urt-status-note {
      font-size: 12px;
      color: var(--text-secondary, #cbd5e1);
    }
    @media (prefers-reduced-motion: reduce) {
      .urt-engine-pill,
      .urt-btn,
      .urt-tab {
        transition: none !important;
        animation: none !important;
      }
    }
  `;
  document.head.appendChild(style);
}

export interface UpstreamRtWorkbenchModalOptions {
  onNotify?: (title: string, subtitle?: string) => void;
}

export class UpstreamRtWorkbenchModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => bindRovingTablist(tl));
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  public readonly el: HTMLDivElement;
  private readonly options: UpstreamRtWorkbenchModalOptions;
  private modalOpen = false;
  private params: UpstreamRtDeckParams = { ...RT_PRESETS[0].params };
  private statusData: UpstreamRtStatusResponse | null = null;
  private deckText = '';
  private deckFilename = 'cloudy.in';
  private localFilePath = '';
  private uploadedObservedLines: ObservedLineInput[] = [];
  private uploadedSpectrumText: string | null = null;
  private uploadNote = '';
  private preferUpstream = true;
  private lastRun: RunRtResponse | null = null;
  private activeTab: ResultTabId = 'cooling';
  private busy = false;
  private statusAbortController: AbortController | null = null;
  private deckAbortController: AbortController | null = null;
  private runAbortController: AbortController | null = null;
  private statusRequestGen = 0;
  private deckRequestGen = 0;
  private runRequestGen = 0;
  private keydownHandler: ((e: KeyboardEvent) => void) | null = null;

  constructor(options: UpstreamRtWorkbenchModalOptions = {}) {
    this.options = options;
    this.el = document.createElement('div');
    this.el.className = 'hs-modal-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.el.style.cssText =
      'position:fixed;inset:0;z-index:var(--z-modal);display:none;align-items:center;justify-content:center;background:rgba(2,6,23,0.72);backdrop-filter:blur(6px);';
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });
    const dialog = document.createElement('div');
    dialog.className = 'urt-modal-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'urt-modal-title');
    this.el.appendChild(dialog);
  }

  private focusTrap: ModalFocusTrap | null = null;

  public isOpen(): boolean {
    return this.modalOpen;
  }

  public open(): void {
    injectUpstreamRtStyles();
    this.modalOpen = true;
    this.el.setAttribute('aria-hidden', 'false');
    this.el.style.display = 'flex';
    if (!this.el.isConnected) {
      document.body.appendChild(this.el);
    }
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();

    if (!this.keydownHandler) {
      this.keydownHandler = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          consumeEscapeEvent(e);
          this.close();
          return;
        }
        if (e.key === 'Tab') {
          const focusables = Array.from(
            this.el.querySelectorAll<HTMLElement>(
              'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          );
          if (focusables.length === 0) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      };
      window.addEventListener('keydown', this.keydownHandler);
    }

    this.render();
    void this.fetchStatus(false);
    void this.generateDeck();
      this._bindRovingTablists();
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.modalOpen = false;
    this.busy = false;
    this.el.setAttribute('aria-hidden', 'true');
    this.statusAbortController?.abort();
    this.deckAbortController?.abort();
    this.runAbortController?.abort();
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    this.el.style.display = 'none';
  }

  public destroy(): void {
    this.close({ silent: true });
    this.focusTrap?.destroy();
    this.focusTrap = null;
    this.statusAbortController = null;
    this.deckAbortController = null;
    this.runAbortController = null;
    this.el.remove();
  }

  private async fetchStatus(refresh: boolean): Promise<void> {
    this.statusAbortController?.abort();
    this.statusAbortController = new AbortController();
    const gen = ++this.statusRequestGen;
    try {
      const qs = refresh ? '?refresh=1' : '';
      const res = await fetch(`${API_BASE}/api/upstream-rt/status${qs}`, {
        signal: this.statusAbortController.signal,
      });
      if (!res.ok) throw new Error(`Status probe failed (${res.status})`);
      const data = (await res.json()) as UpstreamRtStatusResponse;
      if (gen !== this.statusRequestGen) return;
      this.statusData = data;
      this.render();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      this.options.onNotify?.('Upstream RT Probe Failed', String(err));
    }
  }

  private async generateDeck(): Promise<void> {
    this.deckAbortController?.abort();
    this.deckAbortController = new AbortController();
    const gen = ++this.deckRequestGen;
    try {
      const res = await fetch(`${API_BASE}/api/upstream-rt/generate-deck`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.params),
        signal: this.deckAbortController.signal,
      });
      const payload = (await res.json()) as GenerateDeckResponse & { error?: string };
      if (!res.ok) throw new Error(payload.error || `Deck generation failed (${res.status})`);
      if (gen !== this.deckRequestGen) return;
      this.deckText = payload.deck_text;
      this.deckFilename = payload.filename;
      this.render();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      this.options.onNotify?.('Deck Generation Error', String(err));
    }
  }

  private async uploadInputFile(file: File): Promise<void> {
    try {
      const content = await file.text();
      const res = await fetch(`${API_BASE}/api/upstream-rt/upload-input`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file_name: file.name,
          content,
          kind: 'auto',
        }),
      });
      const payload = (await res.json()) as {
        file_name?: string;
        detected_kind?: string;
        count?: number;
        observed_lines?: ObservedLineInput[];
        deck_text?: string | null;
        observed_spectrum_text?: string | null;
        error?: string;
      };
      if (!res.ok) throw new Error(payload.error || `Upload failed (${res.status})`);
      if (payload.detected_kind === 'observed_lines' && payload.observed_lines?.length) {
        this.uploadedObservedLines = payload.observed_lines;
        this.uploadNote = `Uploaded ${payload.count} observed lines from ${payload.file_name}`;
      } else if (payload.detected_kind === 'spectrum_out' && payload.observed_spectrum_text) {
        this.uploadedSpectrumText = payload.observed_spectrum_text;
        this.uploadNote = `Uploaded RADMC-3D spectrum (${payload.count} pts) from ${payload.file_name}`;
      } else if (payload.deck_text) {
        this.deckText = payload.deck_text;
        this.deckFilename = payload.file_name || this.deckFilename;
        this.uploadNote = `Loaded deck ${this.deckFilename} (${payload.count} lines)`;
      }
      this.render();
      this.options.onNotify?.('Uploaded RT Input', this.uploadNote);
    } catch (err) {
      this.options.onNotify?.('Upload Failed', String(err));
    }
  }

  private async runPipeline(): Promise<void> {
    this.runAbortController?.abort();
    this.runAbortController = new AbortController();
    const gen = ++this.runRequestGen;
    this.busy = true;
    this.render();
    try {
      const res = await fetch(`${API_BASE}/api/upstream-rt/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          engine: this.params.engine,
          prefer_upstream: this.preferUpstream,
          deck_text: this.localFilePath.trim() ? null : this.deckText,
          input_file_path: this.localFilePath.trim() || null,
          observed_lines: this.uploadedObservedLines,
          observed_spectrum_text: this.uploadedSpectrumText,
          params: this.params,
        }),
        signal: this.runAbortController.signal,
      });
      const payload = (await res.json()) as RunRtResponse & { error?: string };
      if (!res.ok) throw new Error(payload.error || `Pipeline run failed (${res.status})`);
      if (gen !== this.runRequestGen) return;
      this.lastRun = payload;
      this.deckText = payload.deck_text;
      this.deckFilename = payload.deck_filename;
      this.busy = false;
      this.render();
      this.options.onNotify?.(
        `${ENGINE_LABELS[payload.engine]} Run Complete`,
        payload.engine_mode === 'upstream' ? 'Executed local upstream binary/package' : 'Analytical preview mode',
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (gen === this.runRequestGen) {
          this.busy = false;
        }
        return;
      }
      if (gen !== this.runRequestGen) return;
      this.busy = false;
      this.render();
      this.options.onNotify?.('Upstream RT Run Failed', String(err));
    }
  }

  private exportCsv(): void {
    if (!this.lastRun) return;
    const rows = ['line_id,wavelength_aa,flux_over_hb,emissivity_erg_cm3_s,optical_depth'];
    for (const r of this.lastRun.line_ratios) {
      rows.push(
        `${r.line_id},${r.wavelength_aa},${r.flux_over_hb},${r.emissivity_erg_cm3_s},${r.optical_depth}`,
      );
    }
    downloadTextFile(`${this.params.model_name}_${this.params.engine}_lines.csv`, rows.join('\n') + '\n', 'text/csv');
  }

  private render(): void {
    const dialog = this.el.querySelector('.urt-modal-dialog');
    if (!dialog) return;

    const currentMode = this.lastRun?.engine_mode ?? 'builtin_preview';
    const badgeClass = currentMode === 'upstream' ? 'urt-provenance-badge is-upstream' : 'urt-provenance-badge';
    const badgeLabel =
      this.lastRun?.engine_label
        ? escapeHtml(this.lastRun.engine_label)
        : currentMode === 'upstream'
          ? `Upstream (${escapeHtml(this.lastRun?.upstream_version ?? 'local')})`
          : 'Analytical Preview (HaloSight built-in)';

    const enginesHtml = (Object.keys(ENGINE_LABELS) as UpstreamRtEngineId[])
      .map((eng) => {
        const probe = this.statusData?.engines.find((e) => e.id === eng);
        const avail = Boolean(probe?.available);
        const stateText = probe ? (avail ? 'Installed' : 'Preview') : 'Probing';
        const active = this.params.engine === eng ? ' is-active' : '';
        const hint = probe?.install_hint ?? `Select ${ENGINE_LABELS[eng]} engine`;
        return `
          <button type="button" class="urt-engine-pill${active}" data-engine="${eng}" data-tooltip="${escapeHtml(hint)}">
            <span>${ENGINE_LABELS[eng]}</span>
            <span class="urt-pill-state${avail ? ' is-ready' : ''}">${stateText}</span>
          </button>
        `;
      })
      .join('');

    const presetOptions = RT_PRESETS.map(
      (p) => `<option value="${p.id}">${escapeHtml(p.label)}</option>`,
    ).join('');

    const summary = this.lastRun?.summary;
    const kpisHtml = summary
      ? `
        <div class="urt-kpi-row">
          <div class="urt-kpi-card">
            <div class="urt-kpi-label">Equilibrium T</div>
            <div class="urt-kpi-value">${safeFixed(summary.equilibrium_temp_k, 0)} K</div>
          </div>
          <div class="urt-kpi-card">
            <div class="urt-kpi-label">Electron Density</div>
            <div class="urt-kpi-value">${safeFixed(summary.electron_density_cm3, 3)} cm⁻³</div>
          </div>
          <div class="urt-kpi-card">
            <div class="urt-kpi-label">Escape Fraction</div>
            <div class="urt-kpi-value">${safeFixed(summary.escape_fraction * 100, 1)}%</div>
          </div>
          <div class="urt-kpi-card">
            <div class="urt-kpi-label">Runtime</div>
            <div class="urt-kpi-value">${this.lastRun?.elapsed_ms ?? 0} ms</div>
          </div>
        </div>
      `
      : '';

    const tabContentHtml = this.renderTabContent();

    dialog.innerHTML = `
      <div class="urt-header">
        <div class="urt-header-left">
          <div>
            <h2 id="urt-modal-title" class="urt-title">Upstream Photoionization &amp; RT Workbench</h2>
            <div class="urt-subtitle">CLOUDY | PyNeb | RASCAS | Powderday | THOR | SMART</div>
          </div>
          <span class="${badgeClass}" data-tooltip="${escapeHtml(this.lastRun?.provenance_note ?? 'Execution provenance badge')}">${badgeLabel}</span>
        </div>
        <div class="urt-btn-row">
          <button type="button" class="urt-btn" id="urt-refresh-status" data-tooltip="Re-probe local upstream binaries and Python packages">Refresh Probe</button>
          <button type="button" class="urt-btn" id="urt-close-btn" aria-label="Close modal" data-tooltip="Close workbench (Esc)">${iconSvg('close', 14)} Close</button>
        </div>
      </div>

      <div class="urt-body">
        <aside class="urt-sidebar">
          <div>
            <div class="urt-step-label">Step 1: Select Upstream Engine</div>
            <div class="urt-engine-grid">${enginesHtml}</div>
          </div>

          <div class="urt-field">
            <label for="urt-preset">Astrophysical Preset</label>
            <select id="urt-preset">${presetOptions}</select>
          </div>

          <div>
            <div class="urt-step-label">Step 2: Physical Parameters</div>
            <div class="urt-field-grid">
              <label class="urt-field">Model Name
                <input id="urt-model-name" type="text" value="${escapeHtml(this.params.model_name)}" maxlength="48" />
              </label>
              <label class="urt-field">Radiation Field
                <select id="urt-rad-field">
                  ${(['hm12', 'fg20', 'agn', 'blackbody', 'starburst'] as RadiationField[])
                    .map(
                      (rf) =>
                        `<option value="${rf}"${this.params.radiation_field === rf ? ' selected' : ''}>${rf.toUpperCase()}</option>`,
                    )
                    .join('')}
                </select>
              </label>
              <label class="urt-field">log₁₀ n_H (cm⁻³)
                <input id="urt-log-hden" type="number" step="0.1" min="-8" max="12" value="${this.params.log_hden}" />
              </label>
              <label class="urt-field">log₁₀ U
                <input id="urt-log-u" type="number" step="0.1" min="-6" max="2" value="${this.params.log_u}" />
              </label>
              <label class="urt-field">log₁₀ (Z / Z☉)
                <input id="urt-log-z" type="number" step="0.1" min="-4" max="1.5" value="${this.params.log_z_solar}" />
              </label>
              <label class="urt-field">log₁₀ N_H Stop (cm⁻²)
                <input id="urt-log-nh" type="number" step="0.1" min="14" max="25" value="${this.params.log_nh_stop}" />
              </label>
              <label class="urt-field">T_e (K)
                <input id="urt-temp" type="number" step="500" min="10" max="100000000" value="${this.params.temperature_k}" />
              </label>
              <label class="urt-field">n_e (cm⁻³)
                <input id="urt-ne" type="number" step="10" min="0.0001" max="100000000" value="${this.params.electron_density_cm3}" />
              </label>
              <label class="urt-field">Redshift z
                <input id="urt-redshift" type="number" step="0.1" min="0" max="15" value="${this.params.redshift}" />
              </label>
              <label class="urt-field">v_exp (km s⁻¹)
                <input id="urt-vexp" type="number" step="10" min="0" max="3000" value="${this.params.v_exp_kms}" />
              </label>
              <label class="urt-field">Dust Optical Depth
                <input id="urt-tau-dust" type="number" step="0.05" min="0" max="50" value="${this.params.tau_dust}" />
              </label>
              <label class="urt-field">CLOUDY Version
                <select id="urt-cloudy-ver">
                  <option value="c23"${this.params.cloudy_version === 'c23' ? ' selected' : ''}>c23</option>
                  <option value="c17"${this.params.cloudy_version === 'c17' ? ' selected' : ''}>c17</option>
                </select>
              </label>
            </div>
          </div>

          <label class="urt-field">Local Confined Input File Path (Optional)
            <input id="urt-local-path" type="text" placeholder="/path/to/cloudy.in or params_RASCAS.cfg" value="${escapeHtml(this.localFilePath)}" />
          </label>

          <div class="urt-btn-row">
            <label for="urt-upload-file" class="urt-btn" data-tooltip="Upload a native deck, PyNeb observed line-flux CSV, or RADMC-3D spectrum.out">Upload Deck / CSV / spectrum.out</label>
            <input id="urt-upload-file" type="file" accept=".in,.inp,.cfg,.py,.toml,.yaml,.yml,.csv,.tsv,.out,.txt,.dat" style="display:none;" />
          </div>
          ${this.uploadNote ? `<div class="urt-status-note">${escapeHtml(this.uploadNote)}</div>` : ''}

          <label class="urt-check-row">
            <input id="urt-prefer-upstream" type="checkbox"${this.preferUpstream ? ' checked' : ''} />
            <span>Prefer installed upstream binary/package when available</span>
          </label>

          <div class="urt-btn-row">
            <button type="button" class="urt-btn" id="urt-gen-deck" data-tooltip="Generate a validated native input deck from current parameters">Generate Deck</button>
            <button type="button" class="urt-btn urt-btn-primary" id="urt-run-btn"${this.busy ? ' disabled' : ''} data-tooltip="Execute upstream engine or analytical preview">${this.busy ? 'Running...' : 'Run Pipeline'}</button>
          </div>
          <div class="urt-status-note" role="status" aria-live="polite">${escapeHtml(this.statusData?.message ?? 'Probing local upstream environment...')}</div>
        </aside>

        <section class="urt-main">
          <div class="urt-deck-card">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div class="urt-step-label">Step 3: Native Input Deck Editor (${escapeHtml(this.deckFilename)})</div>
              <div class="urt-btn-row">
                <button type="button" class="urt-btn" id="urt-copy-deck" data-tooltip="Copy native input deck to clipboard">Copy Deck</button>
                <button type="button" class="urt-btn" id="urt-export-deck" data-tooltip="Download native input deck file">Export ${escapeHtml(this.deckFilename)}</button>
                <button type="button" class="urt-btn" id="urt-export-py"${this.lastRun ? '' : ' disabled'} data-tooltip="Download reproducible Python driver script">Export .py</button>
                <button type="button" class="urt-btn" id="urt-export-csv"${this.lastRun ? '' : ' disabled'} data-tooltip="Download emission line ratio CSV table">Export .csv</button>
                <button type="button" class="urt-btn" id="urt-export-bib"${this.lastRun ? '' : ' disabled'} data-tooltip="Download BibTeX citation">Export .bib</button>
                <button type="button" class="urt-btn" id="urt-export-prov"${this.lastRun ? '' : ' disabled'} data-tooltip="Download execution provenance JSON with step-level attribution">Export provenance.json</button>
              </div>
            </div>
            <textarea id="urt-deck-editor" class="urt-deck-textarea" aria-label="Native input deck editor">${escapeHtml(this.deckText)}</textarea>
          </div>

          <div class="urt-viz-card">
            <div class="urt-step-label">Step 4: Diagnostics, Cooling &amp; Emergent Spectrum</div>
            ${kpisHtml}
            <div class="urt-tabs" role="tablist" aria-label="RT diagnostic views">
              <button type="button" class="urt-tab" role="tab" tabindex="${(this.activeTab === 'cooling') ? '0' : '-1'}" data-tab="cooling" aria-selected="${this.activeTab === 'cooling'}">Cooling &amp; Heating</button>
              <button type="button" class="urt-tab" role="tab" tabindex="${(this.activeTab === 'lines') ? '0' : '-1'}" data-tab="lines" aria-selected="${this.activeTab === 'lines'}">Ionization &amp; Lines</button>
              <button type="button" class="urt-tab" role="tab" tabindex="${(this.activeTab === 'spectrum') ? '0' : '-1'}" data-tab="spectrum" aria-selected="${this.activeTab === 'spectrum'}">Emergent Spectrum</button>
              <button type="button" class="urt-tab" role="tab" tabindex="${(this.activeTab === 'script') ? '0' : '-1'}" data-tab="script" aria-selected="${this.activeTab === 'script'}">Reproducible Script</button>
            </div>
            ${tabContentHtml}
          </div>
        </section>
      </div>
    `;

    this.bindEvents(dialog);
    if (this.lastRun && this.activeTab !== 'script') {
      this.drawCanvas();
    }
  }

  private renderTabContent(): string {
    if (!this.lastRun) {
      return '<div class="urt-status-note" role="status" aria-live="polite">Click <strong>Run Pipeline</strong> to compute cooling curves, ionization fractions, nebular line ratios, and emergent spectra.</div>';
    }
    if (this.activeTab === 'script') {
      return `<pre class="urt-script-pre">${escapeHtml(this.lastRun.reproducible_script)}</pre>`;
    }
    const tableHtml =
      this.activeTab === 'lines'
        ? `
          <div class="urt-table-wrap">
            <table class="urt-table">
              <thead><tr><th>Line</th><th>Wavelength (Å)</th><th>Flux / Hβ</th><th>Optical Depth</th></tr></thead>
              <tbody>
                ${this.lastRun.line_ratios
                  .map(
                    (r) =>
                      `<tr><td>${escapeHtml(r.line_id)}</td><td>${safeFixed(r.wavelength_aa, 2)}</td><td>${safeFixed(r.flux_over_hb, 4)}</td><td>${safeFixed(r.optical_depth, 4)}</td></tr>`,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        `
        : '';
    return `<canvas role="img" id="urt-canvas" class="urt-canvas" aria-label="Upstream Rt Workbench urt plot"></canvas>${tableHtml}`;
  }

  private readParamsFromDom(dialog: Element): void {
    const num = (sel: string, fallback: number): number => {
      const el = dialog.querySelector<HTMLInputElement>(sel);
      if (!el) return fallback;
      const v = Number(el.value);
      return Number.isFinite(v) ? v : fallback;
    };
    const str = (sel: string, fallback: string): string => {
      const el = dialog.querySelector<HTMLInputElement | HTMLSelectElement>(sel);
      return el ? el.value : fallback;
    };
    this.params.model_name = str('#urt-model-name', this.params.model_name).trim() || 'halosight_rt_model';
    this.params.radiation_field = str('#urt-rad-field', this.params.radiation_field) as RadiationField;
    this.params.cloudy_version = str('#urt-cloudy-ver', this.params.cloudy_version) as CloudyVersion;
    this.params.log_hden = num('#urt-log-hden', this.params.log_hden);
    this.params.log_u = num('#urt-log-u', this.params.log_u);
    this.params.log_z_solar = num('#urt-log-z', this.params.log_z_solar);
    this.params.log_nh_stop = num('#urt-log-nh', this.params.log_nh_stop);
    this.params.temperature_k = num('#urt-temp', this.params.temperature_k);
    this.params.electron_density_cm3 = num('#urt-ne', this.params.electron_density_cm3);
    this.params.redshift = num('#urt-redshift', this.params.redshift);
    this.params.v_exp_kms = num('#urt-vexp', this.params.v_exp_kms);
    this.params.tau_dust = num('#urt-tau-dust', this.params.tau_dust);
    const localEl = dialog.querySelector<HTMLInputElement>('#urt-local-path');
    if (localEl) this.localFilePath = localEl.value;
    const prefEl = dialog.querySelector<HTMLInputElement>('#urt-prefer-upstream');
    if (prefEl) this.preferUpstream = prefEl.checked;
    const deckEl = dialog.querySelector<HTMLTextAreaElement>('#urt-deck-editor');
    if (deckEl) this.deckText = deckEl.value;
  }

  private bindEvents(dialog: Element): void {
    dialog.querySelector('#urt-close-btn')?.addEventListener('click', () => this.close());
    dialog.querySelector('#urt-refresh-status')?.addEventListener('click', () => {
      void this.fetchStatus(true);
    });

    dialog.querySelectorAll<HTMLButtonElement>('.urt-engine-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const eng = btn.dataset.engine as UpstreamRtEngineId | undefined;
        if (!eng) return;
        this.readParamsFromDom(dialog);
        this.params.engine = eng;
        void this.generateDeck();
      });
    });

    dialog.querySelector<HTMLSelectElement>('#urt-preset')?.addEventListener('change', (e) => {
      const id = (e.target as HTMLSelectElement).value;
      const preset = RT_PRESETS.find((p) => p.id === id);
      if (preset) {
        this.params = { ...preset.params };
        void this.generateDeck();
      }
    });

    dialog.querySelector('#urt-gen-deck')?.addEventListener('click', () => {
      this.readParamsFromDom(dialog);
      void this.generateDeck();
    });

    dialog.querySelector('#urt-run-btn')?.addEventListener('click', () => {
      this.readParamsFromDom(dialog);
      void this.runPipeline();
    });

    dialog.querySelector<HTMLTextAreaElement>('#urt-deck-editor')?.addEventListener('input', (e) => {
      this.deckText = (e.target as HTMLTextAreaElement).value;
    });

    dialog.querySelector('#urt-copy-deck')?.addEventListener('click', () => {
      this.readParamsFromDom(dialog);
      void copyTextToClipboard(this.deckText);
      this.options.onNotify?.('Copied Native Deck', this.deckFilename);
    });

    dialog.querySelector('#urt-export-deck')?.addEventListener('click', () => {
      this.readParamsFromDom(dialog);
      downloadTextFile(this.deckFilename, this.deckText, 'text/plain');
    });

    dialog.querySelector('#urt-export-py')?.addEventListener('click', () => {
      if (!this.lastRun) return;
      downloadTextFile(`${this.params.model_name}_${this.params.engine}.py`, this.lastRun.reproducible_script, 'text/x-python');
    });

    dialog.querySelector('#urt-export-csv')?.addEventListener('click', () => this.exportCsv());

    dialog.querySelector('#urt-export-bib')?.addEventListener('click', () => {
      if (!this.lastRun) return;
      downloadTextFile(`${this.params.engine}_citation.bib`, this.lastRun.bibtex + '\n', 'application/x-bibtex');
    });

    dialog.querySelector('#urt-export-prov')?.addEventListener('click', () => {
      if (!this.lastRun) return;
      const prov = {
        engine: this.lastRun.engine,
        engine_mode: this.lastRun.engine_mode,
        engine_label: this.lastRun.engine_label ?? 'Analytical Preview (HaloSight built-in)',
        engine_steps: this.lastRun.engine_steps ?? [],
        upstream_version: this.lastRun.upstream_version,
        provenance_note: this.lastRun.provenance_note,
        diagnostics: this.lastRun.diagnostics ?? null,
        summary: this.lastRun.summary,
      };
      downloadTextFile(
        `${this.params.model_name}_${this.params.engine}_provenance.json`,
        JSON.stringify(prov, null, 2) + '\n',
        'application/json',
      );
    });

    const uploadInput = dialog.querySelector<HTMLInputElement>('#urt-upload-file');
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) {
        void this.uploadInputFile(file);
        uploadInput.value = '';
      }
    });

    dialog.querySelectorAll<HTMLButtonElement>('.urt-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const id = tab.dataset.tab as ResultTabId | undefined;
        if (!id) return;
        this.activeTab = id;
        this.render();
      });
    });
  }

  private drawCanvas(): void {
    const canvas = this.el.querySelector<HTMLCanvasElement>('#urt-canvas');
    if (!canvas || !this.lastRun) return;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(320, rect.width || 680);
    const cssH = Math.max(200, rect.height || 250);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#070d19';
    ctx.fillRect(0, 0, cssW, cssH);

    const padL = 56;
    const padR = 20;
    const padT = 24;
    const padB = 36;
    const plotW = cssW - padL - padR;
    const plotH = cssH - padT - padB;

    // Frame
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    if (this.activeTab === 'cooling') {
      const pts = this.lastRun.cooling_curve;
      if (pts.length < 2) return;
      const xMin = pts[0].log_t_k;
      const xMax = pts[pts.length - 1].log_t_k;
      const yMin = -26.0;
      const yMax = -20.5;
      const toX = (x: number) => padL + ((x - xMin) / Math.max(1e-6, xMax - xMin)) * plotW;
      const toY = (y: number) => padT + plotH - ((y - yMin) / (yMax - yMin)) * plotH;

      const drawSeries = (getter: (p: CoolingPoint) => number, color: string, dash: number[] = []) => {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.setLineDash(dash);
        ctx.beginPath();
        pts.forEach((p, idx) => {
          const x = toX(p.log_t_k);
          const y = Math.max(padT, Math.min(padT + plotH, toY(getter(p))));
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.restore();
      };

      drawSeries((p) => p.log_lambda_total, '#38bdf8');
      drawSeries((p) => p.log_lambda_metals, '#f472b6', [5, 4]);
      drawSeries((p) => p.log_heating, '#fbbf24', [2, 3]);

      ctx.fillStyle = '#cbd5e1';
      ctx.font = `11px ${UI_SANS}`;
      ctx.fillText('log₁₀ T (K)', padL + plotW / 2 - 28, cssH - 10);
      ctx.fillText('Total Cooling (cyan) | Metals (pink) | Photo-Heating (amber)', padL + 8, padT - 7);
    } else if (this.activeTab === 'lines') {
      const ions = this.lastRun.ionization_fractions;
      if (ions.length === 0) return;
      const barW = Math.max(16, (plotW - 24) / ions.length - 8);
      ions.forEach((ion, idx) => {
        const x = padL + 12 + idx * (barW + 8);
        const h = Math.max(2, Math.min(1, ion.fraction) * (plotH - 18));
        const y = padT + plotH - h;
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(x, y, barW, h);
        ctx.fillStyle = '#cbd5e1';
        ctx.font = `10px ${UI_MONO}`;
        ctx.fillText(ion.species, x, cssH - 14);
      });
      ctx.fillStyle = '#cbd5e1';
      ctx.font = `11px ${UI_SANS}`;
      ctx.fillText('Ionization Fractions f(X)', padL + 8, padT - 7);
    } else if (this.activeTab === 'spectrum') {
      const spec = this.lastRun.emergent_spectrum;
      if (spec.length < 2) return;
      const isLogX = spec[0].coord_unit === 'um';
      const xs = spec.map((s) => (isLogX ? Math.log10(Math.max(s.coord, 1e-4)) : s.coord));
      const xMin = Math.min(...xs);
      const xMax = Math.max(...xs);
      const yMax = Math.max(0.01, ...spec.map((s) => Math.max(s.flux_intrinsic, s.flux_emergent)));
      const toX = (v: number) => padL + ((v - xMin) / Math.max(1e-6, xMax - xMin)) * plotW;
      const toY = (v: number) => padT + plotH - (v / yMax) * (plotH - 10);

      const drawSpec = (getter: (s: EmergentSpectrumPoint) => number, color: string, dash: number[] = []) => {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.setLineDash(dash);
        ctx.beginPath();
        spec.forEach((pt, idx) => {
          const x = toX(xs[idx]);
          const y = toY(getter(pt));
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.restore();
      };

      drawSpec((s) => s.flux_intrinsic, '#94a3b8', [4, 4]);
      drawSpec((s) => s.flux_emergent, '#34d399');

      ctx.fillStyle = '#cbd5e1';
      ctx.font = `11px ${UI_SANS}`;
      const xLabel = isLogX ? 'log₁₀ Wavelength (μm)' : 'Velocity Offset (km s⁻¹)';
      ctx.fillText(xLabel, padL + plotW / 2 - 55, cssH - 10);
      ctx.fillText('Intrinsic (dashed) | Emergent (emerald)', padL + 8, padT - 7);
    }
  }
}
