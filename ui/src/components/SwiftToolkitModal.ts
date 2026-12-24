import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import { workspaceRouter } from '../state/workspaceRouter';
import { escapeHtml } from '../utils/mathFormat';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { setDetectedOnlyBadge } from '../lib/engineLabel';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
import {
  McmcSimRealToolsBar,
  buildProvenanceJsonPayload,
  buildReproducibleScriptHeader,
  type EngineProvenanceMode,
  type UploadedDatasetInspection,
  type UpstreamRunResponse,
} from '../lib/mcmcSimRealTools';
export type SwiftPresetId =
  | 'eagle_xl'
  | 'colibre'
  | 'flamingo_l1_m8'
  | 'flamingo_l2p8_m9'
  | 'flamingo_jet_fgas_m8';

export type SwiftAgnMode = 'thermal' | 'kinetic_jet';

export type SwiftTabId = 'baryon' | 'gsmf-sfrd' | 'phase' | 'exports' | 'lab';
export type SwiftExportTabId = 'python' | 'yaml' | 'bibtex';

export interface SwiftToolkitRequestPayload {
  preset: SwiftPresetId;
  redshift: number;
  log_m500c_msun: number;
  box_size_cmpc: number;
  log_mgas_msun: number;
  agn_mode: SwiftAgnMode;
  agn_delta_t_log10: number;
  agn_feedback_scale: number;
  sn_feedback_scale: number;
  snapshot_id: string;
  catalog_id: string;
}

export interface SwiftPresetOption {
  id: SwiftPresetId;
  label: string;
  hydroScheme: string;
  defaults: SwiftToolkitRequestPayload;
}

export const SWIFT_PRESETS: readonly SwiftPresetOption[] = [
  {
    id: 'flamingo_l1_m8',
    label: 'FLAMINGO L1_m8 Fiducial',
    hydroScheme: 'SPHENIX SPH (Thermal AGN)',
    defaults: {
      preset: 'flamingo_l1_m8',
      redshift: 0.0,
      log_m500c_msun: 14.5,
      box_size_cmpc: 1000.0,
      log_mgas_msun: 8.13,
      agn_mode: 'thermal',
      agn_delta_t_log10: 7.78,
      agn_feedback_scale: 1.0,
      sn_feedback_scale: 1.0,
      snapshot_id: 'flamingo_L1_m8_0077',
      catalog_id: 'soap_L1_m8_0077',
    },
  },
  {
    id: 'eagle_xl',
    label: 'EAGLE-XL Reference',
    hydroScheme: 'SPHENIX SPH (Borrow+22)',
    defaults: {
      preset: 'eagle_xl',
      redshift: 0.0,
      log_m500c_msun: 13.5,
      box_size_cmpc: 100.0,
      log_mgas_msun: 6.26,
      agn_mode: 'thermal',
      agn_delta_t_log10: 8.5,
      agn_feedback_scale: 1.0,
      sn_feedback_scale: 1.0,
      snapshot_id: 'eagle_xl_0036',
      catalog_id: 'velociraptor_0036',
    },
  },
  {
    id: 'colibre',
    label: 'COLIBRE Cold ISM + Dust',
    hydroScheme: 'SPHENIX SPH + Cold ISM + Grain Dust',
    defaults: {
      preset: 'colibre',
      redshift: 0.0,
      log_m500c_msun: 12.2,
      box_size_cmpc: 50.0,
      log_mgas_msun: 5.3,
      agn_mode: 'thermal',
      agn_delta_t_log10: 8.5,
      agn_feedback_scale: 0.9,
      sn_feedback_scale: 1.05,
      snapshot_id: 'colibre_0127',
      catalog_id: 'soap_colibre_0127',
    },
  },
  {
    id: 'flamingo_l2p8_m9',
    label: 'FLAMINGO L2p8_m9 Wide-Field',
    hydroScheme: 'SPHENIX SPH (Thermal AGN)',
    defaults: {
      preset: 'flamingo_l2p8_m9',
      redshift: 0.0,
      log_m500c_msun: 14.8,
      box_size_cmpc: 2800.0,
      log_mgas_msun: 9.03,
      agn_mode: 'thermal',
      agn_delta_t_log10: 7.95,
      agn_feedback_scale: 1.05,
      sn_feedback_scale: 0.95,
      snapshot_id: 'flamingo_L2p8_m9_0077',
      catalog_id: 'soap_L2p8_m9_0077',
    },
  },
  {
    id: 'flamingo_jet_fgas_m8',
    label: 'FLAMINGO Jet AGN (fgas -8σ)',
    hydroScheme: 'SPHENIX SPH (Kinetic Jet AGN)',
    defaults: {
      preset: 'flamingo_jet_fgas_m8',
      redshift: 0.0,
      log_m500c_msun: 14.5,
      box_size_cmpc: 1000.0,
      log_mgas_msun: 9.03,
      agn_mode: 'kinetic_jet',
      agn_delta_t_log10: 8.3,
      agn_feedback_scale: 1.85,
      sn_feedback_scale: 1.0,
      snapshot_id: 'flamingo_Jet_fgas_m8s_0077',
      catalog_id: 'soap_Jet_fgas_m8s_0077',
    },
  },
] as const;

export function defaultSwiftToolkitRequest(
  presetId: SwiftPresetId = 'flamingo_l1_m8',
): SwiftToolkitRequestPayload {
  const found = SWIFT_PRESETS.find((p) => p.id === presetId) ?? SWIFT_PRESETS[0];
  return { ...found.defaults };
}

export function normalizeSwiftPresetId(raw: string | null | undefined): SwiftPresetId | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  const match = SWIFT_PRESETS.find((p) => p.id === cleaned);
  return match ? match.id : null;
}

interface BaryonFractionPoint {
  log_m500c_msun: number;
  f_gas: number;
  f_star: number;
  f_baryon: number;
  f_gas_obs_fiducial: number;
  f_baryon_cosmic_ratio: number;
}

interface RadialBaryonPoint {
  r_over_r500c: number;
  f_gas_cum: number;
  f_star_cum: number;
  f_baryon_cum: number;
}

interface GsmfPoint {
  log_mstar_msun: number;
  log_phi_model: number;
  log_phi_obs: number;
}

interface SfrdPoint {
  redshift: number;
  sfrd_model: number;
  sfrd_md14: number;
}

interface PhaseBreakdown {
  igm_frac: number;
  whim_icm_frac: number;
  cool_ism_frac: number;
  sf_eos_frac: number;
  feedback_hot_frac: number;
}

interface GasPhaseDiagram {
  nx: number;
  ny: number;
  log_nh_min: number;
  log_nh_max: number;
  log_t_min: number;
  log_t_max: number;
  mass_fraction_grid: number[];
  max_cell_fraction: number;
  breakdown: PhaseBreakdown;
}

interface SwiftKpiSummary {
  r500c_kpc: number;
  t500c_kev: number;
  target_f_gas_500c: number;
  target_f_star_500c: number;
  target_f_baryon_500c: number;
  cosmic_f_baryon: number;
  baryon_retention_pct: number;
  sfrd_at_z: number;
  sfrd_peak_z: number;
  log_rho_star_z0_msun_cmpc3: number;
  gsmf_mstar_knee_log10: number;
  agn_jet_velocity_kms: number;
  n_gas_particles_r500c?: number;
  gsmf_completeness_log10?: number;
  box_volume_cmpc3?: number;
}

interface SwiftToolkitResponse {
  engine_mode?: string;
  engine_used?: string;
  upstream_package?: string;
  upstream_version?: string;
  compiled_swift_binary_used?: boolean;
  provenance_note?: string;
  upstream_result?: Record<string, unknown>;
  env_group?: string | null;
  preset: SwiftPresetId;
  preset_label: string;
  hydro_scheme: string;
  agn_mode: SwiftAgnMode;
  agn_mode_label: string;
  redshift: number;
  log_m500c_msun: number;
  box_size_cmpc: number;
  log_mgas_msun: number;
  snapshot_id: string;
  catalog_id: string;
  kpi: SwiftKpiSummary;
  baryon_fraction_curve: BaryonFractionPoint[];
  radial_baryon_profile: RadialBaryonPoint[];
  gsmf: GsmfPoint[];
  sfrd_history: SfrdPoint[];
  phase_diagram: GasPhaseDiagram;
  run_swiftsimio_py: string;
  swift_params_yml: string;
  bibtex: string;
}

interface SwiftBridgeStatusResponse {
  native_engine: string;
  native_available: boolean;
  python_available: boolean;
  swiftsimio_available: boolean;
  swiftsimio_version: string | null;
  velociraptor_available: boolean;
  velociraptor_version: string | null;
  unyt_available: boolean;
  unyt_version: string | null;
  external_bridge_ready: boolean;
  install_command: string;
}

export interface SwiftToolkitModalOptions {
  onNotify?: (msg: string, sub?: string) => void;
  onPopOut?: () => void;
}

export interface SwiftOpenOptions {
  popout?: boolean;
  presetId?: string | null;
  preset?: string | null;
}

function fmtFinite(val: number | null | undefined, digits = 2, fallback = '--'): string {
  return typeof val === 'number' && Number.isFinite(val) ? val.toFixed(digits) : fallback;
}

function fmtExpFinite(val: number | null | undefined, digits = 2, fallback = '--'): string {
  return typeof val === 'number' && Number.isFinite(val) ? val.toExponential(digits) : fallback;
}

let styleInjected = false;

