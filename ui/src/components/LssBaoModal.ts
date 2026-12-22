import '../styles/lss-bao-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { safeFixed } from '../utils/safeFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile, sanitizeExportFilename } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type LssBaoTabId = 'pk' | 'rsd' | 'bao' | 'hmf';
export type LssPresetId =
  | 'planck18_tng300'
  | 'desi_y1_w0wa'
  | 'simba_agn_jets'
  | 'euclid_z1'
  | 'flamingo_cluster';
export type BaryonModelId =
  | 'dmo'
  | 'tng300'
  | 'simba_agn_jets'
  | 'flamingo_fiducial'
  | 'flamingo_strong_agn';

interface LssPresetSpec {
  id: LssPresetId;
  name: string;
  survey: string;
  baryon_model: BaryonModelId;
  h: number;
  omega_m: number;
  omega_b: number;
  omega_k: number;
  sigma8: number;
  n_s: number;
  w0: number;
  wa: number;
  z: number;
  bias_b1: number;
  sigma_v_kms: number;
  sigma_nl_bao_hmpc: number;
  summary: string;
  citation: string;
}

interface BaryonModelSpec {
  id: BaryonModelId;
  label: string;
  suite: string;
  s_bary_k1_z0: number;
  s_bary_min_z0: number;
  k_min_hmpc: number;
  description: string;
  citation: string;
}

interface PkPoint {
  k_hmpc: number;
  p_lin: number;
  p_nw: number;
  p_nl_dmo: number;
  p_hydro: number;
  s_bary_active: number;
  s_bary_tng300: number;
  s_bary_simba: number;
  s_bary_flamingo_fid: number;
  s_bary_flamingo_strong: number;
  p0_rsd: number;
  p2_rsd: number;
  p4_rsd: number;
  t_bao: number;
  t_nw: number;
}

interface XiPoint {
  r_hmpc: number;
  xi_bao: number;
  xi_nw: number;
  r2_xi_bao: number;
  r2_xi_nw: number;
  r2_xi_gal: number;
}

interface GrowthCurvePoint {
  z: number;
  d_z: number;
  f_z: number;
  fsigma8: number;
  dm_over_rd: number;
  dh_over_rd: number;
  dv_over_rd: number;
  h_z_kms_mpc: number;
}

interface HmfPoint {
  log10_m_hmsun: number;
  m_hmsun: number;
  r_lagrangian_hmpc: number;
  sigma_m_z: number;
  nu_z: number;
  dn_dlog10m_z: number;
  dn_dlog10m_z0: number;
  n_gt_m_z: number;
  n_survey_10gpc3: number;
  bias_tinker10_z: number;
  bias_tinker10_z0: number;
}

interface LssBaoResult {
  preset_id: string;
  preset_name: string;
  survey: string;
  baryon_model_id: BaryonModelId;
  baryon_model_label: string;
  h: number;
  omega_m: number;
  omega_b: number;
  omega_k: number;
  omega_de: number;
  sigma8: number;
  s8_param: number;
  n_s: number;
  w0: number;
  wa: number;
  z: number;
  bias_b1: number;
  sigma_v_kms: number;
  sigma_p_hmpc: number;
  sigma_nl_bao_hmpc: number;
  r_d_mpc: number;
  r_d_hmpc: number;
  z_eq: number;
  z_drag: number;
  k_eq_hmpc: number;
  k_silk_hmpc: number;
  h_z_kms_mpc: number;
  e_z: number;
  d_c_mpc: number;
  d_m_mpc: number;
  d_h_mpc: number;
  d_a_mpc: number;
  d_l_mpc: number;
  d_v_mpc: number;
  dm_over_rd: number;
  dh_over_rd: number;
  dv_over_rd: number;
  growth_d_z: number;
  growth_f_z: number;
  growth_gamma_eff: number;
  sigma8_z: number;
  fsigma8_z: number;
  sigma8_check: number;
  alpha_perp: number;
  alpha_parallel: number;
  alpha_iso: number;
  f_ap: number;
  r_bao_peak_hmpc: number;
  xi_bao_peak_r2: number;
  xi_nw_at_peak_r2: number;
  s_bary_k1: number;
  s_bary_min: number;
  k_s_bary_min_hmpc: number;
  k_nl_hmpc: number;
  chi2_desi_bao: number;
  ndof_desi_bao: number;
  chi2_fsigma8: number;
  ndof_fsigma8: number;
  pk_spectrum: PkPoint[];
  rsd_grid_size: number;
  rsd_k_max_hmpc: number;
  rsd_k_axes_hmpc: number[];
  rsd_2d_pk: number[];
  rsd_2d_log10_pk: number[];
  xi_profile: XiPoint[];
  growth_curve: GrowthCurvePoint[];
  hmf_curve: HmfPoint[];
  elapsed_ms: number;
}

interface DesiBaoPoint {
  tracer: string;
  z_eff: number;
  dm_over_rd: number | null;
  dm_over_rd_err: number | null;
  dh_over_rd: number | null;
  dh_over_rd_err: number | null;
  dv_over_rd: number | null;
  dv_over_rd_err: number | null;
  citation: string;
}

interface Fsigma8BenchmarkPoint {
  survey: string;
  tracer: string;
  z_eff: number;
  fsigma8: number;
  err: number;
  citation: string;
}

interface LssBenchmarksBundle {
  presets: LssPresetSpec[];
  baryon_models: BaryonModelSpec[];
  desi_bao_points: DesiBaoPoint[];
  fsigma8_points: Fsigma8BenchmarkPoint[];
  planck18_rd_mpc: number;
  planck18_rd_err_mpc: number;
}

export interface LssBaoModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}
/** Perceptually uniform cosmology plasma-viridis ramp for 2D RSD P(k_perp, k_par). */
function rsdHeatmapRgb(tRaw: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, tRaw));
  const stops: Array<[number, number, number, number]> = [
    [0.0, 12, 16, 36],
    [0.22, 46, 26, 102],
    [0.45, 118, 42, 131],
    [0.65, 198, 72, 92],
    [0.82, 241, 146, 52],
    [0.94, 252, 214, 104],
    [1.0, 255, 251, 216],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, r0, g0, b0] = stops[i];
    const [t1, r1, g1, b1] = stops[i + 1];
    if (t <= t1) {
      const u = (t - t0) / Math.max(1e-6, t1 - t0);
      return [
        Math.round(r0 + u * (r1 - r0)),
        Math.round(g0 + u * (g1 - g0)),
        Math.round(b0 + u * (b1 - b0)),
      ];
    }
  }
  return [255, 251, 216];
}

function fmtSci(v: number, digits = 2): string {
  if (!Number.isFinite(v) || v <= 0) return '0';
  const safeDigits = Number.isInteger(digits) && digits >= 0 ? Math.min(digits, 8) : 2;
  const exp = Math.floor(Math.log10(Math.abs(v)));
  if (!Number.isFinite(exp)) return '0';
  if (exp >= -2 && exp <= 3) return v.toFixed(safeDigits);
  const mant = v / Math.pow(10, exp);
  if (!Number.isFinite(mant)) return '0';
  const sign = exp < 0 ? '−' : '';
  return `${mant.toFixed(1)} × 10<sup>${sign}${Math.abs(exp)}</sup>`;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function safeRoundText(value: unknown, fallback = '—'): string {
  return isFiniteNum(value) ? String(Math.round(value)) : fallback;
}

function safeIntText(value: unknown, fallback = '—'): string {
  return isFiniteNum(value) ? String(Math.trunc(value)) : fallback;
}

function formatErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Unexpected error';
  return cleaned.length > 220 ? `${cleaned.slice(0, 217)}...` : cleaned;
}

async function readHttpError(resp: Response): Promise<string> {
  const fallback = `HTTP ${resp.status}`;
  if (typeof resp.text !== 'function') return fallback;
  try {
    const cleaned = (await resp.text()).replace(/\s+/g, ' ').trim();
    if (!cleaned) return fallback;
    const clipped = cleaned.length > 180 ? `${cleaned.slice(0, 177)}...` : cleaned;
    return `${fallback}: ${clipped}`;
  } catch {
    return fallback;
  }
}

const MAX_RSD_GRID_SIZE = 512;
const LSS_TAB_IDS = new Set<LssBaoTabId>(['pk', 'rsd', 'bao', 'hmf']);
const BARYON_MODEL_IDS = new Set<BaryonModelId>([
  'dmo',
  'tng300',
  'simba_agn_jets',
  'flamingo_fiducial',
  'flamingo_strong_agn',
]);
const EXPORT_FORMATS = new Set<'csv' | 'latex' | 'bibtex'>(['csv', 'latex', 'bibtex']);
const SLIDER_BOUNDS = {
  h: { min: 0.55, max: 0.8, fallback: 0.6736 },
  om: { min: 0.2, max: 0.45, fallback: 0.3153 },
  ob: { min: 0.03, max: 0.065, fallback: 0.0493 },
  s8: { min: 0.65, max: 0.98, fallback: 0.8111 },
  w0: { min: -1.4, max: -0.5, fallback: -1.0 },
  wa: { min: -1.8, max: 0.8, fallback: 0.0 },
  z: { min: 0.0, max: 2.4, fallback: 0.51 },
  b1: { min: 0.8, max: 3.2, fallback: 2.0 },
  sv: { min: 100, max: 750, fallback: 350 },
} as const;

const PRESET_LOCAL_DEFAULTS: Record<
  LssPresetId,
  {
    baryon: BaryonModelId;
    h: number;
    om: number;
    ob: number;
    s8: number;
    w0: number;
    wa: number;
    z: number;
    b1: number;
    sv: number;
  }
> = {
  planck18_tng300: {
    baryon: 'tng300',
    h: 0.6736,
    om: 0.3153,
    ob: 0.0493,
    s8: 0.8111,
    w0: -1.0,
    wa: 0.0,
    z: 0.51,
    b1: 2.0,
    sv: 350,
  },
  desi_y1_w0wa: {
    baryon: 'dmo',
    h: 0.678,
    om: 0.308,
    ob: 0.049,
    s8: 0.806,
    w0: -0.72,
    wa: -1.05,
    z: 0.706,
    b1: 2.05,
    sv: 380,
  },
  simba_agn_jets: {
    baryon: 'simba_agn_jets',
    h: 0.68,
    om: 0.3,
    ob: 0.048,
    s8: 0.82,
    w0: -1.0,
    wa: 0.0,
    z: 0.5,
    b1: 1.95,
    sv: 360,
  },
  euclid_z1: {
    baryon: 'flamingo_fiducial',
    h: 0.6736,
    om: 0.3153,
    ob: 0.0493,
    s8: 0.8111,
    w0: -1.0,
    wa: 0.0,
    z: 1.0,
    b1: 1.46,
    sv: 320,
  },
  flamingo_cluster: {
    baryon: 'flamingo_strong_agn',
    h: 0.681,
    om: 0.306,
    ob: 0.0486,
    s8: 0.807,
    w0: -1.0,
    wa: 0.0,
    z: 0.3,
    b1: 2.25,
    sv: 460,
  },
};

const PRESET_IDS = new Set<LssPresetId>(
  Object.keys(PRESET_LOCAL_DEFAULTS) as LssPresetId[],
);

export class LssBaoModal {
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
  private unbindBackdrop: (() => void) | null = null;
  private redrawRafId: number | null = null;
  private destroyed = false;
  readonly el: HTMLElement;
  private openFlag = false;
  private activeTab: LssBaoTabId = 'pk';

  private preset: LssPresetId = 'planck18_tng300';
  private baryonModel: BaryonModelId = 'tng300';
  private hParam = 0.6736;
  private omegaM = 0.3153;
  private omegaB = 0.0493;
  private sigma8 = 0.8111;
  private w0 = -1.0;
  private wa = 0.0;
  private z = 0.51;
  private biasB1 = 2.0;
  private sigmaVKms = 350;

  private showNoWiggle = true;
  private showEuclidBand = true;
  private showZ0Ref = true;

  private data: LssBaoResult | null = null;
  private benchmarks: LssBenchmarksBundle | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private baryonSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;
  private baryonTableBodyEl!: HTMLElement;
  private rsdTableBodyEl!: HTMLElement;
  private desiTableBodyEl!: HTMLElement;
  private hmfTableBodyEl!: HTMLElement;

  private pkCanvas!: HTMLCanvasElement;
  private sbaryCanvas!: HTMLCanvasElement;
  private rsd2dCanvas!: HTMLCanvasElement;
  private rsdMultCanvas!: HTMLCanvasElement;
  private xiCanvas!: HTMLCanvasElement;
  private fs8Canvas!: HTMLCanvasElement;
  private hmfCanvas!: HTMLCanvasElement;
  private biasCanvas!: HTMLCanvasElement;

