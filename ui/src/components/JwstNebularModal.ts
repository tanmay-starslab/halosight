import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { downloadTextFile } from '../lib/exportUtils';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
export type JwstDiagramTab = 'bpt_nii' | 'vo87_sii' | 'vo87_oi' | 'whan';
export type DustLawId = 'cardelli89' | 'calzetti00';
export type JwstPresetId =
  | 'jades_gs_z7'
  | 'ceers_1019'
  | 'glass_smacs04590'
  | 'ceers_1027_z5'
  | 'local_star_forming'
  | 'local_seyfert2'
  | 'local_liner_retired';

export interface NebularLineFluxes {
  oii_3726?: number | null;
  oii_3729?: number | null;
  oiii_4363?: number | null;
  hbeta_4861: number;
  oiii_4959?: number | null;
  oiii_5007: number;
  oi_6300?: number | null;
  halpha_6563: number;
  nii_6584: number;
  sii_6716?: number | null;
  sii_6731?: number | null;
  ew_halpha_angstrom?: number | null;
}

export type FluxValidationResult =
  | { ok: true; fluxes: NebularLineFluxes }
  | { ok: false; error: string; invalidKeys: string[] };

const REQUIRED_FLUX_FIELDS: ReadonlyArray<{ key: keyof NebularLineFluxes; label: string }> = [
  { key: 'hbeta_4861', label: 'Hβ λ4861' },
  { key: 'oiii_5007', label: '[O III] λ5007' },
  { key: 'halpha_6563', label: 'Hα λ6563' },
  { key: 'nii_6584', label: '[N II] λ6584' },
];

const OPTIONAL_FLUX_FIELDS: ReadonlyArray<{ key: keyof NebularLineFluxes; label: string }> = [
  { key: 'oii_3726', label: '[O II] λ3726' },
  { key: 'oii_3729', label: '[O II] λ3729' },
  { key: 'oiii_4363', label: '[O III] λ4363' },
  { key: 'oi_6300', label: '[O I] λ6300' },
  { key: 'sii_6716', label: '[S II] λ6716' },
  { key: 'sii_6731', label: '[S II] λ6731' },
  { key: 'ew_halpha_angstrom', label: 'EW(Hα)' },
];

/**
 * Validate and parse raw form strings into `NebularLineFluxes`.
 * Rejects missing, zero, negative, or non-numeric required fluxes rather than
 * silently substituting fallback values.
 */
export function parseAndValidateFluxInputs(raw: Record<string, string | undefined>): FluxValidationResult {
  const invalidReqLabels: string[] = [];
  const invalidOptLabels: string[] = [];
  const invalidKeys: string[] = [];
  const reqValues: Record<string, number> = {};
  const optValues: Record<string, number | null> = {};

  for (const field of REQUIRED_FLUX_FIELDS) {
    const str = (raw[field.key] ?? '').trim();
    const n = Number(str);
    if (!str || !Number.isFinite(n) || n <= 0) {
      invalidReqLabels.push(field.label);
      invalidKeys.push(field.key);
    } else {
      reqValues[field.key] = n;
    }
  }

  for (const field of OPTIONAL_FLUX_FIELDS) {
    const str = (raw[field.key] ?? '').trim();
    if (!str) {
      optValues[field.key] = null;
      continue;
    }
    const n = Number(str);
    if (!Number.isFinite(n) || n < 0) {
      invalidOptLabels.push(field.label);
      invalidKeys.push(field.key);
    } else {
      optValues[field.key] = n > 0 ? n : null;
    }
  }

  if (invalidKeys.length > 0) {
    const parts: string[] = [];
    if (invalidReqLabels.length > 0) {
      parts.push(`Required flux must be a positive number (> 0): ${invalidReqLabels.join(', ')}.`);
    }
    if (invalidOptLabels.length > 0) {
      parts.push(`Optional flux must be non-negative or blank: ${invalidOptLabels.join(', ')}.`);
    }
    return { ok: false, error: parts.join(' '), invalidKeys };
  }

  return {
    ok: true,
    fluxes: {
      oii_3726: optValues.oii_3726,
      oii_3729: optValues.oii_3729,
      oiii_4363: optValues.oiii_4363,
      hbeta_4861: reqValues.hbeta_4861,
      oiii_5007: reqValues.oiii_5007,
      oi_6300: optValues.oi_6300,
      halpha_6563: reqValues.halpha_6563,
      nii_6584: reqValues.nii_6584,
      sii_6716: optValues.sii_6716,
      sii_6731: optValues.sii_6731,
      ew_halpha_angstrom: optValues.ew_halpha_angstrom,
    },
  };
}

interface JwstNebularPresetSpec {
  id: JwstPresetId;
  label: string;
  survey: string;
  instrument: string;
  redshift: number;
  citation: string;
  summary: string;
  fluxes: NebularLineFluxes;
}

interface CurvePoint {
  x: number;
  y: number;
}

interface ElectronDensityEstimate {
  doublet: string;
  ratio: number;
  low_density_asymptote: number;
  high_density_asymptote: number;
  ne_cm3: number;
  regime: 'low_density_limit' | 'sensitive' | 'high_density_limit';
}

interface DirectTeResult {
  oiii_4363_to_5007: number;
  r_o3_ratio: number;
  te_oiii_k: number;
  te_oii_k: number;
  log_o2plus_h: number;
  log_o1plus_h: number | null;
  direct_12_plus_log_oh: number;
  z_over_zsun: number;
}

interface StrongLineMetallicity {
  log_n2: number;
  o3n2_index: number;
  log_r23: number | null;
  log_o32: number | null;
  oh_n2_pp04_linear: number;
  oh_n2_pp04_cubic: number;
  oh_o3n2_pp04: number;
  oh_o3n2_marino13: number;
  oh_r23_branch: string | null;
  oh_r23_sanders24: number | null;
  log_u_o32: number | null;
}

interface BenchmarkPlotPoint {
  id: JwstPresetId;
  label: string;
  survey: string;
  redshift: number;
  log_nii_ha: number;
  log_oiii_hb: number;
  log_sii_ha: number | null;
  log_oi_ha: number | null;
  log_ew_halpha: number | null;
  bpt_nii_class: string;
}