function injectStyles(): void {
  if (styleInjected || typeof document === 'undefined') return;
  styleInjected = true;
  const style = document.createElement('style');
  style.id = 'swift-toolkit-styles';
  style.textContent = `
.swt-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 200);
  display: none;
  align-items: center;
  justify-content: center;
  background: var(--modal-scrim);
  backdrop-filter: blur(8px);
  padding: 20px;
}
.swt-backdrop.open {
  display: flex;
}
.swt-backdrop.swt-popout {
  padding: 0;
  background: var(--bg-canvas);
}
.swt-dialog {
  width: min(1320px, 96vw);
  height: min(860px, 92vh);
  display: flex;
  flex-direction: column;
  background: var(--bg-surface-solid);
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  box-shadow: var(--shadow-modal);
  color: var(--text-primary);
  overflow: hidden;
  font-family: var(--font-sans);
}
.swt-backdrop.swt-popout .swt-dialog {
  width: 100vw;
  height: var(--vh, 100vh);
  border-radius: 0;
  border: none;
  box-shadow: none;
}
.swt-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  background: var(--bg-chrome);
  border-bottom: 1px solid var(--border-hairline);
}
.swt-title-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.swt-title {
  margin: 0;
  font-size: var(--fs-lg);
  font-weight: 600;
  color: var(--text-primary);
}
.swt-subtitle {
  font-size: var(--fs-xs);
  color: var(--text-muted);
}
.swt-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.swt-provenance-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(14, 116, 144, 0.28);
  color: #e0f2fe;
  white-space: nowrap;
}
[data-theme="light"] .swt-provenance-badge {
  background: #e0f2fe;
  border-color: #0284c7;
  color: #0c4a6e;
}
.swt-btn {
  appearance: none;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface-2);
  color: var(--text-primary);
  border-radius: 6px;
  padding: 6px 12px;
  min-height: 24px;
  min-width: 24px;
  font-size: var(--fs-sm);
  font-weight: 500;
  cursor: pointer;
}
.swt-btn:hover {
  background: var(--bg-hover);
}
.swt-btn:focus-visible,
.swt-tab:focus-visible,
.swt-preset-btn:focus-visible,
.swt-input:focus-visible,
.swt-select:focus-visible {
  outline: 2px solid var(--accent-text);
  outline-offset: 2px;
}
.swt-btn-primary {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
}
.swt-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 320px 1fr;
}
.swt-body.swt-body-lab {
  grid-template-columns: 1fr;
}
.swt-body.swt-body-lab .swt-sidebar,
.swt-body.swt-body-lab .swt-kpi-strip {
  display: none;
}
@media (max-width: 920px) {
  .swt-body {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
}
.swt-sidebar {
  border-right: 1px solid var(--border-hairline);
  background: var(--bg-surface);
  padding: 12px 14px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.swt-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-hairline);
}
.swt-section:last-child {
  border-bottom: none;
}
.swt-section-title {
  font-size: var(--fs-xs);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
}
.swt-preset-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.swt-preset-btn {
  text-align: left;
  padding: 7px 9px;
  border-radius: 6px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-surface-2);
  color: var(--text-primary);
  font-size: var(--fs-sm);
  cursor: pointer;
}
.swt-preset-btn[aria-pressed="true"] {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent-text);
  font-weight: 600;
}
.swt-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.swt-field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--fs-xs);
  color: var(--text-secondary);
}
.swt-val {
  font-family: var(--font-mono);
  color: var(--text-primary);
}
.swt-input,
.swt-select {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--bg-surface-2);
  color: var(--text-primary);
  padding: 5px 8px;
  font-size: var(--fs-sm);
}
.swt-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--bg-canvas);
}
.swt-kpi-strip {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
  padding: 10px 14px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-hairline);
}
@media (max-width: 1040px) {
  .swt-kpi-strip {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
.swt-kpi-card {
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-surface-2);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.swt-kpi-label {
  font-size: 11px;
  color: var(--text-muted);
}
.swt-kpi-value {
  font-family: var(--font-mono);
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--text-primary);
}
.swt-tablist {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border-hairline);
  background: var(--bg-chrome);
}
.swt-tab {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  border-radius: 6px;
  padding: 6px 12px;
  font-size: var(--fs-sm);
  font-weight: 500;
  cursor: pointer;
}
.swt-tab[aria-selected="true"] {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
  font-weight: 600;
}
.swt-stage {
  flex: 1;
  min-height: 0;
  padding: 12px 14px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.swt-canvas-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  flex: 1;
  min-height: 360px;
}
@media (max-width: 1024px) {
  .swt-canvas-grid {
    grid-template-columns: 1fr;
  }
}
.swt-panel {
  border: 1px solid var(--border-hairline);
  border-radius: 8px;
  background: var(--bg-surface);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 280px;
}
.swt-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--fs-xs);
  font-weight: 600;
  color: var(--text-secondary);
}
.swt-canvas {
  width: 100%;
  height: 100%;
  min-height: 260px;
  display: block;
  border-radius: 6px;
  background: #0d1320;
}
.swt-phase-bars {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}
.swt-phase-chip {
  border: 1px solid var(--border-hairline);
  border-radius: 6px;
  padding: 6px 8px;
  background: var(--bg-surface-2);
  font-size: 11px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.swt-bridge-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-surface);
  font-size: var(--fs-xs);
}
.swt-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-family: var(--font-mono);
  font-size: 11px;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface-2);
  color: var(--text-primary);
}
.swt-pill.ok {
  border-color: rgba(52, 211, 153, 0.5);
  color: #34d399;
}
.swt-code-pre {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid var(--border-hairline);
  background: #0b101b;
  color: #d9e6ff;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  overflow: auto;
  max-height: 460px;
  white-space: pre;
}
.swt-status-bar {
  padding: 6px 14px;
  font-size: var(--fs-xs);
  color: var(--text-muted);
  border-top: 1px solid var(--border-hairline);
  background: var(--bg-chrome);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.swt-tab,
.swt-preset-btn,
.swt-select {
  min-height: 24px;
  min-width: 24px;
}
[data-theme="light"] .swt-code-pre {
  background: #f7f7f2;
  color: #1e293b;
  border-color: rgba(17, 19, 24, 0.14);
}
[data-theme="light"] .swt-canvas {
  background: #ffffff;
}
[data-theme="light"] .swt-pill.ok {
  border-color: rgba(4, 120, 87, 0.45);
  color: #047857;
}
@media (prefers-reduced-motion: reduce) {
  .swt-dialog *,
  .swt-dialog *::before,
  .swt-dialog *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
`;
  document.head.appendChild(style);
}

export class SwiftToolkitModal {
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
  private focusTrap: ModalFocusTrap | null = null;
  private readonly opts: SwiftToolkitModalOptions;
  private backdrop: HTMLDivElement | null = null;
  private isOpen = false;
  private popoutMode = false;
  private activeTab: SwiftTabId = 'baryon';
  private activeExportTab: SwiftExportTabId = 'python';
  private req: SwiftToolkitRequestPayload = defaultSwiftToolkitRequest();
  private lastResult: SwiftToolkitResponse | null = null;
  private upstreamResult: UpstreamRunResponse | null = null;
  private currentUpload: UploadedDatasetInspection | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private activeEngineLabel = 'Analytical Preview (Built-in Rust)';
  private lastEnvReady = false;
  private bridgeStatus: SwiftBridgeStatusResponse | null = null;
  private lastError: string | null = null;

  private runAbortController: AbortController | null = null;
  private statusAbortController: AbortController | null = null;
  private runRequestGen = 0;
  private statusRequestGen = 0;
  private runDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private keydownHandler: ((e: KeyboardEvent) => void) | null = null;
  private realToolsBar: McmcSimRealToolsBar | null = null;
  private labView: LabView | null = null;

  constructor(opts: SwiftToolkitModalOptions = {}) {
    this.opts = opts;
    this.el =
      typeof document !== 'undefined'
        ? document.createElement('div')
        : ({} as HTMLDivElement);
    if (typeof document !== 'undefined') {
      this.el.className = 'swt-backdrop';
      this.el.setAttribute('aria-hidden', 'true');
    }
  }

