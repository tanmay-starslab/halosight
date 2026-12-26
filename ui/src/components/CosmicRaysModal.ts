import { copyTextToClipboard, triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { setLabRefusal } from '../lib/labRefusal';
import { readApiErrorMessage } from '../api/coreClient';
import { store } from '../state/store';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { getPlotTheme, type PlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
export type CrTransportMode = 'combined' | 'diffusion' | 'streaming';
export type CrTabId = 'support' | 'calorimetry' | 'instability' | 'spectrum';

export interface CrHaloPresetSpec {
  id: string;
  name: string;
  short_label: string;
  category: string;
  description: string;
  literature_ref: string;
  m200c_msun: number;
  r200c_kpc: number;
  m_star_msun: number;
  sfr_msun_yr: number;
  sigma_gas_msun_pc2: number;
  b0_ug: number;
  nh0_cm3: number;
  r_core_kpc: number;
  beta_slope: number;
  t_vir_k: number;
  metallicity_zsun: number;
  v_adv0_kms: number;
  log10_kappa_par: number;
  epsilon_cr: number;
  anisotropy_factor: number;
  transport_mode: CrTransportMode;
}

interface CrRadialShell {
  r_kpc: number;
  r_over_rvir: number;
  nh_cm3: number;
  ne_cm3: number;
  temp_k: number;
  b_ug: number;
  v_alfven_kms: number;
  v_adv_kms: number;
  e_cr_cgs: number;
  p_cr_cgs: number;
  p_th_cgs: number;
  p_b_cgs: number;
  p_cr_over_p_th: number;
  f_nonthermal: number;
  p_cr_diffusion_cgs: number;
  p_cr_streaming_cgs: number;
  p_cr_combined_cgs: number;
  ratio_diffusion: number;
  ratio_streaming: number;
  ratio_combined: number;
  cs_th_kms: number;
  cs_eff_kms: number;
  cs_boost_factor: number;
  t_cool_myr: number;
  t_ff_myr: number;
  tcool_over_tff_th: number;
  tcool_over_tff_cr: number;
  lambda_had_cgs: number;
  lambda_coul_cgs: number;
  gamma_alfven_cgs: number;
  tau_had_myr: number;
  tau_coul_myr: number;
  tau_diff_myr: number;
  tau_stream_myr: number;
  tau_adv_myr: number;
}

interface IonRadialShiftBin {
  b_over_rvir: number;
  b_kpc: number;
  fc_mgii_th: number;
  fc_mgii_cr: number;
  fc_civ_th: number;
  fc_civ_cr: number;
  fc_ovi_th: number;
  fc_ovi_cr: number;
  log_n_mgii_th: number;
  log_n_mgii_cr: number;
  log_n_civ_th: number;
  log_n_civ_cr: number;
  log_n_ovi_th: number;
  log_n_ovi_cr: number;
}

interface IonShiftSummary {
  ion: string;
  label: string;
  threshold_log_n: number;
  fc_inner_th: number;
  fc_inner_cr: number;
  delta_fc_inner: number;
  mean_log_n_th: number;
  mean_log_n_cr: number;
  delta_log_n_dex: number;
  cos_halos_fc_lo: number;
  cos_halos_fc_hi: number;
}

interface CrSpectrumPoint {
  energy_gev: number;
  e2_dn_de_ev_cm3: number;
  uncooled_ref_ev_cm3: number;
  local_ism_ref_ev_cm3: number;
  dominant_process: string;
}

interface FermiGalaxyBenchmark {
  name: string;
  galaxy_type: string;
  distance_mpc: number;
  sfr_msun_yr: number;
  sfr_err_dex: number;
  sigma_gas_msun_pc2: number;
  l_gamma_erg_s: number;
  l_gamma_err_dex: number;
  f_cal_approx: number;
  has_agn_contrib: boolean;
  citation: string;
}

interface CtaSensitivityPoint {
  sfr_msun_yr: number;
  l_gamma_cal_erg_s: number;
  l_gamma_model_erg_s: number;
  f_cal_model: number;
  cta_threshold_d3p5_erg_s: number;
  cta_threshold_d10_erg_s: number;
}

interface GammaCalorimetryResult {
  source_label: string;
  sfr_msun_yr: number;
  sigma_gas_msun_pc2: number;
  epsilon_cr: number;
  kappa_eff_cm2_s: number;
  e_dot_cr_erg_s: number;
  l_gamma_cal_erg_s: number;
  l_gamma_erg_s: number;
  f_cal: number;
  f_cal_disk: number;
  f_cal_halo: number;
  l_synch_1p4ghz_erg_s: number;
  l_ic_erg_s: number;
  u_b_erg_cm3: number;
  u_rad_erg_cm3: number;
  synch_to_ic_ratio: number;
  regime_label: string;
  fermi_galaxies: FermiGalaxyBenchmark[];
  sfr_locus: CtaSensitivityPoint[];
}

interface CosmicRaySummary {
  e_dot_cr_erg_s: number;
  kappa_eff_cm2_s: number;
  peak_pcr_over_pth: number;
  r_peak_ratio_kpc: number;
  pcr_over_pth_at_10kpc: number;
  pcr_over_pth_at_50kpc: number;
  pcr_over_pth_at_100kpc: number;
  cs_boost_at_50kpc: number;
  min_tcool_tff_th: number;
  min_tcool_tff_cr: number;
  precipitation_suppressed: boolean;
  total_hadronic_loss_erg_s: number;
  total_coulomb_loss_erg_s: number;
  total_alfven_heating_erg_s: number;
  l_gamma_erg_s: number;
  l_gamma_cal_erg_s: number;
  f_cal: number;
  dominant_support_regime: string;
}

interface CosmicRayTransportResult {
  source_id: string;
  source_label: string;
  transport_mode: CrTransportMode;
  transport_label: string;
  m200c_msun: number;
  r200c_kpc: number;
  sfr_msun_yr: number;
  sigma_gas_msun_pc2: number;
  log10_kappa_par: number;
  anisotropy_factor: number;
  epsilon_cr: number;
  b0_ug: number;
  v_adv0_kms: number;
  summary: CosmicRaySummary;
  shells: CrRadialShell[];
  ion_profile: IonRadialShiftBin[];
  ion_summaries: IonShiftSummary[];
  spectrum: CrSpectrumPoint[];
  calorimetry: GammaCalorimetryResult;
  provenance: string;
  elapsed_ms: number;
}

export interface CosmicRaysModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const STYLE_ID = 'cgs-cosmic-rays-modal-styles';
const KAPPA_MIN = 28.0;
const KAPPA_MAX = 30.0;
const EPS_MIN = 0.0;
const EPS_MAX = 0.30;
const SFR_MIN = 0.05;
const SFR_MAX = 300.0;
const LOG_SFR_MIN = -1.30;
const LOG_SFR_MAX = 2.48;
const VALID_TRANSPORT_MODES = new Set<CrTransportMode>(['combined', 'diffusion', 'streaming']);
const VALID_CR_TABS = new Set<CrTabId>(['support', 'calorimetry', 'instability', 'spectrum']);

function clampFinite(val: number, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function isTransportMode(val: unknown): val is CrTransportMode {
  return typeof val === 'string' && VALID_TRANSPORT_MODES.has(val as CrTransportMode);
}

function isCrTabId(val: unknown): val is CrTabId {
  return typeof val === 'string' && VALID_CR_TABS.has(val as CrTabId);
}

function fmtFixed(val: number | null | undefined, digits = 2, fallback = 'N/A'): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return val.toFixed(digits);
}

function fmtPct(val: number | null | undefined, digits = 0, fallback = 'N/A'): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return `${(val * 100).toFixed(digits)}%`;
}

function fmtExp(val: number | null | undefined, digits = 2, fallback = 'N/A'): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return val.toExponential(digits);
}

function fmtTimescale(myr: number | null | undefined, subGyrDigits = 0): string {
  if (typeof myr !== 'number' || !Number.isFinite(myr) || myr < 0) return 'N/A';
  return myr >= 1000 ? `${(myr / 1000).toFixed(2)} Gyr` : `${myr.toFixed(subGyrDigits)} Myr`;
}

function finiteMinMax(values: readonly number[]): [number, number] | null {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return min <= max ? [min, max] : null;
}

function findNearestShell(shells: readonly CrRadialShell[], targetR: number): CrRadialShell | null {
  let best: CrRadialShell | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < shells.length; i += 1) {
    const cur = shells[i];
    if (!isRecord(cur) || typeof cur.r_kpc !== 'number' || !Number.isFinite(cur.r_kpc)) continue;
    const dist = Math.abs(cur.r_kpc - targetR);
    if (dist < bestDist) {
      bestDist = dist;
      best = cur;
    }
  }
  return best;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null;
}

function isValidTransportResult(data: unknown): data is CosmicRayTransportResult {
  if (!isRecord(data)) return false;
  if (!isRecord(data.summary) || !isRecord(data.calorimetry)) return false;
  return (
    Array.isArray(data.shells) &&
    Array.isArray(data.ion_profile) &&
    Array.isArray(data.ion_summaries) &&
    Array.isArray(data.spectrum) &&
    Array.isArray(data.calorimetry.fermi_galaxies) &&
    Array.isArray(data.calorimetry.sfr_locus)
  );
}

function sanitizeTransportResult(data: CosmicRayTransportResult): CosmicRayTransportResult {
  return {
    ...data,
    shells: data.shells.filter(isRecord),
    ion_profile: data.ion_profile.filter(isRecord),
    ion_summaries: data.ion_summaries.filter(isRecord),
    spectrum: data.spectrum.filter(isRecord),
    calorimetry: {
      ...data.calorimetry,
      fermi_galaxies: data.calorimetry.fermi_galaxies.filter(isRecord),
      sfr_locus: data.calorimetry.sfr_locus.filter(isRecord),
    },
  };
}

function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

const FALLBACK_PRESETS: Array<{ id: string; name: string; sfr: number; logK: number; eps: number; mode: CrTransportMode }> = [
  { id: 'fire2_m12i', name: 'Model: FIRE-2 MW-Mass CR Halo (m12i)', sfr: 2.5, logK: 29.48, eps: 0.1, mode: 'combined' },
  { id: 'm82_starburst', name: 'Model: M82 Nuclear Starburst Calorimeter', sfr: 10.0, logK: 28.48, eps: 0.1, mode: 'combined' },
  { id: 'dwarf_m11', name: 'Model: Dwarf Galaxy CR-Dominated CGM (m11)', sfr: 0.22, logK: 29.0, eps: 0.12, mode: 'combined' },
  { id: 'thermal_control', name: 'Model: Thermal-Only Control (No CR)', sfr: 2.5, logK: 29.48, eps: 0.0, mode: 'combined' },
];

function ensureCosmicRaysStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .cr-backdrop {
      z-index: var(--z-modal, 200);
    }
    .cr-card {
      width: min(97vw, 1380px);
      height: min(92vh, 860px);
      background: var(--bg-surface-solid);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: var(--shadow-modal);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--text-primary);
      transform: translateY(8px) scale(0.99);
      opacity: 0;
      transition: transform 0.2s var(--ease-flow), opacity 0.2s var(--ease-flow);
    }
    .modal-backdrop.open .cr-card {
      transform: translateY(0) scale(1);
      opacity: 1;
    }
    .cr-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      flex-shrink: 0;
    }
    .cr-header-left {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .cr-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.02em;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .cr-title-wrap {
      min-width: 0;
    }
    .cr-title {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--text-primary);
      line-height: 1.2;
    }
    .cr-subtitle {
      font-size: 11.5px;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cr-header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .cr-status-pill {
      font-size: 11px;
      font-weight: 500;
      padding: 4px 9px;
      border-radius: 999px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .cr-controls-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px 14px;
      padding: 9px 16px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      flex-shrink: 0;
    }
    .cr-ctrl-group {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }
    .cr-ctrl-label {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .cr-select {
      height: 29px;
      padding: 0 8px;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-size: 12px;
      font-weight: 500;
      max-width: 245px;
    }
    .cr-seg {
      display: inline-flex;
      border: 1px solid var(--border-strong);
      border-radius: 7px;
      overflow: hidden;
      background: var(--bg-surface-2);
    }
    .cr-seg-btn {
      height: 27px;
      padding: 0 9px;
      font-size: 11.5px;
      font-weight: 500;
      color: var(--text-secondary);
      border-right: 1px solid var(--border-hairline);
    }
    .cr-seg-btn:last-child {
      border-right: none;
    }
    .cr-seg-btn.active {
      background: var(--accent-soft);
      color: var(--accent-text);
      font-weight: 600;
    }
    .cr-slider-wrap {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .cr-slider {
      width: 92px;
      accent-color: var(--gold);
      cursor: pointer;
    }
    .cr-val-chip {
      font-size: 11.5px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: var(--text-primary);
      min-width: 44px;
      text-align: right;
    }
    .cr-tabs-bar {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 7px 16px 0;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      flex-shrink: 0;
      overflow-x: auto;
    }
    .cr-tab-btn {
      padding: 8px 13px;
      font-size: 12.5px;
      font-weight: 500;
      color: var(--text-secondary);
      border-bottom: 2px solid transparent;
      border-radius: 7px 7px 0 0;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .cr-tab-btn:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
    .cr-tab-btn.active {
      color: var(--text-primary);
      border-bottom-color: var(--gold);
      background: var(--bg-surface);
      font-weight: 600;
    }
    .cr-body {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(0, 1fr) 310px;
      gap: 0;
      overflow: hidden;
    }
    @media (max-width: 980px) {
      .cr-body {
        grid-template-columns: minmax(0, 1fr) 260px;
      }
    }
    .cr-canvas-pane {
      position: relative;
      display: flex;
      flex-direction: column;
      padding: 12px 14px;
      min-width: 0;
      min-height: 0;
      background: var(--bg-canvas);
      border-right: 1px solid var(--border-hairline);
    }
    .cr-canvas-host {
      flex: 1;
      min-height: 0;
      position: relative;
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      background: var(--canvas-bg);
      overflow: hidden;
    }
    .cr-canvas {
      width: 100%;
      height: 100%;
      display: block;
    }
    .cr-caption-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-top: 8px;
      font-size: 11.5px;
      color: var(--text-secondary);
    }
    .cr-side-pane {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 12px 14px;
      overflow-y: auto;
      min-height: 0;
      background: var(--bg-surface);
    }
    .cr-kpi-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .cr-kpi {
      padding: 8px 10px;
      border-radius: 9px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-solid);
    }
    .cr-kpi-label {
      font-size: 10.5px;
      font-weight: 500;
      color: var(--text-muted);
      margin-bottom: 3px;
    }
    .cr-kpi-value {
      font-size: 14px;
      font-weight: 650;
      font-variant-numeric: tabular-nums;
      color: var(--text-primary);
      line-height: 1.2;
    }
    .cr-kpi-sub {
      font-size: 10.5px;
      color: var(--text-secondary);
      margin-top: 2px;
    }
    .cr-section-box {
      padding: 9px 10px;
      border-radius: 9px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-solid);
    }
    .cr-section-head {
      font-size: 11px;
      font-weight: 650;
      letter-spacing: 0.03em;
      text-transform: uppercase;
      color: var(--text-secondary);
      margin-bottom: 7px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .cr-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
      font-variant-numeric: tabular-nums;
    }
    .cr-table th,
    .cr-table td {
      text-align: right;
      padding: 4px 5px;
      border-bottom: 1px solid var(--border-hairline);
      color: var(--text-primary);
    }
    .cr-table th:first-child,
    .cr-table td:first-child {
      text-align: left;
    }
    .cr-table th {
      font-weight: 600;
      color: var(--text-secondary);
      font-size: 10.5px;
    }
    .cr-table tr:last-child td {
      border-bottom: none;
    }
    .cr-btn-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .cr-action-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 6px 10px;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 550;
    }
    .cr-action-btn:hover {
      background: var(--bg-active);
      border-color: var(--accent-border);
    }
    .cr-action-btn.primary {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .cr-latex-preview {
      margin: 8px 0 0;
      padding: 7px 8px;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
      background: var(--canvas-bg);
      color: var(--text-secondary);
      font-family: ${UI_MONO};
      font-size: 10px;
      line-height: 1.4;
      max-height: 132px;
      overflow: auto;
      white-space: pre;
    }
    .cr-verdict-pill {
      display: inline-flex;
      align-items: center;
      padding: 3px 8px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 600;
      background: var(--accent-soft);
      color: var(--accent-text);
      border: 1px solid var(--accent-border);
    }
    .cr-ion-card {
      padding: 7px 9px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      margin-bottom: 6px;
    }
    .cr-ion-card:last-child {
      margin-bottom: 0;
    }
    .cr-ion-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 8px;
      font-size: 11.5px;
    }
    .cr-ion-boost {
      font-weight: 650;
      color: var(--emerald);
      font-variant-numeric: tabular-nums;
    }
  
    @media (prefers-reduced-motion: reduce) {
      .cr-card {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

function fmtSciHtml(val: number | null | undefined, digits = 2): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  if (val === 0) return '0';
  const abs = Math.abs(val);
  if (abs >= 0.01 && abs < 1e4) {
    return val.toFixed(abs >= 100 ? 1 : digits);
  }
  const exp = Math.floor(Math.log10(abs));
  const mant = val / Math.pow(10, exp);
  const sign = exp < 0 ? '\u2212' : '';
  return `${mant.toFixed(digits)} \u00d7 10<sup>${sign}${Math.abs(exp)}</sup>`;
}

function isLightTheme(): boolean {
  if (typeof document === 'undefined' || !document.documentElement) return false;
  return document.documentElement.getAttribute('data-theme') === 'light';
}

export class CosmicRaysModal {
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
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private openState = false;
  private activeTab: CrTabId = 'support';
  private presetId = 'fire2_m12i';
  private transportMode: CrTransportMode = 'combined';
  private log10Kappa = 29.48;
  private epsilonCr = 0.1;
  private sfrMsunYr = 2.5;
  /** The user moved the slider since the source was chosen; before that an opened file gives its own rate. */
  private sfrGiven = false;
  private presets: CrHaloPresetSpec[] = [];
  private result: CosmicRayTransportResult | null = null;
  private latexCache = '';
  private fetchSeq = 0;
  private openSeq = 0;
  private debounceTimer: number | null = null;
  private themeRafId: number | null = null;
  private disposed = false;

  private presetSelectEl!: HTMLSelectElement;
  private kappaSliderEl!: HTMLInputElement;
  private kappaValEl!: HTMLElement;
  private epsSliderEl!: HTMLInputElement;
  private epsValEl!: HTMLElement;
  private sfrSliderEl!: HTMLInputElement;
  private sfrValEl!: HTMLElement;
  private statusPillEl!: HTMLElement;
  private canvasEl!: HTMLCanvasElement;
  private captionEl!: HTMLElement;
  private sidePaneEl!: HTMLElement;
  private resizeObserver: ResizeObserver | null = null;
  private abortCtrl: AbortController | null = null;
  private benchAbortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private listenerAbortCtrl: AbortController | null = null;
  private _unbindBackdropClick: (() => void) | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: CosmicRaysModalOptions = {}) {
    ensureCosmicRaysStyles();
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop cr-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.openState && !this.disposed && changed.has('theme')) {
        if (this.themeRafId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(this.themeRafId);
        }
        if (typeof requestAnimationFrame === 'function') {
          this.themeRafId = requestAnimationFrame(() => {
            this.themeRafId = null;
            if (this.openState && !this.disposed) this.redrawCanvas();
          });
        } else {
          this.redrawCanvas();
        }
      }
    });
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialTab?: CrTabId): void {
    if (this.disposed) return;
    const prevTab = this.activeTab;
    if (initialTab && isCrTabId(initialTab)) this.activeTab = initialTab;
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    if (this.openState) {
      this.attachResizeObserver();
      this._bindRovingTablists();
      if (this.activeTab !== prevTab) {
        this.syncTabButtons();
        this.renderSidebar();
        this.redrawCanvas();
      }
      return;
    }
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.attachResizeObserver();
    this.syncTabButtons();
    this._bindRovingTablists();
    const seq = ++this.openSeq;
    void this.loadBenchmarksIfNeeded()
      .then(() => {
        if (this.openState && !this.disposed && seq === this.openSeq) {
          return this.runCompute();
        }
        return undefined;
      })
      .catch(() => {
        // loadBenchmarksIfNeeded and runCompute handle their own errors
      });
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.cancelPendingRequests();
    this.detachResizeObserver();
    this.el?.classList?.remove?.('open');
    this.el?.setAttribute?.('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts?.onClose?.();
  }

  destroy(): void {
    this.disposed = true;
    this._unbindRovingTablists();
    this.openState = false;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.cancelPendingRequests();
    this.detachResizeObserver();
    this.listenerAbortCtrl?.abort();
    this.listenerAbortCtrl = null;
    this._unbindBackdropClick?.();
    this._unbindBackdropClick = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el?.classList?.remove?.('open');
    this.el?.setAttribute?.('aria-hidden', 'true');
    this.el?.remove?.();
  }

  dispose(): void {
    this.destroy();
  }

  private cancelPendingRequests(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.themeRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.themeRafId);
      this.themeRafId = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.benchAbortCtrl?.abort();
    this.benchAbortCtrl = null;
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.fetchSeq = (this.fetchSeq ?? 0) + 1;
    this.openSeq = (this.openSeq ?? 0) + 1;
  }

  private attachResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    const parent = this.canvasEl?.parentElement;
    if (!parent) return;
    this.resizeObserver = new ResizeObserver(() => {
      if (this.openState) this.redrawCanvas();
    });
    this.resizeObserver.observe(parent);
  }

  private detachResizeObserver(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private renderShell(): void {
    const presetOptions = FALLBACK_PRESETS.map(
      (p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`,
    ).join('');

    this.el.innerHTML = `
      <div class="cr-card" role="dialog" aria-modal="true" aria-label="Cosmic Ray Transport and Non-Thermal Feedback">
        <div class="cr-header">
          <div class="cr-header-left">
            <span class="cr-badge">${iconSvg('shockwave', 12)}<span>Wave 49A</span></span>
            <div class="cr-title-wrap">
              <h2 class="cr-title">Cosmic Ray Transport &amp; Non-Thermal Feedback</h2>
              <div class="cr-subtitle">${formatMathHtml('Spherical Diffusion, Alfvén Streaming, Fermi-LAT $L_\\gamma$ Calorimetry & CR-Supported CGM (Ji+20\u2003Hopkins+21\u2003Butsky+23)')}</div>
            </div>
          </div>
          <div class="cr-header-actions">
            <span class="cr-status-pill" data-slot="status" role="status" aria-live="polite">Ready</span>
            <button
              type="button"
              class="icon-btn"
              data-action="close"
              data-cursor="pointer"
              aria-label="Close Cosmic Ray Transport"
              data-tip-title="Close"
              data-tip="Close Cosmic Ray Transport (Esc)."
            >${iconSvg('close', 14)}</button>
          </div>
        </div>

        <div class="cr-controls-bar">
          <div class="cr-ctrl-group"
            data-tip-title="Halo Benchmark Preset"
            data-tip="Select a FIRE-2, M82 starburst, dwarf, thermal-only control halo, or use the active loaded 3D simulation snapshot."
          >
            <label class="cr-ctrl-label" for="cr-preset-select">Halo</label>
            <select id="cr-preset-select" class="cr-select" data-slot="preset">
              ${presetOptions}
              <option value="active">Active Loaded Snapshot</option>
            </select>
          </div>

          <div class="cr-ctrl-group"
            data-tip-title="Cosmic Ray Transport Mode"
            data-tip="Compare combined advection + diffusion + Alfvén streaming against pure diffusion or pure streaming."
            data-tip-physics="F_CR = gamma_CR (v_adv + v_A) e_CR - kappa grad(e_CR)"
          >
            <span class="cr-ctrl-label">Transport</span>
            <div class="cr-seg" role="group" aria-label="Transport Mode">
              <button type="button" class="cr-seg-btn active" data-mode="combined" data-cursor="pointer" aria-pressed="true">Combined</button>
              <button type="button" class="cr-seg-btn" data-mode="diffusion" data-cursor="pointer" aria-pressed="false">Diffusion</button>
              <button type="button" class="cr-seg-btn" data-mode="streaming" data-cursor="pointer" aria-pressed="false">Streaming</button>
            </div>
          </div>

          <div class="cr-ctrl-group"
            data-tip-title="Parallel Diffusion Coefficient"
            data-tip="CR diffusivity κ∥ along magnetic field lines (FIRE-2 fiducial ~ 3 × 10²⁹ cm² s⁻¹)."
            data-tip-physics="log₁₀(κ∥ / cm² s⁻¹) ∈ [28.0, 30.0]"
          >
            <label class="cr-ctrl-label" for="cr-kappa-slider">${formatMathHtml('$\\log_{10}\\kappa$')}<sub>\u2225</sub></label>
            <div class="cr-slider-wrap">
              <input id="cr-kappa-slider" type="range" class="cr-slider" data-slot="kappa" min="28.0" max="30.0" step="0.05" value="29.48" aria-label="Parallel diffusion coefficient log10 kappa" />
              <span class="cr-val-chip" data-slot="kappa-val">29.48</span>
            </div>
          </div>

          <div class="cr-ctrl-group"
            data-tip-title="SN CR Injection Efficiency"
            data-tip="Fraction of core-collapse supernova kinetic energy (10⁵¹ erg) accelerated into relativistic cosmic rays."
            data-tip-physics="E_dot_CR = epsilon_CR * E_SN * R_SN (fiducial 0.10)"
          >
            <label class="cr-ctrl-label" for="cr-eps-slider">${formatMathHtml('$\\epsilon_{\\rm CR}$')}</label>
            <div class="cr-slider-wrap">
              <input id="cr-eps-slider" type="range" class="cr-slider" data-slot="eps" min="0.00" max="0.30" step="0.01" value="0.10" aria-label="Supernova cosmic ray injection efficiency epsilon_CR" />
              <span class="cr-val-chip" data-slot="eps-val">0.10</span>
            </div>
          </div>

          <div class="cr-ctrl-group"
            data-tip-title="Star Formation Rate"
            data-tip="Drives supernova CR luminosity E_dot_CR and positions the galaxy along the Fermi-LAT L_gamma - SFR relation."
            data-tip-physics="SFR ∈ [0.05, 300] M☉ yr⁻¹ (log slider)"
          >
            <label class="cr-ctrl-label" for="cr-sfr-slider">SFR</label>
            <div class="cr-slider-wrap">
              <input id="cr-sfr-slider" type="range" class="cr-slider" data-slot="sfr" min="-1.30" max="2.48" step="0.02" value="0.40" aria-label="Star formation rate log10 SFR" aria-valuetext="2.50 Msun/yr" />
              <span class="cr-val-chip" data-slot="sfr-val">2.50</span>
            </div>
          </div>
        </div>

        <div class="cr-tabs-bar" role="tablist" aria-label="Cosmic Ray Analysis Tabs">
          <button
            id="cr-tab-support"
            type="button"
            class="cr-tab-btn active"
            role="tab" tabindex="0"
            aria-selected="true"
            aria-controls="cr-tabpanel"
            data-tab="support"
            data-cursor="pointer"
            data-tip-title="Radial Pressure Support"
            data-tip="Compare P(CR)(r), P(th)(r), and P(CR)/P(th) across Diffusion, Alfvén Streaming, and Combined transport."
          >${formatMathHtml('$P_{\\rm CR}/P_{\\rm th}$ Radial Support & Streaming vs Diffusion')}</button>
          <button
            id="cr-tab-calorimetry"
            type="button"
            class="cr-tab-btn"
            role="tab" tabindex="-1"
            aria-selected="false"
            aria-controls="cr-tabpanel"
            data-tab="calorimetry"
            data-cursor="pointer"
            data-tip-title="Fermi-LAT and CTA Calorimetry"
            data-tip="Hadronic pi0 -> 2 gamma luminosity L_gamma(0.1-100 GeV) vs SFR benchmarked against 10 Fermi-LAT SF galaxies and CTA."
          >${formatMathHtml('Fermi-LAT $L_\\gamma$–SFR Calorimetry')}</button>
          <button
            id="cr-tab-instability"
            type="button"
            class="cr-tab-btn"
            role="tab" tabindex="-1"
            aria-selected="false"
            aria-controls="cr-tabpanel"
            data-tab="instability"
            data-cursor="pointer"
            data-tip-title="Thermal Instability and Ion Shift"
            data-tip="Evaluate CR precipitation suppression (t(cool)/t(ff))CR and predicted Mg II, C IV, and O VI covering fraction boosts."
          >${formatMathHtml('CR-Modified $t_{\\rm cool}/t_{\\rm ff}$ & Ion Phase Shift')}</button>
          <button
            id="cr-tab-spectrum"
            type="button"
            class="cr-tab-btn"
            role="tab" tabindex="-1"
            aria-selected="false"
            aria-controls="cr-tabpanel"
            data-tab="spectrum"
            data-cursor="pointer"
            data-tip-title="CR Spectrum and Timescales"
            data-tip="Steady-state E^2 dN/dE proton spectrum (0.1 GeV to 100 TeV), radial cooling/transport timescales, and CSV / ApJ LaTeX export."
          >${formatMathHtml('CR Spectrum & Timescales ($\\tau_{\\rm had}, \\tau_{\\rm Coul}, \\tau_{\\rm diff}$)')}</button>
        </div>

        <div id="cr-tabpanel" class="cr-body" role="tabpanel" aria-labelledby="cr-tab-support">
          <div class="cr-canvas-pane">
            <div class="cr-canvas-host">
              <canvas role="img" class="cr-canvas" data-slot="canvas" data-cursor="crosshair" aria-label="Cosmic Rays diagnostic plot"></canvas>
            </div>
            <div class="cr-caption-bar" data-slot="caption">
              <span>Computing radial cosmic ray transport...</span>
            </div>
          </div>
          <aside class="cr-side-pane" data-slot="sidebar"></aside>
        </div>
      </div>
    `;

    this.presetSelectEl = this.el.querySelector('[data-slot="preset"]')!;
    this.kappaSliderEl = this.el.querySelector('[data-slot="kappa"]')!;
    this.kappaValEl = this.el.querySelector('[data-slot="kappa-val"]')!;
    this.epsSliderEl = this.el.querySelector('[data-slot="eps"]')!;
    this.epsValEl = this.el.querySelector('[data-slot="eps-val"]')!;
    this.sfrSliderEl = this.el.querySelector('[data-slot="sfr"]')!;
    this.sfrValEl = this.el.querySelector('[data-slot="sfr-val"]')!;
    this.statusPillEl = this.el.querySelector('[data-slot="status"]')!;
    this.canvasEl = this.el.querySelector('[data-slot="canvas"]')!;
    this.captionEl = this.el.querySelector('[data-slot="caption"]')!;
    this.sidePaneEl = this.el.querySelector('[data-slot="sidebar"]')!;
    this.renderSidebar();
  }

  private bindEvents(): void {
    this.listenerAbortCtrl?.abort();
    const signal = (this.listenerAbortCtrl = new AbortController()).signal;
    this._unbindBackdropClick?.();
    this._unbindBackdropClick = bindBackdropClickGuard(this.el, () => this.close());

    this.el.querySelector('[data-action="close"]')?.addEventListener(
      'click',
      () => {
        this.close();
      },
      { signal },
    );

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const next = btn.dataset.tab;
          if (!isCrTabId(next) || next === this.activeTab) return;
          uisfx.play('click');
          this.activeTab = next;
          this.syncTabButtons();
          this.renderSidebar();
          this.redrawCanvas();
        },
        { signal },
      );
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const next = btn.dataset.mode;
          if (!isTransportMode(next) || next === this.transportMode) return;
          uisfx.play('select');
          this.transportMode = next;
          this.syncModeButtons();
          this.scheduleCompute();
        },
        { signal },
      );
    });

    this.presetSelectEl?.addEventListener(
      'change',
      () => {
        uisfx.play('select');
        this.presetId = this.presetSelectEl.value || 'active';
        this.sfrGiven = false;
        if (this.presetId === 'active' && this.sfrValEl) this.sfrValEl.textContent = 'file';
        const matched = this.presets.find((p) => p.id === this.presetId);
        if (matched) {
          this.log10Kappa = clampFinite(matched.log10_kappa_par, KAPPA_MIN, KAPPA_MAX, this.log10Kappa);
          this.epsilonCr = clampFinite(matched.epsilon_cr, EPS_MIN, EPS_MAX, this.epsilonCr);
          this.sfrMsunYr = clampFinite(matched.sfr_msun_yr, SFR_MIN, SFR_MAX, this.sfrMsunYr);
          if (isTransportMode(matched.transport_mode)) {
            this.transportMode = matched.transport_mode;
          }
          this.syncSlidersFromState();
          this.syncModeButtons();
        } else {
          const fb = FALLBACK_PRESETS.find((p) => p.id === this.presetId);
          if (fb) {
            this.log10Kappa = fb.logK;
            this.epsilonCr = fb.eps;
            this.sfrMsunYr = fb.sfr;
            this.transportMode = fb.mode;
            this.syncSlidersFromState();
            this.syncModeButtons();
          }
        }
        void this.runCompute();
      },
      { signal },
    );

    this.kappaSliderEl?.addEventListener(
      'input',
      () => {
        const raw = this.kappaSliderEl.value.trim();
        const parsed = Number(raw);
        if (!raw || !Number.isFinite(parsed)) return;
        this.log10Kappa = clampFinite(parsed, KAPPA_MIN, KAPPA_MAX, this.log10Kappa);
        if (this.kappaValEl) this.kappaValEl.textContent = this.log10Kappa.toFixed(2);
        this.scheduleCompute();
      },
      { signal },
    );

    this.epsSliderEl?.addEventListener(
      'input',
      () => {
        const raw = this.epsSliderEl.value.trim();
        const parsed = Number(raw);
        if (!raw || !Number.isFinite(parsed)) return;
        this.epsilonCr = clampFinite(parsed, EPS_MIN, EPS_MAX, this.epsilonCr);
        if (this.epsValEl) this.epsValEl.textContent = this.epsilonCr.toFixed(2);
        this.scheduleCompute();
      },
      { signal },
    );

    this.sfrSliderEl?.addEventListener(
      'input',
      () => {
        const raw = this.sfrSliderEl.value.trim();
        const parsed = Number(raw);
        if (!raw || !Number.isFinite(parsed)) return;
        const logSfr = clampFinite(parsed, LOG_SFR_MIN, LOG_SFR_MAX, Math.log10(clampFinite(this.sfrMsunYr, SFR_MIN, SFR_MAX, 2.5)));
        this.sfrMsunYr = clampFinite(Math.pow(10, logSfr), SFR_MIN, SFR_MAX, this.sfrMsunYr);
        this.sfrGiven = true;
        const label = this.sfrMsunYr >= 10 ? this.sfrMsunYr.toFixed(1) : this.sfrMsunYr.toFixed(2);
        if (this.sfrValEl) this.sfrValEl.textContent = label;
        this.sfrSliderEl.setAttribute('aria-valuetext', `${label} Msun/yr`);
        this.scheduleCompute();
      },
      { signal },
    );
  }

  private syncTabButtons(): void {
    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')),
      (btn) => btn.dataset.tab === this.activeTab,
    );
    const panel = this.el.querySelector<HTMLElement>('#cr-tabpanel');
    if (panel) {
      panel.setAttribute('aria-labelledby', `cr-tab-${this.activeTab}`);
    }
  }

  private syncModeButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      const active = btn.dataset.mode === this.transportMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  private syncSlidersFromState(): void {
    this.log10Kappa = clampFinite(this.log10Kappa, KAPPA_MIN, KAPPA_MAX, 29.48);
    this.epsilonCr = clampFinite(this.epsilonCr, EPS_MIN, EPS_MAX, 0.1);
    this.sfrMsunYr = clampFinite(this.sfrMsunYr, SFR_MIN, SFR_MAX, 2.5);
    if (this.kappaSliderEl) this.kappaSliderEl.value = this.log10Kappa.toFixed(2);
    if (this.kappaValEl) this.kappaValEl.textContent = this.log10Kappa.toFixed(2);
    if (this.epsSliderEl) this.epsSliderEl.value = this.epsilonCr.toFixed(2);
    if (this.epsValEl) this.epsValEl.textContent = this.epsilonCr.toFixed(2);
    const logSfr = clampFinite(Math.log10(this.sfrMsunYr), LOG_SFR_MIN, LOG_SFR_MAX, 0.4);
    const sfrLabel = this.sfrMsunYr >= 10 ? this.sfrMsunYr.toFixed(1) : this.sfrMsunYr.toFixed(2);
    if (this.sfrSliderEl) {
      this.sfrSliderEl.value = logSfr.toFixed(2);
      this.sfrSliderEl.setAttribute('aria-valuetext', `${sfrLabel} Msun/yr`);
    }
    if (this.sfrValEl) this.sfrValEl.textContent = sfrLabel;
  }

  private scheduleCompute(): void {
    if (this.disposed) return;
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      if (!this.disposed && this.openState) {
        void this.runCompute();
      }
    }, 65);
  }

  private async loadBenchmarksIfNeeded(): Promise<void> {
    if (this.disposed || this.presets.length > 0) return;
    this.benchAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.benchAbortCtrl = ctrl;
    try {
      const res = await fetch(`${API_BASE}/api/cr/benchmarks`, { signal: ctrl.signal });
      if (!res.ok) return;
      const data = (await res.json()) as { presets?: unknown };
      if (ctrl.signal.aborted || this.disposed) return;
      if (Array.isArray(data?.presets)) {
        const valid = data.presets.filter(
          (p): p is CrHaloPresetSpec => isRecord(p) && typeof p.id === 'string' && typeof p.name === 'string',
        );
        if (valid.length > 0 && this.presetSelectEl) {
          this.presets = valid;
          this.presetSelectEl.innerHTML =
            this.presets.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('') +
            `<option value="active">Active Loaded Snapshot</option>`;
          const hasCurrent = Array.from(this.presetSelectEl.options ?? []).some((o) => o.value === this.presetId);
          this.presetSelectEl.value = hasCurrent ? this.presetId : 'active';
          if (!hasCurrent) this.presetId = 'active';
        }
      }
    } catch {
      // fallback options already present
    } finally {
      if (this.benchAbortCtrl === ctrl) this.benchAbortCtrl = null;
    }
  }

  private async runCompute(): Promise<void> {
    if (this.disposed) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.fetchSeq;
    const safeKappa = clampFinite(this.log10Kappa, KAPPA_MIN, KAPPA_MAX, 29.48);
    const safeEps = clampFinite(this.epsilonCr, EPS_MIN, EPS_MAX, 0.1);
    const safeSfr = clampFinite(this.sfrMsunYr, SFR_MIN, SFR_MAX, 2.5);
    const safeMode: CrTransportMode = isTransportMode(this.transportMode) ? this.transportMode : 'combined';
    if (this.statusPillEl) this.statusPillEl.textContent = 'Solving BVP...';
    try {
      const resp = await fetch(`${API_BASE}/api/cr/transport`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          preset: this.presetId,
          transport_mode: safeMode,
          log10_kappa_par: safeKappa,
          epsilon_cr: safeEps,
          ...(this.presetId === 'active' && !this.sfrGiven ? {} : { sfr_msun_yr: safeSfr }),
        }),
      });
      if (!resp.ok) {
        throw new Error(await readApiErrorMessage(resp));
      }
      const data: unknown = await resp.json();
      if (ctrl.signal.aborted || this.disposed || seq !== this.fetchSeq) return;
      if (!isValidTransportResult(data)) {
        throw new Error('Invalid Cosmic Ray transport response');
      }
      const clean = sanitizeTransportResult(data);
      this.result = clean;
      setLabRefusal(this.el, '.cr-canvas-pane', null);
      this.latexCache = '';
      if (this.statusPillEl) {
        const regime = typeof clean.summary.dominant_support_regime === 'string' ? clean.summary.dominant_support_regime : 'Ready';
        this.statusPillEl.textContent = `${regime}\u2003${fmtFixed(clean.elapsed_ms, 1)} ms`;
      }
      this.renderSidebar();
      this.redrawCanvas();
    } catch (err) {
      if (ctrl.signal.aborted || this.disposed || isAbortError(err) || seq !== this.fetchSeq) return;
      const errMsg = (err instanceof Error ? err.message : String(err)) || 'Unknown error';
      if (this.statusPillEl) this.statusPillEl.textContent = 'Server Error';
      this.result = null;
      setLabRefusal(this.el, '.cr-canvas-pane', errMsg);
      if (this.captionEl) this.captionEl.textContent = `Failed to run Cosmic Ray solver: ${errMsg}`;
      if (!this.result && this.sidePaneEl) {
        this.sidePaneEl.innerHTML = `<div class="cr-section-box" role="alert">Failed to run Cosmic Ray solver: ${escapeHtml(errMsg)}</div>`;
      }
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async triggerExport(format: 'csv' | 'latex', copyOnly = false): Promise<void> {
    if (!this.result || this.disposed) return;
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    const sourceResult = this.result;
    try {
      const resp = await fetch(`${API_BASE}/api/cr/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({ format, result: sourceResult }),
      });
      if (!resp.ok) throw new Error(await readApiErrorMessage(resp));
      const text = await resp.text();
      if (ctrl.signal.aborted || this.disposed) return;
      if (!text) throw new Error('Empty export payload');
      if (format === 'latex') {
        this.latexCache = text;
        const pre = this.sidePaneEl?.querySelector<HTMLElement>('[data-slot="latex-preview"]');
        if (pre) pre.textContent = text;
      }
      if (copyOnly) {
        const copied = await copyTextToClipboard(text);
        if (ctrl.signal.aborted || this.disposed) return;
        if (copied) {
          this.opts?.onNotify?.('Copied ApJ LaTeX table', 'Cosmic Ray non-thermal profile deluxetable*');
        } else {
          this.opts?.onNotify?.('Copy failed', 'Clipboard unavailable');
        }
        return;
      }
      const blob = new Blob([text], { type: format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' });
      triggerBlobDownload(
        blob,
        format === 'csv'
          ? `halosight_cosmic_rays_${sourceResult.source_id}.csv`
          : `halosight_cosmic_rays_${sourceResult.source_id}.tex`,
      );
      this.opts?.onNotify?.(
        format === 'csv' ? 'Exported Cosmic Ray CSV' : 'Exported ApJ LaTeX Table',
        sourceResult.source_label,
      );
    } catch (err) {
      if (ctrl.signal.aborted || this.disposed || isAbortError(err)) return;
      const errMsg = err instanceof Error ? err.message : String(err);
      this.opts?.onNotify?.('Export failed', errMsg);
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private renderSidebar(): void {
    if (!this.sidePaneEl) return;
    const r = this.result;
    if (!r) {
      this.sidePaneEl.innerHTML = renderSkeletonCardStack({
        label: 'Solving spherical cosmic ray transport',
        cards: [
          { titleWidth: 52, lineWidths: [82, 64] },
          { titleWidth: 44, lineWidths: [76, 58] },
          { titleWidth: 60, lineWidths: [86, 70] },
        ],
      });
      return;
    }

    const shells = Array.isArray(r.shells) ? r.shells : [];
    const summary = r.summary;

    if (this.activeTab === 'support') {
      const targetRadii = [1, 5, 10, 30, 50, 100, 200];
      const rowList = targetRadii
        .map((tr) => {
          const s = findNearestShell(shells, tr);
          if (!s) return '';
          return `
            <tr>
              <td>${fmtFixed(s.r_kpc, s.r_kpc < 10 ? 1 : 0)} kpc</td>
              <td>${fmtFixed(s.p_cr_over_p_th, 2)}</td>
              <td>${fmtFixed(s.cs_eff_kms, 0)}</td>
              <td>${fmtFixed(s.v_alfven_kms, 0)}</td>
            </tr>
          `;
        })
        .filter(Boolean);
      const rows = rowList.length > 0 ? rowList.join('') : '<tr><td colspan="4" style="text-align:center;color:var(--text-muted);">No shell data</td></tr>';

      this.sidePaneEl.innerHTML = `
        <div class="cr-kpi-grid">
          <div class="cr-kpi" data-tip-title="Peak Pressure Support Ratio" data-tip="Maximum CR-to-thermal pressure ratio across 0.5 to 300 kpc.">
            <div class="cr-kpi-label">${formatMathHtml('Peak $P_{\\rm CR}/P_{\\rm th}$')}</div>
            <div class="cr-kpi-value">${fmtFixed(summary.peak_pcr_over_pth, 2)}</div>
            <div class="cr-kpi-sub">at r = ${fmtFixed(summary.r_peak_ratio_kpc, 1)} kpc</div>
          </div>
          <div class="cr-kpi" data-tip-title="Mid-CGM CR Support" data-tip="CR-to-thermal pressure ratio at r = 50 kpc.">
            <div class="cr-kpi-label">${formatMathHtml('$P_{\\rm CR}/P_{\\rm th}$ (50 kpc)')}</div>
            <div class="cr-kpi-value">${fmtFixed(summary.pcr_over_pth_at_50kpc, 2)}</div>
            <div class="cr-kpi-sub">${formatMathHtml('$c_{s,{\\rm eff}}/c_{s,{\\rm th}}$')} = ${fmtFixed(summary.cs_boost_at_50kpc, 2)}x</div>
          </div>
          <div class="cr-kpi" data-tip-title="SN CR Injection Luminosity" data-tip="Total mechanical supernova energy injected into relativistic cosmic rays.">
            <div class="cr-kpi-label">${formatMathHtml('$\\dot{E}_{\\rm CR}$')}</div>
            <div class="cr-kpi-value">${fmtSciHtml(summary.e_dot_cr_erg_s)}</div>
            <div class="cr-kpi-sub">${formatMathHtml('erg s$^{-1}$')}</div>
          </div>
          <div class="cr-kpi" data-tip-title="Alfvén Wave Heating" data-tip="Volume-integrated Alfvén wave damping heating Gamma_A = |v_A dot grad(P_CR)|.">
            <div class="cr-kpi-label">\u222b ${formatMathHtml('$\\Gamma_A\\,dV$')}</div>
            <div class="cr-kpi-value">${fmtSciHtml(summary.total_alfven_heating_erg_s)}</div>
            <div class="cr-kpi-sub">${formatMathHtml('erg s$^{-1}$')}</div>
          </div>
        </div>

        <div class="cr-section-box">
          <div class="cr-section-head">
            <span>Halo Support Regime</span>
            <span class="cr-verdict-pill">${escapeHtml(summary.dominant_support_regime ?? 'N/A')}</span>
          </div>
          <div style="font-size:11.5px;color:var(--text-secondary);line-height:1.45;">
            Mode: <strong>${escapeHtml(r.transport_label ?? 'N/A')}</strong>\u2003${formatMathHtml(`$R_{200c} = ${fmtFixed(r.r200c_kpc, 0)}$ kpc\u2003$B_0 = ${fmtFixed(r.b0_ug, 1)}\\,\\mu\\mathrm{G}$\u2003$v_{\\rm adv,0} = ${fmtFixed(r.v_adv0_kms, 0)}$ km/s.`)}
          </div>
        </div>

        <div class="cr-section-box">
          <div class="cr-section-head"><span>Radial Shell Diagnostics</span></div>
          <table class="cr-table">
            <thead>
              <tr>
                <th>r</th>
                <th>${formatMathHtml('$P_{\\rm CR}/P_{\\rm th}$')}</th>
                <th>${formatMathHtml('$c_{s,{\\rm eff}}$')}</th>
                <th>${formatMathHtml('$v_A$')}</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      `;
    } else if (this.activeTab === 'calorimetry') {
      const c = r.calorimetry;
      const fermiGalaxies = (Array.isArray(c.fermi_galaxies) ? c.fermi_galaxies : []).filter(isRecord);
      const galRows = fermiGalaxies
        .map(
          (g) => `
          <tr>
            <td>${escapeHtml(g.name ?? 'Unknown')}${g.has_agn_contrib ? ' *' : ''}</td>
            <td>${fmtFixed(g.sfr_msun_yr, g.sfr_msun_yr >= 10 ? 0 : 2)}</td>
            <td>${fmtSciHtml(g.l_gamma_erg_s, 1)}</td>
            <td>${fmtPct(g.f_cal_approx, 0)}</td>
          </tr>
        `,
        )
        .join('');

      this.sidePaneEl.innerHTML = `
        <div class="cr-kpi-grid">
          <div class="cr-kpi">
            <div class="cr-kpi-label">${formatMathHtml('$L_\\gamma$ (0.1–100 GeV)')}</div>
            <div class="cr-kpi-value">${fmtSciHtml(c.l_gamma_erg_s)}</div>
            <div class="cr-kpi-sub">${formatMathHtml('erg s$^{-1}$')}</div>
          </div>
          <div class="cr-kpi">
            <div class="cr-kpi-label">${formatMathHtml('Calorimetric $f_{\\rm cal}$')}</div>
            <div class="cr-kpi-value">${fmtPct(c.f_cal, 1)}</div>
            <div class="cr-kpi-sub">Disk ${fmtPct(c.f_cal_disk, 1)}\u2003Halo ${fmtPct(c.f_cal_halo, 1)}</div>
          </div>
          <div class="cr-kpi">
            <div class="cr-kpi-label">${formatMathHtml('$L_{\\rm synch}$ (1.4 GHz)')}</div>
            <div class="cr-kpi-value">${fmtSciHtml(c.l_synch_1p4ghz_erg_s)}</div>
            <div class="cr-kpi-sub">${formatMathHtml('$U_B/U_{\\rm rad}$')} = ${fmtFixed(c.synch_to_ic_ratio, 2)}</div>
          </div>
          <div class="cr-kpi">
            <div class="cr-kpi-label">${formatMathHtml('$\\Sigma_{\\rm gas}$')}</div>
            <div class="cr-kpi-value">${fmtFixed(c.sigma_gas_msun_pc2, c.sigma_gas_msun_pc2 >= 100 ? 0 : 1)}</div>
            <div class="cr-kpi-sub">${formatMathHtml('$M_\\odot\\,{\\rm pc}^{-2}$')}</div>
          </div>
        </div>

        <div class="cr-section-box">
          <div class="cr-section-head">
            <span>Calorimetry Regime</span>
            <span class="cr-verdict-pill">${escapeHtml(c.regime_label ?? 'N/A')}</span>
          </div>
          <div style="font-size:11px;color:var(--text-secondary);line-height:1.45;">
            Calorimetric ceiling ${formatMathHtml('$L_{\\gamma,{\\rm cal}}$')} = ${fmtSciHtml(c.l_gamma_cal_erg_s)} erg s<sup>\u22121</sup>\u2003Inverse Compton ${formatMathHtml('$L_{\\rm IC}$')} = ${fmtSciHtml(c.l_ic_erg_s)} erg s<sup>\u22121</sup>.
          </div>
        </div>

        <div class="cr-section-box">
          <div class="cr-section-head"><span>Fermi-LAT Catalog (${fermiGalaxies.length} Galaxies)</span></div>
          <table class="cr-table">
            <thead>
              <tr>
                <th>Galaxy</th>
                <th>SFR</th>
                <th>${formatMathHtml('$L_\\gamma$')}</th>
                <th>${formatMathHtml('$f_{\\rm cal}$')}</th>
              </tr>
            </thead>
            <tbody>${galRows}</tbody>
          </table>
          <div style="margin-top:5px;font-size:10px;color:var(--text-muted);">
            * Seyfert/AGN gamma-ray component noted (Ackermann+12; Ajello+20; Kornecki+20).
          </div>
        </div>
      `;
    } else if (this.activeTab === 'instability') {
      const ionSummaries = (Array.isArray(r.ion_summaries) ? r.ion_summaries : []).filter(isRecord);
      const ionCards = ionSummaries
        .map((ion) => {
          const dFcPrefix = Number.isFinite(ion.delta_fc_inner) && ion.delta_fc_inner >= 0 ? '+' : '';
          const dLogNPrefix = Number.isFinite(ion.delta_log_n_dex) && ion.delta_log_n_dex >= 0 ? '+' : '';
          return `
          <div class="cr-ion-card">
            <div class="cr-ion-row">
              <strong>${escapeHtml(ion.label ?? 'Ion')} ${formatMathHtml(`($\\log N > ${fmtFixed(ion.threshold_log_n, 1)}$)`)}</strong>
              <span class="cr-ion-boost">${dFcPrefix}${fmtPct(ion.delta_fc_inner, 1)} ${formatMathHtml('$f_c$')}</span>
            </div>
            <div class="cr-ion-row" style="margin-top:3px;color:var(--text-secondary);font-size:11px;">
              <span>Thermal: ${fmtPct(ion.fc_inner_th, 0)} \u2192 CR: ${fmtPct(ion.fc_inner_cr, 0)}</span>
              <span>${formatMathHtml(`$\\Delta\\log N = ${dLogNPrefix}${fmtFixed(ion.delta_log_n_dex, 2)}$ dex`)}</span>
            </div>
            <div style="margin-top:2px;font-size:10px;color:var(--text-muted);">
              COS-Halos observed inner CGM: ${fmtPct(ion.cos_halos_fc_lo, 0)} to ${fmtPct(ion.cos_halos_fc_hi, 0)}
            </div>
          </div>
        `;
        })
        .join('');

      this.sidePaneEl.innerHTML = `
        <div class="cr-kpi-grid">
          <div class="cr-kpi">
            <div class="cr-kpi-label">${formatMathHtml('Min $(t_{\\rm cool}/t_{\\rm ff})_{\\rm th}$')}</div>
            <div class="cr-kpi-value">${fmtFixed(summary.min_tcool_tff_th, 1)}</div>
            <div class="cr-kpi-sub">Thermal-only baseline</div>
          </div>
          <div class="cr-kpi">
            <div class="cr-kpi-label">${formatMathHtml('Min $(t_{\\rm cool}/t_{\\rm ff})_{\\rm CR}$')}</div>
            <div class="cr-kpi-value">${fmtFixed(summary.min_tcool_tff_cr, 1)}</div>
            <div class="cr-kpi-sub">${summary.precipitation_suppressed ? 'Precipitation suppressed' : 'Modified buoyancy'}</div>
          </div>
        </div>

        <div class="cr-section-box">
          <div class="cr-section-head">
            <span>Thermal Instability Verdict</span>
            <span class="cr-verdict-pill">${summary.precipitation_suppressed ? 'CR Stabilized' : Number.isFinite(r.epsilon_cr) && r.epsilon_cr <= 1e-6 ? 'Thermal Only' : 'Partially Cushioned'}</span>
          </div>
          <div style="font-size:11.5px;color:var(--text-secondary);line-height:1.45;">
            ${formatMathHtml('Non-thermal $P_{\\rm CR}$ cushions isobaric perturbations by $(1 + (\\gamma_{\\rm CR}/\\gamma_{\\rm th})(P_{\\rm CR}/P_{\\rm th}))$ and supports cool photoionized gas against gravity (Ji+20; Butsky+20/23).')}
          </div>
        </div>

        <div class="cr-section-box">
          <div class="cr-section-head"><span>CGM Ion Phase Shifts (${formatMathHtml('$b \\le 0.5\\,R_{\\rm vir}$')})</span></div>
          ${ionCards || '<div style="font-size:11px;color:var(--text-muted);">No ion phase data</div>'}
        </div>
      `;
    } else {
      const s10 = findNearestShell(shells, 10.0);
      const preview =
        this.latexCache ||
        `% Click "Download ApJ LaTeX" or "Copy LaTeX" to generate deluxetable*\n% Source: ${r.source_label ?? 'N/A'}\n% f_cal = ${fmtFixed(summary.f_cal, 3)}\u2003L_gamma = ${fmtExp(summary.l_gamma_erg_s, 2)} erg/s`;

      this.sidePaneEl.innerHTML = `
        <div class="cr-kpi-grid">
          <div class="cr-kpi">
            <div class="cr-kpi-label">${formatMathHtml('$\\tau_{\\rm had}$ (10 kpc)')}</div>
            <div class="cr-kpi-value">${fmtTimescale(s10?.tau_had_myr, 0)}</div>
            <div class="cr-kpi-sub">${formatMathHtml('$\\Lambda_{\\rm had} = 5.86\\times 10^{-16} n_{\\rm H} e_{\\rm CR}$')}</div>
          </div>
          <div class="cr-kpi">
            <div class="cr-kpi-label">${formatMathHtml('$\\tau_{\\rm Coul}$ (10 kpc)')}</div>
            <div class="cr-kpi-value">${fmtTimescale(s10?.tau_coul_myr, 0)}</div>
            <div class="cr-kpi-sub">${formatMathHtml('$\\Lambda_{\\rm Coul} = 1.65\\times 10^{-16} n_e e_{\\rm CR}$')}</div>
          </div>
          <div class="cr-kpi">
            <div class="cr-kpi-label">${formatMathHtml('$\\tau_{\\rm diff}$ (10 kpc)')}</div>
            <div class="cr-kpi-value">${fmtTimescale(s10?.tau_diff_myr, 1)}</div>
            <div class="cr-kpi-sub">${formatMathHtml('$r^2 / (2\\kappa_{\\rm eff})$')}</div>
          </div>
          <div class="cr-kpi">
            <div class="cr-kpi-label">${formatMathHtml('$\\tau_{\\rm stream}$ (10 kpc)')}</div>
            <div class="cr-kpi-value">${fmtTimescale(s10?.tau_stream_myr, 0)}</div>
            <div class="cr-kpi-sub">${formatMathHtml('$r / v_A$')}</div>
          </div>
        </div>

        <div class="cr-section-box">
          <div class="cr-section-head"><span>Halo Energy Loss Budget</span></div>
          <table class="cr-table">
            <tbody>
              <tr><td>Hadronic Loss</td><td>${fmtSciHtml(summary.total_hadronic_loss_erg_s)} erg/s</td></tr>
              <tr><td>Coulomb Loss</td><td>${fmtSciHtml(summary.total_coulomb_loss_erg_s)} erg/s</td></tr>
              <tr><td>Alfvén Wave Heating</td><td>${fmtSciHtml(summary.total_alfven_heating_erg_s)} erg/s</td></tr>
              <tr><td>Injected SN CR Power</td><td>${fmtSciHtml(summary.e_dot_cr_erg_s)} erg/s</td></tr>
            </tbody>
          </table>
        </div>

        <div class="cr-section-box">
          <div class="cr-section-head"><span>Publication Export</span></div>
          <div class="cr-btn-row">
            <button type="button" class="cr-action-btn primary" data-export="csv" data-cursor="pointer">${iconSvg('download', 12)}<span>Download CSV</span></button>
            <button type="button" class="cr-action-btn" data-export="latex" data-cursor="pointer">${iconSvg('file', 12)}<span>ApJ LaTeX</span></button>
            <button type="button" class="cr-action-btn" data-export="copy-latex" data-cursor="pointer"><span>Copy LaTeX</span></button>
          </div>
          <pre class="cr-latex-preview" data-slot="latex-preview">${escapeHtml(preview)}</pre>
        </div>
      `;

      this.sidePaneEl.querySelector('[data-export="csv"]')?.addEventListener('click', () => {
        uisfx.play('click');
        void this.triggerExport('csv', false);
      });
      this.sidePaneEl.querySelector('[data-export="latex"]')?.addEventListener('click', () => {
        uisfx.play('click');
        void this.triggerExport('latex', false);
      });
      this.sidePaneEl.querySelector('[data-export="copy-latex"]')?.addEventListener('click', () => {
        uisfx.play('select');
        void this.triggerExport('latex', true);
      });
    }
  }

  private redrawCanvas(): void {
    const r = this.result;
    const host = this.canvasEl?.parentElement;
    if (!host || !this.canvasEl) return;
    const rect = host.getBoundingClientRect();
    const cssW = Math.max(320, Math.floor(Number.isFinite(rect.width) ? rect.width : 0));
    const cssH = Math.max(260, Math.floor(Number.isFinite(rect.height) ? rect.height : 0));
    const dpr = Math.min(typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio || 1 : 1, 2);

    this.canvasEl.width = Math.floor(cssW * dpr);
    this.canvasEl.height = Math.floor(cssH * dpr);
    const ctx = this.canvasEl.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const th = getPlotTheme();
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, cssW, cssH);

    if (!r) {
      ctx.fillStyle = th.muted;
      ctx.font = `500 13px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Solving spherical cosmic ray transport...', cssW * 0.5, cssH * 0.5);
      return;
    }

    if (this.activeTab === 'support') {
      this.drawSupportTab(ctx, cssW, cssH, r, th);
      if (this.captionEl) {
        this.captionEl.innerHTML = `
          <span>${formatMathHtml('Left: Spherical radial $P_{\\rm CR}(r)$, $P_{\\rm th}(r)$, and $P_B(r)$ profiles. Right: $P_{\\rm CR}/P_{\\rm th}$ across Combined, Diffusion, and Alfvén Streaming modes.')}</span>
          <span>${escapeHtml(r.source_label ?? 'N/A')}</span>
        `;
      }
    } else if (this.activeTab === 'calorimetry') {
      this.drawCalorimetryTab(ctx, cssW, cssH, r, th);
      if (this.captionEl) {
        this.captionEl.innerHTML = `
          <span>${formatMathHtml('Log–log $L_\\gamma$ (0.1–100 GeV) vs SFR with calorimetric limit ($f_{\\rm cal} = 1$), 10 Fermi-LAT SF galaxies, CTA 50h sensitivity, and live model star.')}</span>
          <span>${formatMathHtml('$f_{\\rm cal} =$')} ${escapeHtml(fmtPct(r.calorimetry.f_cal, 1))}</span>
        `;
      }
    } else if (this.activeTab === 'instability') {
      this.drawInstabilityTab(ctx, cssW, cssH, r, th);
      if (this.captionEl) {
        this.captionEl.innerHTML = `
          <span>${formatMathHtml('Left: Thermal-only vs CR-supported $t_{\\rm cool}/t_{\\rm ff}(r)$ (Voit+15 precipitation zone shaded). Right: CGM covering fraction boost for Mg II, C IV, and O VI.')}</span>
          <span>Ji+20, Butsky+20/23</span>
        `;
      }
    } else {
      this.drawSpectrumTimescalesTab(ctx, cssW, cssH, r, th);
      if (this.captionEl) {
        this.captionEl.innerHTML = `
          <span>${formatMathHtml('Left: Steady-state CR proton $E^2 dN/dE$ (0.1 GeV to 100 TeV) vs local ISM reference. Right: Radial $\\tau_{\\rm had}, \\tau_{\\rm Coul}, \\tau_{\\rm diff}, \\tau_{\\rm stream}$ timescales.')}</span>
          <span>Guo &amp; Oh 2008, Hopkins+21</span>
        `;
      }
    }
  }

  private drawPanelFrame(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    th: PlotTheme,
    title: string,
  ): void {
    ctx.save();
    ctx.fillStyle = th.panelBg;
    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, w, h, 8);
    } else {
      ctx.rect(x, y, w, h);
    }
    ctx.fill();
    ctx.stroke();

    ctx.font = `600 12px ${UI_SANS}`;
    drawMathText(ctx, title, x + 12, y + 18, { color: th.text, align: 'left', baseline: 'alphabetic' });
    ctx.restore();
  }

  private drawLogAxes(
    ctx: CanvasRenderingContext2D,
    px: number,
    py: number,
    pw: number,
    ph: number,
    xMinLog: number,
    xMaxLog: number,
    yMinLog: number,
    yMaxLog: number,
    xLabel: string,
    yLabel: string,
    th: PlotTheme,
  ): { toX: (v: number) => number; toY: (v: number) => number } {
    const xSpan = xMaxLog - xMinLog;
    const ySpan = yMaxLog - yMinLog;
    const safeXSpan = Number.isFinite(xSpan) && xSpan > 0 ? xSpan : 1;
    const safeYSpan = Number.isFinite(ySpan) && ySpan > 0 ? ySpan : 1;
    const toX = (v: number) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return Number.NaN;
      const lv = Math.log10(Math.max(v, 1e-40));
      return px + ((lv - xMinLog) / safeXSpan) * pw;
    };
    const toY = (v: number) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return Number.NaN;
      const lv = Math.log10(Math.max(v, 1e-40));
      return py + ph - ((lv - yMinLog) / safeYSpan) * ph;
    };

    ctx.save();
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    ctx.font = `500 10.5px ${UI_SANS}`;

    // Vertical grid & X ticks
    const xStart = Math.ceil(xMinLog);
    const xEnd = Math.floor(xMaxLog);
    for (let e = xStart; e <= xEnd; e++) {
      const gx = px + ((e - xMinLog) / safeXSpan) * pw;
      ctx.beginPath();
      ctx.moveTo(gx, py);
      ctx.lineTo(gx, py + ph);
      ctx.stroke();

      const lbl = e === 0 ? '1' : e === 1 ? '10' : e === 2 ? '100' : e === -1 ? '0.1' : `10^${e}`;
      drawMathText(ctx, lbl, gx, py + ph + 15, { color: th.muted, align: 'center', baseline: 'alphabetic' });
    }

    // Horizontal grid & Y ticks
    const yStart = Math.ceil(yMinLog);
    const yEnd = Math.floor(yMaxLog);
    const yStep = yEnd - yStart > 7 ? 2 : 1;
    for (let e = yStart; e <= yEnd; e += yStep) {
      const gy = py + ph - ((e - yMinLog) / safeYSpan) * ph;
      ctx.beginPath();
      ctx.moveTo(px, gy);
      ctx.lineTo(px + pw, gy);
      ctx.stroke();

      const lbl = e === 0 ? '1' : e === 1 ? '10' : e === 2 ? '100' : e === -1 ? '0.1' : `10^${e}`;
      drawMathText(ctx, lbl, px - 7, gy, { color: th.muted, align: 'right', baseline: 'middle' });
    }

    // Plot border
    ctx.strokeStyle = th.axis;
    ctx.strokeRect(px, py, pw, ph);

    // Axis titles
    ctx.font = `600 11px ${UI_SANS}`;
    drawMathText(ctx, xLabel, px + pw * 0.5, py + ph + 33, { color: th.text, align: 'center', baseline: 'alphabetic' });

    ctx.save();
    ctx.translate(px - 44, py + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, yLabel, 0, 0, { color: th.text, align: 'center', baseline: 'middle' });
    ctx.restore();

    ctx.restore();
    return { toX, toY };
  }

  private drawCurve(
    ctx: CanvasRenderingContext2D,
    pts: Array<[number, number]>,
    color: string,
    lineWidth: number,
    dash: number[] = [],
  ): void {
    if (pts.length < 2) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(dash);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    let started = false;
    for (const [x, y] of pts) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawLegend(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    items: Array<{ label: string; color: string; dash?: number[] }>,
    th: PlotTheme,
  ): void {
    ctx.save();
    const rowH = 16;
    const boxW = 148;
    const boxH = items.length * rowH + 10;
    ctx.fillStyle = isLightTheme() ? 'rgba(252,252,249,0.92)' : 'rgba(11,13,19,0.86)';
    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, boxW, boxH, 6);
    } else {
      ctx.rect(x, y, boxW, boxH);
    }
    ctx.fill();
    ctx.stroke();

    ctx.font = `500 10.5px ${UI_SANS}`;
    items.forEach((it, idx) => {
      const cy = y + 12 + idx * rowH;
      ctx.strokeStyle = it.color;
      ctx.lineWidth = 2.2;
      ctx.setLineDash(it.dash ?? []);
      ctx.beginPath();
      ctx.moveTo(x + 9, cy);
      ctx.lineTo(x + 25, cy);
      ctx.stroke();
      ctx.setLineDash([]);
      drawMathText(ctx, it.label, x + 31, cy, { color: th.text, align: 'left', baseline: 'middle' });
    });
    ctx.restore();
  }

  private drawSupportTab(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    r: CosmicRayTransportResult,
    th: PlotTheme,
  ): void {
    const gap = 12;
    const pad = 10;
    const panelW = (w - pad * 2 - gap) * 0.5;
    const panelH = h - pad * 2;

    // Left panel: Radial Pressures P_CR, P_th, P_B
    const lx = pad;
    const ly = pad;
    this.drawPanelFrame(ctx, lx, ly, panelW, panelH, th, 'Radial Pressures: P_CR(r), P_th(r), P_B(r)');
    const lpx = lx + 58;
    const lpy = ly + 32;
    const lpw = panelW - 72;
    const lph = panelH - 76;

    const pVals = r.shells.flatMap((s) =>
      [s.p_th_cgs, s.p_cr_combined_cgs, s.p_cr_diffusion_cgs, s.p_b_cgs].filter(
        (v) => typeof v === 'number' && Number.isFinite(v) && v > 1e-22,
      ),
    );
    const pRange = finiteMinMax(pVals);
    const pMinLog = Math.max(-18, Math.floor(Math.log10(pRange ? Math.min(pRange[0], 1e-16) : 1e-16)) - 0.5);
    const pMaxLog = Math.min(-8, Math.ceil(Math.log10(pRange ? Math.max(pRange[1], 1e-11) : 1e-11)) + 0.5);

    const leftAxes = this.drawLogAxes(
      ctx,
      lpx,
      lpy,
      lpw,
      lph,
      Math.log10(0.5),
      Math.log10(300),
      pMinLog,
      pMaxLog,
      'Radius r [kpc]',
      'Pressure P [erg cm^-3]',
      th,
    );

    ctx.save();
    ctx.beginPath();
    ctx.rect(lpx, lpy, lpw, lph);
    ctx.clip();

    this.drawCurve(ctx, r.shells.map((s) => [leftAxes.toX(s.r_kpc), leftAxes.toY(s.p_th_cgs)]), th.thermal, 2.2, [5, 4]);
    this.drawCurve(ctx, r.shells.map((s) => [leftAxes.toX(s.r_kpc), leftAxes.toY(s.p_b_cgs)]), th.magnetic, 1.5, [2, 3]);
    if (r.epsilon_cr > 0) {
      this.drawCurve(ctx, r.shells.map((s) => [leftAxes.toX(s.r_kpc), leftAxes.toY(s.p_cr_diffusion_cgs)]), th.diffusion, r.transport_mode === 'diffusion' ? 2.8 : 1.7, r.transport_mode === 'diffusion' ? [] : [6, 3]);
      this.drawCurve(ctx, r.shells.map((s) => [leftAxes.toX(s.r_kpc), leftAxes.toY(s.p_cr_streaming_cgs)]), th.streaming, r.transport_mode === 'streaming' ? 2.8 : 1.7, r.transport_mode === 'streaming' ? [] : [3, 3]);
      this.drawCurve(ctx, r.shells.map((s) => [leftAxes.toX(s.r_kpc), leftAxes.toY(s.p_cr_combined_cgs)]), th.combined, r.transport_mode === 'combined' ? 2.9 : 1.8);
    }
    ctx.restore();

    this.drawLegend(
      ctx,
      lpx + lpw - 154,
      lpy + 8,
      [
        { label: 'P_CR (Combined)', color: th.combined },
        { label: 'P_CR (Diffusion)', color: th.diffusion, dash: [5, 3] },
        { label: 'P_CR (Streaming)', color: th.streaming, dash: [3, 3] },
        { label: 'P_th (Thermal)', color: th.thermal, dash: [5, 4] },
        { label: 'P_B (Magnetic)', color: th.magnetic, dash: [2, 3] },
      ],
      th,
    );

    // Right panel: P_CR / P_th Ratio + c_s,eff / c_s,th boost
    const rx = pad + panelW + gap;
    const ry = pad;
    this.drawPanelFrame(ctx, rx, ry, panelW, panelH, th, 'Non-Thermal Support Ratio P_CR / P_th & Sound Speed Boost');
    const rpx = rx + 58;
    const rpy = ry + 32;
    const rpw = panelW - 72;
    const rph = panelH - 76;

    const rightAxes = this.drawLogAxes(
      ctx,
      rpx,
      rpy,
      rpw,
      rph,
      Math.log10(0.5),
      Math.log10(300),
      -2.0,
      2.0,
      'Radius r [kpc]',
      'Pressure Ratio P_CR / P_th',
      th,
    );

    ctx.save();
    ctx.beginPath();
    ctx.rect(rpx, rpy, rpw, rph);
    ctx.clip();

    // Shade CR-dominated region (P_CR / P_th > 1)
    const yEq = rightAxes.toY(1.0);
    ctx.fillStyle = th.goodFill;
    ctx.fillRect(rpx, rpy, rpw, Math.max(0, yEq - rpy));

    // Equipartition line P_CR = P_th
    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 1.3;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(rpx, yEq);
    ctx.lineTo(rpx + rpw, yEq);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = `600 10px ${UI_SANS}`;
    drawMathText(ctx, 'CR-Dominated (P_CR > P_th)', rpx + 8, rpy + 15, { color: th.emerald, align: 'left', baseline: 'alphabetic' });

    if (r.epsilon_cr > 0) {
      this.drawCurve(ctx, r.shells.map((s) => [rightAxes.toX(s.r_kpc), rightAxes.toY(Math.max(s.ratio_diffusion, 1e-3))]), th.diffusion, r.transport_mode === 'diffusion' ? 2.8 : 1.7, r.transport_mode === 'diffusion' ? [] : [6, 3]);
      this.drawCurve(ctx, r.shells.map((s) => [rightAxes.toX(s.r_kpc), rightAxes.toY(Math.max(s.ratio_streaming, 1e-3))]), th.streaming, r.transport_mode === 'streaming' ? 2.8 : 1.7, r.transport_mode === 'streaming' ? [] : [3, 3]);
      this.drawCurve(ctx, r.shells.map((s) => [rightAxes.toX(s.r_kpc), rightAxes.toY(Math.max(s.ratio_combined, 1e-3))]), th.combined, r.transport_mode === 'combined' ? 2.9 : 1.8);
      // c_s,eff / c_s,th overlay
      this.drawCurve(ctx, r.shells.map((s) => [rightAxes.toX(s.r_kpc), rightAxes.toY(s.cs_boost_factor)]), th.cyan, 1.9, [2, 3]);
    } else {
      ctx.font = `600 12px ${UI_SANS}`;
      drawMathText(ctx, 'Thermal-Only Control (epsilon_CR = 0)', rpx + rpw * 0.5, rpy + rph * 0.55, { color: th.muted, align: 'center', baseline: 'middle' });
    }
    ctx.restore();

    this.drawLegend(
      ctx,
      rpx + rpw - 154,
      rpy + rph - 78,
      [
        { label: 'Combined Ratio', color: th.combined },
        { label: 'Diffusion Only', color: th.diffusion, dash: [5, 3] },
        { label: 'Alfvén Streaming', color: th.streaming, dash: [3, 3] },
        { label: 'c_s,eff / c_s,th', color: th.cyan, dash: [2, 3] },
      ],
      th,
    );
  }

  private drawCalorimetryTab(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    r: CosmicRayTransportResult,
    th: PlotTheme,
  ): void {
    const pad = 10;
    const panelW = w - pad * 2;
    const panelH = h - pad * 2;
    this.drawPanelFrame(ctx, pad, pad, panelW, panelH, th, 'Fermi-LAT & CTA Hadronic Gamma-Ray Calorimetry: L_γ (0.1–100 GeV) vs SFR');

    const px = pad + 64;
    const py = pad + 34;
    const pw = panelW - 84;
    const ph = panelH - 80;

    const axes = this.drawLogAxes(
      ctx,
      px,
      py,
      pw,
      ph,
      Math.log10(0.02),
      Math.log10(400),
      36.5,
      43.0,
      'Star Formation Rate SFR [M_sun yr^-1]',
      'L_γ (0.1–100 GeV) [erg s^-1]',
      th,
    );

    const cal = r.calorimetry;
    ctx.save();
    ctx.beginPath();
    ctx.rect(px, py, pw, ph);
    ctx.clip();

    // Calorimetric limit f_cal = 1.0, 0.1, 0.01 reference lines
    this.drawCurve(ctx, cal.sfr_locus.map((p) => [axes.toX(p.sfr_msun_yr), axes.toY(p.l_gamma_cal_erg_s)]), th.emerald, 2.2);
    this.drawCurve(ctx, cal.sfr_locus.map((p) => [axes.toX(p.sfr_msun_yr), axes.toY(p.l_gamma_cal_erg_s * 0.1)]), th.muted, 1.2, [5, 4]);
    this.drawCurve(ctx, cal.sfr_locus.map((p) => [axes.toX(p.sfr_msun_yr), axes.toY(p.l_gamma_cal_erg_s * 0.01)]), th.muted, 1.0, [2, 4]);

    // CTA 50h sensitivity thresholds (D = 3.5 Mpc and 10 Mpc)
    if (cal.sfr_locus.length > 0) {
      const yCta35 = axes.toY(cal.sfr_locus[0].cta_threshold_d3p5_erg_s);
      const yCta10 = axes.toY(cal.sfr_locus[0].cta_threshold_d10_erg_s);
      ctx.strokeStyle = th.cyan;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([7, 4]);
      ctx.beginPath();
      ctx.moveTo(px, yCta35);
      ctx.lineTo(px + pw, yCta35);
      ctx.stroke();
      ctx.strokeStyle = th.streaming;
      ctx.beginPath();
      ctx.moveTo(px, yCta10);
      ctx.lineTo(px + pw, yCta10);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.font = `500 10px ${UI_SANS}`;
      drawMathText(ctx, 'CTA 50h (D = 3.5 Mpc)', px + 8, yCta35 - 5, { color: th.cyan, align: 'left', baseline: 'alphabetic' });
      drawMathText(ctx, 'CTA 50h (D = 10 Mpc)', px + 8, yCta10 - 5, { color: th.streaming, align: 'left', baseline: 'alphabetic' });
    }

    // Live model SFR-locus curve
    this.drawCurve(ctx, cal.sfr_locus.map((p) => [axes.toX(p.sfr_msun_yr), axes.toY(Math.max(p.l_gamma_model_erg_s, 1e35))]), th.combined, 2.5);

    // Fermi-LAT observed galaxies with error bars & collision-aware label offsets
    const labelOffsets: Record<string, [number, number]> = {
      SMC: [8, 12],
      LMC: [8, 12],
      M31: [-6, -10],
      'Milky Way': [9, 13],
      Circinus: [-10, -10],
      'NGC 4945': [-54, -8],
      'NGC 253': [9, 12],
      M82: [9, 10],
      'NGC 1068': [-12, -11],
      'Arp 220': [-50, -10],
    };

    ctx.font = `500 10.5px ${UI_SANS}`;
    for (const g of cal.fermi_galaxies) {
      if (
        !Number.isFinite(g.sfr_msun_yr) ||
        g.sfr_msun_yr <= 0 ||
        !Number.isFinite(g.l_gamma_erg_s) ||
        g.l_gamma_erg_s <= 0
      ) {
        continue;
      }
      const sfrErr = Number.isFinite(g.sfr_err_dex) ? Math.max(0, g.sfr_err_dex) : 0;
      const lgErr = Number.isFinite(g.l_gamma_err_dex) ? Math.max(0, g.l_gamma_err_dex) : 0;
      const gx = axes.toX(g.sfr_msun_yr);
      const gy = axes.toY(g.l_gamma_erg_s);
      const xLo = axes.toX(g.sfr_msun_yr * Math.pow(10, -sfrErr));
      const xHi = axes.toX(g.sfr_msun_yr * Math.pow(10, sfrErr));
      const yLo = axes.toY(g.l_gamma_erg_s * Math.pow(10, -lgErr));
      const yHi = axes.toY(g.l_gamma_erg_s * Math.pow(10, lgErr));

      ctx.strokeStyle = g.has_agn_contrib ? th.magenta : th.diffusion;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(xLo, gy);
      ctx.lineTo(xHi, gy);
      ctx.moveTo(gx, yLo);
      ctx.lineTo(gx, yHi);
      ctx.stroke();

      ctx.fillStyle = g.has_agn_contrib ? th.magenta : th.diffusion;
      ctx.beginPath();
      ctx.arc(gx, gy, 4.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = th.panelBg;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      const gName = typeof g.name === 'string' ? g.name : 'Unknown';
      const [ox, oy] = labelOffsets[gName] ?? [8, -6];
      drawMathText(ctx, gName, gx + ox, gy + oy, { color: th.text, align: 'left', baseline: 'alphabetic' });
    }

    // Highlighted live model star marker
    if (
      Number.isFinite(cal.l_gamma_erg_s) &&
      cal.l_gamma_erg_s > 0 &&
      Number.isFinite(cal.sfr_msun_yr) &&
      cal.sfr_msun_yr > 0
    ) {
      const mx = axes.toX(cal.sfr_msun_yr);
      const my = axes.toY(Math.max(cal.l_gamma_erg_s, 1e36));
      this.drawStar(ctx, mx, my, 9.5, 4.2, th.combined, th.text);
      ctx.font = `650 11px ${UI_SANS}`;
      drawMathText(ctx, 'Live Model', mx + 12, my - 8, { color: th.combined, align: 'left', baseline: 'alphabetic' });
    }

    ctx.restore();

    this.drawLegend(
      ctx,
      px + pw - 160,
      py + ph - 94,
      [
        { label: 'Calorimetric (f_cal = 1)', color: th.emerald },
        { label: 'Model Locus', color: th.combined },
        { label: 'Fermi-LAT SF Galaxy', color: th.diffusion },
        { label: 'Fermi-LAT + AGN', color: th.magenta },
        { label: 'f_cal = 0.1 / 0.01', color: th.muted, dash: [5, 4] },
      ],
      th,
    );
  }

  private drawStar(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    outerR: number,
    innerR: number,
    fill: string,
    stroke: string,
  ): void {
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? outerR : innerR;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const sx = cx + Math.cos(a) * r;
      const sy = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();
  }

  private drawInstabilityTab(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    r: CosmicRayTransportResult,
    th: PlotTheme,
  ): void {
    const gap = 12;
    const pad = 10;
    const panelW = (w - pad * 2 - gap) * 0.5;
    const panelH = h - pad * 2;

    // Left panel: t_cool / t_ff (Thermal-Only vs CR-Supported)
    const lx = pad;
    const ly = pad;
    this.drawPanelFrame(ctx, lx, ly, panelW, panelH, th, 'Thermal Instability: (t_cool / t_ff)_th vs (t_cool / t_ff)_CR');
    const lpx = lx + 58;
    const lpy = ly + 32;
    const lpw = panelW - 72;
    const lph = panelH - 76;

    const leftAxes = this.drawLogAxes(
      ctx,
      lpx,
      lpy,
      lpw,
      lph,
      Math.log10(0.5),
      Math.log10(300),
      -0.3,
      3.2,
      'Radius r [kpc]',
      'Instability Ratio t_cool / t_ff',
      th,
    );

    ctx.save();
    ctx.beginPath();
    ctx.rect(lpx, lpy, lpw, lph);
    ctx.clip();

    // Shade Voit+15 precipitation zone t_cool / t_ff <= 10
    const y10 = leftAxes.toY(10.0);
    ctx.fillStyle = th.dangerFill;
    ctx.fillRect(lpx, y10, lpw, Math.max(0, lpy + lph - y10));

    ctx.strokeStyle = th.magenta;
    ctx.lineWidth = 1.3;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(lpx, y10);
    ctx.lineTo(lpx + lpw, y10);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = `600 10px ${UI_SANS}`;
    drawMathText(ctx, 'Precipitation Zone (t_cool / t_ff < 10)', lpx + 8, lpy + lph - 10, { color: th.magenta, align: 'left', baseline: 'alphabetic' });

    this.drawCurve(ctx, r.shells.map((s) => [leftAxes.toX(s.r_kpc), leftAxes.toY(s.tcool_over_tff_th)]), th.thermal, 2.3, [5, 4]);
    this.drawCurve(ctx, r.shells.map((s) => [leftAxes.toX(s.r_kpc), leftAxes.toY(s.tcool_over_tff_cr)]), th.combined, 2.8);
    ctx.restore();

    this.drawLegend(
      ctx,
      lpx + lpw - 154,
      lpy + 8,
      [
        { label: 'CR-Supported', color: th.combined },
        { label: 'Thermal-Only', color: th.thermal, dash: [5, 4] },
        { label: 'Voit+15 Threshold', color: th.magenta, dash: [6, 4] },
      ],
      th,
    );

    // Right panel: Mg II, C IV, O VI Covering Fraction vs b / R_vir
    const rx = pad + panelW + gap;
    const ry = pad;
    this.drawPanelFrame(ctx, rx, ry, panelW, panelH, th, 'CGM Covering Fraction Shift: Mg II, C IV & O VI');
    const rpx = rx + 54;
    const rpy = ry + 32;
    const rpw = panelW - 68;
    const rph = panelH - 76;

    const toX = (bf: number) => rpx + ((bf - 0.05) / 1.0) * rpw;
    const toY = (fc: number) => rpy + rph - Math.max(0, Math.min(1, fc)) * rph;

    // Linear grid
    ctx.save();
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    ctx.font = `500 10.5px ${UI_SANS}`;
    for (const bf of [0.2, 0.4, 0.6, 0.8, 1.0]) {
      const gx = toX(bf);
      ctx.beginPath();
      ctx.moveTo(gx, rpy);
      ctx.lineTo(gx, rpy + rph);
      ctx.stroke();
      drawMathText(ctx, bf.toFixed(1), gx, rpy + rph + 15, { color: th.muted, align: 'center', baseline: 'alphabetic' });
    }
    for (const fc of [0.0, 0.25, 0.5, 0.75, 1.0]) {
      const gy = toY(fc);
      ctx.beginPath();
      ctx.moveTo(rpx, gy);
      ctx.lineTo(rpx + rpw, gy);
      ctx.stroke();
      drawMathText(ctx, `${Math.round(fc * 100)}%`, rpx - 7, gy, { color: th.muted, align: 'right', baseline: 'middle' });
    }
    ctx.strokeStyle = th.axis;
    ctx.strokeRect(rpx, rpy, rpw, rph);

    ctx.font = `600 11px ${UI_SANS}`;
    drawMathText(ctx, 'Impact Parameter b / R_vir', rpx + rpw * 0.5, rpy + rph + 33, { color: th.text, align: 'center', baseline: 'alphabetic' });
    ctx.save();
    ctx.translate(rpx - 40, rpy + rph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Covering Fraction f_c', 0, 0, { color: th.text, align: 'center', baseline: 'middle' });
    ctx.restore();

    ctx.beginPath();
    ctx.rect(rpx, rpy, rpw, rph);
    ctx.clip();

    // COS-Halos O VI observed inner CGM band (0.1..0.5 R_vir)
    ctx.fillStyle = th.goodFill;
    ctx.fillRect(toX(0.1), toY(0.94), toX(0.5) - toX(0.1), toY(0.72) - toY(0.94));
    ctx.font = `600 9.5px ${UI_SANS}`;
    drawMathText(ctx, 'COS-Halos O VI', toX(0.12), toY(0.90), { color: th.emerald, align: 'left', baseline: 'alphabetic' });

    // Thermal-only (dashed) vs CR-supported (solid)
    this.drawCurve(ctx, r.ion_profile.map((b) => [toX(b.b_over_rvir), toY(b.fc_ovi_th)]), th.combined, 1.7, [5, 4]);
    this.drawCurve(ctx, r.ion_profile.map((b) => [toX(b.b_over_rvir), toY(b.fc_ovi_cr)]), th.combined, 2.8);

    this.drawCurve(ctx, r.ion_profile.map((b) => [toX(b.b_over_rvir), toY(b.fc_civ_th)]), th.diffusion, 1.7, [5, 4]);
    this.drawCurve(ctx, r.ion_profile.map((b) => [toX(b.b_over_rvir), toY(b.fc_civ_cr)]), th.diffusion, 2.6);

    this.drawCurve(ctx, r.ion_profile.map((b) => [toX(b.b_over_rvir), toY(b.fc_mgii_th)]), th.streaming, 1.7, [5, 4]);
    this.drawCurve(ctx, r.ion_profile.map((b) => [toX(b.b_over_rvir), toY(b.fc_mgii_cr)]), th.streaming, 2.6);

    ctx.restore();

    this.drawLegend(
      ctx,
      rpx + rpw - 154,
      rpy + 8,
      [
        { label: 'O VI (CR / Th)', color: th.combined },
        { label: 'C IV (CR / Th)', color: th.diffusion },
        { label: 'Mg II (CR / Th)', color: th.streaming },
        { label: 'Dashed = Thermal', color: th.muted, dash: [5, 4] },
      ],
      th,
    );
  }

  private drawSpectrumTimescalesTab(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    r: CosmicRayTransportResult,
    th: PlotTheme,
  ): void {
    const gap = 12;
    const pad = 10;
    const panelW = (w - pad * 2 - gap) * 0.5;
    const panelH = h - pad * 2;

    // Left panel: CR Proton Spectrum E^2 dN/dE (0.1 GeV - 100 TeV)
    const lx = pad;
    const ly = pad;
    this.drawPanelFrame(ctx, lx, ly, panelW, panelH, th, 'CR Proton Energy Spectrum E^2 dN/dE (r = 10 kpc)');
    const lpx = lx + 58;
    const lpy = ly + 32;
    const lpw = panelW - 72;
    const lph = panelH - 76;

    const specVals = r.spectrum
      .flatMap((p) => [p.e2_dn_de_ev_cm3, p.local_ism_ref_ev_cm3])
      .filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 1e-8);
    const specRange = finiteMinMax(specVals);
    const yMax = Math.max(0.5, Math.ceil(Math.log10(specRange ? Math.max(specRange[1], 1.0) : 1.0)) + 0.5);
    const yMin = yMax - 6.0;

    const leftAxes = this.drawLogAxes(
      ctx,
      lpx,
      lpy,
      lpw,
      lph,
      Math.log10(0.1),
      Math.log10(1e5),
      yMin,
      yMax,
      'Kinetic Energy E [GeV]',
      'E^2 dN/dE [eV cm^-3]',
      th,
    );

    ctx.save();
    ctx.beginPath();
    ctx.rect(lpx, lpy, lpw, lph);
    ctx.clip();

    this.drawCurve(ctx, r.spectrum.map((p) => [leftAxes.toX(p.energy_gev), leftAxes.toY(Math.max(p.local_ism_ref_ev_cm3, 1e-9))]), th.cyan, 1.8, [4, 4]);
    if (r.epsilon_cr > 0) {
      this.drawCurve(ctx, r.spectrum.map((p) => [leftAxes.toX(p.energy_gev), leftAxes.toY(Math.max(p.uncooled_ref_ev_cm3, 1e-9))]), th.muted, 1.5, [2, 3]);
      this.drawCurve(ctx, r.spectrum.map((p) => [leftAxes.toX(p.energy_gev), leftAxes.toY(Math.max(p.e2_dn_de_ev_cm3, 1e-9))]), th.combined, 2.8);
    }
    ctx.restore();

    this.drawLegend(
      ctx,
      lpx + lpw - 154,
      lpy + 8,
      [
        { label: 'Steady-State CR', color: th.combined },
        { label: 'Uncooled Q(E)', color: th.muted, dash: [2, 3] },
        { label: 'Voyager/AMS ISM', color: th.cyan, dash: [4, 4] },
      ],
      th,
    );

    // Right panel: Radial Cooling & Transport Timescales
    const rx = pad + panelW + gap;
    const ry = pad;
    this.drawPanelFrame(ctx, rx, ry, panelW, panelH, th, 'Cooling & Transport Timescales vs Radius');
    const rpx = rx + 58;
    const rpy = ry + 32;
    const rpw = panelW - 72;
    const rph = panelH - 76;

    const rightAxes = this.drawLogAxes(
      ctx,
      rpx,
      rpy,
      rpw,
      rph,
      Math.log10(0.5),
      Math.log10(300),
      -0.5,
      5.5,
      'Radius r [kpc]',
      'Timescale τ [Myr]',
      th,
    );

    ctx.save();
    ctx.beginPath();
    ctx.rect(rpx, rpy, rpw, rph);
    ctx.clip();

    // Hubble time t_H ~ 13.8 Gyr = 13800 Myr reference line
    const yH = rightAxes.toY(13800);
    ctx.strokeStyle = th.muted;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(rpx, yH);
    ctx.lineTo(rpx + rpw, yH);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `500 9.5px ${UI_SANS}`;
    drawMathText(ctx, 't_Hubble (13.8 Gyr)', rpx + rpw - 8, yH - 5, { color: th.muted, align: 'right', baseline: 'alphabetic' });

    this.drawCurve(ctx, r.shells.map((s) => [rightAxes.toX(s.r_kpc), rightAxes.toY(s.tau_had_myr)]), th.magenta, 2.4);
    this.drawCurve(ctx, r.shells.map((s) => [rightAxes.toX(s.r_kpc), rightAxes.toY(s.tau_coul_myr)]), th.emerald, 2.2, [5, 3]);
    this.drawCurve(ctx, r.shells.map((s) => [rightAxes.toX(s.r_kpc), rightAxes.toY(s.tau_diff_myr)]), th.diffusion, 2.6);
    this.drawCurve(ctx, r.shells.map((s) => [rightAxes.toX(s.r_kpc), rightAxes.toY(s.tau_stream_myr)]), th.streaming, 2.3, [3, 3]);
    ctx.restore();

    this.drawLegend(
      ctx,
      rpx + 10,
      rpy + 8,
      [
        { label: 'τ_had (Hadronic)', color: th.magenta },
        { label: 'τ_Coul (Coulomb)', color: th.emerald, dash: [5, 3] },
        { label: 'τ_diff (Diffusion)', color: th.diffusion },
        { label: 'τ_stream (Alfvén)', color: th.streaming, dash: [3, 3] },
      ],
      th,
    );
  }

}