interface JwstNebularAnalysisResult {
  label: string;
  preset_id: JwstPresetId | null;
  redshift: number;
  observed_fluxes: NebularLineFluxes;
  dereddened_fluxes: NebularLineFluxes;
  dust: {
    law: DustLawId;
    law_label: string;
    r_v: number;
    observed_ha_hb: number;
    intrinsic_ha_hb: number;
    k_hbeta: number;
    k_halpha: number;
    e_b_minus_v: number;
    a_v_mag: number;
    applied: boolean;
  };
  diagnostics: {
    log_nii_ha: number;
    log_oiii_hb: number;
    bpt_nii_class: string;
    bpt_highz_shift_dx: number;
    bpt_highz_shift_dy: number;
    highz_jwst_sf_compatible: boolean;
    highz_jwst_note: string | null;
    log_sii_ha: number | null;
    vo87_sii_class: string | null;
    log_oi_ha: number | null;
    vo87_oi_class: string | null;
    ew_halpha_angstrom: number | null;
    log_ew_halpha: number | null;
    whan_class: string | null;
  };
  ne_sii: ElectronDensityEstimate | null;
  ne_oii: ElectronDensityEstimate | null;
  adopted_ne_cm3: number;
  direct_te: DirectTeResult | null;
  strong_line: StrongLineMetallicity;
  curves: {
    bpt_nii_ke01: CurvePoint[];
    bpt_nii_ka03: CurvePoint[];
    bpt_nii_highz_jwst: CurvePoint[];
    bpt_nii_schawinski07: CurvePoint[];
    vo87_sii_ke01: CurvePoint[];
    vo87_sii_ke06_sy_liner: CurvePoint[];
    vo87_oi_ke01: CurvePoint[];
    vo87_oi_ke06_sy_liner: CurvePoint[];
  };
  benchmarks: BenchmarkPlotPoint[];
  csv: string;
  apj_latex: string;
}

export interface JwstNebularModalOptions {
  onNotify?: (msg: string, sub?: string) => void;
}

const CLASS_LABELS: Record<string, string> = {
  star_forming: 'Star-Forming',
  composite: 'Composite',
  seyfert: 'AGN (Seyfert)',
  liner: 'AGN (LINER)',
  pure_star_forming: 'SF (Pure Star-Forming)',
  strong_agn: 'sAGN (Strong AGN)',
  weak_agn: 'wAGN (Weak AGN)',
  retired: 'RG (Retired)',
  passive: 'PG (Passive)',
};

function fmtClass(raw: string | null | undefined): string {
  if (!raw) return 'N/A';
  return CLASS_LABELS[raw] ?? raw;
}

function fmtNum(v: number | null | undefined, digits = 2, signed = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'N/A';
  const sign = signed && v >= 0 ? '+' : '';
  return `${sign}${v.toFixed(digits)}`;
}

const STYLE_ID = 'cgs-jwst-nebular-modal-styles';

const VALID_DIAGRAM_TABS = new Set<JwstDiagramTab>(['bpt_nii', 'vo87_sii', 'vo87_oi', 'whan']);
const VALID_DUST_LAWS = new Set<DustLawId>(['cardelli89', 'calzetti00']);
const REDSHIFT_MIN = 0;
const REDSHIFT_MAX = 20;

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof Error && err.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError')
  );
}

function extractHttpError(body: unknown, status: number, statusText: string): string {
  if (body && typeof body === 'object' && 'error' in body) {
    const msg = (body as { error?: unknown }).error;
    if (typeof msg === 'string' && msg.trim()) return msg.trim();
  }
  return statusText || `HTTP ${status}`;
}

function isValidAnalysisResult(raw: unknown): raw is JwstNebularAnalysisResult {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Partial<JwstNebularAnalysisResult>;
  return Boolean(
    r.dust &&
      typeof r.dust === 'object' &&
      r.diagnostics &&
      typeof r.diagnostics === 'object' &&
      r.strong_line &&
      typeof r.strong_line === 'object' &&
      r.curves &&
      typeof r.curves === 'object' &&
      Array.isArray(r.benchmarks),
  );
}