  private resizeObserver: ResizeObserver | null = null;
  private abortCtrl: AbortController | null = null;
  private benchAbortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private benchSeq = 0;
  private needsRefresh = false;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: LssBaoModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop lss-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.destroyed && this.openFlag && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.redrawActiveTab();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  private cancelRedrawRaf(): void {
    if (this.redrawRafId != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.redrawRafId);
    }
    this.redrawRafId = null;
  }

  private scheduleRedraw(): void {
    if (this.destroyed || !this.openFlag) return;
    this.cancelRedrawRaf();
    if (typeof requestAnimationFrame === 'function') {
      this.redrawRafId = requestAnimationFrame(() => {
        this.redrawRafId = null;
        if (!this.destroyed && this.openFlag) {
          this.redrawActiveTab();
        }
      });
    } else {
      this.redrawActiveTab();
    }
  }

  open(tab?: LssBaoTabId): void {
    if (this.destroyed) return;
    if (tab && LSS_TAB_IDS.has(tab)) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    uisfx.play('popover-open');
    this.attachResizeObserver();
    this.syncTabButtons();
    if (this.needsRefresh || !this.data || !this.benchmarks) {
      this.needsRefresh = false;
      void this.refreshAll(!this.benchmarks);
    } else {
      this.scheduleRedraw();
    }
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.cancelRedrawRaf();
    if (!this.openFlag) {
      this.el?.setAttribute('aria-hidden', 'true');
      return;
    }
    this.openFlag = false;
    this.cancelPendingRequests(true);
    this.detachResizeObserver();
    this.el?.classList.remove('open');
    this.el?.setAttribute('aria-hidden', 'true');
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts?.onClose?.();
  }

  destroy(): void {
    this.destroyed = true;
    this._unbindRovingTablists();
    this.cancelRedrawRaf();
    this.openFlag = false;
    this.cancelPendingRequests(true);
    this.detachResizeObserver();
    this.unbindBackdrop?.();
    this.unbindBackdrop = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el?.setAttribute('aria-hidden', 'true');
    if (typeof this.el?.remove === 'function') {
      this.el.remove();
    }
  }

  dispose(): void {
    this.destroy();
  }

  private cancelPendingRequests(markDirty = false): void {
    const hadPending =
      this.fetchTimer !== null ||
      this.abortCtrl !== null ||
      this.benchAbortCtrl !== null;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.benchAbortCtrl?.abort();
    this.benchAbortCtrl = null;
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.reqSeq += 1;
    this.benchSeq = (this.benchSeq ?? 0) + 1;
    if (hadPending && markDirty) {
      this.needsRefresh = true;
    }
  }

  private attachResizeObserver(): void {
    if (this.destroyed || this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    const card = this.el?.querySelector?.('.lss-card');
    if (!card) return;
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed && this.openFlag && this.data) {
        this.redrawActiveTab();
      }
    });
    this.resizeObserver.observe(card);
  }

  private detachResizeObserver(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="lss-card" role="dialog" aria-modal="true" aria-labelledby="lss-bao-modal-title" tabindex="-1">
        <header class="lss-header">
          <div class="lss-header-left">
            <span class="lss-header-icon" aria-hidden="true">${iconSvg('morph-web', 14)}</span>
            <h2 id="lss-bao-modal-title" class="lss-title">Large-Scale Structure, BAO &amp; RSD Observatory</h2>
            <span class="lss-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="lss-header-controls">
            <label class="lss-select-wrap" data-tip-title="Cosmology &amp; Survey Preset" data-tip="Load calibrated Planck 2018, DESI Y1 w0waCDM, SIMBA AGN-Jets, Euclid z=1, or FLAMINGO cluster parameters.">
              <span class="lss-ctrl-label">Preset</span>
              <select class="lss-select" data-slot="preset-select" data-cursor="pointer" aria-label="Cosmology Preset">
                <option value="planck18_tng300">Planck18 + TNG300</option>
                <option value="desi_y1_w0wa">DESI Y1 w0waCDM</option>
                <option value="simba_agn_jets">SIMBA AGN-Jets</option>
                <option value="euclid_z1">Euclid z = 1.0</option>
                <option value="flamingo_cluster">FLAMINGO Strong AGN</option>
              </select>
            </label>
            <label class="lss-select-wrap" data-tip-title="Hydrodynamical Baryonic Feedback Model" data-tip="Select baryonic suppression ratio P(hydro) / P(DMO) calibrated to cosmological hydro suites.">
              <span class="lss-ctrl-label">Baryons</span>
              <select class="lss-select" data-slot="baryon-select" data-cursor="pointer" aria-label="Baryonic Feedback Model">
                <option value="tng300">IllustrisTNG TNG300</option>
                <option value="dmo">DMO / Planck18</option>
                <option value="simba_agn_jets">SIMBA AGN-Jets</option>
                <option value="flamingo_fiducial">FLAMINGO-fiducial</option>
                <option value="flamingo_strong_agn">FLAMINGO-Strong-AGN</option>
              </select>
            </label>
            <button type="button" class="lss-btn" data-action="export-csv" data-cursor="pointer" data-tip-title="Export Matter P(k) &amp; RSD CSV" data-tip="Download RFC-4180 CSV of linear, nonlinear, hydro P(k), baryonic suppression, and RSD multipoles.">CSV</button>
            <button type="button" class="lss-btn" data-action="export-latex" data-cursor="pointer" data-tip-title="Export ApJ LaTeX Table" data-tip="Download AASTeX deluxetable* summarizing sound horizon, BAO distance ratios, AP dilations, fσ₈, and chi-squared.">ApJ TeX</button>
            <button type="button" class="lss-btn" data-action="export-bibtex" data-cursor="pointer" data-tip-title="Export ADS BibTeX" data-tip="Download verified ADS BibTeX references (Eisenstein &amp; Hu 1998, Kaiser 1987, Tinker+08/10, Planck18, DESI Y1, TNG300, SIMBA, FLAMINGO).">BibTeX</button>
            <button type="button" class="lss-close-btn" data-action="close" data-cursor="pointer" aria-label="Close Large-Scale Structure Observatory">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="lss-tabs" role="tablist" aria-label="Large-Scale Structure Observatory Views">
          <button type="button" id="lss-tab-pk" class="lss-tab-btn active" role="tab" tabindex="0" aria-selected="true" aria-controls="lss-panel-pk" data-tab="pk" data-cursor="pointer">
            1. Matter <i>P</i>(<i>k</i>) &amp; Baryonic Feedback
          </button>
          <button type="button" id="lss-tab-rsd" class="lss-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="lss-panel-rsd" data-tab="rsd" data-cursor="pointer">
            2. 2D RSD <i>P</i>(<i>k</i><sub>⊥</sub>, <i>k</i><sub>∥</sub>) &amp; Multipoles
          </button>
          <button type="button" id="lss-tab-bao" class="lss-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="lss-panel-bao" data-tab="bao" data-cursor="pointer">
            3. BAO <i>ξ</i>(<i>r</i>) Peak &amp; DESI Y1 <i>f</i><i>σ</i><sub>8</sub>(<i>z</i>)
          </button>
          <button type="button" id="lss-tab-hmf" class="lss-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="lss-panel-hmf" data-tab="hmf" data-cursor="pointer">
            4. Halo Mass Function &amp; Bias
          </button>
        </nav>

        <div class="lss-body">
          <aside class="lss-sidebar" aria-label="Cosmology and Survey Controls">
            <div class="lss-section-head">Cosmology &amp; Dark Energy</div>

            <div class="lss-slider-row">
              <div class="lss-slider-head">
                <span>Hubble Parameter <i>h</i></span>
                <span class="mono" data-val="h">0.6736</span>
              </div>
              <input type="range" data-slider="h" min="0.55" max="0.80" step="0.002" value="0.6736" aria-label="Dimensionless Hubble parameter h" />
            </div>

            <div class="lss-slider-row">
              <div class="lss-slider-head">
                <span>Matter Density Ω<sub>m</sub></span>
                <span class="mono" data-val="om">0.3153</span>
              </div>
              <input type="range" data-slider="om" min="0.20" max="0.45" step="0.002" value="0.3153" aria-label="Total matter density parameter Omega m" />
            </div>

            <div class="lss-slider-row">
              <div class="lss-slider-head">
                <span>Baryon Density Ω<sub>b</sub></span>
                <span class="mono" data-val="ob">0.0493</span>
              </div>
              <input type="range" data-slider="ob" min="0.030" max="0.065" step="0.0005" value="0.0493" aria-label="Baryon density parameter Omega b" />
            </div>

            <div class="lss-slider-row">
              <div class="lss-slider-head">
                <span>Amplitude <i>σ</i><sub>8</sub></span>
                <span class="mono" data-val="s8">0.8111</span>
              </div>
              <input type="range" data-slider="s8" min="0.65" max="0.98" step="0.005" value="0.8111" aria-label="Linear rms fluctuation sigma 8" />
            </div>

            <div class="lss-slider-row">
              <div class="lss-slider-head">
                <span>Dark Energy EoS <i>w</i><sub>0</sub></span>
                <span class="mono" data-val="w0">−1.00</span>
              </div>
              <input type="range" data-slider="w0" min="-1.40" max="-0.50" step="0.02" value="-1.00" aria-label="Dark energy equation of state w0" />
            </div>

            <div class="lss-slider-row">
              <div class="lss-slider-head">
                <span>EoS Evolution <i>w</i><sub>a</sub></span>
                <span class="mono" data-val="wa">0.00</span>
              </div>
              <input type="range" data-slider="wa" min="-1.80" max="0.80" step="0.05" value="0.00" aria-label="Dark energy equation of state evolution wa" />
            </div>

            <div class="lss-section-head">Survey Redshift &amp; RSD</div>

            <div class="lss-slider-row">
              <div class="lss-slider-head">
                <span>Survey Redshift <i>z</i></span>
                <span class="mono" data-val="z">0.510</span>
              </div>
              <input type="range" data-slider="z" min="0.00" max="2.40" step="0.02" value="0.51" aria-label="Observing redshift z" />
            </div>

            <div class="lss-slider-row">
              <div class="lss-slider-head">
                <span>Galaxy Bias <i>b</i><sub>1</sub></span>
                <span class="mono" data-val="b1">2.00</span>
              </div>
              <input type="range" data-slider="b1" min="0.80" max="3.20" step="0.05" value="2.00" aria-label="Linear galaxy bias b1" />
            </div>

            <div class="lss-slider-row">
              <div class="lss-slider-head">
                <span>FoG Dispersion <i>σ</i><sub>v</sub></span>
                <span class="mono" data-val="sv">350 km/s</span>
              </div>
              <input type="range" data-slider="sv" min="100" max="750" step="10" value="350" aria-label="Pairwise velocity dispersion sigma v in km per second" />
            </div>

            <div class="lss-section-head">Overlays</div>
            <div class="lss-toggles">
              <label class="lss-check">
                <input type="checkbox" data-toggle="no-wiggle" checked />
                <span>EH98 No-Wiggle Baseline</span>
              </label>
              <label class="lss-check">
                <input type="checkbox" data-toggle="euclid-band" checked />
                <span>Euclid / Rubin Weak-Lensing <i>k</i>-Band</span>
              </label>
              <label class="lss-check">
                <input type="checkbox" data-toggle="z0-ref" checked />
                <span><i>z</i> = 0 Reference (HMF &amp; Bias)</span>
              </label>
            </div>

            <div class="lss-physics-box">
              <div class="lss-physics-title">Cosmology &amp; RSD Equations</div>
              <div class="lss-physics-line"><i>r</i><sub>d</sub> = ∫ <i>c</i><sub>s</sub>(<i>z</i>) / <i>H</i>(<i>z</i>) d<i>z</i> (drag epoch)</div>
              <div class="lss-physics-line"><i>P</i><sub>s</sub>(<i>k</i>, <i>μ</i>) = (<i>b</i><sub>1</sub> + <i>fμ</i><sup>2</sup>)<sup>2</sup> (1 + <i>k</i><sup>2</sup><i>μ</i><sup>2</sup><i>σ</i><sub>p</sub><sup>2</sup>/2)<sup>−1</sup> <i>P</i>(<i>k</i>)</div>
              <div class="lss-physics-line"><i>α</i><sub>⊥</sub> = (<i>D</i><sub>M</sub>/<i>r</i><sub>d</sub>) / (<i>D</i><sub>M</sub>/<i>r</i><sub>d</sub>)<sub>fid</sub>, <i>α</i><sub>∥</sub> = (<i>D</i><sub>H</sub>/<i>r</i><sub>d</sub>) / (<i>D</i><sub>H</sub>/<i>r</i><sub>d</sub>)<sub>fid</sub></div>
            </div>
          </aside>

          <main class="lss-main">
            <div class="lss-kpi-strip" data-slot="kpi-strip"></div>

            <!-- Tab 1: Matter P(k) & Baryonic Feedback -->
            <section id="lss-panel-pk" class="lss-panel active" role="tabpanel" aria-labelledby="lss-tab-pk" data-panel="pk">
              <div class="lss-dual-grid">
                <div class="lss-canvas-card lss-canvas-tall">
                  <div class="lss-card-head">
                    <span class="lss-card-title">Matter Power Spectrum <i>P</i><sub>lin</sub>(<i>k</i>), <i>P</i><sub>NL</sub>(<i>k</i>) &amp; <i>P</i><sub>hydro</sub>(<i>k</i>)</span>
                    <span class="lss-card-meta mono" data-slot="pk-badge">EH98 + Halofit</span>
                  </div>
                  <div class="lss-canvas-wrap">
                    <canvas role="img" data-canvas="pk" data-cursor="crosshair" aria-label="Lss Bao pk plot"></canvas>
                  </div>
                </div>
                <div class="lss-canvas-card lss-canvas-tall">
                  <div class="lss-card-head">
                    <span class="lss-card-title">Baryonic Suppression <i>S</i><sub>bary</sub>(<i>k</i>) = <i>P</i><sub>hydro</sub>/<i>P</i><sub>DMO</sub></span>
                    <span class="lss-card-meta mono" data-slot="sbary-badge">TNG300, SIMBA, FLAMINGO</span>
                  </div>
                  <div class="lss-canvas-wrap">
                    <canvas role="img" data-canvas="sbary" data-cursor="crosshair" aria-label="Lss Bao sbary plot"></canvas>
                  </div>
                </div>
              </div>

              <div class="lss-table-card">
                <div class="lss-card-head">
                  <span class="lss-card-title">Hydrodynamical Simulation Baryonic Feedback Comparison (Click Row to Activate)</span>
                  <span class="lss-card-meta mono">van Daalen+20, TNG300, SIMBA, FLAMINGO</span>
                </div>
                <div class="lss-table-scroll">
                  <table class="lss-table">
                    <thead>
                      <tr>
                        <th>Hydro Suite / Model</th>
                        <th>Box / Calibration</th>
                        <th><i>S</i><sub>bary</sub>(<i>k</i> = 1 <i>h</i> Mpc<sup>−1</sup>)</th>
                        <th>Max Dip (min <i>S</i><sub>bary</sub>)</th>
                        <th>Dip Scale <i>k</i><sub>dip</sub></th>
                        <th>Feedback Mechanism</th>
                        <th>Reference</th>
                      </tr>
                    </thead>
                    <tbody data-slot="baryon-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>

            <!-- Tab 2: 2D RSD P(k_perp, k_par) & Multipoles -->
            <section id="lss-panel-rsd" class="lss-panel" role="tabpanel" aria-labelledby="lss-tab-rsd" data-panel="rsd" hidden>
              <div class="lss-dual-grid">
                <div class="lss-canvas-card lss-canvas-tall">
                  <div class="lss-card-head">
                    <span class="lss-card-title">2D Redshift-Space Power <i>P</i><sub>s</sub>(<i>k</i><sub>⊥</sub>, <i>k</i><sub>∥</sub>)</span>
                    <span class="lss-card-meta mono" data-slot="rsd2d-badge">Kaiser + FoG</span>
                  </div>
                  <div class="lss-canvas-wrap">
                    <canvas role="img" data-canvas="rsd2d" data-cursor="crosshair" aria-label="Lss Bao rsd2d plot"></canvas>
                  </div>
                </div>
                <div class="lss-canvas-card lss-canvas-tall">
                  <div class="lss-card-head">
                    <span class="lss-card-title">Legendre Multipoles <i>kP</i><sub>0</sub>(<i>k</i>), <i>kP</i><sub>2</sub>(<i>k</i>) &amp; <i>kP</i><sub>4</sub>(<i>k</i>)</span>
                    <span class="lss-card-meta mono" data-slot="rsdmult-badge">Gauss-Legendre</span>
                  </div>
                  <div class="lss-canvas-wrap">
                    <canvas role="img" data-canvas="rsdmult" data-cursor="crosshair" aria-label="Lss Bao rsdmult plot"></canvas>
                  </div>
                </div>
              </div>

              <div class="lss-table-card">
                <div class="lss-card-head">
                  <span class="lss-card-title">Cosmological Distances, Alcock–Paczynski Dilations &amp; RSD Parameters</span>
                  <span class="lss-card-meta mono" data-slot="rsd-table-meta">Planck18 Fiducial</span>
                </div>
                <div class="lss-table-scroll">
                  <table class="lss-table">
                    <thead>
                      <tr>
                        <th>Diagnostic</th>
                        <th>Symbol</th>
                        <th>Value at Active <i>z</i></th>
                        <th>Physical Meaning / Survey Role</th>
                      </tr>
                    </thead>
                    <tbody data-slot="rsd-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>

            <!-- Tab 3: BAO xi(r) Peak & DESI Y1 f*sigma8(z) -->
            <section id="lss-panel-bao" class="lss-panel" role="tabpanel" aria-labelledby="lss-tab-bao" data-panel="bao" hidden>
              <div class="lss-dual-grid">
                <div class="lss-canvas-card lss-canvas-tall">
                  <div class="lss-card-head">
                    <span class="lss-card-title">2-Point Correlation Function <i>r</i><sup>2</sup><i>ξ</i>(<i>r</i>) &amp; BAO Peak</span>
                    <span class="lss-card-meta mono" data-slot="xi-badge">r<sub>BAO</sub> ~ 103 h<sup>−1</sup> Mpc</span>
                  </div>
                  <div class="lss-canvas-wrap">
                    <canvas role="img" data-canvas="xi" data-cursor="crosshair" aria-label="Lss Bao xi plot"></canvas>
                  </div>
                </div>
                <div class="lss-canvas-card lss-canvas-tall">
                  <div class="lss-card-head">
                    <span class="lss-card-title">Linear Growth Rate <i>fσ</i><sub>8</sub>(<i>z</i>) vs. DESI Y1 / BOSS / eBOSS</span>
                    <span class="lss-card-meta mono" data-slot="fs8-badge">Exact Growth ODE</span>
                  </div>
                  <div class="lss-canvas-wrap">
                    <canvas role="img" data-canvas="fs8" data-cursor="crosshair" aria-label="Lss Bao fs8 plot"></canvas>
                  </div>
                </div>
              </div>

              <div class="lss-table-card">
                <div class="lss-card-head">
                  <span class="lss-card-title">DESI Y1 (2024) BAO Standard Ruler Benchmarks (Click Row to Jump to <i>z</i><sub>eff</sub>)</span>
                  <span class="lss-card-meta mono" data-slot="desi-meta">Planck18 r<sub>d</sub> = 147.09 ± 0.26 Mpc</span>
                </div>
                <div class="lss-table-scroll">
                  <table class="lss-table">
                    <thead>
                      <tr>
                        <th>DESI Y1 Tracer</th>
                        <th><i>z</i><sub>eff</sub></th>
                        <th>Obs <i>D</i><sub>M</sub>/<i>r</i><sub>d</sub></th>
                        <th>Model <i>D</i><sub>M</sub>/<i>r</i><sub>d</sub></th>
                        <th>Obs <i>D</i><sub>H</sub>/<i>r</i><sub>d</sub></th>
                        <th>Model <i>D</i><sub>H</sub>/<i>r</i><sub>d</sub></th>
                        <th>Obs <i>D</i><sub>V</sub>/<i>r</i><sub>d</sub></th>
                        <th>Model <i>D</i><sub>V</sub>/<i>r</i><sub>d</sub></th>
                        <th>Residual (<i>σ</i>)</th>
                      </tr>
                    </thead>
                    <tbody data-slot="desi-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>

            <!-- Tab 4: Halo Mass Function & Bias -->
            <section id="lss-panel-hmf" class="lss-panel" role="tabpanel" aria-labelledby="lss-tab-hmf" data-panel="hmf" hidden>
              <div class="lss-dual-grid">
                <div class="lss-canvas-card lss-canvas-tall">
                  <div class="lss-card-head">
                    <span class="lss-card-title">Tinker+08 Halo Mass Function d<i>n</i>/d log<sub>10</sub><i>M</i> (Δ = 200m)</span>
                    <span class="lss-card-meta mono" data-slot="hmf-badge">10<sup>10</sup>–10<sup>16</sup> h<sup>−1</sup> M☉</span>
                  </div>
                  <div class="lss-canvas-wrap">
                    <canvas role="img" data-canvas="hmf" data-cursor="crosshair" aria-label="Lss Bao hmf plot"></canvas>
                  </div>
                </div>
                <div class="lss-canvas-card lss-canvas-tall">
                  <div class="lss-card-head">
                    <span class="lss-card-title">Tinker+10 Large-Scale Halo Bias <i>b</i>(<i>M</i>, <i>z</i>)</span>
                    <span class="lss-card-meta mono" data-slot="bias-badge">Peak Height ν = δ<sub>c</sub>/σ</span>
                  </div>
                  <div class="lss-canvas-wrap">
                    <canvas role="img" data-canvas="bias" data-cursor="crosshair" aria-label="Lss Bao bias plot"></canvas>
                  </div>
                </div>
              </div>

              <div class="lss-table-card">
                <div class="lss-card-head">
                  <span class="lss-card-title">Halo Mass Thresholds, Cluster Counts (10 Gpc<sup>3</sup> Survey) &amp; Large-Scale Bias</span>
                  <span class="lss-card-meta mono" data-slot="hmf-table-meta">Tinker+08 / Tinker+10</span>
                </div>
                <div class="lss-table-scroll">
                  <table class="lss-table">
                    <thead>
                      <tr>
                        <th>Halo Scale</th>
                        <th>log<sub>10</sub>(<i>M</i> / <i>h</i><sup>−1</sup> M☉)</th>
                        <th><i>σ</i>(<i>M</i>, <i>z</i>)</th>
                        <th>Peak Height <i>ν</i></th>
                        <th>d<i>n</i>/d log<sub>10</sub><i>M</i> (<i>h</i><sup>3</sup> Mpc<sup>−3</sup>)</th>
                        <th><i>n</i>(&gt;<i>M</i>) (<i>h</i><sup>3</sup> Mpc<sup>−3</sup>)</th>
                        <th><i>N</i>(&gt;<i>M</i>, 10 Gpc<sup>3</sup>)</th>
                        <th>Bias <i>b</i>(<i>M</i>, <i>z</i>)</th>
                      </tr>
                    </thead>
                    <tbody data-slot="hmf-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]') as HTMLElement;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]') as HTMLSelectElement;
    this.baryonSelect = this.el.querySelector('[data-slot="baryon-select"]') as HTMLSelectElement;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]') as HTMLElement;
    this.baryonTableBodyEl = this.el.querySelector('[data-slot="baryon-table-body"]') as HTMLElement;
    this.rsdTableBodyEl = this.el.querySelector('[data-slot="rsd-table-body"]') as HTMLElement;
    this.desiTableBodyEl = this.el.querySelector('[data-slot="desi-table-body"]') as HTMLElement;
    this.hmfTableBodyEl = this.el.querySelector('[data-slot="hmf-table-body"]') as HTMLElement;

    this.pkCanvas = this.el.querySelector('[data-canvas="pk"]') as HTMLCanvasElement;
    this.sbaryCanvas = this.el.querySelector('[data-canvas="sbary"]') as HTMLCanvasElement;
    this.rsd2dCanvas = this.el.querySelector('[data-canvas="rsd2d"]') as HTMLCanvasElement;
    this.rsdMultCanvas = this.el.querySelector('[data-canvas="rsdmult"]') as HTMLCanvasElement;
    this.xiCanvas = this.el.querySelector('[data-canvas="xi"]') as HTMLCanvasElement;
    this.fs8Canvas = this.el.querySelector('[data-canvas="fs8"]') as HTMLCanvasElement;
    this.hmfCanvas = this.el.querySelector('[data-canvas="hmf"]') as HTMLCanvasElement;
    this.biasCanvas = this.el.querySelector('[data-canvas="bias"]') as HTMLCanvasElement;
  }

  private bindEvents(): void {
    this.unbindBackdrop?.();
    this.unbindBackdrop = bindBackdropClickGuard(this.el, () => this.close());

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => void this.runExport('csv'));
    this.el.querySelector('[data-action="export-latex"]')?.addEventListener('click', () => void this.runExport('latex'));
    this.el.querySelector('[data-action="export-bibtex"]')?.addEventListener('click', () => void this.runExport('bibtex'));

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as LssBaoTabId;
        if (tab && LSS_TAB_IDS.has(tab) && tab !== this.activeTab) {
          this.activeTab = tab;
          this.syncTabButtons();
          uisfx.play('select');
          this.scheduleRedraw();
        }
      });
    });

    this.presetSelect?.addEventListener('change', () => {
      const next = this.presetSelect.value as LssPresetId;
      if (!PRESET_IDS.has(next)) return;
      this.applyPresetDefaults(next);
      this.scheduleFetch(true);
    });

    this.baryonSelect?.addEventListener('change', () => {
      const next = this.baryonSelect.value as BaryonModelId;
      if (!BARYON_MODEL_IDS.has(next)) return;
      this.baryonModel = next;
      this.scheduleFetch(true);
    });

    const bindSlider = (
      key: keyof typeof SLIDER_BOUNDS,
      setter: (v: number) => void,
      fmt: (v: number) => string,
    ): void => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      const label = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (!input || !label) return;
      const bounds = SLIDER_BOUNDS[key];
      input.addEventListener('input', () => {
        const raw = Number(input.value);
        if (!Number.isFinite(raw)) return;
        const v = clampFinite(raw, bounds.min, bounds.max, bounds.fallback);
        setter(v);
        label.textContent = fmt(v);
        this.scheduleFetch(false);
      });
    };

    bindSlider('h', (v) => (this.hParam = v), (v) => v.toFixed(4));
    bindSlider('om', (v) => (this.omegaM = v), (v) => v.toFixed(4));
    bindSlider('ob', (v) => (this.omegaB = v), (v) => v.toFixed(4));
    bindSlider('s8', (v) => (this.sigma8 = v), (v) => v.toFixed(4));
    bindSlider('w0', (v) => (this.w0 = v), (v) => (v < 0 ? `−${Math.abs(v).toFixed(2)}` : v.toFixed(2)));
    bindSlider('wa', (v) => (this.wa = v), (v) => (v < 0 ? `−${Math.abs(v).toFixed(2)}` : `+${v.toFixed(2)}`));
    bindSlider('z', (v) => (this.z = v), (v) => v.toFixed(3));
    bindSlider('b1', (v) => (this.biasB1 = v), (v) => v.toFixed(2));
    bindSlider('sv', (v) => (this.sigmaVKms = v), (v) => `${Math.round(v)} km/s`);

    const bindToggle = (key: string, setter: (checked: boolean) => void): void => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-toggle="${key}"]`);
      if (!input) return;
      input.addEventListener('change', () => {
        setter(input.checked);
        this.redrawActiveTab();
      });
    };

    bindToggle('no-wiggle', (c) => (this.showNoWiggle = c));
    bindToggle('euclid-band', (c) => (this.showEuclidBand = c));
    bindToggle('z0-ref', (c) => (this.showZ0Ref = c));
  }

  private applyPresetDefaults(preset: LssPresetId): void {
    if (!PRESET_IDS.has(preset)) return;
    this.preset = preset;
    const d = PRESET_LOCAL_DEFAULTS[preset];
    this.baryonModel = d.baryon;
    this.hParam = clampFinite(d.h, SLIDER_BOUNDS.h.min, SLIDER_BOUNDS.h.max, SLIDER_BOUNDS.h.fallback);
    this.omegaM = clampFinite(d.om, SLIDER_BOUNDS.om.min, SLIDER_BOUNDS.om.max, SLIDER_BOUNDS.om.fallback);
    this.omegaB = clampFinite(d.ob, SLIDER_BOUNDS.ob.min, SLIDER_BOUNDS.ob.max, SLIDER_BOUNDS.ob.fallback);
    this.sigma8 = clampFinite(d.s8, SLIDER_BOUNDS.s8.min, SLIDER_BOUNDS.s8.max, SLIDER_BOUNDS.s8.fallback);
    this.w0 = clampFinite(d.w0, SLIDER_BOUNDS.w0.min, SLIDER_BOUNDS.w0.max, SLIDER_BOUNDS.w0.fallback);
    this.wa = clampFinite(d.wa, SLIDER_BOUNDS.wa.min, SLIDER_BOUNDS.wa.max, SLIDER_BOUNDS.wa.fallback);
    this.z = clampFinite(d.z, SLIDER_BOUNDS.z.min, SLIDER_BOUNDS.z.max, SLIDER_BOUNDS.z.fallback);
    this.biasB1 = clampFinite(d.b1, SLIDER_BOUNDS.b1.min, SLIDER_BOUNDS.b1.max, SLIDER_BOUNDS.b1.fallback);
    this.sigmaVKms = clampFinite(d.sv, SLIDER_BOUNDS.sv.min, SLIDER_BOUNDS.sv.max, SLIDER_BOUNDS.sv.fallback);
    this.syncControlsFromState();
  }

  private syncControlsFromState(): void {
    if (this.presetSelect) this.presetSelect.value = this.preset;
    if (this.baryonSelect) this.baryonSelect.value = this.baryonModel;

    const setS = (key: string, val: number, text: string): void => {
      const input = this.el?.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      const label = this.el?.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (input) input.value = String(val);
      if (label) label.textContent = text;
    };

    setS('h', this.hParam, this.hParam.toFixed(4));
    setS('om', this.omegaM, this.omegaM.toFixed(4));
    setS('ob', this.omegaB, this.omegaB.toFixed(4));
    setS('s8', this.sigma8, this.sigma8.toFixed(4));
    setS('w0', this.w0, this.w0 < 0 ? `−${Math.abs(this.w0).toFixed(2)}` : this.w0.toFixed(2));
    setS('wa', this.wa, this.wa < 0 ? `−${Math.abs(this.wa).toFixed(2)}` : `+${this.wa.toFixed(2)}`);
    setS('z', this.z, this.z.toFixed(3));
    setS('b1', this.biasB1, this.biasB1.toFixed(2));
    setS('sv', this.sigmaVKms, `${Math.round(this.sigmaVKms)} km/s`);
  }

  private syncTabButtons(): void {
    if (typeof this.el?.querySelectorAll !== 'function') return;
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === this.activeTab);
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      const active = panel.dataset.panel === this.activeTab;
      panel.classList.toggle('active', active);
      panel.hidden = !active;
    });
  }

  private buildRequestPayload(): Record<string, unknown> {
    const safePreset = PRESET_IDS.has(this.preset) ? this.preset : 'planck18_tng300';
    const safeBaryon = BARYON_MODEL_IDS.has(this.baryonModel) ? this.baryonModel : 'tng300';
    return {
      preset: safePreset,
      baryon_model: safeBaryon,
      h: clampFinite(this.hParam, SLIDER_BOUNDS.h.min, SLIDER_BOUNDS.h.max, SLIDER_BOUNDS.h.fallback),
      omega_m: clampFinite(this.omegaM, SLIDER_BOUNDS.om.min, SLIDER_BOUNDS.om.max, SLIDER_BOUNDS.om.fallback),
      omega_b: clampFinite(this.omegaB, SLIDER_BOUNDS.ob.min, SLIDER_BOUNDS.ob.max, SLIDER_BOUNDS.ob.fallback),
      sigma8: clampFinite(this.sigma8, SLIDER_BOUNDS.s8.min, SLIDER_BOUNDS.s8.max, SLIDER_BOUNDS.s8.fallback),
      w0: clampFinite(this.w0, SLIDER_BOUNDS.w0.min, SLIDER_BOUNDS.w0.max, SLIDER_BOUNDS.w0.fallback),
      wa: clampFinite(this.wa, SLIDER_BOUNDS.wa.min, SLIDER_BOUNDS.wa.max, SLIDER_BOUNDS.wa.fallback),
      z: clampFinite(this.z, SLIDER_BOUNDS.z.min, SLIDER_BOUNDS.z.max, SLIDER_BOUNDS.z.fallback),
      bias_b1: clampFinite(this.biasB1, SLIDER_BOUNDS.b1.min, SLIDER_BOUNDS.b1.max, SLIDER_BOUNDS.b1.fallback),
      sigma_v_kms: clampFinite(this.sigmaVKms, SLIDER_BOUNDS.sv.min, SLIDER_BOUNDS.sv.max, SLIDER_BOUNDS.sv.fallback),
      n_k: 140,
      rsd_grid_size: 56,
    };
  }

  private scheduleFetch(immediate: boolean): void {
    if (this.destroyed) return;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    if (immediate) {
      void this.fetchAnalysis();
    } else {
      this.fetchTimer = window.setTimeout(() => {
        this.fetchTimer = null;
        if (!this.destroyed && this.openFlag) {
          void this.fetchAnalysis();
        }
      }, 95);
    }
  }

  private renderColdSkeletons(): void {
    this.kpiStripEl.innerHTML = `<div style="grid-column:1/-1">${renderSkeletonLines({
      label: 'Loading LSS and BAO metrics',
      widths: [58, 86],
      includeTitle: true,
      compact: true,
    })}</div>`;
    this.baryonTableBodyEl.innerHTML = `<tr><td colspan="7">${renderSkeletonCardStack({
      label: 'Loading baryonic feedback models',
      cards: [
        { titleWidth: 44, lineWidths: [80, 62], compact: true },
        { titleWidth: 38, lineWidths: [72], compact: true },
      ],
    })}</td></tr>`;
    this.rsdTableBodyEl.innerHTML = `<tr><td colspan="4">${renderSkeletonCardStack({
      label: 'Loading RSD and AP diagnostics',
      cards: [
        { titleWidth: 46, lineWidths: [84, 58], compact: true },
        { titleWidth: 40, lineWidths: [74], compact: true },
      ],
    })}</td></tr>`;
    this.desiTableBodyEl.innerHTML = `<tr><td colspan="9">${renderSkeletonCardStack({
      label: 'Loading DESI Y1 BAO benchmarks',
      cards: [
        { titleWidth: 42, lineWidths: [82, 66], compact: true },
        { titleWidth: 36, lineWidths: [70], compact: true },
      ],
    })}</td></tr>`;
    this.hmfTableBodyEl.innerHTML = `<tr><td colspan="8">${renderSkeletonCardStack({
      label: 'Loading halo mass function table',
      cards: [
        { titleWidth: 44, lineWidths: [78, 60], compact: true },
        { titleWidth: 38, lineWidths: [68], compact: true },
      ],
    })}</td></tr>`;
  }

  private async refreshAll(loadBenchmarks: boolean): Promise<void> {
    if (this.destroyed) return;
    if (this.statusEl) this.statusEl.textContent = 'Computing...';
    if (!this.data) {
      this.renderColdSkeletons();
    }
    const tasks: Array<Promise<void>> = [this.fetchAnalysis()];
    if (loadBenchmarks || !this.benchmarks) {
      tasks.push(this.fetchBenchmarks());
    }
    await Promise.all(tasks);
    if (this.destroyed || !this.openFlag) return;
    this.updateTables();
    this.redrawActiveTab();
  }

  private async fetchBenchmarks(): Promise<void> {
    if (this.destroyed) return;
    this.benchAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.benchAbortCtrl = ctrl;
    const seq = (this.benchSeq = (this.benchSeq ?? 0) + 1);
    try {
      const resp = await fetch(`${API_BASE}/api/lss/benchmarks`, { signal: ctrl.signal });
      if (!resp.ok) throw new Error(await readHttpError(resp));
      const raw = (await resp.json()) as unknown;
      if (ctrl.signal.aborted || seq !== this.benchSeq || this.destroyed || !this.openFlag) return;
      if (!raw || typeof raw !== 'object') throw new Error('Invalid benchmarks response');
      const bench = raw as Partial<LssBenchmarksBundle>;
      this.benchmarks = {
        presets: Array.isArray(bench.presets) ? bench.presets : [],
        baryon_models: Array.isArray(bench.baryon_models) ? bench.baryon_models : [],
        desi_bao_points: Array.isArray(bench.desi_bao_points) ? bench.desi_bao_points : [],
        fsigma8_points: Array.isArray(bench.fsigma8_points) ? bench.fsigma8_points : [],
        planck18_rd_mpc: isFiniteNum(bench.planck18_rd_mpc) ? bench.planck18_rd_mpc : 147.09,
        planck18_rd_err_mpc: isFiniteNum(bench.planck18_rd_err_mpc) ? bench.planck18_rd_err_mpc : 0.26,
      };
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        seq !== this.benchSeq ||
        this.destroyed ||
        !this.openFlag ||
        (err as { name?: string })?.name === 'AbortError'
      ) {
        return;
      }
      const errText = formatErrorText(err);
      if (!this.benchmarks) {
        const msg = escapeHtml(errText);
        if (this.baryonTableBodyEl) this.baryonTableBodyEl.innerHTML = `<tr><td colspan="7">${msg}</td></tr>`;
        if (this.desiTableBodyEl) this.desiTableBodyEl.innerHTML = `<tr><td colspan="9">${msg}</td></tr>`;
      }
      this.opts?.onNotify?.('LSS benchmarks unavailable', errText);
    } finally {
      if (this.benchAbortCtrl === ctrl) this.benchAbortCtrl = null;
    }
  }

  private async fetchAnalysis(): Promise<void> {
    if (this.destroyed) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    if (this.statusEl) this.statusEl.textContent = 'Solving...';
    try {
      const resp = await fetch(`${API_BASE}/api/lss/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildRequestPayload()),
      });
      if (!resp.ok) throw new Error(await readHttpError(resp));
      const raw = (await resp.json()) as unknown;
      if (ctrl.signal.aborted || seq !== this.reqSeq || this.destroyed || !this.openFlag) return;
      if (!raw || typeof raw !== 'object') throw new Error('Invalid analysis response');
      const json = raw as LssBaoResult;
      const normalized: LssBaoResult = {
        ...json,
        pk_spectrum: Array.isArray(json.pk_spectrum) ? json.pk_spectrum : [],
        rsd_k_axes_hmpc: Array.isArray(json.rsd_k_axes_hmpc) ? json.rsd_k_axes_hmpc : [],
        rsd_2d_pk: Array.isArray(json.rsd_2d_pk) ? json.rsd_2d_pk : [],
        rsd_2d_log10_pk: Array.isArray(json.rsd_2d_log10_pk) ? json.rsd_2d_log10_pk : [],
        xi_profile: Array.isArray(json.xi_profile) ? json.xi_profile : [],
        growth_curve: Array.isArray(json.growth_curve) ? json.growth_curve : [],
        hmf_curve: Array.isArray(json.hmf_curve) ? json.hmf_curve : [],
      };
      this.data = normalized;
      if (this.statusEl) {
        this.statusEl.textContent = `z = ${safeFixed(normalized.z, 2)}, ${safeFixed(normalized.elapsed_ms, 1)} ms`;
      }
      this.updateKpis();
      this.updateBadges();
      this.updateTables();
      this.redrawActiveTab();
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        (err as { name?: string })?.name === 'AbortError' ||
        seq !== this.reqSeq ||
        this.destroyed ||
        !this.openFlag
      ) {
        return;
      }
      const errText = formatErrorText(err);
      if (this.statusEl) this.statusEl.textContent = 'Error';
      if (!this.data) {
        const msg = escapeHtml(errText);
        if (this.kpiStripEl) {
          this.kpiStripEl.innerHTML = `<div class="lss-kpi" style="grid-column:1/-1"><div class="lss-kpi-label">Status</div><div class="lss-kpi-sub">${msg}</div></div>`;
        }
        if (this.baryonTableBodyEl) this.baryonTableBodyEl.innerHTML = `<tr><td colspan="7">${msg}</td></tr>`;
        if (this.rsdTableBodyEl) this.rsdTableBodyEl.innerHTML = `<tr><td colspan="4">${msg}</td></tr>`;
        if (this.desiTableBodyEl) this.desiTableBodyEl.innerHTML = `<tr><td colspan="9">${msg}</td></tr>`;
        if (this.hmfTableBodyEl) this.hmfTableBodyEl.innerHTML = `<tr><td colspan="8">${msg}</td></tr>`;
      }
      this.opts?.onNotify?.('LSS / BAO analysis failed', errText);
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async runExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.destroyed || !EXPORT_FORMATS.has(format)) return;
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/lss/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          format,
          params: this.buildRequestPayload(),
        }),
      });
      if (!resp.ok) throw new Error(await readHttpError(resp));
      const payload = (await resp.json()) as Partial<{ filename: string; content: string; format: string }> | null;
      if (ctrl.signal.aborted || this.destroyed) return;
      if (!payload || typeof payload.content !== 'string') {
        throw new Error('Export returned empty content');
      }
      const ext = format === 'csv' ? 'csv' : format === 'latex' ? 'tex' : 'bib';
      const safeFilename = sanitizeExportFilename(payload.filename, `halosight_lss_bao.${ext}`);
      const mime =
        format === 'csv'
          ? 'text/csv;charset=utf-8'
          : format === 'latex'
            ? 'application/x-tex;charset=utf-8'
            : 'application/x-bibtex;charset=utf-8';
      downloadTextFile(payload.content, safeFilename, mime);
      const labelFmt = (typeof payload.format === 'string' && payload.format.trim() ? payload.format : format).toUpperCase();
      this.opts?.onNotify?.(`Exported ${safeFilename}`, `${labelFmt} ready`);
    } catch (err) {
      if (ctrl.signal.aborted || this.destroyed || (err as { name?: string })?.name === 'AbortError') return;
      this.opts?.onNotify?.('Export failed', formatErrorText(err));
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private updateBadges(): void {
    const d = this.data;
    if (!d || typeof this.el?.querySelector !== 'function') return;
    const setBadge = (slot: string, html: string): void => {
      const el = this.el.querySelector(`[data-slot="${slot}"]`);
      if (el) el.innerHTML = html;
    };
    const rawBaryonLbl = typeof d.baryon_model_label === 'string' ? d.baryon_model_label.trim() : '';
    const baryonLbl = rawBaryonLbl || (d.baryon_model_id === 'dmo' ? 'DMO' : 'Hydro');
    setBadge('pk-badge', `<i>z</i> = ${safeFixed(d.z, 2)}, <i>k</i><sub>eq</sub> = ${safeFixed(d.k_eq_hmpc, 4)} <i>h</i> Mpc<sup>−1</sup>`);
    setBadge('sbary-badge', `${escapeHtml(baryonLbl)}, <i>S</i>(1) = ${safeFixed(d.s_bary_k1, 3)}`);
    setBadge('rsd2d-badge', `<i>b</i><sub>1</sub> = ${safeFixed(d.bias_b1, 2)}, <i>σ</i><sub>v</sub> = ${safeRoundText(d.sigma_v_kms)} km/s`);
    setBadge('rsdmult-badge', `<i>f</i>(<i>z</i>) = ${safeFixed(d.growth_f_z, 3)}, <i>σ</i><sub>p</sub> = ${safeFixed(d.sigma_p_hmpc, 2)} <i>h</i><sup>−1</sup> Mpc`);
    setBadge('xi-badge', `<i>r</i><sub>BAO</sub> = ${safeFixed(d.r_bao_peak_hmpc, 1)} <i>h</i><sup>−1</sup> Mpc`);
    setBadge('fs8-badge', `<i>fσ</i><sub>8</sub>(<i>z</i>) = ${safeFixed(d.fsigma8_z, 3)}, χ<sup>2</sup> = ${safeFixed(d.chi2_fsigma8, 1)}/${safeIntText(d.ndof_fsigma8)}`);
    setBadge('hmf-badge', `<i>z</i> = ${safeFixed(d.z, 2)} vs. <i>z</i> = 0`);
    setBadge('bias-badge', `<i>b</i><sub>1</sub> = ${safeFixed(d.bias_b1, 2)}, <i>S</i><sub>8</sub> = ${safeFixed(d.s8_param, 3)}`);
  }

  private updateKpis(): void {
    const d = this.data;
    if (!d || !this.kpiStripEl) return;
    const suppressPct = isFiniteNum(d.s_bary_k1) ? `${((1.0 - d.s_bary_k1) * 100).toFixed(1)}%` : '—';
    const items = [
      {
        label: 'Sound Horizon <i>r</i><sub>d</sub>',
        val: `${safeFixed(d.r_d_mpc, 2)} Mpc`,
        sub: `${safeFixed(d.r_d_hmpc, 1)} <i>h</i><sup>−1</sup> Mpc, <i>z</i><sub>d</sub> = ${safeRoundText(d.z_drag)}`,
      },
      {
        label: 'Growth Rate <i>fσ</i><sub>8</sub>(<i>z</i>)',
        val: `${safeFixed(d.fsigma8_z, 4)}`,
        sub: `<i>f</i> = ${safeFixed(d.growth_f_z, 3)}, <i>D</i> = ${safeFixed(d.growth_d_z, 3)}`,
      },
      {
        label: 'BAO Peak <i>r</i><sub>BAO</sub>',
        val: `${safeFixed(d.r_bao_peak_hmpc, 1)} <i>h</i><sup>−1</sup> Mpc`,
        sub: `<i>D</i><sub>V</sub>/<i>r</i><sub>d</sub> = ${safeFixed(d.dv_over_rd, 2)}, <i>D</i><sub>M</sub>/<i>r</i><sub>d</sub> = ${safeFixed(d.dm_over_rd, 2)}`,
      },
      {
        label: 'AP Dilations <i>α</i><sub>⊥</sub> / <i>α</i><sub>∥</sub>',
        val: `${safeFixed(d.alpha_perp, 3)} / ${safeFixed(d.alpha_parallel, 3)}`,
        sub: `<i>α</i><sub>iso</sub> = ${safeFixed(d.alpha_iso, 3)}, <i>S</i><sub>8</sub> = ${safeFixed(d.s8_param, 3)}`,
      },
      {
        label: 'Baryon Suppression <i>S</i><sub>bary</sub>(1)',
        val: `${safeFixed(d.s_bary_k1, 3)} (${suppressPct})`,
        sub: `min ${safeFixed(d.s_bary_min, 3)} @ ${safeFixed(d.k_s_bary_min_hmpc, 1)} <i>h</i> Mpc<sup>−1</sup>`,
      },
      {
        label: 'DESI Y1 BAO χ<sup>2</sup>',
        val: `${safeFixed(d.chi2_desi_bao, 1)} / ${safeIntText(d.ndof_desi_bao)}`,
        sub: `<i>fσ</i><sub>8</sub> χ<sup>2</sup> = ${safeFixed(d.chi2_fsigma8, 1)} / ${safeIntText(d.ndof_fsigma8)}`,
      },
    ];

    this.kpiStripEl.innerHTML = items
      .map(
        (it) => `
      <div class="lss-kpi">
        <div class="lss-kpi-label">${it.label}</div>
        <div class="lss-kpi-val mono">${it.val}</div>
        <div class="lss-kpi-sub mono">${it.sub}</div>
      </div>`,
      )
      .join('');
  }

  private updateTables(): void {
    const d = this.data;
    const bm = this.benchmarks;
    if (!d) return;

    // 1. Baryon models comparison table (clickable rows)
    if (bm && this.baryonTableBodyEl) {
      const models = Array.isArray(bm.baryon_models) ? bm.baryon_models : [];
      this.baryonTableBodyEl.innerHTML = models
        .map((m) => {
          const active = m.id === d.baryon_model_id;
          return `
          <tr class="lss-row-click ${active ? 'lss-row-highlight' : ''}" data-baryon-row="${escapeHtml(m.id)}" data-cursor="pointer" tabindex="0">
            <td><strong>${escapeHtml(m.label)}</strong></td>
            <td>${escapeHtml(m.suite)}</td>
            <td class="mono">${safeFixed(m.s_bary_k1_z0, 3)}</td>
            <td class="mono">${safeFixed(m.s_bary_min_z0, 3)}</td>
            <td class="mono">${safeFixed(m.k_min_hmpc, 2)} <i>h</i> Mpc<sup>−1</sup></td>
            <td>${escapeHtml(m.description)}</td>
            <td>${escapeHtml(m.citation)}</td>
          </tr>`;
        })
        .join('');

      this.baryonTableBodyEl.querySelectorAll<HTMLTableRowElement>('[data-baryon-row]').forEach((row) => {
        const activate = (): void => {
          const id = row.dataset.baryonRow as BaryonModelId;
          if (id && BARYON_MODEL_IDS.has(id) && id !== this.baryonModel) {
            this.baryonModel = id;
            if (this.baryonSelect) this.baryonSelect.value = id;
            uisfx.play('select');
            this.scheduleFetch(true);
          }
        };
        row.addEventListener('click', activate);
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate();
          }
        });
      });
    }

    // 2. RSD & AP diagnostics table
    if (this.rsdTableBodyEl) {
      const betaVal =
        isFiniteNum(d.growth_f_z) && isFiniteNum(d.bias_b1)
          ? d.growth_f_z / Math.max(0.1, d.bias_b1)
          : Number.NaN;
      const kFogVal = isFiniteNum(d.sigma_p_hmpc) ? Math.SQRT2 / Math.max(0.05, d.sigma_p_hmpc) : Number.NaN;
      const rsdRows: Array<[string, string, string, string]> = [
        [
          'Hubble Expansion Rate',
          '<i>H</i>(<i>z</i>), <i>D</i><sub>H</sub>(<i>z</i>)',
          `${safeFixed(d.h_z_kms_mpc, 2)} km s<sup>−1</sup> Mpc<sup>−1</sup>, ${safeFixed(d.d_h_mpc, 1)} Mpc`,
          `Radial BAO ruler scale <i>D</i><sub>H</sub>/<i>r</i><sub>d</sub> = ${safeFixed(d.dh_over_rd, 2)}`,
        ],
        [
          'Comoving & Angular Distances',
          '<i>D</i><sub>M</sub>(<i>z</i>), <i>D</i><sub>A</sub>(<i>z</i>)',
          `${safeFixed(d.d_m_mpc, 1)} Mpc, ${safeFixed(d.d_a_mpc, 1)} Mpc`,
          `Transverse BAO ruler scale <i>D</i><sub>M</sub>/<i>r</i><sub>d</sub> = ${safeFixed(d.dm_over_rd, 2)}`,
        ],
        [
          'Alcock–Paczynski Factors',
          '<i>α</i><sub>⊥</sub>, <i>α</i><sub>∥</sub>, <i>F</i><sub>AP</sub>',
          `${safeFixed(d.alpha_perp, 4)}, ${safeFixed(d.alpha_parallel, 4)}, ${safeFixed(d.f_ap, 3)}`,
          'Geometric distortion relative to fiducial Planck18 ΛCDM',
        ],
        [
          'Kaiser Linear Parameter',
          '<i>β</i> = <i>f</i> / <i>b</i><sub>1</sub>, <i>γ</i><sub>eff</sub>',
          `${safeFixed(betaVal, 4)}, ${safeFixed(d.growth_gamma_eff, 3)}`,
          'Linear quadrupole-to-monopole anisotropy amplitude (GR ΛCDM ≈ 0.545)',
        ],
        [
          'Finger-of-God Scale',
          '<i>σ</i><sub>p</sub>, <i>k</i><sub>FoG</sub>',
          `${safeFixed(d.sigma_p_hmpc, 2)} <i>h</i><sup>−1</sup> Mpc, ${safeFixed(kFogVal, 2)} <i>h</i> Mpc<sup>−1</sup>`,
          'Small-scale virial elongation scale where quadrupole <i>P</i><sub>2</sub>(<i>k</i>) flips negative',
        ],
        [
          'Nonlinear & Equality Scales',
          '<i>k</i><sub>eq</sub>, <i>k</i><sub>NL</sub>, <i>σ</i><sub>8</sub> check',
          `${safeFixed(d.k_eq_hmpc, 4)}, ${safeFixed(d.k_nl_hmpc, 3)} <i>h</i> Mpc<sup>−1</sup>, ${safeFixed(d.sigma8_check, 4)}`,
          'Matter-radiation equality turnover, Halofit <i>k</i><sub>σ</sub>, and exact <i>σ</i><sub>8</sub> normalization check',
        ],
      ];
      this.rsdTableBodyEl.innerHTML = rsdRows
        .map(
          ([name, sym, val, desc]) => `
      <tr>
        <td><strong>${name}</strong></td>
        <td class="mono">${sym}</td>
        <td class="mono">${val}</td>
        <td>${desc}</td>
      </tr>`,
        )
        .join('');
    }

    // 3. DESI Y1 BAO benchmark comparison table (clickable rows jump to z_eff)
    if (bm && this.desiTableBodyEl && (!Array.isArray(d.growth_curve) || d.growth_curve.length < 2)) {
      this.desiTableBodyEl.innerHTML = '<tr><td colspan="9">—</td></tr>';
    } else if (bm && this.desiTableBodyEl && Array.isArray(d.growth_curve) && d.growth_curve.length >= 2) {
      const desiPoints = Array.isArray(bm.desi_bao_points) ? bm.desi_bao_points : [];
      const interp = (zv: number, key: 'dm_over_rd' | 'dh_over_rd' | 'dv_over_rd'): number => {
        if (!isFiniteNum(zv)) return Number.NaN;
        const arr = d.growth_curve.filter((pt) => isFiniteNum(pt.z) && isFiniteNum(pt[key]));
        if (arr.length === 0) return Number.NaN;
        if (arr.length === 1 || zv <= arr[0].z) return arr[0][key];
        if (zv >= arr[arr.length - 1].z) return arr[arr.length - 1][key];
        for (let i = 0; i < arr.length - 1; i++) {
          if (zv >= arr[i].z && zv <= arr[i + 1].z) {
            const t = (zv - arr[i].z) / Math.max(1e-9, arr[i + 1].z - arr[i].z);
            return arr[i][key] * (1 - t) + arr[i + 1][key] * t;
          }
        }
        return arr[arr.length - 1][key];
      };

      const fmtBaoVal = (
        val: number | null | undefined,
        err: number | null | undefined,
      ): string => {
        if (!isFiniteNum(val)) return '—';
        if (isFiniteNum(err)) {
          return `${val.toFixed(2)} ± ${err.toFixed(2)}`;
        }
        return val.toFixed(2);
      };

      this.desiTableBodyEl.innerHTML = desiPoints
        .map((pt) => {
          const mDm = interp(pt.z_eff, 'dm_over_rd');
          const mDh = interp(pt.z_eff, 'dh_over_rd');
          const mDv = interp(pt.z_eff, 'dv_over_rd');
          const near = isFiniteNum(pt.z_eff) && isFiniteNum(d.z) && Math.abs(pt.z_eff - d.z) < 0.03;
          let residStr = '—';
          if (
            isFiniteNum(pt.dm_over_rd) &&
            isFiniteNum(pt.dm_over_rd_err) &&
            pt.dm_over_rd_err > 0 &&
            isFiniteNum(mDm)
          ) {
            const r = (mDm - pt.dm_over_rd) / pt.dm_over_rd_err;
            if (Number.isFinite(r)) {
              residStr = `${r >= 0 ? '+' : '−'}${Math.abs(r).toFixed(2)}σ`;
            }
          } else if (
            isFiniteNum(pt.dv_over_rd) &&
            isFiniteNum(pt.dv_over_rd_err) &&
            pt.dv_over_rd_err > 0 &&
            isFiniteNum(mDv)
          ) {
            const r = (mDv - pt.dv_over_rd) / pt.dv_over_rd_err;
            if (Number.isFinite(r)) {
              residStr = `${r >= 0 ? '+' : '−'}${Math.abs(r).toFixed(2)}σ`;
            }
          }
          const zAttr = isFiniteNum(pt.z_eff)
            ? ` data-desi-z="${pt.z_eff.toFixed(3)}" data-cursor="pointer" tabindex="0"`
            : '';
          const rowCls = `${zAttr ? 'lss-row-click ' : ''}${near ? 'lss-row-highlight' : ''}`.trim();
          return `
          <tr class="${rowCls}"${zAttr}>
            <td><strong>${escapeHtml(pt.tracer)}</strong></td>
            <td class="mono">${safeFixed(pt.z_eff, 3)}</td>
            <td class="mono">${fmtBaoVal(pt.dm_over_rd, pt.dm_over_rd_err)}</td>
            <td class="mono">${safeFixed(mDm, 2)}</td>
            <td class="mono">${fmtBaoVal(pt.dh_over_rd, pt.dh_over_rd_err)}</td>
            <td class="mono">${safeFixed(mDh, 2)}</td>
            <td class="mono">${fmtBaoVal(pt.dv_over_rd, pt.dv_over_rd_err)}</td>
            <td class="mono">${safeFixed(mDv, 2)}</td>
            <td class="mono">${residStr}</td>
          </tr>`;
        })
        .join('');

      this.desiTableBodyEl.querySelectorAll<HTMLTableRowElement>('[data-desi-z]').forEach((row) => {
        const activate = (): void => {
          const rawZ = row.dataset.desiZ?.trim();
          if (!rawZ) return;
          const zNext = Number(rawZ);
          if (Number.isFinite(zNext)) {
            this.z = clampFinite(zNext, SLIDER_BOUNDS.z.min, SLIDER_BOUNDS.z.max, SLIDER_BOUNDS.z.fallback);
            this.syncControlsFromState();
            uisfx.play('select');
            this.scheduleFetch(true);
          }
        };
        row.addEventListener('click', activate);
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate();
          }
        });
      });
    }

    // 4. Tinker+08/10 HMF & Bias benchmark table at key mass scales
    if (this.hmfTableBodyEl) {
      const hmfPoints = Array.isArray(d.hmf_curve)
        ? d.hmf_curve.filter((p) => p && isFiniteNum(p.log10_m_hmsun))
        : [];
      if (hmfPoints.length === 0) {
        this.hmfTableBodyEl.innerHTML = '<tr><td colspan="8">—</td></tr>';
      } else {
        const targets: Array<[string, number]> = [
          ['Dwarf / ELG Halo', 11.5],
          ['Milky Way / L* Halo', 12.0],
          ['LRG / Massive Elliptical', 13.0],
          ['Galaxy Group', 13.5],
          ['Galaxy Cluster (Coma-class)', 14.0],
          ['Rich Cluster (Euclid / eROSITA)', 14.5],
          ['Massive Supercluster', 15.0],
        ];
        this.hmfTableBodyEl.innerHTML = targets
          .map(([label, lmTarget]) => {
            let best = hmfPoints[0];
            let bestDist = Infinity;
            for (const p of hmfPoints) {
              const dist = Math.abs(p.log10_m_hmsun - lmTarget);
              if (dist < bestDist) {
                bestDist = dist;
                best = p;
              }
            }
            const dnStr = isFiniteNum(best.dn_dlog10m_z) ? fmtSci(best.dn_dlog10m_z) : '—';
            const nGtStr = isFiniteNum(best.n_gt_m_z) ? fmtSci(best.n_gt_m_z) : '—';
            const nSurveyStr = !isFiniteNum(best.n_survey_10gpc3)
              ? '—'
              : best.n_survey_10gpc3 >= 1
                ? fmtSci(best.n_survey_10gpc3, 0)
                : '&lt; 1';
            return `
        <tr>
          <td><strong>${escapeHtml(label)}</strong></td>
          <td class="mono">${safeFixed(best.log10_m_hmsun, 2)}</td>
          <td class="mono">${safeFixed(best.sigma_m_z, 3)}</td>
          <td class="mono">${safeFixed(best.nu_z, 2)}</td>
          <td class="mono">${dnStr}</td>
          <td class="mono">${nGtStr}</td>
          <td class="mono">${nSurveyStr}</td>
          <td class="mono">${safeFixed(best.bias_tinker10_z, 2)}</td>
        </tr>`;
          })
          .join('');
      }
    }
  }

  private redrawActiveTab(): void {
    if (!this.data) return;
    if (this.activeTab === 'pk') {
      this.drawPkSpectrum();
      this.drawBaryonicSuppression();
    } else if (this.activeTab === 'rsd') {
      this.drawRsd2D();
      this.drawRsdMultipoles();
    } else if (this.activeTab === 'bao') {
      this.drawBaoCorrelation();
      this.drawGrowthFs8();
    } else if (this.activeTab === 'hmf') {
      this.drawHmfCurve();
      this.drawHaloBiasCurve();
    }
  }

  private drawPkSpectrum(): void {
    const d = this.data;
    if (!d || !Array.isArray(d.pk_spectrum) || d.pk_spectrum.length < 4 || !this.pkCanvas) return;
    const setup = setupHiDpiCanvas(this.pkCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 64, r: 18, t: 22, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const lkMin = -3.0;
    const lkMax = 1.1;
    const lpMin = 0.0;
    const lpMax = 4.9;

    const xOf = (k: number): number => pad.l + ((Math.log10(Math.max(1e-4, k)) - lkMin) / (lkMax - lkMin)) * pw;
    const yOf = (p: number): number =>
      pad.t + ph - ((Math.log10(Math.max(1e-2, p)) - lpMin) / (lpMax - lpMin)) * ph;

    // BAO wiggle band highlight (k in [0.04, 0.30] h/Mpc)
    const xBao0 = xOf(0.04);
    const xBao1 = xOf(0.30);
    ctx.fillStyle = th.shadeBao;
    ctx.fillRect(xBao0, pad.t, xBao1 - xBao0, ph);
    ctx.fillStyle = th.accent;
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('BAO Wiggles', 0.5 * (xBao0 + xBao1), pad.t + 12);

    // Grid lines
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let lk = -3; lk <= 1; lk++) {
      const gx = pad.l + ((lk - lkMin) / (lkMax - lkMin)) * pw;
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let lp = 0; lp <= 4; lp++) {
      const gy = pad.t + ph - ((lp - lpMin) / (lpMax - lpMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    // k_eq vertical guide
    if (isFiniteNum(d.k_eq_hmpc) && d.k_eq_hmpc > 0) {
      const xEq = xOf(d.k_eq_hmpc);
      if (xEq > pad.l + 8 && xEq < pad.l + pw - 8) {
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = th.textMuted;
        ctx.beginPath();
        ctx.moveTo(xEq, pad.t);
        ctx.lineTo(xEq, pad.t + ph);
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = th.textMuted;
        ctx.font = `500 9.5px ${UI_SANS}`;
        ctx.textAlign = 'left';
        drawMathText(ctx, 'k_eq', xEq + 5, pad.t + 14, { align: 'left', color: th.textMuted, size: 9.8 });
      }
    }

    // Clip plot region for curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    const drawCurve = (
      getter: (pt: PkPoint) => number,
      color: string,
      width: number,
      dash: number[] = [],
    ): void => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const pt of d.pk_spectrum) {
        const val = getter(pt);
        if (!isFiniteNum(pt?.k_hmpc) || pt.k_hmpc <= 0 || !isFiniteNum(val) || val <= 0) {
          started = false;
          continue;
        }
        const x = xOf(pt.k_hmpc);
        const y = yOf(val);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          started = false;
          continue;
        }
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

    if (this.showNoWiggle) {
      drawCurve((p) => p.p_nw, th.slate, 1.3, [5, 4]);
    }
    drawCurve((p) => p.p_lin, th.cyan, 1.9);
    drawCurve((p) => p.p_nl_dmo, th.violet, 1.7, [3, 2]);
    drawCurve((p) => p.p_hydro, th.accent, 2.3);
    ctx.restore();

    // Frame border
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    // X ticks & label
    ctx.fillStyle = th.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let lk = -3; lk <= 1; lk++) {
      const gx = pad.l + ((lk - lkMin) / (lkMax - lkMin)) * pw;
      const lbl = lk === 0 ? '1' : lk === 1 ? '10' : `10^${lk}`;
      drawMathText(ctx, lbl, gx, pad.t + ph + 15, { align: 'center', color: th.textSec, size: 10 });
    }
    drawMathText(ctx, 'Wavenumber k (h Mpc^{-1})', pad.l + pw * 0.5, h - 8, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });

    // Y ticks & label
    for (let lp = 0; lp <= 4; lp++) {
      const gy = pad.t + ph - ((lp - lpMin) / (lpMax - lpMin)) * ph;
      drawMathText(ctx, `10^${lp}`, pad.l - 7, gy + 3, { align: 'right', color: th.textSec, size: 10 });
    }
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'P(k, z) (h^{-3} Mpc^3)', 0, 0, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });
    ctx.restore();

    // Legend (bottom-left inside plot, cleanly away from high-P low-k peak)
    const hydroTag =
      d.baryon_model_id === 'dmo'
        ? 'DMO'
        : ((typeof d.baryon_model_label === 'string' && d.baryon_model_label.trim()) || 'Hydro').split(' ')[0];
    const legItems: Array<{ label: string; color: string; dash: number[] }> = [
      { label: `P_hydro (${hydroTag})`, color: th.accent, dash: [] },
      { label: 'P_NL (Halofit DMO)', color: th.violet, dash: [3, 2] },
      { label: 'P_lin (EH98 BAO)', color: th.cyan, dash: [] },
    ];
    if (this.showNoWiggle) {
      legItems.push({ label: 'P_nw (No-Wiggle)', color: th.slate, dash: [5, 4] });
    }
    const legW = 148;
    const legH = legItems.length * 16 + 10;
    const lx = pad.l + 10;
    const ly = pad.t + ph - legH - 10;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.fillRect(lx, ly, legW, legH);
    ctx.strokeRect(lx, ly, legW, legH);
    legItems.forEach((it, idx) => {
      const y = ly + 12 + idx * 16;
      ctx.save();
      ctx.strokeStyle = it.color;
      ctx.lineWidth = 2;
      ctx.setLineDash(it.dash);
      ctx.beginPath();
      ctx.moveTo(lx + 8, y);
      ctx.lineTo(lx + 24, y);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, it.label, lx + 30, y + 3, { align: 'left', color: th.text, size: 9.8 });
    });
  }

  private drawBaryonicSuppression(): void {
    const d = this.data;
    if (!d || !Array.isArray(d.pk_spectrum) || d.pk_spectrum.length < 4 || !this.sbaryCanvas) return;
    const setup = setupHiDpiCanvas(this.sbaryCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 18, t: 22, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const lkMin = -1.3; // k ~ 0.05
    const lkMax = 1.08; // k ~ 12
    const yMin = 0.62;
    const yMax = 1.08;

    const xOf = (k: number): number => pad.l + ((Math.log10(Math.max(1e-3, k)) - lkMin) / (lkMax - lkMin)) * pw;
    const yOf = (s: number): number => pad.t + ph - ((s - yMin) / (yMax - yMin)) * ph;

    // Euclid / Rubin weak-lensing k-band (0.2 - 5.0 h/Mpc)
    if (this.showEuclidBand) {
      const x0 = xOf(0.2);
      const x1 = xOf(5.0);
      ctx.fillStyle = th.shadeBand;
      ctx.fillRect(x0, pad.t, x1 - x0, ph);
      ctx.fillStyle = th.cyan;
      ctx.font = `600 9.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Euclid / Rubin Weak-Lensing k-Band', 0.5 * (x0 + x1), pad.t + 12);
    }

    // Grid lines
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const kTick of [0.1, 1.0, 10.0]) {
      const gx = xOf(kTick);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (const yTick of [0.65, 0.70, 0.75, 0.80, 0.85, 0.90, 0.95, 1.00, 1.05]) {
      const gy = yOf(yTick);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    // DMO reference S_bary = 1.0
    const y1 = yOf(1.0);
    ctx.save();
    ctx.strokeStyle = th.textMuted;
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(pad.l, y1);
    ctx.lineTo(pad.l + pw, y1);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    const suites: Array<{
      id: BaryonModelId;
      label: string;
      color: string;
      getter: (pt: PkPoint) => number;
    }> = [
      { id: 'tng300', label: 'IllustrisTNG TNG300', color: th.cyan, getter: (p) => p.s_bary_tng300 },
      { id: 'flamingo_fiducial', label: 'FLAMINGO-fiducial', color: th.emerald, getter: (p) => p.s_bary_flamingo_fid },
      { id: 'flamingo_strong_agn', label: 'FLAMINGO-Strong-AGN', color: th.orange, getter: (p) => p.s_bary_flamingo_strong },
      { id: 'simba_agn_jets', label: 'SIMBA AGN-Jets', color: th.rose, getter: (p) => p.s_bary_simba },
    ];

    for (const s of suites) {
      const isAct = s.id === d.baryon_model_id;
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = isAct ? 2.8 : 1.5;
      ctx.globalAlpha = isAct || d.baryon_model_id === 'dmo' ? 1.0 : 0.72;
      if (!isAct && d.baryon_model_id !== 'dmo') ctx.setLineDash([4, 3]);
      ctx.beginPath();
      let started = false;
      for (const pt of d.pk_spectrum) {
        const sVal = s.getter(pt);
        if (!isFiniteNum(pt?.k_hmpc) || pt.k_hmpc < 0.05 || !isFiniteNum(sVal)) {
          started = false;
          continue;
        }
        const x = xOf(pt.k_hmpc);
        const y = yOf(sVal);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          started = false;
          continue;
        }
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

    // Highlight k = 1 h/Mpc active marker
    if (isFiniteNum(d.s_bary_k1)) {
      const xk1 = xOf(1.0);
      const yk1 = yOf(d.s_bary_k1);
      ctx.fillStyle = th.accent;
      ctx.beginPath();
      ctx.arc(xk1, yk1, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = th.panelBg;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();

    // Frame
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    // Axes labels
    for (const [val, lbl] of [
      [0.1, '0.1'],
      [1.0, '1'],
      [10.0, '10'],
    ] as const) {
      drawMathText(ctx, lbl, xOf(val), pad.t + ph + 15, { align: 'center', color: th.textSec, size: 10 });
    }
    drawMathText(ctx, 'Wavenumber k (h Mpc^{-1})', pad.l + pw * 0.5, h - 8, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });

    for (const yt of [0.65, 0.75, 0.85, 0.95, 1.00, 1.05]) {
      ctx.fillStyle = th.textSec;
      ctx.font = `500 10px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText(yt.toFixed(2), pad.l - 7, yOf(yt) + 3);
    }
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'S_bary(k) = P_hydro / P_DMO', 0, 0, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });
    ctx.restore();

    // Legend (bottom-left inside plot)
    const legW = 158;
    const legH = suites.length * 16 + 10;
    const lx = pad.l + 10;
    const ly = pad.t + ph - legH - 10;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.fillRect(lx, ly, legW, legH);
    ctx.strokeRect(lx, ly, legW, legH);
    suites.forEach((s, idx) => {
      const y = ly + 12 + idx * 16;
      const isAct = s.id === d.baryon_model_id;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = isAct ? 2.6 : 1.5;
      ctx.beginPath();
      ctx.moveTo(lx + 8, y);
      ctx.lineTo(lx + 24, y);
      ctx.stroke();
      ctx.fillStyle = th.text;
      ctx.font = `${isAct ? '700' : '500'} 9.8px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(s.label, lx + 30, y + 3);
    });
  }

  private drawRsd2D(): void {
    const d = this.data;
    if (!d || !Array.isArray(d.rsd_2d_log10_pk) || d.rsd_2d_log10_pk.length === 0 || !this.rsd2dCanvas) return;
    const n = d.rsd_grid_size;
    if (!Number.isInteger(n) || n < 2 || n > MAX_RSD_GRID_SIZE || d.rsd_2d_log10_pk.length < n * n) return;
    const kMaxRsd = isFiniteNum(d.rsd_k_max_hmpc) && d.rsd_k_max_hmpc > 0 ? d.rsd_k_max_hmpc : 0.4;
    const setup = setupHiDpiCanvas(this.rsd2dCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 62, t: 22, b: 44 };
    const size = Math.max(120, Math.min(w - pad.l - pad.r, h - pad.t - pad.b));
    const ox = pad.l + Math.floor((w - pad.l - pad.r - size) * 0.5);
    const oy = pad.t + Math.floor((h - pad.t - pad.b - size) * 0.5);

    let vMin = Infinity;
    let vMax = -Infinity;
    const total = n * n;
    for (let i = 0; i < total; i++) {
      const v = d.rsd_2d_log10_pk[i];
      if (!isFiniteNum(v)) continue;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }
    if (!Number.isFinite(vMin) || !Number.isFinite(vMax)) return;
    const span = Math.max(0.5, vMax - vMin);

    // Render heatmap via offscreen ImageData
    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (octx) {
      const img = octx.createImageData(n, n);
      for (let iy = 0; iy < n; iy++) {
        const py = n - 1 - iy; // k_par increases upward
        for (let ix = 0; ix < n; ix++) {
          const val = d.rsd_2d_log10_pk[iy * n + ix];
          if (!isFiniteNum(val)) continue;
          const t = (val - vMin) / span;
          const [r, g, b] = rsdHeatmapRgb(t);
          const offIdx = (py * n + ix) * 4;
          img.data[offIdx] = r;
          img.data[offIdx + 1] = g;
          img.data[offIdx + 2] = b;
          img.data[offIdx + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, ox, oy, size, size);
    }

    // Marching-squares style iso-contour overlay on log10 P_s levels to accentuate Kaiser + FoG shape
    const levels = [0.22, 0.38, 0.54, 0.70, 0.84].map((f) => vMin + f * span);
    ctx.save();
    ctx.beginPath();
    ctx.rect(ox, oy, size, size);
    ctx.clip();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.lineWidth = 1.1;
    const cell = size / (n - 1);
    for (const lvl of levels) {
      ctx.beginPath();
      for (let iy = 0; iy < n - 1; iy++) {
        for (let ix = 0; ix < n - 1; ix++) {
          const v00 = d.rsd_2d_log10_pk[iy * n + ix];
          const v10 = d.rsd_2d_log10_pk[iy * n + ix + 1];
          const v01 = d.rsd_2d_log10_pk[(iy + 1) * n + ix];
          const v11 = d.rsd_2d_log10_pk[(iy + 1) * n + ix + 1];
          if (!isFiniteNum(v00) || !isFiniteNum(v10) || !isFiniteNum(v01) || !isFiniteNum(v11)) {
            continue;
          }
          const pts: Array<[number, number]> = [];
          const interpEdge = (a: number, b: number, x0: number, y0: number, x1: number, y1: number): void => {
            if ((a < lvl && b >= lvl) || (b < lvl && a >= lvl)) {
              const denom = b - a;
              if (Math.abs(denom) < 1e-12) return;
              const t = (lvl - a) / denom;
              pts.push([x0 + t * (x1 - x0), y0 + t * (y1 - y0)]);
            }
          };
          const x0 = ox + ix * cell;
          const x1 = x0 + cell;
          const y0 = oy + size - iy * cell;
          const y1 = y0 - cell;
          interpEdge(v00, v10, x0, y0, x1, y0);
          interpEdge(v10, v11, x1, y0, x1, y1);
          interpEdge(v11, v01, x1, y1, x0, y1);
          interpEdge(v01, v00, x0, y1, x0, y0);
          if (pts.length >= 2) {
            ctx.moveTo(pts[0][0], pts[0][1]);
            ctx.lineTo(pts[1][0], pts[1][1]);
          }
        }
      }
      ctx.stroke();
    }

    // Subtle isotropic reference quarter-circles to highlight anisotropy
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.30)';
    ctx.setLineDash([3, 3]);
    for (const kr of [0.1, 0.2, 0.3]) {
      const rPx = (kr / kMaxRsd) * size;
      ctx.beginPath();
      ctx.arc(ox, oy + size, rPx, -Math.PI / 2, 0);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Regime labels inside heatmap
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('FoG Elongation', ox + 8, oy + 16);
    ctx.textAlign = 'right';
    ctx.fillText('Kaiser Squashing', ox + size - 8, oy + size - 10);
    ctx.restore();

    // Border & ticks
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(ox, oy, size, size);

    const kTicks = [0.0, 0.1, 0.2, 0.3, 0.4];
    ctx.fillStyle = th.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    for (const kt of kTicks) {
      if (kt > kMaxRsd + 1e-4) continue;
      const frac = kt / kMaxRsd;
      const tx = ox + frac * size;
      const ty = oy + size - frac * size;
      ctx.textAlign = 'center';
      ctx.fillText(kt.toFixed(1), tx, oy + size + 14);
      ctx.textAlign = 'right';
      ctx.fillText(kt.toFixed(1), ox - 7, ty + 3);
    }

    drawMathText(ctx, 'Transverse k_⊥ (h Mpc^{-1})', ox + size * 0.5, h - 8, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });
    ctx.save();
    ctx.translate(15, oy + size * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Line-of-Sight k_∥ (h Mpc^{-1})', 0, 0, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });
    ctx.restore();

    // Vertical colorbar
    const cbX = ox + size + 12;
    const cbW = 11;
    for (let y = 0; y < size; y++) {
      const t = 1.0 - y / Math.max(1, size - 1);
      const [r, g, b] = rsdHeatmapRgb(t);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, oy + y, cbW, 1.5);
    }
    ctx.strokeStyle = th.border;
    ctx.strokeRect(cbX, oy, cbW, size);
    ctx.fillStyle = th.textSec;
    ctx.font = `500 9.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText(vMax.toFixed(1), cbX + cbW + 4, oy + 8);
    ctx.fillText(((vMin + vMax) * 0.5).toFixed(1), cbX + cbW + 4, oy + size * 0.5 + 3);
    ctx.fillText(vMin.toFixed(1), cbX + cbW + 4, oy + size);
    drawMathText(ctx, 'log₁₀ P_s', cbX - 2, oy - 6, { align: 'left', color: th.textMuted, size: 9.2 });
  }

  private drawRsdMultipoles(): void {
    const d = this.data;
    if (!d || !Array.isArray(d.pk_spectrum) || d.pk_spectrum.length < 4 || !this.rsdMultCanvas) return;
    const setup = setupHiDpiCanvas(this.rsdMultCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 62, r: 18, t: 22, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const pts = d.pk_spectrum.filter(
      (p) => isFiniteNum(p?.k_hmpc) && p.k_hmpc >= 0.01 && p.k_hmpc <= 0.65,
    );
    if (pts.length < 2) return;
    let yMin = 0;
    let yMax = 100;
    for (const p of pts) {
      for (const v of [p.k_hmpc * p.p0_rsd, p.k_hmpc * p.p2_rsd, p.k_hmpc * p.p4_rsd]) {
        if (!Number.isFinite(v)) continue;
        if (v < yMin) yMin = v;
        if (v > yMax) yMax = v;
      }
    }
    yMin = Math.min(yMin * 1.18, -yMax * 0.16);
    yMax = Math.max(yMin + 1e-6, yMax * 1.12);

    const kMin = 0.01;
    const kMax = 0.65;
    const xOf = (k: number): number => pad.l + ((k - kMin) / (kMax - kMin)) * pw;
    const yOf = (v: number): number => pad.t + ph - ((v - yMin) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const kt of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]) {
      const gx = xOf(kt);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    const nYGrid = 5;
    for (let i = 0; i <= nYGrid; i++) {
      const yv = yMin + ((yMax - yMin) * i) / nYGrid;
      const gy = yOf(yv);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    // Zero line (highlights P2 sign flip from Kaiser + to FoG -)
    const yZero = yOf(0);
    ctx.save();
    ctx.strokeStyle = th.textMuted;
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(pad.l, yZero);
    ctx.lineTo(pad.l + pw, yZero);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    const drawMult = (getter: (p: PkPoint) => number, color: string, width: number, dash: number[] = []): void => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const p of pts) {
        const val = getter(p);
        if (!isFiniteNum(val)) {
          started = false;
          continue;
        }
        const x = xOf(p.k_hmpc);
        const y = yOf(p.k_hmpc * val);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          started = false;
          continue;
        }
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

    drawMult((p) => p.p0_rsd, th.accent, 2.3);
    drawMult((p) => p.p2_rsd, th.cyan, 2.1);
    drawMult((p) => p.p4_rsd, th.rose, 1.6, [4, 3]);

    // Annotate P2 zero-crossing (FoG flip) if visible
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1].p2_rsd;
      const cur = pts[i].p2_rsd;
      if (isFiniteNum(prev) && isFiniteNum(cur) && prev > 0 && cur <= 0) {
        const denom = prev - cur;
        if (Math.abs(denom) < 1e-12) continue;
        const t = prev / denom;
        const kFlip = pts[i - 1].k_hmpc + t * (pts[i].k_hmpc - pts[i - 1].k_hmpc);
        const xf = xOf(kFlip);
        ctx.fillStyle = th.cyan;
        ctx.beginPath();
        ctx.arc(xf, yZero, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = th.textSec;
        ctx.font = `600 9.5px ${UI_SANS}`;
        ctx.textAlign = 'left';
        ctx.fillText(`FoG flip k = ${kFlip.toFixed(2)}`, Math.min(xf + 6, pad.l + pw - 92), yZero - 7);
        break;
      }
    }
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    // Axis ticks & labels
    ctx.fillStyle = th.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const kt of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]) {
      ctx.fillText(kt.toFixed(1), xOf(kt), pad.t + ph + 15);
    }
    drawMathText(ctx, 'Wavenumber k (h Mpc^{-1})', pad.l + pw * 0.5, h - 8, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });

    ctx.textAlign = 'right';
    for (let i = 0; i <= nYGrid; i++) {
      const yv = yMin + ((yMax - yMin) * i) / nYGrid;
      ctx.fillText(Math.round(yv).toString(), pad.l - 7, yOf(yv) + 3);
    }
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'k P_ℓ(k) (h^{-2} Mpc^2)', 0, 0, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });
    ctx.restore();

    // Legend (top-right inside plot)
    const legItems = [
      { label: 'k P_0(k) Monopole', color: th.accent, dash: [] },
      { label: 'k P_2(k) Quadrupole', color: th.cyan, dash: [] },
      { label: 'k P_4(k) Hexadecapole', color: th.rose, dash: [4, 3] },
    ];
    const legW = 148;
    const legH = legItems.length * 16 + 10;
    const lx = pad.l + pw - legW - 10;
    const ly = pad.t + 10;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.strokeStyle = th.border;
    ctx.fillRect(lx, ly, legW, legH);
    ctx.strokeRect(lx, ly, legW, legH);
    legItems.forEach((it, idx) => {
      const y = ly + 12 + idx * 16;
      ctx.save();
      ctx.strokeStyle = it.color;
      ctx.lineWidth = 2;
      ctx.setLineDash(it.dash);
      ctx.beginPath();
      ctx.moveTo(lx + 8, y);
      ctx.lineTo(lx + 24, y);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, it.label, lx + 30, y + 3, { align: 'left', color: th.text, size: 9.8 });
    });
  }

  private drawBaoCorrelation(): void {
    const d = this.data;
    if (!d || !Array.isArray(d.xi_profile) || d.xi_profile.length < 4 || !this.xiCanvas) return;
    const setup = setupHiDpiCanvas(this.xiCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 18, t: 22, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const rMin = 20;
    const rMax = 180;
    const pts = d.xi_profile.filter(
      (p) => isFiniteNum(p?.r_hmpc) && p.r_hmpc >= rMin && p.r_hmpc <= rMax,
    );
    if (pts.length < 2) return;
    let yMin = -4;
    let yMax = 20;
    for (const p of pts) {
      if (isFiniteNum(p.r2_xi_bao)) {
        if (p.r2_xi_bao < yMin) yMin = p.r2_xi_bao;
        if (p.r2_xi_bao > yMax) yMax = p.r2_xi_bao;
      }
      if (isFiniteNum(p.r2_xi_nw) && p.r2_xi_nw > yMax) yMax = p.r2_xi_nw;
    }
    yMin = Math.min(yMin - 3, -5);
    yMax = Math.max(yMin + 1e-6, yMax * 1.15);

    const xOf = (r: number): number => pad.l + ((r - rMin) / (rMax - rMin)) * pw;
    const yOf = (v: number): number => pad.t + ph - ((v - yMin) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const rt of [40, 60, 80, 100, 120, 140, 160]) {
      const gx = xOf(rt);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    const nYGrid = 5;
    for (let i = 0; i <= nYGrid; i++) {
      const yv = yMin + ((yMax - yMin) * i) / nYGrid;
      const gy = yOf(yv);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    // Zero line
    const y0 = yOf(0);
    ctx.strokeStyle = th.border;
    ctx.beginPath();
    ctx.moveTo(pad.l, y0);
    ctx.lineTo(pad.l + pw, y0);
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Shade acoustic excess between BAO and no-wiggle near peak [82, 124]
    const bumpPts = pts.filter(
      (p) =>
        p.r_hmpc >= 82 &&
        p.r_hmpc <= 124 &&
        isFiniteNum(p.r2_xi_bao) &&
        isFiniteNum(p.r2_xi_nw) &&
        p.r2_xi_bao >= p.r2_xi_nw,
    );
    if (bumpPts.length >= 2) {
      ctx.fillStyle = th.shadeBao;
      ctx.beginPath();
      ctx.moveTo(xOf(bumpPts[0].r_hmpc), yOf(bumpPts[0].r2_xi_nw));
      for (const p of bumpPts) {
        ctx.lineTo(xOf(p.r_hmpc), yOf(p.r2_xi_bao));
      }
      for (let i = bumpPts.length - 1; i >= 0; i--) {
        ctx.lineTo(xOf(bumpPts[i].r_hmpc), yOf(bumpPts[i].r2_xi_nw));
      }
      ctx.closePath();
      ctx.fill();
    }

    // No-wiggle baseline
    if (this.showNoWiggle) {
      ctx.save();
      ctx.strokeStyle = th.slate;
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      let started = false;
      for (const p of pts) {
        if (!isFiniteNum(p.r2_xi_nw)) {
          started = false;
          continue;
        }
        const x = xOf(p.r_hmpc);
        const y = yOf(p.r2_xi_nw);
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

    // Full BAO correlation curve
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    let baoStarted = false;
    for (const p of pts) {
      if (!isFiniteNum(p.r2_xi_bao)) {
        baoStarted = false;
        continue;
      }
      const x = xOf(p.r_hmpc);
      const y = yOf(p.r2_xi_bao);
      if (!baoStarted) {
        ctx.moveTo(x, y);
        baoStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Vertical BAO peak marker
    if (isFiniteNum(d.r_bao_peak_hmpc) && isFiniteNum(d.xi_bao_peak_r2)) {
      const xPeak = xOf(d.r_bao_peak_hmpc);
      const yPeak = yOf(d.xi_bao_peak_r2);
      ctx.save();
      ctx.strokeStyle = th.cyan;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(xPeak, pad.t + 16);
      ctx.lineTo(xPeak, pad.t + ph);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = th.cyan;
      ctx.beginPath();
      ctx.arc(xPeak, yPeak, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = th.panelBg;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = th.cyan;
      ctx.font = `600 10px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText(`BAO Peak ${d.r_bao_peak_hmpc.toFixed(1)} h⁻¹ Mpc`, xPeak, pad.t + 12);
    }
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const rt of [20, 40, 60, 80, 100, 120, 140, 160, 180]) {
      ctx.fillText(String(rt), xOf(rt), pad.t + ph + 15);
    }
    drawMathText(ctx, 'Comoving Separation r (h^{-1} Mpc)', pad.l + pw * 0.5, h - 8, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });

    ctx.textAlign = 'right';
    for (let i = 0; i <= nYGrid; i++) {
      const yv = yMin + ((yMax - yMin) * i) / nYGrid;
      const lbl = Math.abs(yv) < 0.45 ? '0' : yv.toFixed(0);
      ctx.fillText(lbl, pad.l - 7, yOf(yv) + 3);
    }
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'r^2 ξ(r) (h^{-2} Mpc^2)', 0, 0, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });
    ctx.restore();

    // Legend (top-right)
    const legW = 148;
    const legH = this.showNoWiggle ? 42 : 26;
    const lx = pad.l + pw - legW - 10;
    const ly = pad.t + 18;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.strokeStyle = th.border;
    ctx.fillRect(lx, ly, legW, legH);
    ctx.strokeRect(lx, ly, legW, legH);
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(lx + 8, ly + 13);
    ctx.lineTo(lx + 24, ly + 13);
    ctx.stroke();
    drawMathText(ctx, 'r^2 ξ_BAO(r)', lx + 30, ly + 16, { align: 'left', color: th.text, size: 9.8 });
    if (this.showNoWiggle) {
      ctx.save();
      ctx.strokeStyle = th.slate;
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(lx + 8, ly + 29);
      ctx.lineTo(lx + 24, ly + 29);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, 'r^2 ξ_nw(r) No-Wiggle', lx + 30, ly + 32, { align: 'left', color: th.text, size: 9.8 });
    }
  }

  private drawGrowthFs8(): void {
    const d = this.data;
    if (!d || !Array.isArray(d.growth_curve) || d.growth_curve.length < 4 || !this.fs8Canvas) return;
    const setup = setupHiDpiCanvas(this.fs8Canvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 18, t: 22, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const zMin = 0.0;
    const zMax = 2.1;
    const yMin = 0.18;
    const yMax = 0.68;

    const xOf = (zv: number): number => pad.l + ((zv - zMin) / (zMax - zMin)) * pw;
    const yOf = (fv: number): number => pad.t + ph - ((fv - yMin) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const zt of [0.0, 0.5, 1.0, 1.5, 2.0]) {
      const gx = xOf(zt);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (const yt of [0.2, 0.3, 0.4, 0.5, 0.6]) {
      const gy = yOf(yt);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Model curve f*sigma8(z)
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    let started = false;
    for (const p of d.growth_curve) {
      if (!isFiniteNum(p?.z) || !isFiniteNum(p?.fsigma8)) {
        started = false;
        continue;
      }
      const x = xOf(p.z);
      const y = yOf(p.fsigma8);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Active redshift marker
    if (isFiniteNum(d.z) && isFiniteNum(d.fsigma8_z) && d.z <= zMax) {
      const xz = xOf(d.z);
      const yz = yOf(d.fsigma8_z);
      ctx.save();
      ctx.strokeStyle = th.accent;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(xz, pad.t);
      ctx.lineTo(xz, pad.t + ph);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = th.accent;
      ctx.beginPath();
      ctx.arc(xz, yz, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = th.panelBg;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Observational benchmarks with 1-sigma error bars
    const obsPts = Array.isArray(this.benchmarks?.fsigma8_points) ? this.benchmarks.fsigma8_points : [];
    for (const pt of obsPts) {
      if (!pt || !isFiniteNum(pt.z_eff) || !isFiniteNum(pt.fsigma8) || !isFiniteNum(pt.err) || pt.err < 0) continue;
      if (pt.z_eff > zMax) continue;
      const x = xOf(pt.z_eff);
      const y = yOf(pt.fsigma8);
      const yHi = yOf(pt.fsigma8 + pt.err);
      const yLo = yOf(pt.fsigma8 - pt.err);

      const survey = typeof pt.survey === 'string' ? pt.survey : '';
      const isDesi = survey.startsWith('DESI');
      const isBoss = survey.startsWith('BOSS');
      const isEboss = survey.startsWith('eBOSS');
      const col = isDesi ? th.rose : isBoss ? th.cyan : isEboss ? th.violet : th.emerald;

      ctx.strokeStyle = col;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, yHi);
      ctx.lineTo(x, yLo);
      ctx.moveTo(x - 3, yHi);
      ctx.lineTo(x + 3, yHi);
      ctx.moveTo(x - 3, yLo);
      ctx.lineTo(x + 3, yLo);
      ctx.stroke();

      ctx.fillStyle = col;
      if (isDesi) {
        // Diamond
        ctx.beginPath();
        ctx.moveTo(x, y - 4.8);
        ctx.lineTo(x + 4.8, y);
        ctx.lineTo(x, y + 4.8);
        ctx.lineTo(x - 4.8, y);
        ctx.closePath();
        ctx.fill();
      } else if (isEboss) {
        // Square
        ctx.fillRect(x - 3.5, y - 3.5, 7, 7);
      } else {
        // Circle
        ctx.beginPath();
        ctx.arc(x, y, 3.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const zt of [0.0, 0.5, 1.0, 1.5, 2.0]) {
      ctx.fillText(zt.toFixed(1), xOf(zt), pad.t + ph + 15);
    }
    drawMathText(ctx, 'Redshift z', pad.l + pw * 0.5, h - 8, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });

    ctx.textAlign = 'right';
    for (const yt of [0.2, 0.3, 0.4, 0.5, 0.6]) {
      ctx.fillText(yt.toFixed(1), pad.l - 7, yOf(yt) + 3);
    }
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'f σ_8(z)', 0, 0, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });
    ctx.restore();

    // Legend (top-right inside plot)
    const legItems = [
      { label: 'Active Model fσ_8(z)', color: th.accent, kind: 'line' },
      { label: 'DESI Y1 Full-Shape', color: th.rose, kind: 'diamond' },
      { label: 'BOSS DR12 (Alam+17)', color: th.cyan, kind: 'circle' },
      { label: 'eBOSS DR16 (Alam+21)', color: th.violet, kind: 'square' },
      { label: '6dFGS / SDSS MGS', color: th.emerald, kind: 'circle' },
    ];
    const legW = 152;
    const legH = legItems.length * 15 + 10;
    const lx = pad.l + pw - legW - 10;
    const ly = pad.t + 10;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.strokeStyle = th.border;
    ctx.fillRect(lx, ly, legW, legH);
    ctx.strokeRect(lx, ly, legW, legH);
    legItems.forEach((it, idx) => {
      const y = ly + 11 + idx * 15;
      if (it.kind === 'line') {
        ctx.strokeStyle = it.color;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(lx + 8, y);
        ctx.lineTo(lx + 22, y);
        ctx.stroke();
      } else {
        ctx.fillStyle = it.color;
        const cx = lx + 15;
        if (it.kind === 'diamond') {
          ctx.beginPath();
          ctx.moveTo(cx, y - 3.8);
          ctx.lineTo(cx + 3.8, y);
          ctx.lineTo(cx, y + 3.8);
          ctx.lineTo(cx - 3.8, y);
          ctx.closePath();
          ctx.fill();
        } else if (it.kind === 'square') {
          ctx.fillRect(cx - 3, y - 3, 6, 6);
        } else {
          ctx.beginPath();
          ctx.arc(cx, y, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      drawMathText(ctx, it.label, lx + 28, y + 3, { align: 'left', color: th.text, size: 9.5 });
    });
  }

  private drawHmfCurve(): void {
    const d = this.data;
    if (!d || !Array.isArray(d.hmf_curve) || d.hmf_curve.length < 4 || !this.hmfCanvas) return;
    const setup = setupHiDpiCanvas(this.hmfCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 64, r: 18, t: 22, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const mMin = 10.0;
    const mMax = 15.8;
    const lyMin = -9.5;
    const lyMax = -0.3;

    const xOf = (lm: number): number => pad.l + ((lm - mMin) / (mMax - mMin)) * pw;
    const yOf = (dn: number): number =>
      pad.t + ph - ((Math.log10(Math.max(1e-12, dn)) - lyMin) / (lyMax - lyMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let lm = 10; lm <= 15; lm++) {
      const gx = xOf(lm);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let ly = -9; ly <= -1; ly += 2) {
      const gy = pad.t + ph - ((ly - lyMin) / (lyMax - lyMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    // Mass scale markers (MW, Group, Cluster)
    ctx.save();
    ctx.setLineDash([2, 3]);
    ctx.strokeStyle = th.textMuted;
    for (const [lm, lbl] of [
      [12.0, 'MW'],
      [13.5, 'Group'],
      [14.8, 'Cluster'],
    ] as const) {
      const gx = xOf(lm);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t + 16);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      ctx.fillStyle = th.textMuted;
      ctx.font = `600 9.2px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText(lbl, gx, pad.t + 12);
    }
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    if (this.showZ0Ref) {
      ctx.save();
      ctx.strokeStyle = th.cyan;
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      let started = false;
      for (const p of d.hmf_curve) {
        if (!isFiniteNum(p?.log10_m_hmsun) || !isFiniteNum(p?.dn_dlog10m_z0) || p.dn_dlog10m_z0 <= 0) {
          started = false;
          continue;
        }
        const x = xOf(p.log10_m_hmsun);
        const y = yOf(p.dn_dlog10m_z0);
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

    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    let hmfStarted = false;
    for (const p of d.hmf_curve) {
      if (!isFiniteNum(p?.log10_m_hmsun) || !isFiniteNum(p?.dn_dlog10m_z) || p.dn_dlog10m_z <= 0) {
        hmfStarted = false;
        continue;
      }
      const x = xOf(p.log10_m_hmsun);
      const y = yOf(p.dn_dlog10m_z);
      if (!hmfStarted) {
        ctx.moveTo(x, y);
        hmfStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    for (let lm = 10; lm <= 15; lm++) {
      drawMathText(ctx, `10^{${lm}}`, xOf(lm), pad.t + ph + 15, { align: 'center', color: th.textSec, size: 10 });
    }
    drawMathText(ctx, 'Halo Mass M_{200m} (h^{-1} M_⊙)', pad.l + pw * 0.5, h - 8, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });

    for (let ly = -9; ly <= -1; ly += 2) {
      const gy = pad.t + ph - ((ly - lyMin) / (lyMax - lyMin)) * ph;
      drawMathText(ctx, `10^{${ly}}`, pad.l - 7, gy + 3, { align: 'right', color: th.textSec, size: 10 });
    }
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'dn / d log_{10}M (h^3 Mpc^{-3})', 0, 0, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });
    ctx.restore();

    // Legend (bottom-left)
    const legW = 148;
    const legH = this.showZ0Ref ? 42 : 26;
    const lx = pad.l + 10;
    const ly = pad.t + ph - legH - 10;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.strokeStyle = th.border;
    ctx.fillRect(lx, ly, legW, legH);
    ctx.strokeRect(lx, ly, legW, legH);
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    ctx.moveTo(lx + 8, ly + 13);
    ctx.lineTo(lx + 24, ly + 13);
    ctx.stroke();
    ctx.fillStyle = th.text;
    ctx.font = `600 9.8px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText(`Tinker+08 (z = ${safeFixed(d.z, 2)})`, lx + 30, ly + 16);
    if (this.showZ0Ref) {
      ctx.save();
      ctx.strokeStyle = th.cyan;
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(lx + 8, ly + 29);
      ctx.lineTo(lx + 24, ly + 29);
      ctx.stroke();
      ctx.restore();
      ctx.fillText('Tinker+08 (z = 0.00)', lx + 30, ly + 32);
    }
  }

  private drawHaloBiasCurve(): void {
    const d = this.data;
    if (!d || !Array.isArray(d.hmf_curve) || d.hmf_curve.length < 4 || !this.biasCanvas) return;
    const setup = setupHiDpiCanvas(this.biasCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 18, t: 22, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const mMin = 10.0;
    const mMax = 15.5;
    const pts = d.hmf_curve.filter((p) => isFiniteNum(p?.log10_m_hmsun) && p.log10_m_hmsun <= mMax);
    if (pts.length < 2) return;
    let bMax = 10;
    for (const p of pts) {
      if (isFiniteNum(p.bias_tinker10_z) && p.bias_tinker10_z > bMax) bMax = p.bias_tinker10_z;
    }
    bMax = Math.min(28, Math.max(10, bMax * 1.08));
    const bMin = 0.4;

    const xOf = (lm: number): number => pad.l + ((lm - mMin) / (mMax - mMin)) * pw;
    const yOf = (b: number): number =>
      pad.t + ph - ((Math.log10(Math.max(bMin, b)) - Math.log10(bMin)) / (Math.log10(bMax) - Math.log10(bMin))) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let lm = 10; lm <= 15; lm++) {
      const gx = xOf(lm);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (const bt of [0.5, 1, 2, 5, 10, 20]) {
      if (bt > bMax) continue;
      const gy = yOf(bt);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Active galaxy bias b1 horizontal guide
    if (isFiniteNum(d.bias_b1) && d.bias_b1 > 0) {
      const yb1 = yOf(d.bias_b1);
      ctx.save();
      ctx.strokeStyle = th.rose;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(pad.l, yb1);
      ctx.lineTo(pad.l + pw, yb1);
      ctx.stroke();
      ctx.restore();

      // Find host halo mass matching b1
      for (let i = 1; i < pts.length; i++) {
        const bPrev = pts[i - 1].bias_tinker10_z;
        const bCur = pts[i].bias_tinker10_z;
        if (isFiniteNum(bPrev) && isFiniteNum(bCur) && bPrev <= d.bias_b1 && bCur >= d.bias_b1) {
          const t = (d.bias_b1 - bPrev) / Math.max(1e-6, bCur - bPrev);
          const lmHost = pts[i - 1].log10_m_hmsun + t * (pts[i].log10_m_hmsun - pts[i - 1].log10_m_hmsun);
          if (!Number.isFinite(lmHost)) break;
          const xh = xOf(lmHost);
          ctx.fillStyle = th.rose;
          ctx.beginPath();
          ctx.arc(xh, yb1, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = th.rose;
          ctx.font = `600 9.6px ${UI_SANS}`;
          ctx.textAlign = 'left';
          ctx.fillText(`b₁ = ${d.bias_b1.toFixed(2)} → log₁₀ M = ${lmHost.toFixed(2)}`, pad.l + 10, yb1 - 6);
          break;
        }
      }
    }

    if (this.showZ0Ref) {
      ctx.save();
      ctx.strokeStyle = th.cyan;
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      let started = false;
      for (const p of pts) {
        if (!isFiniteNum(p.bias_tinker10_z0) || p.bias_tinker10_z0 <= 0) {
          started = false;
          continue;
        }
        const x = xOf(p.log10_m_hmsun);
        const y = yOf(p.bias_tinker10_z0);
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

    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    let biasStarted = false;
    for (const p of pts) {
      if (!isFiniteNum(p.bias_tinker10_z) || p.bias_tinker10_z <= 0) {
        biasStarted = false;
        continue;
      }
      const x = xOf(p.log10_m_hmsun);
      const y = yOf(p.bias_tinker10_z);
      if (!biasStarted) {
        ctx.moveTo(x, y);
        biasStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    for (let lm = 10; lm <= 15; lm++) {
      drawMathText(ctx, `10^{${lm}}`, xOf(lm), pad.t + ph + 15, { align: 'center', color: th.textSec, size: 10 });
    }
    drawMathText(ctx, 'Halo Mass M_{200m} (h^{-1} M_⊙)', pad.l + pw * 0.5, h - 8, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });

    ctx.fillStyle = th.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'right';
    for (const bt of [0.5, 1, 2, 5, 10, 20]) {
      if (bt > bMax) continue;
      ctx.fillText(String(bt), pad.l - 7, yOf(bt) + 3);
    }
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Large-Scale Halo Bias b(M, z)', 0, 0, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: '600',
    });
    ctx.restore();

    // Legend (top-left)
    const legW = 152;
    const legH = this.showZ0Ref ? 56 : 40;
    const lx = pad.l + 10;
    const ly = pad.t + 10;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.strokeStyle = th.border;
    ctx.fillRect(lx, ly, legW, legH);
    ctx.strokeRect(lx, ly, legW, legH);
    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    ctx.moveTo(lx + 8, ly + 13);
    ctx.lineTo(lx + 24, ly + 13);
    ctx.stroke();
    ctx.fillStyle = th.text;
    ctx.font = `600 9.8px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText(`Tinker+10 (z = ${safeFixed(d.z, 2)})`, lx + 30, ly + 16);
    if (this.showZ0Ref) {
      ctx.save();
      ctx.strokeStyle = th.cyan;
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(lx + 8, ly + 29);
      ctx.lineTo(lx + 24, ly + 29);
      ctx.stroke();
      ctx.restore();
      ctx.fillText('Tinker+10 (z = 0.00)', lx + 30, ly + 32);
    }
    const yRow3 = this.showZ0Ref ? ly + 45 : ly + 29;
    ctx.save();
    ctx.strokeStyle = th.rose;
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(lx + 8, yRow3);
    ctx.lineTo(lx + 24, yRow3);
    ctx.stroke();
    ctx.restore();
    ctx.fillText(`Active Survey Bias b₁`, lx + 30, yRow3 + 3);
  }

}