  public open(openOpts?: SwiftOpenOptions): void {
    injectStyles();
    this.ensureDom();
    if (!this.backdrop) return;

    this.popoutMode = Boolean(openOpts?.popout);
    this.backdrop.classList.toggle('swt-popout', this.popoutMode);

    const requestedPreset = normalizeSwiftPresetId(openOpts?.presetId ?? openOpts?.preset);
    if (requestedPreset) {
      this.req = defaultSwiftToolkitRequest(requestedPreset);
      this.syncControlsFromRequest();
    }

    this.isOpen = true;
    this.backdrop.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => {
        if (!this.popoutMode) {
          this.close();
        }
      },
    })).activate();
    this.backdrop.setAttribute('aria-hidden', 'false');
    const dialog = this.backdrop.querySelector<HTMLElement>('[role="dialog"], .swt-card, .swt-modal') ?? this.backdrop;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();

    void this.fetchBridgeStatus();
    void this.realToolsBar?.refreshEnvStatus();
    void this.runModel();
    this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.renderStage();
    }
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.abortPendingRequests();
    if (this.runDebounceTimer !== null) {
      clearTimeout(this.runDebounceTimer);
      this.runDebounceTimer = null;
    }
    this.isOpen = false;
    if (this.backdrop) {
      this.backdrop.classList.remove('open');
      this.backdrop.setAttribute('aria-hidden', 'true');
    }
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.close();
    if (this.keydownHandler && typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    this.realToolsBar?.dispose();
    this.realToolsBar = null;
    if (this.backdrop) {
      this.backdrop.remove();
      this.backdrop = null;
    }
  }

  private ensureLabViewMounted(host: HTMLElement): void {
    if (!this.labView) {
      this.labView = new LabView('swift', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => {
          this.activeTab = 'baryon';
          if (this.backdrop) {
            syncRovingTablistState(
              Array.from(this.backdrop.querySelectorAll<HTMLButtonElement>('[data-swt-tab]')),
              (t) => t.dataset.swtTab === 'baryon',
            );
            this.backdrop.querySelector<HTMLElement>('#swt-stage-panel')?.setAttribute('aria-labelledby', 'swt-tab-baryon');
          }
          this.renderStage();
        },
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

  public isModalOpen(): boolean {
    return this.isOpen;
  }

  private abortPendingRequests(): void {
    this.runRequestGen += 1;
    this.statusRequestGen += 1;
    if (this.runAbortController) {
      this.runAbortController.abort();
      this.runAbortController = null;
    }
    if (this.statusAbortController) {
      this.statusAbortController.abort();
      this.statusAbortController = null;
    }
  }

  private scheduleRunDebounced(): void {
    if (this.runDebounceTimer !== null) {
      clearTimeout(this.runDebounceTimer);
    }
    this.runDebounceTimer = setTimeout(() => {
      this.runDebounceTimer = null;
      void this.runModel();
    }, 140);
  }

  private ensureDom(): void {
    if (this.backdrop || typeof document === 'undefined') return;

    const backdrop = this.el;

    backdrop.innerHTML = `
      <div class="swt-dialog" role="dialog" aria-modal="true" aria-labelledby="swt-modal-title">
        <header class="swt-header">
          <div class="swt-title-group">
            <h2 id="swt-modal-title" class="swt-title">SWIFT / swiftsimio Cosmological SPH</h2>
            <span class="swt-subtitle">EAGLE-XL, COLIBRE, and FLAMINGO baryon fraction, GSMF, SFRD(z), and SPHENIX phase diagnostics</span>
          </div>
          <div class="swt-header-actions">
            <span class="swt-provenance-badge" data-role="provenance-pill" aria-live="polite" data-tooltip="Built-in analytical SPH preview; switches to Real Upstream when swiftsimio executes">Analytical Preview</span>
            <button type="button" class="swt-btn" data-cursor="pointer" data-swt-action="popout" aria-label="Open SWIFT studio in pop-out window">Pop Out</button>
            <button type="button" class="swt-btn swt-btn-primary" data-cursor="pointer" data-swt-action="run" aria-label="Run SWIFT model">Run</button>
            <button type="button" class="swt-btn" data-cursor="pointer" data-swt-action="close" aria-label="Close SWIFT studio">Close</button>
          </div>
        </header>
        <div data-swt-realtools-slot></div>
        <div class="swt-body">
          <aside class="swt-sidebar" aria-label="SWIFT simulation controls">
            <section class="swt-section">
              <div class="swt-section-title">Simulation Suite Presets</div>
              <div class="swt-preset-list" data-swt-presets>
                ${SWIFT_PRESETS.map(
                  (p) => `
                  <button type="button" class="swt-preset-btn" data-cursor="pointer" data-swt-preset="${p.id}" aria-pressed="${
                    p.id === this.req.preset ? 'true' : 'false'
                  }">
                    ${escapeHtml(p.label)}
                  </button>`,
                ).join('')}
              </div>
            </section>

            <section class="swt-section">
              <div class="swt-section-title">Halo & Cosmology</div>
              <div class="swt-field">
                <div class="swt-field-row">
                  <label for="swt-z">Redshift z</label>
                  <span class="swt-val" data-swt-val="redshift">${fmtFinite(this.req.redshift, 2)}</span>
                </div>
                <input id="swt-z" class="swt-input" type="range" data-cursor="pointer" min="0" max="6" step="0.05" value="${this.req.redshift}" data-swt-slider="redshift" />
              </div>

              <div class="swt-field">
                <div class="swt-field-row">
                  <label for="swt-m500">Target Halo log₁₀(M₅₀₀c / M☉)</label>
                  <span class="swt-val" data-swt-val="log_m500c_msun">${fmtFinite(this.req.log_m500c_msun, 2)}</span>
                </div>
                <input id="swt-m500" class="swt-input" type="range" data-cursor="pointer" min="11.5" max="15.3" step="0.05" value="${this.req.log_m500c_msun}" data-swt-slider="log_m500c_msun" />
              </div>

              <div class="swt-field">
                <div class="swt-field-row">
                  <label for="swt-box">Box Size (cMpc)</label>
                  <span class="swt-val" data-swt-val="box_size_cmpc">${fmtFinite(this.req.box_size_cmpc, 0)}</span>
                </div>
                <input id="swt-box" class="swt-input" type="range" data-cursor="pointer" min="25" max="2800" step="25" value="${this.req.box_size_cmpc}" data-swt-slider="box_size_cmpc" />
              </div>

              <div class="swt-field">
                <div class="swt-field-row">
                  <label for="swt-mgas">Gas Particle Mass log₁₀(m_gas / M☉)</label>
                  <span class="swt-val" data-swt-val="log_mgas_msun">${fmtFinite(this.req.log_mgas_msun, 2)}</span>
                </div>
                <input id="swt-mgas" class="swt-input" type="range" data-cursor="pointer" min="4.5" max="10.0" step="0.05" value="${this.req.log_mgas_msun}" data-swt-slider="log_mgas_msun" />
              </div>
            </section>

            <section class="swt-section">
              <div class="swt-section-title">Subgrid Feedback (SPHENIX)</div>
              <div class="swt-field">
                <label for="swt-agn-mode" class="swt-field-row">AGN Coupling Mode</label>
                <select id="swt-agn-mode" class="swt-select" data-cursor="pointer" data-swt-select="agn_mode">
                  <option value="thermal">Thermal Stochastic</option>
                  <option value="kinetic_jet">Kinetic Collimated Jet</option>
                </select>
              </div>

              <div class="swt-field">
                <div class="swt-field-row">
                  <label for="swt-dt-agn">AGN Heating log₁₀(ΔT / K)</label>
                  <span class="swt-val" data-swt-val="agn_delta_t_log10">${fmtFinite(this.req.agn_delta_t_log10, 2)}</span>
                </div>
                <input id="swt-dt-agn" class="swt-input" type="range" data-cursor="pointer" min="7.0" max="9.5" step="0.05" value="${this.req.agn_delta_t_log10}" data-swt-slider="agn_delta_t_log10" />
              </div>

              <div class="swt-field">
                <div class="swt-field-row">
                  <label for="swt-agn-scale">AGN Feedback Multiplier</label>
                  <span class="swt-val" data-swt-val="agn_feedback_scale" role="status" aria-live="polite">${fmtFinite(this.req.agn_feedback_scale, 2)}</span>
                </div>
                <input id="swt-agn-scale" class="swt-input" type="range" data-cursor="pointer" min="0.3" max="2.2" step="0.05" value="${this.req.agn_feedback_scale}" data-swt-slider="agn_feedback_scale" />
              </div>

              <div class="swt-field">
                <div class="swt-field-row">
                  <label for="swt-sn-scale">SN Feedback Multiplier</label>
                  <span class="swt-val" data-swt-val="sn_feedback_scale" role="status" aria-live="polite">${fmtFinite(this.req.sn_feedback_scale, 2)}</span>
                </div>
                <input id="swt-sn-scale" class="swt-input" type="range" data-cursor="pointer" min="0.3" max="2.2" step="0.05" value="${this.req.sn_feedback_scale}" data-swt-slider="sn_feedback_scale" />
              </div>
            </section>

            <section class="swt-section">
              <div class="swt-section-title">Snapshot Identifiers</div>
              <div class="swt-field">
                <label for="swt-snap-id" class="swt-field-row">Snapshot Stem</label>
                <input id="swt-snap-id" class="swt-input" type="text" value="${escapeHtml(this.req.snapshot_id)}" data-swt-text="snapshot_id" />
              </div>
              <div class="swt-field">
                <label for="swt-cat-id" class="swt-field-row">SOAP / VELOCIraptor Catalog</label>
                <input id="swt-cat-id" class="swt-input" type="text" value="${escapeHtml(this.req.catalog_id)}" data-swt-text="catalog_id" />
              </div>
            </section>
          </aside>

          <main class="swt-main">
            <div class="swt-kpi-strip" data-swt-kpis>
              <div class="swt-kpi-card">
                <span class="swt-kpi-label">f_b(&lt;R₅₀₀c) / Cosmic</span>
                <span class="swt-kpi-value" data-swt-kpi="fb">--</span>
              </div>
              <div class="swt-kpi-card">
                <span class="swt-kpi-label">f_gas(&lt;R₅₀₀c)</span>
                <span class="swt-kpi-value" data-swt-kpi="fgas">--</span>
              </div>
              <div class="swt-kpi-card">
                <span class="swt-kpi-label">R₅₀₀c / T₅₀₀c</span>
                <span class="swt-kpi-value" data-swt-kpi="r500">--</span>
              </div>
              <div class="swt-kpi-card">
                <span class="swt-kpi-label">SFRD(z) [M☉ yr⁻¹ cMpc⁻³]</span>
                <span class="swt-kpi-value" data-swt-kpi="sfrd">--</span>
              </div>
              <div class="swt-kpi-card">
                <span class="swt-kpi-label">GSMF Knee log₁₀(M★/M☉)</span>
                <span class="swt-kpi-value" data-swt-kpi="knee">--</span>
              </div>
            </div>

            <div class="swt-tablist" role="tablist" aria-label="SWIFT analysis views">
              <button type="button" class="swt-tab" data-cursor="pointer" role="tab" id="swt-tab-baryon" aria-controls="swt-stage-panel" aria-selected="true" tabindex="0" data-swt-tab="baryon">Baryon Fraction</button>
              <button type="button" class="swt-tab" data-cursor="pointer" role="tab" id="swt-tab-gsmf" aria-controls="swt-stage-panel" aria-selected="false" tabindex="-1" data-swt-tab="gsmf-sfrd">GSMF &amp; SFRD(z)</button>
              <button type="button" class="swt-tab" data-cursor="pointer" role="tab" id="swt-tab-phase" aria-controls="swt-stage-panel" aria-selected="false" tabindex="-1" data-swt-tab="phase">Gas Phase Diagram</button>
              <button type="button" class="swt-tab" data-cursor="pointer" role="tab" id="swt-tab-exports" aria-controls="swt-stage-panel" aria-selected="false" tabindex="-1" data-swt-tab="exports">Scripts, YAML &amp; Bridge</button>
              <button type="button" class="swt-tab" data-cursor="pointer" role="tab" id="swt-tab-lab" aria-controls="swt-stage-panel" aria-selected="false" tabindex="-1" data-swt-tab="lab" data-tooltip="Runs swiftsimio itself on your HDF5 snapshot">Your data</button>
            </div>

            <div class="swt-stage" id="swt-stage-panel" role="tabpanel" aria-labelledby="swt-tab-baryon" tabindex="0" data-swt-stage></div>

            <footer class="swt-status-bar">
              <span data-swt-status-msg>Ready</span>
              <span data-swt-bridge-summary>Engine: Native Rust SWIFT Core</span>
            </footer>
          </main>
        </div>
      </div>
    `;

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && !this.popoutMode) {
        this.close();
      }
    });

    const rtSlot = backdrop.querySelector<HTMLElement>('[data-swt-realtools-slot]');
    if (rtSlot) {
      this.realToolsBar = new McmcSimRealToolsBar({
        toolkit: 'swift',
        envGroup: 'cgm',
        upstreamLabel: 'swiftsimio',
        acceptExtensions: ['.hdf5', '.h5', '.csv', '.tsv', '.txt', '.dat', '.fits', '.fit'],
        uploadHint: 'HDF5 Snapshot / Catalog CSV',
        upstreamNeedsUpload: true,
        getParams: () => ({ ...this.req }),
        getScriptExport: (upload, upstreamRes) => {
          if (!this.lastResult) return null;
          return {
            filename: 'run_swiftsimio.py',
            content: this.buildExportScript(upload ?? this.currentUpload, upstreamRes ?? this.upstreamResult),
          };
        },
        getJsonExport: (provenance, upload, upstreamRes) => {
          if (!this.lastResult) return null;
          const activeUpload = upload ?? this.currentUpload;
          const activeUpstream = upstreamRes ?? this.upstreamResult;
          const payloadStr = buildProvenanceJsonPayload({
            provenance,
            params: { ...this.req },
            upload: activeUpload,
            upstreamResult: activeUpstream,
            previewResult: this.lastResult,
          });
          return {
            filename: `swift_${this.req.preset}.json`,
            data: JSON.parse(payloadStr) as Record<string, unknown>,
          };
        },
        getCsvExport: (_upload, upstreamRes) => {
          const activeUpstream = upstreamRes ?? this.upstreamResult;
          const ur = activeUpstream?.engine_mode === 'upstream' ? activeUpstream.result : null;
          if (ur) {
            const metricKeys = [
              'filename',
              'redshift',
              'scale_factor',
              'n_gas',
              'n_dark_matter',
              'n_stars',
              'n_black_holes',
              'gas_mass_total_msun',
              'dm_mass_total_msun',
              'stellar_mass_total_msun',
              'f_gas_global',
              'f_star_global',
              'f_baryon_global',
              'median_log_nh_cm3',
              'median_log_t_k',
              'hot_gas_fraction',
              'cool_gas_fraction',
              'n_halos',
              'median_f_gas_500c',
              'median_f_star_500c',
              'median_f_baryon_500c',
            ];
            const rows: Array<Array<string | number | boolean | null>> = [];
            for (const key of metricKeys) {
              const val = ur[key];
              if (val !== undefined && val !== null) {
                rows.push([key, typeof val === 'object' ? JSON.stringify(val) : (val as string | number | boolean), 'upstream_swiftsimio']);
              }
            }
            if (Array.isArray(ur.boxsize_mpc)) {
              rows.push(['boxsize_mpc', JSON.stringify(ur.boxsize_mpc), 'upstream_swiftsimio']);
            }
            return {
              filename: `swift_upstream_${this.req.preset}.csv`,
              headers: ['metric', 'value', 'source'],
              rows,
            };
          }
          if (!this.lastResult) return null;
          return {
            filename: `swift_baryon_fraction_${this.req.preset}.csv`,
            headers: ['log_m500c_msun', 'f_gas', 'f_star', 'f_baryon', 'f_gas_obs_fiducial', 'f_baryon_cosmic_ratio'],
            rows: this.lastResult.baryon_fraction_curve.map((pt) => [
              pt.log_m500c_msun,
              pt.f_gas,
              pt.f_star,
              pt.f_baryon,
              pt.f_gas_obs_fiducial,
              pt.f_baryon_cosmic_ratio,
            ]),
          };
        },
        onUploadChanged: (upload) => {
          this.handleUploadChanged(upload);
        },
        onUpstreamResult: (res) => {
          this.handleUpstreamResult(res);
        },
        onStatusChanged: (mode, label, envReady) => {
          this.activeEngineMode = mode;
          this.activeEngineLabel = label;
          if (envReady !== this.lastEnvReady) {
            this.lastEnvReady = envReady;
            void this.fetchBridgeStatus(true);
          }
          this.updateBridgeSummary();
          if (this.activeTab === 'exports') {
            this.renderStage();
          }
        },
        onNotify: (msg, detail) => this.opts.onNotify?.(msg, detail),
      });
      rtSlot.appendChild(this.realToolsBar.el);
    }

    backdrop.querySelector('[data-swt-action="close"]')?.addEventListener('click', () => {
      this.close();
    });
    backdrop.querySelector('[data-swt-action="run"]')?.addEventListener('click', () => {
      void this.runModel();
    });
    backdrop.querySelector('[data-swt-action="popout"]')?.addEventListener('click', () => {
      if (this.opts.onPopOut) {
        this.opts.onPopOut();
      } else {
        workspaceRouter.popOutToolkit('swift');
      }
    });

    backdrop.querySelectorAll<HTMLButtonElement>('[data-swt-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = normalizeSwiftPresetId(btn.dataset.swtPreset);
        if (!id) return;
        this.req = defaultSwiftToolkitRequest(id);
        this.syncControlsFromRequest();
        void this.runModel();
      });
    });

    backdrop.querySelectorAll<HTMLInputElement>('[data-swt-slider]').forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.swtSlider as keyof SwiftToolkitRequestPayload | undefined;
        if (!key) return;
        const val = Number(input.value);
        if (!Number.isFinite(val)) return;
        (this.req as unknown as Record<string, unknown>)[key] = val;
        const valEl = backdrop.querySelector<HTMLElement>(`[data-swt-val="${key}"]`);
        if (valEl) {
          valEl.textContent = key === 'box_size_cmpc' ? fmtFinite(val, 0) : fmtFinite(val, 2);
        }
        this.scheduleRunDebounced();
      });
    });

    backdrop.querySelector<HTMLSelectElement>('[data-swt-select="agn_mode"]')?.addEventListener('change', (e) => {
      const sel = e.currentTarget as HTMLSelectElement;
      this.req.agn_mode = sel.value === 'kinetic_jet' ? 'kinetic_jet' : 'thermal';
      void this.runModel();
    });

    backdrop.querySelectorAll<HTMLInputElement>('[data-swt-text]').forEach((input) => {
      input.addEventListener('change', () => {
        const key = input.dataset.swtText;
        if (key === 'snapshot_id') this.req.snapshot_id = input.value;
        if (key === 'catalog_id') this.req.catalog_id = input.value;
        void this.runModel();
      });
    });

    backdrop.querySelectorAll<HTMLButtonElement>('[data-swt-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.swtTab as SwiftTabId | undefined;
        if (!nextTab) return;
        this.activeTab = nextTab;
        syncRovingTablistState(
          Array.from(backdrop.querySelectorAll<HTMLButtonElement>('[data-swt-tab]')),
          (t) => t.dataset.swtTab === nextTab,
        );
        const stagePanel = backdrop.querySelector<HTMLElement>('#swt-stage-panel');
        if (stagePanel && btn.id) {
          stagePanel.setAttribute('aria-labelledby', btn.id);
        }
        this.renderStage();
      });
    });

    this.keydownHandler = (e: KeyboardEvent) => {
      if (!e.defaultPrevented && e.key === 'Escape' && this.isOpen && !this.popoutMode) {
        consumeEscapeEvent(e);
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        this.close();
      }
    };
    window.addEventListener('keydown', this.keydownHandler);

    document.body.appendChild(backdrop);
    this.backdrop = backdrop;
    this.syncControlsFromRequest();
    this.renderStage();
  }

  private syncControlsFromRequest(): void {
    if (!this.backdrop) return;
    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-swt-preset]').forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.dataset.swtPreset === this.req.preset ? 'true' : 'false');
    });
    const setSlider = (key: keyof SwiftToolkitRequestPayload, digits: number) => {
      const val = Number(this.req[key]);
      const input = this.backdrop?.querySelector<HTMLInputElement>(`[data-swt-slider="${key}"]`);
      if (input && Number.isFinite(val)) input.value = String(val);
      const valEl = this.backdrop?.querySelector<HTMLElement>(`[data-swt-val="${key}"]`);
      if (valEl) valEl.textContent = fmtFinite(val, digits);
    };
    setSlider('redshift', 2);
    setSlider('log_m500c_msun', 2);
    setSlider('box_size_cmpc', 0);
    setSlider('log_mgas_msun', 2);
    setSlider('agn_delta_t_log10', 2);
    setSlider('agn_feedback_scale', 2);
    setSlider('sn_feedback_scale', 2);

    const agnSel = this.backdrop.querySelector<HTMLSelectElement>('[data-swt-select="agn_mode"]');
    if (agnSel) agnSel.value = this.req.agn_mode;

    const snapIn = this.backdrop.querySelector<HTMLInputElement>('[data-swt-text="snapshot_id"]');
    if (snapIn) snapIn.value = this.req.snapshot_id;
    const catIn = this.backdrop.querySelector<HTMLInputElement>('[data-swt-text="catalog_id"]');
    if (catIn) catIn.value = this.req.catalog_id;
  }

  private async fetchBridgeStatus(forceRefresh = false): Promise<void> {
    if (this.statusAbortController) {
      this.statusAbortController.abort();
    }
    const ctrl = new AbortController();
    this.statusAbortController = ctrl;
    const gen = ++this.statusRequestGen;

    try {
      const url = forceRefresh
        ? `${API_BASE}/api/toolkits/swift/status?refresh=true`
        : `${API_BASE}/api/toolkits/swift/status`;
      const resp = await fetch(url, {
        signal: ctrl.signal,
      });
      if (!resp.ok) return;
      const data = (await resp.json()) as SwiftBridgeStatusResponse;
      if (gen !== this.statusRequestGen || !this.isOpen) return;
      this.bridgeStatus = data;
      this.updateBridgeSummary();
      if (this.activeTab === 'exports') {
        this.renderStage();
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
    }
  }

  private handleUploadChanged(upload: UploadedDatasetInspection | null): void {
    this.currentUpload = upload;
    this.upstreamResult = null;
    if (!upload) {
      this.activeEngineMode = 'analytical_preview';
      this.updateBridgeSummary();
      void this.runModel();
      return;
    }
    let changed = false;
    const stem = upload.filename.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
    if (stem && upload.format === 'hdf5') {
      this.req.snapshot_id = stem;
      changed = true;
    }
    const cards = upload.header_cards ?? {};
    const zCard = Number(cards['Header.Redshift'] ?? cards['Cosmology.Redshift'] ?? cards['Redshift']);
    if (Number.isFinite(zCard) && zCard >= 0 && zCard <= 8) {
      this.req.redshift = zCard;
      changed = true;
    }
    const boxRaw = cards['Header.BoxSize'] ?? cards['BoxSize'];
    if (typeof boxRaw === 'string') {
      const m = boxRaw.match(/[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?/);
      if (m) {
        const bVal = Number(m[0]);
        if (Number.isFinite(bVal) && bVal >= 12.5 && bVal <= 3000) {
          this.req.box_size_cmpc = bVal;
          changed = true;
        }
      }
    }
    if (upload.preview_rows && upload.preview_rows.length > 0) {
      const row0 = upload.preview_rows[0];
      const rz = Number(row0.redshift ?? row0.z);
      if (Number.isFinite(rz) && rz >= 0 && rz <= 8) {
        this.req.redshift = rz;
        changed = true;
      }
      const rm = Number(row0.log_m500c_msun ?? row0.log_m500c);
      if (Number.isFinite(rm) && rm >= 11.5 && rm <= 15.5) {
        this.req.log_m500c_msun = rm;
        changed = true;
      }
      const rb = Number(row0.box_size_cmpc ?? row0.boxsize_mpc);
      if (Number.isFinite(rb) && rb >= 12.5 && rb <= 3000) {
        this.req.box_size_cmpc = rb;
        changed = true;
      }
    }
    if (changed) {
      this.syncControlsFromRequest();
      void this.runModel();
    } else if (this.activeTab === 'exports') {
      this.renderStage();
    }
    this.setStatusMessage(`Loaded ${upload.filename} (${upload.format.toUpperCase()})`);
  }

  private handleUpstreamResult(res: UpstreamRunResponse): void {
    this.activeEngineMode = res.engine_mode;
    if (res.engine_mode !== 'upstream' || !res.result) {
      this.upstreamResult = null;
      this.updateBridgeSummary();
      this.updateKpis();
      this.renderStage();
      return;
    }
    this.upstreamResult = res;
    const ur = res.result;
    let paramsChanged = false;
    const zUp = typeof ur.redshift === 'number' && Number.isFinite(ur.redshift) ? ur.redshift : null;
    if (zUp !== null && zUp >= 0 && zUp <= 8) {
      this.req.redshift = zUp;
      paramsChanged = true;
    }
    const boxes = Array.isArray(ur.boxsize_mpc) ? ur.boxsize_mpc : [];
    const box0 = typeof boxes[0] === 'number' && Number.isFinite(boxes[0]) ? boxes[0] : null;
    if (box0 !== null && box0 >= 12.5 && box0 <= 3000) {
      this.req.box_size_cmpc = box0;
      paramsChanged = true;
    }
    if (paramsChanged) {
      this.syncControlsFromRequest();
    }
    this.updateBridgeSummary();
    this.updateKpis();
    this.renderStage();
    const ver = typeof ur.upstream_version === 'string' && ur.upstream_version ? ` v${ur.upstream_version}` : '';
    const nGas = typeof ur.n_gas === 'number' ? ur.n_gas : 0;
    this.setStatusMessage(`Upstream swiftsimio${ver}: ${nGas} gas particles loaded`);
    if (paramsChanged) {
      void this.runModel();
    }
  }

  private buildExportScript(
    upload: UploadedDatasetInspection | null,
    upstreamRes: UpstreamRunResponse | null,
  ): string {
    const base = this.lastResult?.run_swiftsimio_py ?? '';
    if (!base) return '';
    const header = buildReproducibleScriptHeader({
      toolkit: 'swift',
      engineMode: upstreamRes?.engine_mode ?? this.activeEngineMode,
      envGroup: 'cgm',
      inputFilename: upload?.filename ?? null,
    });
    if (upload && (upload.format === 'hdf5' || /\.h5$|\.hdf5$/i.test(upload.filename))) {
      const safeName = upload.filename.replace(/[^A-Za-z0-9._-]/g, '_');
      const patched = base.replace(/^SNAPSHOT_PATH\s*=.*$/m, `SNAPSHOT_PATH = ${JSON.stringify(safeName)}`);
      return `${header}${patched}`;
    }
    return `${header}${base}`;
  }

  private async runModel(): Promise<void> {
    if (this.runAbortController) {
      this.runAbortController.abort();
    }
    const ctrl = new AbortController();
    this.runAbortController = ctrl;
    const gen = ++this.runRequestGen;

    this.lastError = null;
    this.setStatusMessage('Computing SWIFT cosmological SPH diagnostics...');
    if (!this.lastResult) {
      this.renderColdSkeletons();
    }
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/swift/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.req),
        signal: ctrl.signal,
      });
      if (gen !== this.runRequestGen || !this.isOpen) return;
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
        this.lastError = errBody.error || `HTTP ${resp.status}`;
        if (!this.lastResult) {
          this.clearColdSkeletons();
        }
        this.setStatusMessage(`Error: ${this.lastError}`);
        return;
      }
      const data = (await resp.json()) as SwiftToolkitResponse;
      if (gen !== this.runRequestGen || !this.isOpen) return;
      this.lastResult = data;
      if (data.engine_mode === 'upstream' && data.upstream_result) {
        this.activeEngineMode = 'upstream';
        this.upstreamResult = {
          engine_mode: 'upstream',
          upstream_available: true,
          env_group: data.env_group ?? 'cgm',
          packages: [],
          warnings: [],
          result: data.upstream_result,
        };
      } else {
        this.activeEngineMode = 'analytical_preview';
      }
      this.lastError = null;
      this.updateKpis();
      this.renderStage();
      this.setStatusMessage(`${data.preset_label} (${data.hydro_scheme}) ready`);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      if (gen !== this.runRequestGen || !this.isOpen) return;
      this.lastError = err instanceof Error ? err.message : 'Network error';
      if (!this.lastResult) {
        this.clearColdSkeletons();
      }
      this.setStatusMessage(`Error: ${this.lastError}`);
    }
  }

  private renderColdSkeletons(): void {
    if (this.activeTab === 'lab') return;
    const stage = this.backdrop?.querySelector<HTMLElement>('[data-swt-stage]');
    if (!stage) return;
    stage.innerHTML = `<div class="swt-panel">${renderSkeletonCardStack({
      label: 'Loading SWIFT cosmological SPH diagnostics',
      cards: [
        { titleWidth: 46, lineWidths: [82, 64], compact: true },
        { titleWidth: 38, lineWidths: [74, 58], compact: true },
        { titleWidth: 42, lineWidths: [78, 52], compact: true },
      ],
    })}</div>`;
  }

  private clearColdSkeletons(): void {
    if (this.activeTab === 'lab') return;
    const stage = this.backdrop?.querySelector<HTMLElement>('[data-swt-stage]');
    if (!stage) return;
    stage.innerHTML = `<div class="swt-panel"><span class="swt-subtitle">${
      this.lastError ? escapeHtml(this.lastError) : 'SWIFT cosmological diagnostics unavailable.'
    }</span></div>`;
  }

  private setStatusMessage(msg: string): void {
    const el = this.backdrop?.querySelector<HTMLElement>('[data-swt-status-msg]');
    if (el) el.textContent = msg;
  }

  private updateBridgeSummary(): void {
    const el = this.backdrop?.querySelector<HTMLElement>('[data-swt-bridge-summary]');
    const pillEl = this.backdrop?.querySelector<HTMLElement>('[data-role="provenance-pill"]');
    if (this.activeEngineMode === 'upstream' && this.upstreamResult?.result) {
      const ver =
        typeof this.upstreamResult.result.upstream_version === 'string'
          ? this.upstreamResult.result.upstream_version
          : this.bridgeStatus?.swiftsimio_version ?? '';
      if (pillEl) {
        pillEl.textContent = `Real Upstream (swiftsimio${ver ? ` ${ver}` : ''})`;
      }
      if (el) {
        el.textContent = `Upstream (swiftsimio${ver ? ` ${ver}` : ''})`;
      }
      return;
    }
    if (pillEl) {
      pillEl.textContent = 'Analytical Preview';
    }
    if (!el) return;
    const s = this.bridgeStatus;
    if (s?.external_bridge_ready) {
      setDetectedOnlyBadge(el, `swiftsimio ${s.swiftsimio_version ?? ''}`);
      return;
    }
    el.textContent = this.activeEngineLabel || 'Analytical Preview (Built-in Rust)';
  }

  private updateKpis(): void {
    if (!this.backdrop || !this.lastResult) return;
    const k = this.lastResult.kpi;
    const ur = this.upstreamResult?.engine_mode === 'upstream' ? this.upstreamResult.result : null;
    const setKpi = (key: string, text: string) => {
      const el = this.backdrop?.querySelector<HTMLElement>(`[data-swt-kpi="${key}"]`);
      if (el) el.textContent = text;
    };
    const fbUp =
      typeof ur?.median_f_baryon_500c === 'number' && Number.isFinite(ur.median_f_baryon_500c)
        ? ur.median_f_baryon_500c
        : typeof ur?.f_baryon_global === 'number' && Number.isFinite(ur.f_baryon_global)
          ? ur.f_baryon_global
          : null;
    const fgUp =
      typeof ur?.median_f_gas_500c === 'number' && Number.isFinite(ur.median_f_gas_500c)
        ? ur.median_f_gas_500c
        : typeof ur?.f_gas_global === 'number' && Number.isFinite(ur.f_gas_global)
          ? ur.f_gas_global
          : null;
    if (fbUp !== null) {
      const pct = (100 * fbUp) / Math.max(k.cosmic_f_baryon, 1e-6);
      setKpi('fb', `${fmtFinite(fbUp, 3)} (${fmtFinite(pct, 0)}% up)`);
    } else {
      setKpi('fb', `${fmtFinite(k.target_f_baryon_500c, 3)} (${fmtFinite(k.baryon_retention_pct, 0)}%)`);
    }
    setKpi('fgas', fgUp !== null ? `${fmtFinite(fgUp, 3)} (up)` : fmtFinite(k.target_f_gas_500c, 3));
    setKpi('r500', `${fmtFinite(k.r500c_kpc, 0)} kpc / ${fmtFinite(k.t500c_kev, 2)} keV`);
    setKpi('sfrd', fmtExpFinite(k.sfrd_at_z, 2));
    setKpi('knee', fmtFinite(k.gsmf_mstar_knee_log10, 2));
  }

  private renderStage(): void {
    const stage = this.backdrop?.querySelector<HTMLElement>('[data-swt-stage]');
    if (!stage) return;

    const isLab = this.activeTab === 'lab';
    this.backdrop?.querySelector('.swt-body')?.classList.toggle('swt-body-lab', isLab);
    const pill = this.backdrop?.querySelector<HTMLElement>('[data-role="provenance-pill"]');
    if (pill) pill.hidden = isLab;
    if (isLab) {
      this.ensureLabViewMounted(stage);
      if (this.isOpen) {
        this._bindRovingTablists();
      }
      return;
    }

    if (!this.lastResult) {
      if (this.lastError) {
        this.clearColdSkeletons();
      } else {
        this.renderColdSkeletons();
      }
      return;
    }

    if (this.activeTab === 'baryon') {
      stage.innerHTML = `
        <div class="swt-canvas-grid">
          <div class="swt-panel">
            <div class="swt-panel-header">
              <span>Halo Baryon Fraction f_b(&lt;R₅₀₀c) vs M₅₀₀c</span>
              <span>Cosmic Ωb/Ωm = ${fmtFinite(this.lastResult.kpi.cosmic_f_baryon, 4)}</span>
            </div>
            <canvas role="img" class="swt-canvas" data-cursor="crosshair" data-swt-canvas="fb-mass" aria-label="Halo baryon fraction versus M500c plot"></canvas>
          </div>
          <div class="swt-panel">
            <div class="swt-panel-header">
              <span>Cumulative Radial Profile f_b(&lt;r/R₅₀₀c)</span>
              <span>log₁₀(M₅₀₀c/M☉) = ${fmtFinite(this.lastResult.log_m500c_msun, 2)}</span>
            </div>
            <canvas role="img" class="swt-canvas" data-cursor="crosshair" data-swt-canvas="fb-rad" aria-label="Cumulative radial baryon fraction profile plot"></canvas>
          </div>
        </div>
      `;
      this.drawBaryonFractionMassCanvas(stage.querySelector('[data-swt-canvas="fb-mass"]'));
      this.drawRadialBaryonCanvas(stage.querySelector('[data-swt-canvas="fb-rad"]'));
    } else if (this.activeTab === 'gsmf-sfrd') {
      stage.innerHTML = `
        <div class="swt-canvas-grid">
          <div class="swt-panel">
            <div class="swt-panel-header">
              <span>Galaxy Stellar Mass Function Φ(M★)</span>
              <span>Driver+22 GAMA z=0 reference</span>
            </div>
            <canvas role="img" class="swt-canvas" data-cursor="crosshair" data-swt-canvas="gsmf" aria-label="Galaxy stellar mass function plot"></canvas>
          </div>
          <div class="swt-panel">
            <div class="swt-panel-header">
              <span>Cosmic SFRD(z) History</span>
              <span>Peak z = ${fmtFinite(this.lastResult.kpi.sfrd_peak_z, 2)}</span>
            </div>
            <canvas role="img" class="swt-canvas" data-cursor="crosshair" data-swt-canvas="sfrd" aria-label="Cosmic star formation rate density history plot"></canvas>
          </div>
        </div>
      `;
      this.drawGsmfCanvas(stage.querySelector('[data-swt-canvas="gsmf"]'));
      this.drawSfrdCanvas(stage.querySelector('[data-swt-canvas="sfrd"]'));
    } else if (this.activeTab === 'phase') {
      const b = this.lastResult.phase_diagram.breakdown;
      const ur = this.upstreamResult?.engine_mode === 'upstream' ? this.upstreamResult.result : null;
      const hasUpHist = Array.isArray(ur?.phase_histogram) && ur.phase_histogram.length === 36 * 32;
      const phaseSubtitle = hasUpHist
        ? `Upstream swiftsimio (${escapeHtml(String(ur?.filename ?? 'snapshot'))})`
        : escapeHtml(this.lastResult.hydro_scheme);
      const hotFrac = typeof ur?.hot_gas_fraction === 'number' ? `${fmtFinite(ur.hot_gas_fraction * 100, 1)}%` : null;
      const coolFrac = typeof ur?.cool_gas_fraction === 'number' ? `${fmtFinite(ur.cool_gas_fraction * 100, 1)}%` : null;
      stage.innerHTML = `
        <div class="swt-panel" style="flex:1">
          <div class="swt-panel-header">
            <span>SPHENIX SPH Gas-Phase Diagram (log₁₀ nH vs log₁₀ T)</span>
            <span>${phaseSubtitle}</span>
          </div>
          <canvas role="img" class="swt-canvas" data-cursor="crosshair" data-swt-canvas="phase" style="min-height:340px" aria-label="Gas phase diagram density versus temperature heatmap"></canvas>
        </div>
        <div class="swt-phase-bars">
          <div class="swt-phase-chip"><span>Diffuse IGM</span><strong>${fmtFinite(b.igm_frac * 100, 1)}%</strong></div>
          <div class="swt-phase-chip"><span>WHIM / ICM</span><strong>${fmtFinite(b.whim_icm_frac * 100, 1)}%</strong></div>
          <div class="swt-phase-chip"><span>Cool CGM / ISM</span><strong>${coolFrac ?? `${fmtFinite(b.cool_ism_frac * 100, 1)}%`}</strong></div>
          <div class="swt-phase-chip"><span>SF EoS / Cold ISM</span><strong>${fmtFinite(b.sf_eos_frac * 100, 1)}%</strong></div>
          <div class="swt-phase-chip"><span>${hotFrac ? 'Hot Gas (≥10⁵ K)' : 'AGN / SN Feedback'}</span><strong>${hotFrac ?? `${fmtFinite(b.feedback_hot_frac * 100, 1)}%`}</strong></div>
        </div>
      `;
      this.drawPhaseCanvas(stage.querySelector('[data-swt-canvas="phase"]'));
    } else {
      const s = this.bridgeStatus;
      const scriptContent = this.buildExportScript(this.currentUpload, this.upstreamResult);
      const activeText =
        this.activeExportTab === 'python'
          ? scriptContent
          : this.activeExportTab === 'yaml'
            ? this.lastResult.swift_params_yml
            : this.lastResult.bibtex;
      const filename =
        this.activeExportTab === 'python'
          ? 'run_swiftsimio.py'
          : this.activeExportTab === 'yaml'
            ? 'swift_params.yml'
            : 'swift_citations.bib';
      const activeExportBtnId = `swt-export-tab-${this.activeExportTab}`;
      const swiftsimioPillOk = Boolean(s?.swiftsimio_available || (this.lastEnvReady && s?.external_bridge_ready));
      const swiftsimioPillText = s?.swiftsimio_version
        ? s.swiftsimio_version
        : this.lastEnvReady
          ? 'installed in cgm env (click Refresh)'
          : 'not detected';

      stage.innerHTML = `
        <div class="swt-bridge-banner" role="status" aria-live="polite">
          <span class="swt-pill ok">Analytical Preview (Rust): Ready</span>
          <span class="swt-pill ${swiftsimioPillOk ? 'ok' : ''}">swiftsimio: ${escapeHtml(swiftsimioPillText)}</span>
          <span class="swt-pill ${s?.unyt_available ? 'ok' : ''}">unyt: ${escapeHtml(s?.unyt_version ?? 'not detected')}</span>
          <span class="swt-pill ${s?.velociraptor_available ? 'ok' : ''}">velociraptor (optional): ${escapeHtml(s?.velociraptor_version ?? 'not installed')}</span>
          <span class="swt-subtitle">Install: <code>${escapeHtml(s?.install_command ?? 'pip install swiftsimio')}</code></span>
        </div>
        <div class="swt-panel" style="flex:1">
          <div class="swt-panel-header">
            <div role="tablist" aria-label="Export file tabs" style="display:flex;gap:6px">
              <button type="button" class="swt-tab" data-cursor="pointer" role="tab" id="swt-export-tab-python" aria-controls="swt-export-panel" aria-selected="${this.activeExportTab === 'python' ? 'true' : 'false'}" tabindex="${this.activeExportTab === 'python' ? '0' : '-1'}" data-swt-export-tab="python">run_swiftsimio.py</button>
              <button type="button" class="swt-tab" data-cursor="pointer" role="tab" id="swt-export-tab-yaml" aria-controls="swt-export-panel" aria-selected="${this.activeExportTab === 'yaml' ? 'true' : 'false'}" tabindex="${this.activeExportTab === 'yaml' ? '0' : '-1'}" data-swt-export-tab="yaml">swift_params.yml</button>
              <button type="button" class="swt-tab" data-cursor="pointer" role="tab" id="swt-export-tab-bibtex" aria-controls="swt-export-panel" aria-selected="${this.activeExportTab === 'bibtex' ? 'true' : 'false'}" tabindex="${this.activeExportTab === 'bibtex' ? '0' : '-1'}" data-swt-export-tab="bibtex">BibTeX</button>
            </div>
            <div style="display:flex;gap:6px">
              <button type="button" class="swt-btn" data-cursor="pointer" data-swt-copy="${filename}">Copy</button>
              <button type="button" class="swt-btn swt-btn-primary" data-cursor="pointer" data-swt-download="${filename}">Download</button>
            </div>
          </div>
          <pre class="swt-code-pre" id="swt-export-panel" role="tabpanel" aria-labelledby="${activeExportBtnId}" tabindex="0">${escapeHtml(activeText)}</pre>
        </div>
      `;

      stage.querySelectorAll<HTMLButtonElement>('[data-swt-export-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.dataset.swtExportTab as SwiftExportTabId | undefined;
          if (!next) return;
          const hadFocus = typeof document !== 'undefined' && document.activeElement === btn;
          this.activeExportTab = next;
          this.renderStage();
          if (hadFocus) {
            stage.querySelector<HTMLButtonElement>(`[data-swt-export-tab="${next}"]`)?.focus();
          }
        });
      });

      stage.querySelector('[data-swt-copy]')?.addEventListener('click', () => {
        void copyTextToClipboard(activeText).then((ok) => {
          this.opts.onNotify?.(
            ok ? 'Copied to clipboard' : 'Copy unavailable',
            ok ? filename : 'Clipboard access denied',
          );
        });
      });

      stage.querySelector('[data-swt-download]')?.addEventListener('click', () => {
        const blob = new Blob([activeText], { type: 'text/plain;charset=utf-8' });
        triggerBlobDownload(blob, filename);
        this.opts.onNotify?.('Downloaded export', filename);
      });
    }
    if (this.isOpen) {
      this._bindRovingTablists();
    }
  }

  private getCanvasPalette(): {
    isLight: boolean;
    bg: string;
    axis: string;
    grid: string;
    text: string;
    muted: string;
    legendBg: string;
    legendBorder: string;
    cyan: string;
    emerald: string;
    amber: string;
    obs: string;
    refLine: string;
  } {
    const isLight =
      store.get().theme === 'light' ||
      (typeof document !== 'undefined' &&
        document.documentElement.getAttribute('data-theme') === 'light');
    if (isLight) {
      return {
        isLight: true,
        bg: '#ffffff',
        axis: 'rgba(15, 23, 42, 0.36)',
        grid: 'rgba(15, 23, 42, 0.08)',
        text: '#0f172a',
        muted: '#475569',
        legendBg: 'rgba(255, 255, 255, 0.90)',
        legendBorder: 'rgba(15, 23, 42, 0.16)',
        cyan: '#0284c7',
        emerald: '#059669',
        amber: '#b45309',
        obs: '#334155',
        refLine: '#475569',
      };
    }
    return {
      isLight: false,
      bg: '#0d1320',
      axis: 'rgba(148, 163, 184, 0.35)',
      grid: 'rgba(148, 163, 184, 0.10)',
      text: '#cbd5e1',
      muted: '#94a3b8',
      legendBg: 'rgba(13, 19, 32, 0.84)',
      legendBorder: 'rgba(148, 163, 184, 0.22)',
      cyan: '#38bdf8',
      emerald: '#34d399',
      amber: '#f59e0b',
      obs: '#e2e8f0',
      refLine: '#94a3b8',
    };
  }

  private setupCanvas(canvas: HTMLCanvasElement | null): {
    ctx: CanvasRenderingContext2D;
    w: number;
    h: number;
  } | null {
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width || 520));
    const h = Math.max(240, Math.round(rect.height || 300));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pal = this.getCanvasPalette();
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);
    return { ctx, w, h };
  }

  private drawBaryonFractionMassCanvas(canvas: HTMLCanvasElement | null): void {
    const setup = this.setupCanvas(canvas);
    if (!setup || !this.lastResult) return;
    const { ctx, w, h } = setup;
    const pal = this.getCanvasPalette();
    const pad = { l: 58, r: 18, t: 18, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const xMin = 11.5;
    const xMax = 15.3;
    const yMin = 0.0;
    const yMax = 0.18;
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    const toX = (x: number) => pad.l + ((x - xMin) / (xMax - xMin)) * pw;
    const toY = (y: number) => pad.t + ph - ((y - yMin) / (yMax - yMin)) * ph;

    this.drawAxes(ctx, pad, pw, ph, 'log₁₀(M₅₀₀c / M☉)', 'f(<R₅₀₀c)', {
      xTicks: [12, 13, 14, 15].map((v) => ({ pos: (v - xMin) / (xMax - xMin), label: String(v) })),
      yTicks: [0, 0.05, 0.10, 0.15].map((v) => ({ pos: (v - yMin) / (yMax - yMin), label: v.toFixed(2) })),
    });

    // Cosmic Omega_b/Omega_m dashed line
    const yCos = toY(this.lastResult.kpi.cosmic_f_baryon);
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = pal.refLine;
    ctx.beginPath();
    ctx.moveTo(pad.l, yCos);
    ctx.lineTo(pad.l + pw, yCos);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = pal.muted;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText('Ωb/Ωm', pad.l + 6, yCos - 5);

    const pts = this.lastResult.baryon_fraction_curve;
    const drawCurve = (getY: (p: BaryonFractionPoint) => number, color: string, dashed = false) => {
      ctx.save();
      if (dashed) ctx.setLineDash([4, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const cx = toX(p.log_m500c_msun);
        const cy = toY(getY(p));
        if (idx === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.stroke();
      ctx.restore();
    };

    drawCurve((p) => p.f_baryon, pal.cyan);
    drawCurve((p) => p.f_gas, pal.emerald);
    drawCurve((p) => p.f_star, pal.amber);
    drawCurve((p) => p.f_gas_obs_fiducial, pal.obs, true);

    // Target halo marker (clamped to plot domain so it never overlaps axis labels)
    const tx = toX(clamp(this.lastResult.log_m500c_msun, xMin, xMax));
    const ty = toY(clamp(this.lastResult.kpi.target_f_baryon_500c, yMin, yMax));
    ctx.fillStyle = pal.cyan;
    ctx.beginPath();
    ctx.arc(tx, ty, 5, 0, Math.PI * 2);
    ctx.fill();

    // Place legend in bottom-right clear of the cosmic Omega_b/Omega_m dashed line & label
    this.drawLegend(ctx, pad.l + pw - 104, pad.t + ph - 62, [
      { label: 'f_b (total)', color: pal.cyan },
      { label: 'f_gas', color: pal.emerald },
      { label: 'f_star', color: pal.amber },
      { label: 'Obs f_gas', color: pal.obs },
    ]);
  }

  private drawRadialBaryonCanvas(canvas: HTMLCanvasElement | null): void {
    const setup = this.setupCanvas(canvas);
    if (!setup || !this.lastResult) return;
    const { ctx, w, h } = setup;
    const pal = this.getCanvasPalette();
    const pad = { l: 58, r: 18, t: 18, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const logMin = Math.log10(0.1);
    const logMax = Math.log10(2.0);
    const toX = (r: number) => pad.l + ((Math.log10(r) - logMin) / (logMax - logMin)) * pw;
    const toY = (y: number) => pad.t + ph - (y / 0.18) * ph;

    this.drawAxes(ctx, pad, pw, ph, 'r / R₅₀₀c (log)', 'Cumulative f(<r)', {
      xTicks: [0.1, 0.3, 1.0, 2.0].map((r) => ({ pos: (Math.log10(r) - logMin) / (logMax - logMin), label: String(r) })),
      yTicks: [0, 0.05, 0.10, 0.15].map((v) => ({ pos: v / 0.18, label: v.toFixed(2) })),
    });

    const pts = this.lastResult.radial_baryon_profile;
    const drawCurve = (getY: (p: RadialBaryonPoint) => number, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const cx = toX(p.r_over_r500c);
        const cy = toY(getY(p));
        if (idx === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.stroke();
    };
    drawCurve((p) => p.f_baryon_cum, pal.cyan);
    drawCurve((p) => p.f_gas_cum, pal.emerald);
    drawCurve((p) => p.f_star_cum, pal.amber);

    // Vertical R500c marker
    const x1 = toX(1.0);
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = pal.refLine;
    ctx.beginPath();
    ctx.moveTo(x1, pad.t);
    ctx.lineTo(x1, pad.t + ph);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = pal.muted;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText('R₅₀₀c', x1 + 4, pad.t + 14);
  }

  private drawGsmfCanvas(canvas: HTMLCanvasElement | null): void {
    const setup = this.setupCanvas(canvas);
    if (!setup || !this.lastResult) return;
    const { ctx, w, h } = setup;
    const pal = this.getCanvasPalette();
    const pad = { l: 58, r: 18, t: 18, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const toX = (m: number) => pad.l + ((m - 8.0) / (12.2 - 8.0)) * pw;
    const toY = (lp: number) => pad.t + ph - ((lp - -6.5) / (-1.0 - -6.5)) * ph;

    this.drawAxes(ctx, pad, pw, ph, 'log₁₀(M★ / M☉)', 'log₁₀ Φ [cMpc⁻³ dex⁻¹]', {
      xTicks: [8, 9, 10, 11, 12].map((v) => ({ pos: (v - 8.0) / (12.2 - 8.0), label: String(v) })),
      yTicks: [-6, -5, -4, -3, -2, -1].map((v) => ({ pos: (v - -6.5) / (-1.0 - -6.5), label: String(v) })),
    });

    const pts = this.lastResult.gsmf;
    const drawCurve = (getY: (p: GsmfPoint) => number, color: string, dashed = false) => {
      ctx.save();
      if (dashed) ctx.setLineDash([4, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const cx = toX(p.log_mstar_msun);
        const cy = toY(Math.max(-6.5, Math.min(-1.0, getY(p))));
        if (idx === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.stroke();
      ctx.restore();
    };

    drawCurve((p) => p.log_phi_model, pal.cyan);
    drawCurve((p) => p.log_phi_obs, pal.obs, true);

    const compLogM = this.lastResult.kpi.gsmf_completeness_log10;
    if (typeof compLogM === 'number' && Number.isFinite(compLogM) && compLogM >= 8.0 && compLogM <= 12.2) {
      const xComp = toX(compLogM);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = pal.amber;
      ctx.beginPath();
      ctx.moveTo(xComp, pad.t);
      ctx.lineTo(xComp, pad.t + ph);
      ctx.stroke();
      ctx.restore();
    }

    this.drawLegend(ctx, pad.l + 8, pad.t + 16, [
      { label: 'SWIFT Model', color: pal.cyan },
      { label: 'GAMA z=0 Obs', color: pal.obs },
    ]);
  }

  private drawSfrdCanvas(canvas: HTMLCanvasElement | null): void {
    const setup = this.setupCanvas(canvas);
    if (!setup || !this.lastResult) return;
    const { ctx, w, h } = setup;
    const pal = this.getCanvasPalette();
    const pad = { l: 58, r: 18, t: 18, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const toX = (z: number) => pad.l + (z / 10.0) * pw;
    const toY = (v: number) => {
      const lv = Math.log10(Math.max(1e-4, v));
      return pad.t + ph - ((lv - -3.5) / (-0.5 - -3.5)) * ph;
    };

    this.drawAxes(ctx, pad, pw, ph, 'Redshift z', 'log₁₀ SFRD [M☉ yr⁻¹ cMpc⁻³]', {
      xTicks: [0, 2, 4, 6, 8, 10].map((v) => ({ pos: v / 10.0, label: String(v) })),
      yTicks: [-3.5, -2.5, -1.5, -0.5].map((v) => ({ pos: (v - -3.5) / (-0.5 - -3.5), label: v.toFixed(1) })),
    });

    const pts = this.lastResult.sfrd_history;
    const drawCurve = (getY: (p: SfrdPoint) => number, color: string, dashed = false) => {
      ctx.save();
      if (dashed) ctx.setLineDash([4, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const cx = toX(p.redshift);
        const cy = toY(getY(p));
        if (idx === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.stroke();
      ctx.restore();
    };

    drawCurve((p) => p.sfrd_model, pal.emerald);
    drawCurve((p) => p.sfrd_md14, pal.obs, true);

    // Current redshift marker
    const curX = toX(this.lastResult.redshift);
    const curY = toY(this.lastResult.kpi.sfrd_at_z);
    ctx.fillStyle = pal.emerald;
    ctx.beginPath();
    ctx.arc(curX, curY, 5, 0, Math.PI * 2);
    ctx.fill();

    this.drawLegend(ctx, pad.l + 8, pad.t + 16, [
      { label: 'SWIFT SFRD(z)', color: pal.emerald },
      { label: 'Madau & Dickinson (2014)', color: pal.obs },
    ]);
  }

  private drawPhaseCanvas(canvas: HTMLCanvasElement | null): void {
    const setup = this.setupCanvas(canvas);
    if (!setup || !this.lastResult) return;
    const { ctx, w, h } = setup;
    const pal = this.getCanvasPalette();
    const pad = { l: 58, r: 20, t: 18, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const pd = this.lastResult.phase_diagram;
    const ur = this.upstreamResult?.engine_mode === 'upstream' ? this.upstreamResult.result : null;
    const upGrid =
      Array.isArray(ur?.phase_histogram) && ur.phase_histogram.length === pd.nx * pd.ny
        ? (ur.phase_histogram as number[])
        : null;
    const activeGrid = upGrid ?? pd.mass_fraction_grid;
    const activeMaxCell = upGrid
      ? upGrid.reduce((m, v) => (typeof v === 'number' && v > m ? v : m), 1e-6)
      : pd.max_cell_fraction;
    const cellW = pw / pd.nx;
    const cellH = ph / pd.ny;
    const maxLog = Math.log10(Math.max(activeMaxCell, 1e-6));
    const minLog = maxLog - 3.5;

    for (let iy = 0; iy < pd.ny; iy++) {
      for (let ix = 0; ix < pd.nx; ix++) {
        const val = activeGrid[iy * pd.nx + ix] ?? 0;
        if (val <= 0) continue;
        const t = Math.max(0, Math.min(1, (Math.log10(val) - minLog) / (maxLog - minLog)));
        // Perceptually ordered deep-indigo -> cyan -> amber heat ramp
        const r = Math.round(16 + t * 235);
        const g = Math.round(24 + Math.sin(t * Math.PI * 0.85) * 195);
        const b = Math.round(70 + (1 - t) * 140);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        const x = pad.l + ix * cellW;
        const y = pad.t + ph - (iy + 1) * cellH;
        ctx.fillRect(x, y, Math.ceil(cellW), Math.ceil(cellH));
      }
    }

    const xTicks: Array<{ pos: number; label: string }> = [];
    const yTicks: Array<{ pos: number; label: string }> = [];
    for (let i = 0; i <= 4; i++) {
      const f = i / 4;
      xTicks.push({ pos: f, label: (pd.log_nh_min + f * (pd.log_nh_max - pd.log_nh_min)).toFixed(1) });
      yTicks.push({ pos: f, label: (pd.log_t_min + f * (pd.log_t_max - pd.log_t_min)).toFixed(1) });
    }
    this.drawAxes(ctx, pad, pw, ph, 'log₁₀(nH / cm⁻³)', 'log₁₀(T / K)', { xTicks, yTicks });

    // Mark AGN heating Delta T, clipped and clamped inside the plot frame
    const rawYAgn =
      pad.t + ph - ((this.req.agn_delta_t_log10 - pd.log_t_min) / (pd.log_t_max - pd.log_t_min)) * ph;
    const isAboveMax = this.req.agn_delta_t_log10 > pd.log_t_max;
    const isBelowMin = this.req.agn_delta_t_log10 < pd.log_t_min;
    const yAgn = Math.max(pad.t + 1, Math.min(pad.t + ph - 1, rawYAgn));
    const labelY = yAgn <= pad.t + 16 ? yAgn + 13 : yAgn - 5;
    const scaleSuffix = isAboveMax ? ' (above axis)' : isBelowMin ? ' (below axis)' : '';

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = pal.amber;
    ctx.beginPath();
    ctx.moveTo(pad.l, yAgn);
    ctx.lineTo(pad.l + pw, yAgn);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = pal.amber;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillText(`log₁₀(ΔT AGN / K) = ${fmtFinite(this.req.agn_delta_t_log10, 2)}${scaleSuffix}`, pad.l + 8, labelY);
    ctx.restore();
  }

  private drawAxes(
    ctx: CanvasRenderingContext2D,
    pad: { l: number; r: number; t: number; b: number },
    pw: number,
    ph: number,
    xLabel: string,
    yLabel: string,
    ticks?: {
      xTicks?: Array<{ pos: number; label: string }>;
      yTicks?: Array<{ pos: number; label: string }>;
    },
  ): void {
    const pal = this.getCanvasPalette();
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    if (ticks?.xTicks) {
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (const tk of ticks.xTicks) {
        if (tk.pos < 0 || tk.pos > 1) continue;
        const x = pad.l + tk.pos * pw;
        ctx.strokeStyle = pal.grid;
        ctx.beginPath();
        ctx.moveTo(x, pad.t);
        ctx.lineTo(x, pad.t + ph);
        ctx.stroke();
        ctx.strokeStyle = pal.axis;
        ctx.beginPath();
        ctx.moveTo(x, pad.t + ph);
        ctx.lineTo(x, pad.t + ph + 4);
        ctx.stroke();
        ctx.fillStyle = pal.muted;
        ctx.fillText(tk.label, x, pad.t + ph + 6);
      }
    }

    if (ticks?.yTicks) {
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (const tk of ticks.yTicks) {
        if (tk.pos < 0 || tk.pos > 1) continue;
        const y = pad.t + ph - tk.pos * ph;
        ctx.strokeStyle = pal.grid;
        ctx.beginPath();
        ctx.moveTo(pad.l, y);
        ctx.lineTo(pad.l + pw, y);
        ctx.stroke();
        ctx.strokeStyle = pal.axis;
        ctx.beginPath();
        ctx.moveTo(pad.l - 4, y);
        ctx.lineTo(pad.l, y);
        ctx.stroke();
        ctx.fillStyle = pal.muted;
        ctx.fillText(tk.label, pad.l - 7, y);
      }
    }

    ctx.fillStyle = pal.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(xLabel, pad.l + pw / 2, pad.t + ph + 34);

    ctx.save();
    ctx.translate(14, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText(yLabel, 0, 0);
    ctx.restore();
    ctx.textAlign = 'left';
  }

  private drawLegend(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    items: Array<{ label: string; color: string }>,
  ): void {
    const pal = this.getCanvasPalette();
    ctx.font = `11px ${UI_SANS}`;
    const maxW = items.reduce((m, it) => Math.max(m, ctx.measureText(it.label).width), 0);
    const boxW = maxW + 24;
    const boxH = items.length * 14 + 8;
    ctx.save();
    ctx.fillStyle = pal.legendBg;
    ctx.strokeStyle = pal.legendBorder;
    ctx.lineWidth = 1;
    ctx.fillRect(x - 5, y - 13, boxW, boxH);
    ctx.strokeRect(x - 5, y - 13, boxW, boxH);
    let curY = y;
    for (const item of items) {
      ctx.fillStyle = item.color;
      ctx.fillRect(x, curY - 7, 10, 3);
      ctx.fillStyle = pal.text;
      ctx.fillText(item.label, x + 14, curY);
      curY += 14;
    }
    ctx.restore();
  }
}