function ensureStyles(): void {
  if (typeof document === 'undefined' || !document.head || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .jwst-neb-overlay {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal, 200);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 20px;
      background: rgba(6, 10, 18, 0.72);
      backdrop-filter: blur(8px);
    }
    .jwst-neb-overlay.open {
      display: flex;
    }
    .jwst-neb-dialog {
      width: min(1180px, 96vw);
      max-height: 92vh;
      display: flex;
      flex-direction: column;
      background: var(--bg-surface, #111827);
      color: var(--text-primary, #f1f5f9);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.24));
      border-radius: 14px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
      overflow: hidden;
    }
    .jwst-neb-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 18px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      background: var(--bg-elevated, #172033);
    }
    .jwst-neb-title-wrap {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .jwst-neb-title {
      margin: 0;
      font-size: 16px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .jwst-neb-subtitle {
      font-size: 12px;
      color: var(--text-secondary, #94a3b8);
    }
    .jwst-neb-close {
      background: transparent;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      color: var(--text-primary, #f1f5f9);
      border-radius: 8px;
      width: 32px;
      height: 32px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 16px;
    }
    .jwst-neb-close:hover {
      background: var(--bg-hover, rgba(148, 163, 184, 0.14));
    }
    .jwst-neb-body {
      display: grid;
      grid-template-columns: 330px 1fr;
      gap: 16px;
      padding: 16px;
      overflow-y: auto;
      min-height: 0;
    }
    @media (max-width: 900px) {
      .jwst-neb-body {
        grid-template-columns: 1fr;
      }
    }
    .jwst-neb-controls {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .jwst-neb-section {
      padding: 12px;
      border-radius: 10px;
      background: var(--bg-elevated, #172033);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .jwst-neb-section-title {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--text-secondary, #94a3b8);
    }
    .jwst-neb-field {
      display: flex;
      flex-direction: column;
      gap: 3px;
      font-size: 12px;
    }
    .jwst-neb-field label {
      color: var(--text-secondary, #94a3b8);
      font-size: 11px;
    }
    .jwst-neb-field input,
    .jwst-neb-field select {
      background: var(--bg-surface, #0f172a);
      color: var(--text-primary, #f1f5f9);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
      border-radius: 6px;
      padding: 6px 8px;
      font-size: 12px;
      font-family: var(--font-mono, monospace);
    }
    .jwst-neb-field input[aria-invalid="true"] {
      border-color: #ef4444;
      box-shadow: 0 0 0 1px rgba(239, 68, 68, 0.35);
    }
    .jwst-neb-flux-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .jwst-neb-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .jwst-neb-checkbox {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--text-primary, #f1f5f9);
      cursor: pointer;
    }
    .jwst-neb-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .jwst-neb-btn {
      padding: 7px 12px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
      background: var(--bg-elevated, #1e293b);
      color: var(--text-primary, #f1f5f9);
    }
    .jwst-neb-btn.primary {
      background: var(--accent, #60a5fa);
      border-color: var(--accent, #60a5fa);
      color: var(--text-on-accent, #0b0f19);
    }
    [data-theme='light'] .jwst-neb-btn.primary {
      background: var(--accent, #2563eb);
      border-color: var(--accent, #2563eb);
      color: #ffffff;
    }
    .jwst-neb-btn:hover {
      filter: brightness(1.08);
    }
    .jwst-neb-main {
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-width: 0;
    }
    .jwst-neb-tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .jwst-neb-tab {
      padding: 6px 12px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: var(--bg-elevated, #172033);
      color: var(--text-secondary, #94a3b8);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .jwst-neb-tab.active {
      background: var(--accent, #60a5fa);
      border-color: var(--accent, #60a5fa);
      color: var(--text-on-accent, #0b0f19);
    }
    [data-theme='light'] .jwst-neb-tab.active {
      background: var(--accent, #2563eb);
      border-color: var(--accent, #2563eb);
      color: #ffffff;
    }
    .jwst-neb-canvas-wrap {
      position: relative;
      border-radius: 10px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.24));
      background: var(--bg-elevated, #172033);
      overflow: hidden;
      height: 360px;
    }
    .jwst-neb-canvas {
      width: 100%;
      height: 100%;
      display: block;
    }
    .jwst-neb-loading-overlay {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 18px;
      pointer-events: none;
    }
    .jwst-neb-loading-overlay[hidden] {
      display: none !important;
    }
    .jwst-neb-cards {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    @media (max-width: 700px) {
      .jwst-neb-cards {
        grid-template-columns: 1fr;
      }
    }
    .jwst-neb-card {
      padding: 10px 12px;
      border-radius: 10px;
      background: var(--bg-elevated, #172033);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      display: flex;
      flex-direction: column;
      gap: 5px;
      font-size: 12px;
    }
    .jwst-neb-card-title {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-secondary, #94a3b8);
    }
    .jwst-neb-kv {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      align-items: baseline;
    }
    .jwst-neb-kv .k {
      color: var(--text-secondary, #94a3b8);
    }
    .jwst-neb-kv .v {
      font-family: var(--font-mono, monospace);
      font-weight: 600;
      color: var(--text-primary, #f1f5f9);
    }
    .jwst-neb-note {
      font-size: 11px;
      padding: 6px 9px;
      border-radius: 6px;
      background: rgba(59, 130, 246, 0.14);
      border: 1px solid rgba(59, 130, 246, 0.35);
      color: var(--text-primary, #e2e8f0);
    }
    .jwst-neb-error {
      font-size: 12px;
      padding: 8px 10px;
      border-radius: 8px;
      background: rgba(239, 68, 68, 0.15);
      border: 1px solid rgba(239, 68, 68, 0.4);
      color: var(--text-primary, #fecaca);
      display: none;
    }
  `;
  document.head.appendChild(style);
}

export class JwstNebularModal {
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
  private readonly onNotify?: (msg: string, sub?: string) => void;
  private openState = false;
  private destroyed = false;
  private activeTab: JwstDiagramTab = 'bpt_nii';
  private presets: JwstNebularPresetSpec[] = [];
  private result: JwstNebularAnalysisResult | null = null;
  private canvas: HTMLCanvasElement;
  private canvasLoadingEl: HTMLElement | null;
  private cardsEl: HTMLElement;
  private errorEl: HTMLElement;
  private presetSelect: HTMLSelectElement;
  private dustLawSelect: HTMLSelectElement;
  private dustToggle: HTMLInputElement;
  private redshiftInput: HTMLInputElement;
  private fluxInputs: Record<string, HTMLInputElement> = {};
  private unsubscribeTheme: (() => void) | null = null;
  private unbindBackdropClick: (() => void) | null = null;
  private analyzeAbort: AbortController | null = null;
  private presetsAbort: AbortController | null = null;
  private runGeneration = 0;
  private presetsGeneration = 0;
  private openGeneration = 0;
  private previousFocus: HTMLElement | null = null;

  constructor(opts: JwstNebularModalOptions = {}) {
    ensureStyles();
    this.onNotify = opts.onNotify;

    this.el = document.createElement('div');
    this.el.className = 'jwst-neb-overlay';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.setAttribute('aria-label', 'JWST NIRSpec / MIRI Emission-Line Diagnostics Lab');

    this.el.innerHTML = `
      <div class="jwst-neb-dialog" tabindex="-1">
        <div class="jwst-neb-header">
          <div class="jwst-neb-title-wrap">
            ${iconSvg('explainer', 18)}
            <div>
              <h2 class="jwst-neb-title">JWST NIRSpec / MIRI Emission-Line Diagnostics</h2>
              <div class="jwst-neb-subtitle">BPT, VO87, WHAN, Direct T<sub>e</sub>, Doublet n<sub>e</sub>, Strong-Line Metallicity</div>
            </div>
          </div>
          <button type="button" class="jwst-neb-close" data-cursor="pointer" aria-label="Close">×</button>
        </div>
        <div class="jwst-neb-body">
          <div class="jwst-neb-controls">
            <div class="jwst-neb-section">
              <div class="jwst-neb-section-title">Target &amp; Dust Model</div>
              <div class="jwst-neb-field">
                <label for="jwst-neb-preset">Benchmark Preset</label>
                <select id="jwst-neb-preset" data-cursor="pointer"></select>
              </div>
              <div class="jwst-neb-flux-grid">
                <div class="jwst-neb-field">
                  <label for="jwst-neb-z">Redshift z</label>
                  <input id="jwst-neb-z" type="number" step="0.01" min="0" max="20" value="7.28" />
                </div>
                <div class="jwst-neb-field">
                  <label for="jwst-neb-dust">Dust Law</label>
                  <select id="jwst-neb-dust" data-cursor="pointer">
                    <option value="cardelli89">Cardelli+89 (Rᵥ = 3.1)</option>
                    <option value="calzetti00">Calzetti+00 (Rᵥ = 4.05)</option>
                  </select>
                </div>
              </div>
              <label class="jwst-neb-checkbox" data-cursor="pointer">
                <input id="jwst-neb-dust-apply" type="checkbox" data-cursor="pointer" checked />
                <span>Apply Balmer dereddening (Hα/Hβ = 2.86)</span>
              </label>
            </div>
            <div class="jwst-neb-section">
              <div class="jwst-neb-section-title">Observed Line Fluxes (Relative)</div>
              <div class="jwst-neb-flux-grid">
                <div class="jwst-neb-field"><label for="jwst-neb-flux-oii_3726">[O II] λ3726</label><input id="jwst-neb-flux-oii_3726" data-flux="oii_3726" type="number" step="any" min="0" /></div>
                <div class="jwst-neb-field"><label for="jwst-neb-flux-oii_3729">[O II] λ3729</label><input id="jwst-neb-flux-oii_3729" data-flux="oii_3729" type="number" step="any" min="0" /></div>
                <div class="jwst-neb-field"><label for="jwst-neb-flux-oiii_4363">[O III] λ4363</label><input id="jwst-neb-flux-oiii_4363" data-flux="oiii_4363" type="number" step="any" min="0" /></div>
                <div class="jwst-neb-field"><label for="jwst-neb-flux-hbeta_4861">Hβ λ4861</label><input id="jwst-neb-flux-hbeta_4861" data-flux="hbeta_4861" type="number" step="any" min="0.001" required aria-required="true" /></div>
                <div class="jwst-neb-field"><label for="jwst-neb-flux-oiii_5007">[O III] λ5007</label><input id="jwst-neb-flux-oiii_5007" data-flux="oiii_5007" type="number" step="any" min="0.001" required aria-required="true" /></div>
                <div class="jwst-neb-field"><label for="jwst-neb-flux-oi_6300">[O I] λ6300</label><input id="jwst-neb-flux-oi_6300" data-flux="oi_6300" type="number" step="any" min="0" /></div>
                <div class="jwst-neb-field"><label for="jwst-neb-flux-halpha_6563">Hα λ6563</label><input id="jwst-neb-flux-halpha_6563" data-flux="halpha_6563" type="number" step="any" min="0.001" required aria-required="true" /></div>
                <div class="jwst-neb-field"><label for="jwst-neb-flux-nii_6584">[N II] λ6584</label><input id="jwst-neb-flux-nii_6584" data-flux="nii_6584" type="number" step="any" min="0.001" required aria-required="true" /></div>
                <div class="jwst-neb-field"><label for="jwst-neb-flux-sii_6716">[S II] λ6716</label><input id="jwst-neb-flux-sii_6716" data-flux="sii_6716" type="number" step="any" min="0" /></div>
                <div class="jwst-neb-field"><label for="jwst-neb-flux-sii_6731">[S II] λ6731</label><input id="jwst-neb-flux-sii_6731" data-flux="sii_6731" type="number" step="any" min="0" /></div>
              </div>
              <div class="jwst-neb-field">
                <label for="jwst-neb-flux-ew_halpha_angstrom">EW(Hα) [Å] (for WHAN)</label>
                <input id="jwst-neb-flux-ew_halpha_angstrom" data-flux="ew_halpha_angstrom" type="number" step="any" min="0" />
              </div>
            </div>
            <div class="jwst-neb-actions">
              <button type="button" class="jwst-neb-btn primary" data-action="analyze" data-cursor="pointer">Analyze</button>
              <button type="button" class="jwst-neb-btn" data-action="csv" data-cursor="pointer">CSV</button>
              <button type="button" class="jwst-neb-btn" data-action="latex" data-cursor="pointer">ApJ LaTeX</button>
            </div>
            <div class="jwst-neb-error" id="jwst-neb-error" role="alert" aria-live="assertive"></div>
          </div>
          <div class="jwst-neb-main">
            <div class="jwst-neb-tabs" role="tablist" aria-label="Diagnostic diagram views">
              <button type="button" class="jwst-neb-tab active" role="tab" aria-selected="true" tabindex="0" data-tab="bpt_nii" data-cursor="pointer">BPT [N II]</button>
              <button type="button" class="jwst-neb-tab" role="tab" aria-selected="false" tabindex="-1" data-tab="vo87_sii" data-cursor="pointer">VO87 [S II]</button>
              <button type="button" class="jwst-neb-tab" role="tab" aria-selected="false" tabindex="-1" data-tab="vo87_oi" data-cursor="pointer">VO87 [O I]</button>
              <button type="button" class="jwst-neb-tab" role="tab" aria-selected="false" tabindex="-1" data-tab="whan" data-cursor="pointer">WHAN</button>
            </div>
            <div class="jwst-neb-canvas-wrap">
              <canvas class="jwst-neb-canvas" role="img" data-cursor="crosshair" aria-label="Classic BPT ([N II]) Diagram"></canvas>
              <div class="jwst-neb-loading-overlay" data-slot="jwst-neb-canvas-loading">
                ${renderSkeletonCardStack({
                  label: 'Loading JWST nebular diagnostic diagram',
                  cards: [{ titleWidth: 44, lineWidths: [80, 62] }],
                })}
              </div>
            </div>
            <div class="jwst-neb-cards" id="jwst-neb-cards">
              <div style="grid-column: 1 / -1;">
                ${renderSkeletonCardStack({
                  label: 'Loading JWST nebular emission-line diagnostics',
                  cards: [
                    { titleWidth: 46, lineWidths: [78, 64] },
                    { titleWidth: 40, lineWidths: [72, 58] },
                  ],
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.canvas = this.el.querySelector('.jwst-neb-canvas') as HTMLCanvasElement;
    this.canvasLoadingEl = this.el.querySelector('[data-slot="jwst-neb-canvas-loading"]');
    this.cardsEl = this.el.querySelector('#jwst-neb-cards') as HTMLElement;
    this.errorEl = this.el.querySelector('#jwst-neb-error') as HTMLElement;
    this.presetSelect = this.el.querySelector('#jwst-neb-preset') as HTMLSelectElement;
    this.dustLawSelect = this.el.querySelector('#jwst-neb-dust') as HTMLSelectElement;
    this.dustToggle = this.el.querySelector('#jwst-neb-dust-apply') as HTMLInputElement;
    this.redshiftInput = this.el.querySelector('#jwst-neb-z') as HTMLInputElement;

    this.el.querySelectorAll<HTMLInputElement>('input[data-flux]').forEach((inp) => {
      const key = inp.dataset.flux;
      if (key) this.fluxInputs[key] = inp;
    });

    this.bindEvents();
  }

  private bindEvents(): void {
    const closeBtn = this.el.querySelector('.jwst-neb-close');
    closeBtn?.addEventListener('click', () => this.close());
    this.unbindBackdropClick = bindBackdropClickGuard(this.el, () => this.close());

    this.presetSelect.addEventListener('change', () => {
      const preset = this.presets.find((p) => p.id === this.presetSelect.value);
      if (preset) {
        this.applyPresetToInputs(preset);
        void this.runAnalysis(preset.id);
      }
    });

    this.dustLawSelect.addEventListener('change', () => void this.runAnalysis());
    this.dustToggle.addEventListener('change', () => void this.runAnalysis());

    this.el.querySelector('[data-action="analyze"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.runAnalysis();
    });
    this.el.querySelector('[data-action="csv"]')?.addEventListener('click', () => {
      if (!this.result || typeof this.result.csv !== 'string' || !this.result.csv) return;
      downloadTextFile(this.result.csv, 'jwst_nebular_diagnostics.csv', 'text/csv;charset=utf-8');
      this.onNotify?.('Exported CSV', 'jwst_nebular_diagnostics.csv');
    });
    this.el.querySelector('[data-action="latex"]')?.addEventListener('click', () => {
      if (!this.result || typeof this.result.apj_latex !== 'string' || !this.result.apj_latex) return;
      downloadTextFile(this.result.apj_latex, 'jwst_nebular_table.tex', 'application/x-tex;charset=utf-8');
      this.onNotify?.('Exported ApJ LaTeX', 'jwst_nebular_table.tex');
    });

    this.el.querySelectorAll<HTMLButtonElement>('.jwst-neb-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as JwstDiagramTab | undefined;
        if (!tab || !VALID_DIAGRAM_TABS.has(tab)) return;
        this.activeTab = tab;
        syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('.jwst-neb-tab')), (b) => b === btn);
        this.renderCanvas();
      });
    });

    this.unsubscribeTheme = store.subscribe((_state, changed) => {
      if (this.destroyed || !this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.renderCanvas();
      }
    });
  }

  private applyPresetToInputs(preset: JwstNebularPresetSpec): void {
    this.clearValidationMarks();
    if (Number.isFinite(preset.redshift)) {
      this.redshiftInput.value = preset.redshift.toFixed(2);
    }
    const f = preset.fluxes;
    if (!f || typeof f !== 'object') return;
    const setVal = (key: string, val: number | null | undefined) => {
      const inp = this.fluxInputs[key];
      if (!inp) return;
      inp.value = val !== null && val !== undefined && Number.isFinite(val) ? String(val) : '';
    };
    setVal('oii_3726', f.oii_3726);
    setVal('oii_3729', f.oii_3729);
    setVal('oiii_4363', f.oiii_4363);
    setVal('hbeta_4861', f.hbeta_4861);
    setVal('oiii_5007', f.oiii_5007);
    setVal('oi_6300', f.oi_6300);
    setVal('halpha_6563', f.halpha_6563);
    setVal('nii_6584', f.nii_6584);
    setVal('sii_6716', f.sii_6716);
    setVal('sii_6731', f.sii_6731);
    setVal('ew_halpha_angstrom', f.ew_halpha_angstrom);
  }

  private clearValidationMarks(): void {
    this.redshiftInput?.removeAttribute('aria-invalid');
    for (const inp of Object.values(this.fluxInputs)) {
      inp.removeAttribute('aria-invalid');
    }
  }

  private readFluxesFromInputs(): FluxValidationResult {
    const raw: Record<string, string> = {};
    for (const [key, inp] of Object.entries(this.fluxInputs)) {
      raw[key] = inp.value;
    }
    return parseAndValidateFluxInputs(raw);
  }

  async open(): Promise<void> {
    if (this.destroyed) return;
    const openGen = ++this.openGeneration;
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    if (!this.openState) {
      this.previousFocus =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this._bindRovingTablists();
    const dialog = this.el.querySelector<HTMLElement>('.jwst-neb-dialog');
    dialog?.focus({ preventScroll: true });
    if (this.presets.length === 0) {
      await this.loadPresets();
    }
    if (openGen !== this.openGeneration || this.destroyed || !this.openState) return;
    if (!this.result) {
      await this.runAnalysis((this.presetSelect.value as JwstPresetId) || 'jades_gs_z7');
    } else {
      this.renderCanvas();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.openGeneration += 1;
    this.presetsGeneration += 1;
    this.presetsAbort?.abort();
    this.presetsAbort = null;
    this.runGeneration += 1;
    this.analyzeAbort?.abort();
    this.analyzeAbort = null;
    const wasOpen = this.openState;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    const prev = this.previousFocus;
    this.previousFocus = null;
    if (!opts?.silent && prev && prev.isConnected) {
      prev.focus();
    }
    if (!opts?.silent && wasOpen) uisfx.play('popover-close');
  }

  isOpen(): boolean {
    return this.openState;
  }

  dispose(): void {
    this.destroy();
  }

  private async loadPresets(): Promise<void> {
    if (this.destroyed || !this.openState) return;
    const gen = ++this.presetsGeneration;
    this.presetsAbort?.abort();
    const controller = new AbortController();
    this.presetsAbort = controller;
    try {
      const resp = await fetch(`${API_BASE}/api/jwst-nebular/presets`, {
        signal: controller.signal,
      });
      if (gen !== this.presetsGeneration || this.destroyed || !this.openState || controller.signal.aborted) return;
      if (!resp.ok) {
        const err = await resp.json().catch(() => null);
        throw new Error(extractHttpError(err, resp.status, resp.statusText));
      }
      const data = (await resp.json()) as { presets?: unknown };
      if (gen !== this.presetsGeneration || this.destroyed || !this.openState || controller.signal.aborted) return;
      const rawPresets = Array.isArray(data?.presets) ? data.presets : [];
      this.presets = rawPresets.filter(
        (p): p is JwstNebularPresetSpec =>
          Boolean(
            p &&
              typeof p === 'object' &&
              typeof (p as Partial<JwstNebularPresetSpec>).id === 'string' &&
              typeof (p as Partial<JwstNebularPresetSpec>).label === 'string' &&
              (p as Partial<JwstNebularPresetSpec>).fluxes &&
              typeof (p as Partial<JwstNebularPresetSpec>).fluxes === 'object',
          ),
      );
      this.presetSelect.innerHTML = this.presets
        .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)}</option>`)
        .join('');
      if (this.presets.length > 0) {
        this.applyPresetToInputs(this.presets[0]);
      }
    } catch (err) {
      if (gen !== this.presetsGeneration || this.destroyed || !this.openState || controller.signal.aborted || isAbortError(err)) {
        return;
      }
      this.setColdLoadingSkeletons(false);
      const msg = err instanceof Error ? err.message : String(err);
      this.showError(`Failed to load presets: ${msg}`);
    } finally {
      if (this.presetsAbort === controller) {
        this.presetsAbort = null;
      }
    }
  }

  private setColdLoadingSkeletons(active: boolean): void {
    if (this.canvasLoadingEl) {
      this.canvasLoadingEl.hidden = !active;
    }
    if (!this.result && this.cardsEl) {
      this.cardsEl.innerHTML = active
        ? `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
            label: 'Loading JWST nebular emission-line diagnostics',
            cards: [
              { titleWidth: 46, lineWidths: [78, 64] },
              { titleWidth: 40, lineWidths: [72, 58] },
            ],
          })}</div>`
        : '';
    }
  }

  private async runAnalysis(presetOverride?: JwstPresetId): Promise<void> {
    if (this.destroyed || !this.openState) return;
    const gen = ++this.runGeneration;
    this.analyzeAbort?.abort();
    this.analyzeAbort = null;

    this.showError(null);
    this.clearValidationMarks();
    const rawZ = this.redshiftInput.value.trim();
    const redshift = Number(rawZ);
    const rawDust = this.dustLawSelect.value as DustLawId;
    const dustLaw: DustLawId = VALID_DUST_LAWS.has(rawDust) ? rawDust : 'cardelli89';
    const applyDust = this.dustToggle.checked;

    let body: Record<string, unknown>;
    if (presetOverride) {
      body = {
        preset_id: presetOverride,
        redshift:
          rawZ && Number.isFinite(redshift) && redshift >= REDSHIFT_MIN && redshift <= REDSHIFT_MAX
            ? redshift
            : undefined,
        dust_law: dustLaw,
        apply_dust_correction: applyDust,
      };
    } else {
      if (!rawZ || !Number.isFinite(redshift) || redshift < REDSHIFT_MIN || redshift > REDSHIFT_MAX) {
        this.redshiftInput.setAttribute('aria-invalid', 'true');
        this.showError(`Redshift z must be a finite number between ${REDSHIFT_MIN} and ${REDSHIFT_MAX}.`);
        return;
      }
      const parsed = this.readFluxesFromInputs();
      if (!parsed.ok) {
        for (const key of parsed.invalidKeys) {
          this.fluxInputs[key]?.setAttribute('aria-invalid', 'true');
        }
        this.showError(parsed.error);
        return;
      }
      body = {
        preset_id: (this.presetSelect.value as JwstPresetId) || undefined,
        redshift,
        dust_law: dustLaw,
        apply_dust_correction: applyDust,
        fluxes: parsed.fluxes,
      };
    }

    if (!this.result) {
      this.setColdLoadingSkeletons(true);
    }

    const controller = new AbortController();
    this.analyzeAbort = controller;
    try {
      const resp = await fetch(`${API_BASE}/api/jwst-nebular/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (gen !== this.runGeneration || this.destroyed || !this.openState || controller.signal.aborted) return;
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => null);
        throw new Error(extractHttpError(errBody, resp.status, resp.statusText));
      }
      const json: unknown = await resp.json();
      if (gen !== this.runGeneration || this.destroyed || !this.openState || controller.signal.aborted) return;
      if (!isValidAnalysisResult(json)) {
        throw new Error('Invalid nebular diagnostic payload');
      }
      this.result = json;
      this.setColdLoadingSkeletons(false);
      this.renderCards();
      this.renderCanvas();
    } catch (err) {
      if (
        gen !== this.runGeneration ||
        this.destroyed ||
        !this.openState ||
        controller.signal.aborted ||
        isAbortError(err)
      ) {
        return;
      }
      this.setColdLoadingSkeletons(false);
      this.showError(err instanceof Error ? err.message : String(err));
    } finally {
      if (this.analyzeAbort === controller) {
        this.analyzeAbort = null;
      }
    }
  }

  private showError(msg: string | null): void {
    if (!msg) {
      this.errorEl.style.display = 'none';
      this.errorEl.textContent = '';
    } else {
      this.errorEl.style.display = 'block';
      this.errorEl.textContent = msg;
    }
  }

  private renderCards(): void {
    const r = this.result;
    if (!r) return;
    const d = r.diagnostics;
    const te = r.direct_te;
    const sl = r.strong_line;

    const noteHtml = d.highz_jwst_note
      ? `<div class="jwst-neb-note">${escapeHtml(d.highz_jwst_note)}</div>`
      : '';

    this.cardsEl.innerHTML = `
      <div class="jwst-neb-card">
        <div class="jwst-neb-card-title">Diagnostic Classification</div>
        <div class="jwst-neb-kv"><span class="k">BPT [N II]</span><span class="v">${escapeHtml(fmtClass(d.bpt_nii_class))}</span></div>
        <div class="jwst-neb-kv"><span class="k">VO87 [S II]</span><span class="v">${escapeHtml(fmtClass(d.vo87_sii_class))}</span></div>
        <div class="jwst-neb-kv"><span class="k">VO87 [O I]</span><span class="v">${escapeHtml(fmtClass(d.vo87_oi_class))}</span></div>
        <div class="jwst-neb-kv"><span class="k">WHAN</span><span class="v">${escapeHtml(fmtClass(d.whan_class))}</span></div>
        ${noteHtml}
      </div>
      <div class="jwst-neb-card">
        <div class="jwst-neb-card-title">Balmer Dust Extinction</div>
        <div class="jwst-neb-kv"><span class="k">Hα / Hβ (obs)</span><span class="v">${fmtNum(r.dust.observed_ha_hb, 3)}</span></div>
        <div class="jwst-neb-kv"><span class="k">E(B−V)</span><span class="v">${fmtNum(r.dust.e_b_minus_v, 3)} mag</span></div>
        <div class="jwst-neb-kv"><span class="k">A<sub>V</sub> (R<sub>V</sub> = ${fmtNum(r.dust.r_v, 2)})</span><span class="v">${fmtNum(r.dust.a_v_mag, 3)} mag</span></div>
        <div class="jwst-neb-kv"><span class="k">Dereddening</span><span class="v">${r.dust.applied ? 'Applied' : 'Off'}</span></div>
      </div>
      <div class="jwst-neb-card">
        <div class="jwst-neb-card-title">Direct T<sub>e</sub> &amp; Electron Density n<sub>e</sub></div>
        <div class="jwst-neb-kv"><span class="k">T<sub>e</sub>([O III])</span><span class="v">${te && Number.isFinite(te.te_oiii_k) ? `${Math.round(te.te_oiii_k).toLocaleString()} K` : 'No λ4363'}</span></div>
        <div class="jwst-neb-kv"><span class="k">12 + log<sub>10</sub>(O/H)<sub>direct</sub></span><span class="v">${te ? `${fmtNum(te.direct_12_plus_log_oh, 3)} (${fmtNum(te.z_over_zsun, 2)} Z<sub>⊙</sub>)` : 'N/A'}</span></div>
        <div class="jwst-neb-kv"><span class="k">n<sub>e</sub>([S II])</span><span class="v">${r.ne_sii && Number.isFinite(r.ne_sii.ne_cm3) ? `${Math.round(r.ne_sii.ne_cm3)} cm<sup>−3</sup>` : 'N/A'}</span></div>
        <div class="jwst-neb-kv"><span class="k">n<sub>e</sub>([O II])</span><span class="v">${r.ne_oii && Number.isFinite(r.ne_oii.ne_cm3) ? `${Math.round(r.ne_oii.ne_cm3)} cm<sup>−3</sup>` : 'N/A'}</span></div>
      </div>
      <div class="jwst-neb-card">
        <div class="jwst-neb-card-title">Strong-Line Metallicity &amp; Ionization</div>
        <div class="jwst-neb-kv"><span class="k">O3N2 (PP04 / Marino+13)</span><span class="v">${fmtNum(sl.oh_o3n2_pp04, 2)} / ${fmtNum(sl.oh_o3n2_marino13, 2)}</span></div>
        <div class="jwst-neb-kv"><span class="k">N2 (PP04 linear)</span><span class="v">${fmtNum(sl.oh_n2_pp04_linear, 2)}</span></div>
        <div class="jwst-neb-kv"><span class="k">R<sub>23</sub> (Sanders+24)</span><span class="v">${fmtNum(sl.oh_r23_sanders24, 2)}</span></div>
        <div class="jwst-neb-kv"><span class="k">log<sub>10</sub> U (from O<sub>32</sub>)</span><span class="v">${fmtNum(sl.log_u_o32, 2, true)}</span></div>
      </div>
    `;
  }

  private renderCanvas(): void {
    if (!this.canvas) return;
    const r = this.result;
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    const rawW = rect && Number.isFinite(rect.width) ? rect.width : 640;
    const rawH = rect && Number.isFinite(rect.height) ? rect.height : 360;
    const width = Math.max(320, Math.floor(rawW));
    const height = Math.max(240, Math.floor(rawH));
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
    this.canvas.width = Math.floor(width * dpr);
    this.canvas.height = Math.floor(height * dpr);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = document.documentElement.dataset.theme === 'light';
    const bg = isLight ? '#f8fafc' : '#0b1220';
    const gridColor = isLight ? 'rgba(15, 23, 42, 0.10)' : 'rgba(148, 163, 184, 0.14)';
    const axisColor = isLight ? '#334155' : '#94a3b8';
    const textColor = isLight ? '#0f172a' : '#e2e8f0';
    const keColor = isLight ? '#dc2626' : '#f87171';
    const kaColor = isLight ? '#2563eb' : '#60a5fa';
    const jwstColor = isLight ? '#7c3aed' : '#c084fc';
    const divColor = isLight ? '#d97706' : '#fbbf24';
    const targetColor = isLight ? '#059669' : '#34d399';
    const benchColor = isLight ? '#475569' : '#94a3b8';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    if (!r) return;

    const pad = { l: 58, r: 22, t: 28, b: 46 };
    const pw = width - pad.l - pad.r;
    const ph = height - pad.t - pad.b;

    let xMin = -2.0;
    let xMax = 0.6;
    let yMin = -1.2;
    let yMax = 1.4;
    let xLabel = 'log₁₀([N II] λ6584 / Hα)';
    let yLabel = 'log₁₀([O III] λ5007 / Hβ)';
    let title = 'Classic BPT ([N II]) Diagram';

    if (this.activeTab === 'vo87_sii') {
      xMin = -1.6;
      xMax = 0.6;
      xLabel = 'log₁₀([S II] λλ6716,6731 / Hα)';
      title = 'VO87 [S II] Diagram';
    } else if (this.activeTab === 'vo87_oi') {
      xMin = -2.4;
      xMax = 0.1;
      xLabel = 'log₁₀([O I] λ6300 / Hα)';
      title = 'VO87 [O I] Diagram';
    } else if (this.activeTab === 'whan') {
      xMin = -2.0;
      xMax = 0.6;
      yMin = -0.8;
      yMax = 3.2;
      xLabel = 'log₁₀([N II] λ6584 / Hα)';
      yLabel = 'log₁₀(EW(Hα) / Å)';
      title = 'WHAN Diagram (Cid Fernandes+11)';
    }
    this.canvas.setAttribute('aria-label', title);

    const sx = (x: number) => pad.l + ((x - xMin) / (xMax - xMin)) * pw;
    const sy = (y: number) => pad.t + (1 - (y - yMin) / (yMax - yMin)) * ph;

    // Grid & ticks
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = axisColor;

    const xStep = 0.5;
    for (let xv = Math.ceil(xMin / xStep) * xStep; xv <= xMax + 1e-6; xv += xStep) {
      const px = sx(xv);
      ctx.beginPath();
      ctx.moveTo(px, pad.t);
      ctx.lineTo(px, pad.t + ph);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(xv.toFixed(1), px, pad.t + ph + 16);
    }

    const yStep = 0.5;
    for (let yv = Math.ceil(yMin / yStep) * yStep; yv <= yMax + 1e-6; yv += yStep) {
      const py = sy(yv);
      ctx.beginPath();
      ctx.moveTo(pad.l, py);
      ctx.lineTo(pad.l + pw, py);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(yv.toFixed(1), pad.l - 8, py + 4);
    }

    // Plot border
    ctx.strokeStyle = axisColor;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    // Clip curves to plot region
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    const drawCurve = (pts: CurvePoint[] | undefined, color: string, dash: number[] = []) => {
      if (!Array.isArray(pts) || pts.length < 2) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const p of pts) {
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
          started = false;
          continue;
        }
        const px = sx(p.x);
        const py = sy(p.y);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    if (this.activeTab === 'bpt_nii') {
      drawCurve(r.curves.bpt_nii_ke01, keColor);
      drawCurve(r.curves.bpt_nii_ka03, kaColor, [6, 4]);
      drawCurve(r.curves.bpt_nii_highz_jwst, jwstColor, [3, 4]);
      drawCurve(r.curves.bpt_nii_schawinski07, divColor, [4, 4]);
    } else if (this.activeTab === 'vo87_sii') {
      drawCurve(r.curves.vo87_sii_ke01, keColor);
      drawCurve(r.curves.vo87_sii_ke06_sy_liner, divColor, [5, 4]);
    } else if (this.activeTab === 'vo87_oi') {
      drawCurve(r.curves.vo87_oi_ke01, keColor);
      drawCurve(r.curves.vo87_oi_ke06_sy_liner, divColor, [5, 4]);
    } else if (this.activeTab === 'whan') {
      // Horizontal lines: EW = 0.5, 3.0, 6.0 A
      const y05 = Math.log10(0.5);
      const y3 = Math.log10(3.0);
      const y6 = Math.log10(6.0);
      drawCurve([{ x: xMin, y: y05 }, { x: xMax, y: y05 }], axisColor, [4, 4]);
      drawCurve([{ x: xMin, y: y3 }, { x: xMax, y: y3 }], kaColor);
      drawCurve([{ x: -0.4, y: y6 }, { x: xMax, y: y6 }], divColor, [5, 4]);
      drawCurve([{ x: -0.4, y: y3 }, { x: -0.4, y: yMax }], keColor);

      ctx.fillStyle = axisColor;
      ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('SF', sx(-1.85), sy(2.3));
      ctx.fillText('sAGN', sx(-0.3), sy(2.3));
      ctx.fillText('wAGN', sx(-0.3), sy(0.62));
      ctx.fillText('RG (Retired)', sx(-1.85), sy(0.05));
      ctx.fillText('PG (Passive)', sx(-1.85), sy(-0.55));
    }

    // Plot curated benchmarks
    for (const b of Array.isArray(r.benchmarks) ? r.benchmarks : []) {
      if (!b || typeof b !== 'object') continue;
      let bx: number | null = b.log_nii_ha;
      let by: number | null = b.log_oiii_hb;
      if (this.activeTab === 'vo87_sii') bx = b.log_sii_ha;
      else if (this.activeTab === 'vo87_oi') bx = b.log_oi_ha;
      else if (this.activeTab === 'whan') by = b.log_ew_halpha;
      if (bx === null || by === null || !Number.isFinite(bx) || !Number.isFinite(by)) continue;

      const px = sx(bx);
      const py = sy(by);
      const zVal = Number.isFinite(b.redshift) ? b.redshift : 0;
      ctx.beginPath();
      ctx.arc(px, py, zVal > 4 ? 4.5 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = zVal > 4 ? jwstColor : benchColor;
      ctx.fill();
    }

    // Plot active target marker
    let tx: number | null = r.diagnostics.log_nii_ha;
    let ty: number | null = r.diagnostics.log_oiii_hb;
    if (this.activeTab === 'vo87_sii') tx = r.diagnostics.log_sii_ha;
    else if (this.activeTab === 'vo87_oi') tx = r.diagnostics.log_oi_ha;
    else if (this.activeTab === 'whan') ty = r.diagnostics.log_ew_halpha;

    if (tx !== null && ty !== null && Number.isFinite(tx) && Number.isFinite(ty)) {
      const px = sx(tx);
      const py = sy(ty);
      ctx.strokeStyle = targetColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px - 10, py);
      ctx.lineTo(px + 10, py);
      ctx.moveTo(px, py - 10);
      ctx.lineTo(px, py + 10);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(px, py, 6, 0, Math.PI * 2);
      ctx.fillStyle = targetColor;
      ctx.fill();
      ctx.strokeStyle = bg;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();

    // Title & axis labels
    ctx.fillStyle = textColor;
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(title, pad.l, 18);

    ctx.textAlign = 'center';
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillText(xLabel, pad.l + pw / 2, height - 10);

    ctx.save();
    ctx.translate(16, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(yLabel, 0, 0);
    ctx.restore();

    // Compact legend top-right
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'right';
    if (this.activeTab === 'bpt_nii') {
      ctx.fillStyle = keColor;
      ctx.fillText('Ke01', width - 26, 18);
      ctx.fillStyle = kaColor;
      ctx.fillText('Ka03', width - 62, 18);
      ctx.fillStyle = jwstColor;
      ctx.fillText('JWST z > 4', width - 102, 18);
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.close({ silent: true });
    this._unbindRovingTablists();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.unbindBackdropClick?.();
    this.unbindBackdropClick = null;
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = null;
    this.result = null;
    this.presets = [];
    this.el.remove();
  }
}
