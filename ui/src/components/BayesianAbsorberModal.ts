import '../styles/bayesian-absorber-modal.css';
import { API_BASE } from '../api/client';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { store } from '../state/store';
import type { CosmicObject, IonSpectrum } from '../types';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type ObsCensorFlag = 'detection' | 'upper_limit' | 'lower_limit';
export type AbsorberModelKind = 'single_phase_pie' | 'two_phase_pie_cie' | 'pure_cie';
export type BayesianTabId = 'corner' | 'predictive' | 'evidence' | 'chains';

export interface IonConstraintRow {
  ion: string;
  log_n: number;
  sigma: number;
  flag: ObsCensorFlag;
}

export interface AbsorberPreset {
  id: string;
  name: string;
  short_label: string;
  category: string;
  description: string;
  literature_ref: string;
  redshift: number;
  cloudy_model: string;
  recommended_model: AbsorberModelKind;
  observations: IonConstraintRow[];
}

interface ParameterPosterior {
  key: string;
  label: string;
  latex_label: string;
  unit: string;
  is_derived: boolean;
  median: number;
  mean: number;
  std: number;
  p16: number;
  p84: number;
  p025: number;
  p975: number;
  map_value: number;
  r_hat: number;
  ess: number;
  tau_int: number;
  kde_x: number[];
  kde_y: number[];
  hist_edges: number[];
  hist_counts: number[];
}

interface CornerPair2D {
  row_idx: number;
  col_idx: number;
  x_key: string;
  y_key: string;
  nx: number;
  ny: number;
  x_min: number;
  x_max: number;
  y_min: number;
  y_max: number;
  density: number[];
  level_68: number;
  level_95: number;
  corr_r: number;
}

interface IonPredictiveCheck {
  ion: string;
  label: string;
  obs_log_n: number;
  obs_sigma: number;
  flag: ObsCensorFlag;
  pred_median: number;
  pred_p16: number;
  pred_p84: number;
  pred_p025: number;
  pred_p975: number;
  pred_map: number;
  residual_sigma: number;
  satisfied: boolean;
  phase1_median?: number | null;
  phase2_median?: number | null;
}

interface McmcDiagnostics {
  n_walkers: number;
  n_burn: number;
  n_steps: number;
  n_samples_total: number;
  acceptance_fraction: number;
  max_r_hat: number;
  min_ess: number;
  max_tau_int: number;
  converged: boolean;
  log_likelihood_map: number;
  chi2_detections_map: number;
  n_detections: number;
  n_upper_limits: number;
  n_lower_limits: number;
}

interface ParameterTrace {
  key: string;
  label: string;
  step_indices: number[];
  chains: number[][];
}

interface NestedEvidenceResult {
  model_id: string;
  model_label: string;
  cloudy_model: string;
  model_kind: AbsorberModelKind;
  n_params: number;
  n_live: number;
  n_iterations: number;
  ln_z: number;
  ln_z_err: number;
  information_h: number;
  log_l_max: number;
  delta_ln_z: number;
  posterior_prob: number;
  jeffreys_verdict: string;
}

interface ModelComparisonResult {
  system_name: string;
  redshift: number;
  reference_model_id: string;
  best_model_id: string;
  best_model_label: string;
  delta_ln_z_two_vs_one: number | null;
  delta_ln_z_two_vs_one_err: number | null;
  verdict_summary: string;
  models: NestedEvidenceResult[];
  elapsed_ms: number;
}

interface BayesianInferResult {
  system_name: string;
  redshift: number;
  cloudy_model: string;
  cloudy_model_label: string;
  cloudy_provenance: string;
  model_kind: AbsorberModelKind;
  model_label: string;
  fit_c_alpha: boolean;
  seed: number;
  parameters: ParameterPosterior[];
  extra_derived: ParameterPosterior[];
  corner_pairs: CornerPair2D[];
  scatter_samples: number[][];
  traces: ParameterTrace[];
  predictive_checks: IonPredictiveCheck[];
  diagnostics: McmcDiagnostics;
  evidence_summary?: ModelComparisonResult | null;
  apj_latex: string;
  csv: string;
  elapsed_ms: number;
}

export interface BayesianAbsorberModalOptions {
  getActiveSpectra?: () => IonSpectrum[];
  getActiveObject?: () => CosmicObject;
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const ALL_16_IONS = [
  'HI',
  'OI',
  'MgII',
  'FeII',
  'SiII',
  'CII',
  'SiIII',
  'CIII',
  'SiIV',
  'CIV',
  'NV',
  'OVI',
  'NeVIII',
  'OVII',
  'OVIII',
  'FeXVII',
] as const;

const VALID_ION_SET: ReadonlySet<string> = new Set(ALL_16_IONS);
const VALID_TABS: ReadonlySet<BayesianTabId> = new Set([
  'corner',
  'predictive',
  'evidence',
  'chains',
]);
const VALID_MODEL_KINDS: ReadonlySet<AbsorberModelKind> = new Set([
  'single_phase_pie',
  'two_phase_pie_cie',
  'pure_cie',
]);
const VALID_FLAG_SET: ReadonlySet<ObsCensorFlag> = new Set([
  'detection',
  'upper_limit',
  'lower_limit',
]);
const VALID_CLOUDY_MODELS: ReadonlySet<string> = new Set(['c23-fg20', 'c17-fg11']);
const MAX_OBSERVATIONS = 32;
const MAX_HEATMAP_DIM = 512;
const MAX_CANVAS_DIM = 4096;
const PRIOR_LIMITS = {
  nh: [-10, 4] as const,
  z: [-6, 3] as const,
  t: [2, 9] as const,
  nhi: [8, 24] as const,
};

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function parseFiniteInput(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return Number.NaN;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function sanitizeObservationRow(raw: unknown): IonConstraintRow | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Partial<IonConstraintRow>;
  const ion = typeof row.ion === 'string' ? row.ion.trim() : '';
  if (!VALID_ION_SET.has(ion)) return null;
  const flag: ObsCensorFlag =
    typeof row.flag === 'string' && VALID_FLAG_SET.has(row.flag as ObsCensorFlag)
      ? (row.flag as ObsCensorFlag)
      : 'detection';
  const logN =
    typeof row.log_n === 'number' && Number.isFinite(row.log_n)
      ? clampNumber(row.log_n, 8, 23)
      : 13.5;
  const sigma =
    typeof row.sigma === 'number' && Number.isFinite(row.sigma)
      ? clampNumber(row.sigma, 0.02, 1.0)
      : 0.12;
  return { ion, log_n: logN, sigma, flag };
}

function sanitizeObservations(rows: unknown): IonConstraintRow[] {
  if (!Array.isArray(rows)) return [];
  const out: IonConstraintRow[] = [];
  for (const raw of rows) {
    const clean = sanitizeObservationRow(raw);
    if (clean) out.push(clean);
    if (out.length >= MAX_OBSERVATIONS) break;
  }
  return out;
}

function safeFixed(value: unknown, digits: number, fallback = '--'): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : fallback;
}

function normalizePriorPair(
  rawLo: number,
  rawHi: number,
  min: number,
  max: number,
): [number, number] {
  const cLo = Number.isFinite(rawLo) ? clampNumber(rawLo, min, max) : min;
  const cHi = Number.isFinite(rawHi) ? clampNumber(rawHi, min, max) : max;
  let lo = Math.min(cLo, cHi);
  let hi = Math.max(cLo, cHi);
  if (hi - lo < 0.05) {
    if (hi + 0.1 <= max) {
      hi = Number((lo + 0.1).toFixed(2));
    } else {
      lo = Number((hi - 0.1).toFixed(2));
    }
  }
  return [lo, hi];
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  const text = String(err ?? '').trim();
  return text || 'Unexpected error';
}

/** Presets whose column densities the server computes with CLOUDY, or that are typed in below: no survey measured them. */
const EXAMPLE_ABSORBERS: Record<string, string> = {
  cos_halos_lls: 'Cool LLS',
  cos_halos_ovi_multiphase: 'Warm-Hot O VI',
  ccc_metal_poor_plls: 'Metal-Poor pLLS',
  highz_kodiaq_metal: 'High-z Metal LLS',
};

/** A made-up preset under a name that says so; any other preset unchanged. */
export function nameExampleAbsorber(p: AbsorberPreset): AbsorberPreset {
  const kind = Object.hasOwn(EXAMPLE_ABSORBERS, p.id) ? EXAMPLE_ABSORBERS[p.id] : null;
  if (!kind) return p;
  const z = Number.isFinite(p.redshift) ? ` (z = ${p.redshift.toFixed(2)})` : '';
  return {
    ...p,
    name: `Example: ${kind}${z}, not observed`,
    short_label: `Example: ${kind}`,
    description: `${p.description ?? ''} Example column densities, not observed.`.trim(),
    literature_ref: '',
  };
}

const FALLBACK_PRESETS: AbsorberPreset[] = [
  nameExampleAbsorber({
    id: 'cos_halos_lls',
    name: 'Cool LLS',
    short_label: 'Cool LLS',
    category: 'Low-z CGM',
    description:
      'Cool photoionized Lyman Limit System with saturated C III lower limit and upper limits on O I and O VI.',
    literature_ref: '',
    redshift: 0.22,
    cloudy_model: 'c23-fg20',
    recommended_model: 'single_phase_pie',
    observations: [
      { ion: 'HI', log_n: 17.35, sigma: 0.08, flag: 'detection' },
      { ion: 'OI', log_n: 13.4, sigma: 0.15, flag: 'upper_limit' },
      { ion: 'MgII', log_n: 13.45, sigma: 0.1, flag: 'detection' },
      { ion: 'SiII', log_n: 13.52, sigma: 0.1, flag: 'detection' },
      { ion: 'CII', log_n: 14.55, sigma: 0.1, flag: 'detection' },
      { ion: 'SiIII', log_n: 14.12, sigma: 0.1, flag: 'detection' },
      { ion: 'CIII', log_n: 14.4, sigma: 0.12, flag: 'lower_limit' },
      { ion: 'SiIV', log_n: 13.38, sigma: 0.1, flag: 'detection' },
      { ion: 'CIV', log_n: 13.85, sigma: 0.1, flag: 'detection' },
      { ion: 'OVI', log_n: 13.5, sigma: 0.15, flag: 'upper_limit' },
    ],
  }),
];

/** Marching-squares vector contour segment extractor for a 2D grid. */
function drawSmoothContour(
  ctx: CanvasRenderingContext2D,
  grid: number[],
  nx: number,
  ny: number,
  level: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  strokeStyle: string,
  lineWidth: number,
  dashed: boolean,
): void {
  if (
    !Number.isInteger(nx) ||
    !Number.isInteger(ny) ||
    nx < 2 ||
    ny < 2 ||
    nx > MAX_HEATMAP_DIM ||
    ny > MAX_HEATMAP_DIM ||
    !Number.isFinite(level) ||
    !Array.isArray(grid) ||
    grid.length < nx * ny
  ) {
    return;
  }
  const dx = w / (nx - 1);
  const dy = h / (ny - 1);
  const interp = (a: number, b: number): number => {
    const denom = b - a;
    if (Math.abs(denom) < 1e-12) return 0.5;
    return Math.max(0, Math.min(1, (level - a) / denom));
  };

  ctx.save();
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash(dashed ? [4, 3] : []);
  ctx.beginPath();

  for (let iy = 0; iy < ny - 1; iy++) {
    for (let ix = 0; ix < nx - 1; ix++) {
      // Grid row iy corresponds to y_min -> y_max (bottom -> top on canvas)
      const v00 = grid[iy * nx + ix];
      const v10 = grid[iy * nx + (ix + 1)];
      const v11 = grid[(iy + 1) * nx + (ix + 1)];
      const v01 = grid[(iy + 1) * nx + ix];
      if (
        !Number.isFinite(v00) ||
        !Number.isFinite(v10) ||
        !Number.isFinite(v11) ||
        !Number.isFinite(v01)
      ) {
        continue;
      }

      let mask = 0;
      if (v00 >= level) mask |= 1;
      if (v10 >= level) mask |= 2;
      if (v11 >= level) mask |= 4;
      if (v01 >= level) mask |= 8;
      if (mask === 0 || mask === 15) continue;

      const px = (gx: number) => x0 + gx * dx;
      const py = (gy: number) => y0 + h - gy * dy;

      const pts: Array<[number, number]> = [];
      // bottom edge (00-10)
      if ((mask & 1) !== ((mask >> 1) & 1)) {
        pts.push([px(ix + interp(v00, v10)), py(iy)]);
      }
      // right edge (10-11)
      if (((mask >> 1) & 1) !== ((mask >> 2) & 1)) {
        pts.push([px(ix + 1), py(iy + interp(v10, v11))]);
      }
      // top edge (01-11)
      if (((mask >> 3) & 1) !== ((mask >> 2) & 1)) {
        pts.push([px(ix + interp(v01, v11)), py(iy + 1)]);
      }
      // left edge (00-01)
      if ((mask & 1) !== ((mask >> 3) & 1)) {
        pts.push([px(ix), py(iy + interp(v00, v01))]);
      }

      if (pts.length === 2) {
        ctx.moveTo(pts[0][0], pts[0][1]);
        ctx.lineTo(pts[1][0], pts[1][1]);
      } else if (pts.length === 4) {
        ctx.moveTo(pts[0][0], pts[0][1]);
        ctx.lineTo(pts[1][0], pts[1][1]);
        ctx.moveTo(pts[2][0], pts[2][1]);
        ctx.lineTo(pts[3][0], pts[3][1]);
      }
    }
  }
  ctx.stroke();
  ctx.restore();
}

function kdeHeatColor(t: number, isLight: boolean, cvd: boolean): [number, number, number, number] {
  if (!Number.isFinite(t)) return [0, 0, 0, 0];
  const c = Math.max(0, Math.min(1, t));
  if (c < 0.025) return [0, 0, 0, 0];
  if (cvd) {
    // Cividis-like blue -> gold
    const r = Math.round(isLight ? 240 - c * 195 : 14 + c * 226);
    const g = Math.round(isLight ? 243 - c * 150 : 35 + c * 170);
    const b = Math.round(isLight ? 250 - c * 85 : 95 + c * 70 * (1 - c));
    return [r, g, b, Math.round(Math.min(0.88, c * 0.92) * 255)];
  }
  if (isLight) {
    // Crisp Alabaster publication navy/cerulean density
    const r = Math.round(236 - c * 206);
    const g = Math.round(244 - c * 170);
    const b = Math.round(255 - c * 92);
    return [r, g, b, Math.round(Math.min(0.9, 0.14 + c * 0.78) * 255)];
  }
  // Dark Obsidian luminous cyan -> sapphire -> amber peak
  if (c < 0.65) {
    const u = c / 0.65;
    const r = Math.round(14 + u * 42);
    const g = Math.round(32 + u * 155);
    const b = Math.round(68 + u * 180);
    return [r, g, b, Math.round((0.16 + u * 0.68) * 255)];
  }
  const u = (c - 0.65) / 0.35;
  const r = Math.round(56 + u * 194);
  const g = Math.round(187 + u * 12);
  const b = Math.round(248 - u * 155);
  return [r, g, b, Math.round((0.84 + u * 0.12) * 255)];
}

export class BayesianAbsorberModal {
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
  readonly el: HTMLElement;
  private opts: BayesianAbsorberModalOptions;
  private openState = false;
  private activeTab: BayesianTabId = 'corner';
  private presets: AbsorberPreset[] = [...FALLBACK_PRESETS];
  private activePresetId = 'cos_halos_lls';
  private systemName = FALLBACK_PRESETS[0].name;
  private observations: IonConstraintRow[] = FALLBACK_PRESETS[0].observations.map((o) => ({ ...o }));
  private redshift = 0.22;
  private cloudyModel = 'c23-fg20';
  private modelKind: AbsorberModelKind = 'single_phase_pie';
  private fitCAlpha = false;
  private nWalkers = 40;
  private nSteps = 320;
  private seed = 42043;
  private priorNh: [number, number] = [-5.5, 0.0];
  private priorZ: [number, number] = [-3.0, 0.8];
  private priorT: [number, number] = [3.6, 5.2];
  private priorNhi: [number, number] = [13.0, 20.5];

  private running = false;
  private comparing = false;
  private destroyed = false;
  private listenerAbort = new AbortController();
  private presetsAbortController: AbortController | null = null;
  private inferAbortController: AbortController | null = null;
  private compareAbortController: AbortController | null = null;
  private presetsSeq = 0;
  private inferSeq = 0;
  private compareSeq = 0;
  private openSeq = 0;
  private redrawRafId: number | null = null;
  private revokeTimers: Map<ReturnType<typeof setTimeout>, string> = new Map();
  private result: BayesianInferResult | null = null;
  private comparison: ModelComparisonResult | null = null;
  private hoverCell: { row: number; col: number; xVal: number; yVal: number; info: string } | null =
    null;

  // DOM refs
  private statusPillEl!: HTMLElement;
  private presetBarEl!: HTMLElement;
  private obsTbodyEl!: HTMLTableSectionElement;
  private redshiftInput!: HTMLInputElement;
  private cloudySelect!: HTMLSelectElement;
  private modelSelect!: HTMLSelectElement;
  private cAlphaCheck!: HTMLInputElement;
  private walkersInput!: HTMLInputElement;
  private stepsInput!: HTMLInputElement;
  private seedInput!: HTMLInputElement;
  private runBtn!: HTMLButtonElement;
  private compareBtn!: HTMLButtonElement;
  private bfBadgeEl!: HTMLElement;
  private bfVerdictEl!: HTMLElement;
  private metricsStripEl!: HTMLElement;
  private hoverReadoutEl!: HTMLElement;
  private cornerCanvas!: HTMLCanvasElement;
  private predCanvas!: HTMLCanvasElement;
  private predTableBodyEl!: HTMLTableSectionElement;
  private evCanvas!: HTMLCanvasElement;
  private evTableBodyEl!: HTMLTableSectionElement;
  private chainsCanvas!: HTMLCanvasElement;
  private latexPreEl!: HTMLPreElement;
  private resizeObserver: ResizeObserver | null = null;
  private resizeStageEl: HTMLElement | null = null;
  private unsubStore: (() => void) | null = null;
  private focusTrap: ModalFocusTrap;
  private cornerCellRects: Array<{
    row: number;
    col: number;
    x: number;
    y: number;
    w: number;
    h: number;
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
    corrR?: number;
  }> = [];

  constructor(opts: BayesianAbsorberModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop ba-backdrop';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.setAttribute('aria-label', 'Bayesian Photoionization and MCMC Absorber Inference Lab');
    this.renderShell();
    this.focusTrap = new ModalFocusTrap(this.el, {
      onEscape: () => this.close(),
    });
    this.bindEvents();

    this.unsubStore = store.subscribe((_st, changed) => {
      if (!this.destroyed && this.openState && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.scheduleRedraw();
      }
    });
  }

  private cancelRedraw(): void {
    if (this.redrawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.redrawRafId);
    }
    this.redrawRafId = null;
  }

  private scheduleRedraw(): void {
    this.cancelRedraw();
    if (this.destroyed || !this.openState) return;
    if (typeof requestAnimationFrame === 'function') {
      this.redrawRafId = requestAnimationFrame(() => {
        this.redrawRafId = null;
        if (!this.destroyed && this.openState) {
          this.redrawActiveCanvas();
        }
      });
    } else {
      this.redrawActiveCanvas();
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  async open(presetId?: string): Promise<void> {
    if (this.destroyed) return;
    const seq = ++this.openSeq;
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (this.resizeObserver && this.resizeStageEl) {
      this.resizeObserver.observe(this.resizeStageEl);
    }
    this.focusTrap.activate();
    this._bindRovingTablists();
    uisfx.play('popover-open');

    if (this.presets.length <= 1) {
      await this.fetchPresets();
      if (this.destroyed || !this.openState || seq !== this.openSeq) return;
    }
    const prevPresetId = this.activePresetId;
    if (presetId === 'active_sightline') {
      this.importFromActiveSightline();
    } else if (presetId) {
      this.applyPreset(presetId);
    } else if (!this.result) {
      this.applyPreset(this.activePresetId);
    }

    this.renderObsRows();
    this.syncControls();

    const switchedPreset = this.activePresetId !== prevPresetId;
    if (switchedPreset) {
      this.abortInferenceAndComparison();
      this.resetResultsView();
    }
    if ((!this.result || switchedPreset) && !this.running) {
      void this.runInference();
    } else {
      this.scheduleRedraw();
    }
  }

  private resetResultsView(): void {
    this.result = null;
    this.comparison = null;
    this.hoverCell = null;
    this.cornerCellRects = [];
    if (this.hoverReadoutEl) {
      this.hoverReadoutEl.textContent = 'Hover corner plot to inspect joint posterior density';
    }
    if (this.bfBadgeEl) {
      this.bfBadgeEl.innerHTML = formatMathHtml('Δln Z = --');
    }
    if (this.bfVerdictEl) {
      this.bfVerdictEl.textContent =
        'Run inference to compute Skilling (2004) nested-sampling evidence.';
    }
    if (this.latexPreEl) {
      this.latexPreEl.textContent = '% Run MCMC inference to populate ApJ deluxetable*';
    }
    this.renderMetricsStrip();
    this.renderPredictiveTable();
    this.renderEvidenceTable();
    this.drawCornerPlot();
    this.drawPredictivePlot();
    this.drawEvidencePlot();
    this.drawChainsPlot();
  }

  /** Apply recorded macro parameters (ion, priors, walkers, steps, CLOUDY model) and run inference. */
  applyMacroParams(params: {
    ion: string;
    logNPrior: [number, number];
    logTPrior: [number, number];
    nWalkers: number;
    nSteps: number;
    cloudyModel?: string | null;
  }): void {
    if (this.destroyed || !params || typeof params !== 'object') return;
    if (Number.isFinite(params.nWalkers)) {
      this.nWalkers = Math.max(16, Math.min(128, Math.round(params.nWalkers / 2) * 2));
    }
    if (Number.isFinite(params.nSteps)) {
      this.nSteps = Math.max(80, Math.min(2000, Math.round(params.nSteps)));
    }
    if (
      Array.isArray(params.logNPrior) &&
      params.logNPrior.length === 2 &&
      Number.isFinite(params.logNPrior[0]) &&
      Number.isFinite(params.logNPrior[1])
    ) {
      this.priorNhi = normalizePriorPair(
        params.logNPrior[0],
        params.logNPrior[1],
        PRIOR_LIMITS.nhi[0],
        PRIOR_LIMITS.nhi[1],
      );
    }
    if (
      Array.isArray(params.logTPrior) &&
      params.logTPrior.length === 2 &&
      Number.isFinite(params.logTPrior[0]) &&
      Number.isFinite(params.logTPrior[1])
    ) {
      this.priorT = normalizePriorPair(
        params.logTPrior[0],
        params.logTPrior[1],
        PRIOR_LIMITS.t[0],
        PRIOR_LIMITS.t[1],
      );
    }
    if (typeof params.cloudyModel === 'string' && params.cloudyModel.trim()) {
      const candidate = params.cloudyModel.trim();
      if (
        !this.cloudySelect ||
        Array.from(this.cloudySelect.options).some((o) => o.value === candidate)
      ) {
        this.cloudyModel = candidate;
      }
    }
    const cleanIon = typeof params.ion === 'string' ? params.ion.trim() : '';
    if (
      cleanIon &&
      VALID_ION_SET.has(cleanIon) &&
      !this.observations.some((row) => row.ion === cleanIon)
    ) {
      const midN = Number(((this.priorNhi[0] + this.priorNhi[1]) * 0.5).toFixed(2));
      this.observations = [
        { ion: cleanIon, log_n: clampNumber(midN, 8, 23), sigma: 0.12, flag: 'detection' },
        ...this.observations.slice(0, 7),
      ];
    }
    this.renderObsRows();
    this.syncControls();
    if (this.openState) {
      this.abortInferenceAndComparison();
      void this.runInference();
    }
  }

  private abortInferenceAndComparison(): void {
    this.inferSeq += 1;
    this.compareSeq += 1;
    this.inferAbortController?.abort();
    this.inferAbortController = null;
    this.compareAbortController?.abort();
    this.compareAbortController = null;
    this.running = false;
    this.comparing = false;
    if (this.runBtn) this.runBtn.disabled = false;
    if (this.compareBtn) this.compareBtn.disabled = false;
  }

  private abortPendingRequests(): void {
    this.presetsSeq += 1;
    this.presetsAbortController?.abort();
    this.presetsAbortController = null;
    this.abortInferenceAndComparison();
  }

  close(options?: { silent?: boolean }): void {
    this.openSeq += 1;
    this._unbindRovingTablists();
    this.cancelRedraw();
    this.abortPendingRequests();
    this.hoverCell = null;
    if (this.hoverReadoutEl) {
      this.hoverReadoutEl.textContent = 'Hover corner plot to inspect joint posterior density';
    }
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.resizeObserver?.disconnect();
    this.focusTrap.deactivate({ restoreFocus: !options?.silent });
    if (!options?.silent) {
      uisfx.play('popover-close');
    }
    this.opts.onClose?.();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="ba-card">
        <header class="ba-header">
          <div class="ba-header-top">
            <div class="ba-title-group">
              <span class="ba-icon">${iconSvg('scatter', 14)}</span>
              <h2 class="ba-title">Bayesian Photoionization &amp; MCMC Absorber Lab</h2>
              <span class="ba-status-pill" role="status" aria-live="polite" data-slot="status-pill">Ready (c23.01 / FG20)</span>
            </div>
            <div class="ba-header-actions">
              <button type="button" class="ba-btn" data-action="export-latex" data-cursor="pointer" data-tooltip="Copy ApJ LaTeX deluxetable">ApJ LaTeX</button>
              <button type="button" class="ba-btn" data-action="export-csv" data-cursor="pointer" data-tooltip="Download MCMC posterior CSV">CSV</button>
              <button type="button" class="ba-btn" data-action="export-png" data-cursor="pointer" data-tooltip="Save active publication canvas PNG">PNG</button>
              <button type="button" class="ba-btn ba-btn-primary" data-action="run-mcmc" data-cursor="pointer">Run MCMC Inference</button>
              <button type="button" class="ba-close-btn" data-action="close" data-cursor="pointer" aria-label="Close Bayesian Lab">&times;</button>
            </div>
          </div>
          <div class="ba-header-sub">
            <div class="ba-preset-bar" data-slot="preset-bar"></div>
          </div>
        </header>

        <div class="ba-body">
          <aside class="ba-sidebar">
            <section class="ba-section">
              <div class="ba-section-head">
                <span class="ba-section-title">Multi-Ion Constraints (Censored)</span>
                <div style="display:flex;gap:5px;">
                  <button type="button" class="ba-btn" style="height:24px;padding:0 7px;font-size:10.5px;" data-action="import-sightline" data-cursor="pointer">Active Sightline</button>
                  <button type="button" class="ba-btn" style="height:24px;padding:0 7px;font-size:10.5px;" data-action="add-ion" data-cursor="pointer">+ Ion</button>
                </div>
              </div>
              <table class="ba-obs-table">
                <thead>
                  <tr>
                    <th style="width:22%;">Ion</th>
                    <th style="width:22%;">${formatMathHtml('log N')}</th>
                    <th style="width:20%;">${formatMathHtml('σ')}</th>
                    <th style="width:27%;">Flag</th>
                    <th style="width:28px;"><span class="sr-only">Remove</span></th>
                  </tr>
                </thead>
                <tbody data-slot="obs-tbody"></tbody>
              </table>
            </section>

            <section class="ba-section">
              <div class="ba-section-head">
                <span class="ba-section-title">CLOUDY Grid &amp; Sampler</span>
              </div>
              <div class="ba-grid2">
                <div class="ba-field">
                  <label for="ba-cloudy-model">CLOUDY UVB Grid</label>
                  <select id="ba-cloudy-model" class="ba-select" data-input="cloudy-model">
                    <option value="c23-fg20">c23.01 / FG20</option>
                    <option value="c17-fg11">c17.03 / FG11</option>
                  </select>
                </div>
                <div class="ba-field">
                  <label for="ba-model-kind">Ionization Model</label>
                  <select id="ba-model-kind" class="ba-select" data-input="model-kind">
                    <option value="single_phase_pie">Single-Phase PIE</option>
                    <option value="two_phase_pie_cie">Two-Phase PIE+CIE</option>
                    <option value="pure_cie">Pure CIE</option>
                  </select>
                </div>
              </div>
              <div class="ba-grid3">
                <div class="ba-field">
                  <label for="ba-redshift">${formatMathHtml('Redshift z')}</label>
                  <input id="ba-redshift" type="number" step="0.05" min="0" max="3" class="ba-input" data-input="redshift" />
                </div>
                <div class="ba-field">
                  <label for="ba-walkers">Walkers</label>
                  <input id="ba-walkers" type="number" step="4" min="16" max="128" class="ba-input" data-input="walkers" />
                </div>
                <div class="ba-field">
                  <label for="ba-steps">Steps</label>
                  <input id="ba-steps" type="number" step="40" min="80" max="2000" class="ba-input" data-input="steps" />
                </div>
              </div>
              <div class="ba-grid2" style="align-items:center;">
                <label class="ba-check-row">
                  <input type="checkbox" data-input="fit-c-alpha" />
                  <span>Free ${formatMathHtml('[C/α]')} abundance</span>
                </label>
                <div class="ba-field">
                  <label for="ba-seed">PRNG Seed</label>
                  <input id="ba-seed" type="number" step="1" min="1" class="ba-input" data-input="seed" />
                </div>
              </div>
              <details class="ba-prior-details">
                <summary>Uniform Prior Bounds (${formatMathHtml('$\\log n_{\\rm H},\\,[Z/\\mathrm{H}],\\,\\log T,\\,\\log N_{\\rm HI}$')})</summary>
                <div class="ba-prior-grid">
                  <div class="ba-field">
                    <label for="ba-prior-nh-lo">${formatMathHtml('log n_H')} min / max</label>
                    <div style="display:flex;gap:4px;">
                      <input id="ba-prior-nh-lo" type="number" step="0.2" class="ba-input" data-prior="nh-lo" value="-5.5" aria-label="log n_H prior minimum" />
                      <input id="ba-prior-nh-hi" type="number" step="0.2" class="ba-input" data-prior="nh-hi" value="0.0" aria-label="log n_H prior maximum" />
                    </div>
                  </div>
                  <div class="ba-field">
                    <label for="ba-prior-z-lo">${formatMathHtml('[Z/H]')} min / max</label>
                    <div style="display:flex;gap:4px;">
                      <input id="ba-prior-z-lo" type="number" step="0.2" class="ba-input" data-prior="z-lo" value="-3.0" aria-label="Metallicity [Z/H] prior minimum" />
                      <input id="ba-prior-z-hi" type="number" step="0.2" class="ba-input" data-prior="z-hi" value="0.8" aria-label="Metallicity [Z/H] prior maximum" />
                    </div>
                  </div>
                  <div class="ba-field">
                    <label for="ba-prior-t-lo">${formatMathHtml('log T')} min / max</label>
                    <div style="display:flex;gap:4px;">
                      <input id="ba-prior-t-lo" type="number" step="0.1" class="ba-input" data-prior="t-lo" value="3.6" aria-label="log T prior minimum" />
                      <input id="ba-prior-t-hi" type="number" step="0.1" class="ba-input" data-prior="t-hi" value="5.2" aria-label="log T prior maximum" />
                    </div>
                  </div>
                  <div class="ba-field">
                    <label for="ba-prior-nhi-lo">${formatMathHtml('log N_HI')} min / max</label>
                    <div style="display:flex;gap:4px;">
                      <input id="ba-prior-nhi-lo" type="number" step="0.5" class="ba-input" data-prior="nhi-lo" value="13.0" aria-label="log N_HI prior minimum" />
                      <input id="ba-prior-nhi-hi" type="number" step="0.5" class="ba-input" data-prior="nhi-hi" value="20.5" aria-label="log N_HI prior maximum" />
                    </div>
                  </div>
                </div>
              </details>
            </section>

            <section class="ba-bf-card">
              <div class="ba-bf-head">
                <span class="ba-section-title">Bayes Factor (2-Phase vs 1-Phase)</span>
                <span class="ba-bf-badge" data-slot="bf-badge">${formatMathHtml('Δln Z = --')}</span>
              </div>
              <div class="ba-bf-verdict" data-slot="bf-verdict">Run inference to compute Skilling (2004) nested-sampling evidence.</div>
              <button type="button" class="ba-btn" style="width:100%;justify-content:center;" data-action="compare-models" data-cursor="pointer">
                Compare All 4 Models (Skilling Nested Sampling)
              </button>
            </section>
          </aside>

          <main class="ba-main">
            <div class="ba-metrics-strip" data-slot="metrics-strip"></div>

            <div class="ba-tabs">
              <div class="ba-tab-group" role="tablist" aria-label="Bayesian Absorber tabs">
                <button type="button" id="ba-tab-corner" class="ba-tab-btn active" role="tab" tabindex="0" aria-selected="true" aria-controls="ba-pane-corner" data-tab="corner" data-cursor="pointer">Corner Plot</button>
                <button type="button" id="ba-tab-predictive" class="ba-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="ba-pane-predictive" data-tab="predictive" data-cursor="pointer">Posterior Predictive</button>
                <button type="button" id="ba-tab-evidence" class="ba-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="ba-pane-evidence" data-tab="evidence" data-cursor="pointer">Model Evidence (${formatMathHtml('ln Z')})</button>
                <button type="button" id="ba-tab-chains" class="ba-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="ba-pane-chains" data-tab="chains" data-cursor="pointer">Chains &amp; Diagnostics</button>
              </div>
              <div class="ba-hover-readout" data-slot="hover-readout">Hover corner plot to inspect joint posterior density</div>
            </div>

            <div class="ba-stage">
              <div id="ba-pane-corner" class="ba-tab-pane active" role="tabpanel" aria-labelledby="ba-tab-corner" data-pane="corner">
                <div class="ba-canvas-wrap">
                  <canvas role="img" class="ba-canvas" data-canvas="corner" data-cursor="crosshair" aria-label="Bayesian Absorber corner posterior plot"></canvas>
                </div>
              </div>

              <div id="ba-pane-predictive" class="ba-tab-pane" role="tabpanel" aria-labelledby="ba-tab-predictive" data-pane="predictive">
                <div class="ba-canvas-wrap">
                  <canvas role="img" class="ba-canvas" data-canvas="predictive" data-cursor="crosshair" aria-label="Bayesian Absorber posterior predictive plot"></canvas>
                </div>
                <div class="ba-subtable-wrap">
                  <table class="ba-data-table">
                    <thead>
                      <tr>
                        <th>Ion</th>
                        <th>Observed ${formatMathHtml('log N')}</th>
                        <th>Flag</th>
                        <th>Predicted Median (68% CI)</th>
                        <th>Residual (${formatMathHtml('σ')})</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody data-slot="pred-tbody"></tbody>
                  </table>
                </div>
              </div>

              <div id="ba-pane-evidence" class="ba-tab-pane" role="tabpanel" aria-labelledby="ba-tab-evidence" data-pane="evidence">
                <div class="ba-canvas-wrap">
                  <canvas role="img" class="ba-canvas" data-canvas="evidence" data-cursor="crosshair" aria-label="Bayesian Absorber model evidence plot"></canvas>
                </div>
                <div class="ba-subtable-wrap">
                  <table class="ba-data-table">
                    <thead>
                      <tr>
                        <th>Model</th>
                        <th>Params</th>
                        <th>${formatMathHtml('ln Z ± σ')}</th>
                        <th>${formatMathHtml('Δln Z')}</th>
                        <th>Posterior Prob</th>
                        <th>Jeffreys Scale</th>
                      </tr>
                    </thead>
                    <tbody data-slot="ev-tbody"></tbody>
                  </table>
                </div>
              </div>

              <div id="ba-pane-chains" class="ba-tab-pane" role="tabpanel" aria-labelledby="ba-tab-chains" data-pane="chains">
                <div class="ba-canvas-wrap">
                  <canvas role="img" class="ba-canvas" data-canvas="chains" data-cursor="crosshair" aria-label="Bayesian Absorber MCMC trace chains plot"></canvas>
                </div>
                <div class="ba-latex-box">
                  <div class="ba-section-head">
                    <span class="ba-section-title">ApJ LaTeX Posterior Table</span>
                    <button type="button" class="ba-btn" style="height:24px;padding:0 8px;font-size:10.5px;" data-action="copy-latex" data-cursor="pointer">Copy LaTeX</button>
                  </div>
                  <pre class="ba-latex-pre" data-slot="latex-pre">% Run MCMC inference to populate ApJ deluxetable*</pre>
                </div>
              </div>
            </div>
          </main>
        </div>
      </div>
    `;

    this.statusPillEl = this.el.querySelector('[data-slot="status-pill"]')!;
    this.presetBarEl = this.el.querySelector('[data-slot="preset-bar"]')!;
    this.obsTbodyEl = this.el.querySelector('[data-slot="obs-tbody"]')!;
    this.redshiftInput = this.el.querySelector('[data-input="redshift"]')!;
    this.cloudySelect = this.el.querySelector('[data-input="cloudy-model"]')!;
    this.modelSelect = this.el.querySelector('[data-input="model-kind"]')!;
    this.cAlphaCheck = this.el.querySelector('[data-input="fit-c-alpha"]')!;
    this.walkersInput = this.el.querySelector('[data-input="walkers"]')!;
    this.stepsInput = this.el.querySelector('[data-input="steps"]')!;
    this.seedInput = this.el.querySelector('[data-input="seed"]')!;
    this.runBtn = this.el.querySelector('[data-action="run-mcmc"]')!;
    this.compareBtn = this.el.querySelector('[data-action="compare-models"]')!;
    this.bfBadgeEl = this.el.querySelector('[data-slot="bf-badge"]')!;
    this.bfVerdictEl = this.el.querySelector('[data-slot="bf-verdict"]')!;
    this.metricsStripEl = this.el.querySelector('[data-slot="metrics-strip"]')!;
    this.hoverReadoutEl = this.el.querySelector('[data-slot="hover-readout"]')!;
    this.cornerCanvas = this.el.querySelector('[data-canvas="corner"]')!;
    this.predCanvas = this.el.querySelector('[data-canvas="predictive"]')!;
    this.predTableBodyEl = this.el.querySelector('[data-slot="pred-tbody"]')!;
    this.evCanvas = this.el.querySelector('[data-canvas="evidence"]')!;
    this.evTableBodyEl = this.el.querySelector('[data-slot="ev-tbody"]')!;
    this.chainsCanvas = this.el.querySelector('[data-canvas="chains"]')!;
    this.latexPreEl = this.el.querySelector('[data-slot="latex-pre"]')!;

    this.renderPresetBar();
    this.renderMetricsStrip();
  }

  private bindEvents(): void {
    const sig = { signal: this.listenerAbort.signal };
    this.el.addEventListener(
      'click',
      (e) => {
        if (e.target === this.el && !e.defaultPrevented) {
          this.close();
        }
      },
      sig,
    );

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close(), sig);
    this.runBtn.addEventListener('click', () => void this.runInference(), sig);
    this.compareBtn.addEventListener('click', () => void this.runModelComparison(true), sig);

    this.el.querySelector('[data-action="add-ion"]')?.addEventListener(
      'click',
      () => {
        if (this.observations.length >= MAX_OBSERVATIONS) {
          this.setStatus(`Maximum of ${MAX_OBSERVATIONS} ion constraints reached`, 'err');
          return;
        }
        uisfx.play('click');
        const used = new Set(this.observations.map((o) => o.ion));
        const nextIon = ALL_16_IONS.find((ion) => !used.has(ion)) ?? 'CIV';
        this.observations.push({ ion: nextIon, log_n: 13.5, sigma: 0.12, flag: 'detection' });
        this.renderObsRows();
      },
      sig,
    );

    this.el.querySelector('[data-action="import-sightline"]')?.addEventListener(
      'click',
      () => {
        uisfx.play('select');
        this.importFromActiveSightline();
        this.abortInferenceAndComparison();
        void this.runInference();
      },
      sig,
    );

    this.el.querySelector('[data-action="export-latex"]')?.addEventListener(
      'click',
      () => {
        void this.copyLatex();
      },
      sig,
    );
    this.el.querySelector('[data-action="copy-latex"]')?.addEventListener(
      'click',
      () => {
        void this.copyLatex();
      },
      sig,
    );
    this.el.querySelector('[data-action="export-csv"]')?.addEventListener(
      'click',
      () => {
        this.downloadCsv();
      },
      sig,
    );
    this.el.querySelector('[data-action="export-png"]')?.addEventListener(
      'click',
      () => {
        this.downloadPng();
      },
      sig,
    );

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const tab = btn.dataset.tab as BayesianTabId;
          if (VALID_TABS.has(tab)) this.switchTab(tab);
        },
        sig,
      );
    });

    this.cloudySelect.addEventListener(
      'change',
      () => {
        const candidate = this.cloudySelect.value;
        if (Array.from(this.cloudySelect.options).some((opt) => opt.value === candidate)) {
          this.cloudyModel = candidate;
        }
      },
      sig,
    );
    this.modelSelect.addEventListener(
      'change',
      () => {
        const candidate = this.modelSelect.value as AbsorberModelKind;
        if (VALID_MODEL_KINDS.has(candidate)) {
          this.modelKind = candidate;
        }
      },
      sig,
    );
    this.cAlphaCheck.addEventListener(
      'change',
      () => {
        this.fitCAlpha = this.cAlphaCheck.checked;
      },
      sig,
    );
    this.redshiftInput.addEventListener(
      'change',
      () => {
        const v = parseFiniteInput(this.redshiftInput.value);
        if (Number.isFinite(v)) this.redshift = clampNumber(v, 0, 3);
        this.redshiftInput.value = this.redshift.toFixed(2);
      },
      sig,
    );
    this.walkersInput.addEventListener(
      'change',
      () => {
        const v = parseFiniteInput(this.walkersInput.value);
        if (Number.isFinite(v)) this.nWalkers = clampNumber(Math.round(v / 2) * 2, 16, 128);
        this.walkersInput.value = String(this.nWalkers);
      },
      sig,
    );
    this.stepsInput.addEventListener(
      'change',
      () => {
        const v = parseFiniteInput(this.stepsInput.value);
        if (Number.isFinite(v)) this.nSteps = clampNumber(Math.round(v), 80, 2000);
        this.stepsInput.value = String(this.nSteps);
      },
      sig,
    );
    this.seedInput.addEventListener(
      'change',
      () => {
        const v = parseFiniteInput(this.seedInput.value);
        if (Number.isFinite(v)) this.seed = clampNumber(Math.round(v), 1, 2147483647);
        this.seedInput.value = String(this.seed);
      },
      sig,
    );

    // Prior inputs
    const bindPriorPair = (
      loAttr: string,
      hiAttr: string,
      limits: readonly [number, number],
      getPair: () => [number, number],
      setPair: (pair: [number, number]) => void,
    ) => {
      const loInp = this.el.querySelector<HTMLInputElement>(`[data-prior="${loAttr}"]`);
      const hiInp = this.el.querySelector<HTMLInputElement>(`[data-prior="${hiAttr}"]`);
      const update = (isLo: boolean) => {
        const cur = getPair();
        const rawLo = isLo ? parseFiniteInput(loInp?.value ?? '') : cur[0];
        const rawHi = isLo ? cur[1] : parseFiniteInput(hiInp?.value ?? '');
        const next = normalizePriorPair(
          Number.isFinite(rawLo) ? rawLo : cur[0],
          Number.isFinite(rawHi) ? rawHi : cur[1],
          limits[0],
          limits[1],
        );
        setPair(next);
        if (loInp) loInp.value = String(next[0]);
        if (hiInp) hiInp.value = String(next[1]);
      };
      loInp?.addEventListener('change', () => update(true), sig);
      hiInp?.addEventListener('change', () => update(false), sig);
    };
    bindPriorPair('nh-lo', 'nh-hi', PRIOR_LIMITS.nh, () => this.priorNh, (p) => {
      this.priorNh = p;
    });
    bindPriorPair('z-lo', 'z-hi', PRIOR_LIMITS.z, () => this.priorZ, (p) => {
      this.priorZ = p;
    });
    bindPriorPair('t-lo', 't-hi', PRIOR_LIMITS.t, () => this.priorT, (p) => {
      this.priorT = p;
    });
    bindPriorPair('nhi-lo', 'nhi-hi', PRIOR_LIMITS.nhi, () => this.priorNhi, (p) => {
      this.priorNhi = p;
    });

    // Corner canvas hover crosshair
    this.cornerCanvas.addEventListener('mousemove', (ev) => this.handleCornerHover(ev), sig);
    this.cornerCanvas.addEventListener(
      'mouseleave',
      () => {
        if (this.hoverCell) {
          this.hoverCell = null;
          this.hoverReadoutEl.textContent = 'Hover corner plot to inspect joint posterior density';
          this.drawCornerPlot();
        }
      },
      sig,
    );

    const stage = this.el.querySelector<HTMLElement>('.ba-stage');
    this.resizeStageEl = stage;
    if (stage && typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.destroyed && this.openState) {
          this.redrawActiveCanvas();
        }
      });
    }
  }

  private switchTab(tab: BayesianTabId): void {
    if (!VALID_TABS.has(tab) || this.activeTab === tab) return;
    uisfx.play('select');
    this.activeTab = tab;
    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')),
      (b) => b.dataset.tab === tab,
    );
    this.el.querySelectorAll<HTMLElement>('[data-pane]').forEach((p) => {
      p.classList.toggle('active', p.dataset.pane === tab);
    });
    if (tab === 'evidence' && !this.comparison && !this.comparing) {
      void this.runModelComparison(false);
    }
    this.scheduleRedraw();
  }

  private async fetchPresets(): Promise<void> {
    if (this.destroyed) return;
    this.presetsAbortController?.abort();
    const controller = new AbortController();
    this.presetsAbortController = controller;
    const seq = ++this.presetsSeq;
    try {
      const resp = await fetch(`${API_BASE}/api/bayes/presets`, {
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.presetsSeq) return;
      if (!resp.ok) return;
      const data = (await resp.json()) as { presets?: AbsorberPreset[] };
      if (this.destroyed || controller.signal.aborted || seq !== this.presetsSeq) return;
      if (Array.isArray(data.presets) && data.presets.length > 0) {
        const valid = data.presets.filter(
          (p): p is AbsorberPreset =>
            Boolean(p && typeof p === 'object' && !Array.isArray(p) && typeof p.id === 'string' && p.id.trim()),
        );
        if (valid.length > 0) {
          this.presets = valid.map(nameExampleAbsorber);
          this.renderPresetBar();
        }
      }
    } catch {
      // Keep fallback presets
    } finally {
      if (this.presetsAbortController === controller) {
        this.presetsAbortController = null;
      }
    }
  }

  private renderPresetBar(): void {
    const chips = this.presets
      .map(
        (p) =>
          `<button type="button" class="ba-chip ${p.id === this.activePresetId ? 'active' : ''}" data-preset="${escapeHtml(p.id)}" data-cursor="pointer" data-tooltip="${escapeHtml(typeof p.description === 'string' ? p.description : '')}">${escapeHtml(typeof p.short_label === 'string' ? p.short_label : p.id)}</button>`,
      )
      .join('');
    this.presetBarEl.innerHTML = `
      <span class="ba-preset-label">Presets</span>
      ${chips}
      <button type="button" class="ba-chip ${this.activePresetId === 'active_sightline' ? 'active' : ''}" data-preset="active_sightline" data-cursor="pointer" data-tooltip="Import multi-ion column densities directly from the active 3D sightline">Active Sightline</button>
    `;
    this.presetBarEl.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.preset;
        if (!pid) return;
        uisfx.play('select');
        const prevPresetId = this.activePresetId;
        this.abortInferenceAndComparison();
        if (pid === 'active_sightline') {
          this.importFromActiveSightline();
        } else {
          this.applyPreset(pid);
        }
        this.renderObsRows();
        this.syncControls();
        if (this.activePresetId !== prevPresetId) {
          this.resetResultsView();
        }
        void this.runInference();
      });
    });
  }

  private applyPreset(id: string): void {
    const found = this.presets.find((p) => p.id === id) ?? this.presets[0];
    if (!found) return;
    this.activePresetId = found.id;
    this.systemName = typeof found.name === 'string' && found.name.trim() ? found.name : found.id;
    this.redshift =
      typeof found.redshift === 'number' && Number.isFinite(found.redshift)
        ? clampNumber(found.redshift, 0, 3)
        : 0.22;
    this.cloudyModel =
      typeof found.cloudy_model === 'string' && VALID_CLOUDY_MODELS.has(found.cloudy_model)
        ? found.cloudy_model
        : 'c23-fg20';
    this.modelKind =
      typeof found.recommended_model === 'string' && VALID_MODEL_KINDS.has(found.recommended_model)
        ? found.recommended_model
        : 'single_phase_pie';
    this.observations = sanitizeObservations(found.observations);
    this.comparison = null;
    this.hoverCell = null;
    if (this.hoverReadoutEl) {
      this.hoverReadoutEl.textContent = 'Hover corner plot to inspect joint posterior density';
    }
    this.renderPresetBar();
  }

  /** Name sent with a run: a preset's own name holds only while its column densities are unchanged. */
  private requestName(): string {
    const p = this.presets.find((x) => x.id === this.activePresetId);
    return p && JSON.stringify(sanitizeObservations(p.observations)) !== JSON.stringify(sanitizeObservations(this.observations))
      ? `Edited constraints, started from ${p.short_label}`
      : this.systemName;
  }

  private importFromActiveSightline(): void {
    const specs = this.opts.getActiveSpectra?.() ?? [];
    const obj = this.opts.getActiveObject?.() ?? store.get().activeObject;
    const objName = typeof obj?.name === 'string' && obj.name.trim() ? obj.name : 'Target';
    const objZ = obj?.redshift;
    const imported: IonConstraintRow[] = [];
    for (const s of specs) {
      if (!s || typeof s.ionId !== 'string') continue;
      const ionName = s.ionId.replace(/\s+.*/, '');
      if (!VALID_ION_SET.has(ionName)) continue;
      if (!Number.isFinite(s.logNTotal) || s.logNTotal <= 0) continue;
      const logN = clampNumber(Number(s.logNTotal.toFixed(2)), 8, 23);
      // Classify very weak ions as upper limits and heavily optically thick transitions as lower limits
      let flag: ObsCensorFlag = 'detection';
      let sigma = 0.1;
      if (ionName !== 'HI' && logN < 12.6) {
        flag = 'upper_limit';
        sigma = 0.15;
      } else if (ionName !== 'HI' && logN > 15.2 && Number.isFinite(s.ewMilliA) && s.ewMilliA > 450) {
        flag = 'lower_limit';
        sigma = 0.12;
      }
      imported.push({
        ion: ionName,
        log_n: flag === 'upper_limit' ? clampNumber(Number(Math.max(12.6, logN + 0.3).toFixed(2)), 8, 23) : logN,
        sigma,
        flag,
      });
    }

    if (imported.length >= 3) {
      this.activePresetId = 'active_sightline';
      this.systemName = `${objName} Active Sightline`;
      this.redshift = typeof objZ === 'number' && Number.isFinite(objZ) ? clampNumber(objZ, 0, 3) : 0.2;
      this.modelKind = 'single_phase_pie';
      this.comparison = null;
      this.hoverCell = null;
      if (this.hoverReadoutEl) {
        this.hoverReadoutEl.textContent = 'Hover corner plot to inspect joint posterior density';
      }
      this.observations = imported.slice(0, 10);
      this.opts.onNotify?.(
        'Imported Active Sightline',
        `${this.observations.length} ion constraints from ${objName}`,
      );
    } else {
      this.opts.onNotify?.(
        'Sightline has < 3 active ions',
        'Retained current constraints (cast a CGM sightline to import)',
      );
    }
    this.renderPresetBar();
    this.renderObsRows();
    this.syncControls();
  }

  private syncControls(): void {
    this.redshiftInput.value = clampNumber(
      Number.isFinite(this.redshift) ? this.redshift : 0.22,
      0,
      3,
    ).toFixed(2);
    this.cloudySelect.value = this.cloudyModel;
    this.modelSelect.value = this.modelKind;
    this.cAlphaCheck.checked = this.fitCAlpha;
    this.walkersInput.value = String(this.nWalkers);
    this.stepsInput.value = String(this.nSteps);
    this.seedInput.value = String(this.seed);
    const setPriorVal = (attr: string, val: number) => {
      const inp = this.el.querySelector<HTMLInputElement>(`[data-prior="${attr}"]`);
      if (inp) inp.value = String(val);
    };
    setPriorVal('nh-lo', this.priorNh[0]);
    setPriorVal('nh-hi', this.priorNh[1]);
    setPriorVal('z-lo', this.priorZ[0]);
    setPriorVal('z-hi', this.priorZ[1]);
    setPriorVal('t-lo', this.priorT[0]);
    setPriorVal('t-hi', this.priorT[1]);
    setPriorVal('nhi-lo', this.priorNhi[0]);
    setPriorVal('nhi-hi', this.priorNhi[1]);
  }

  private renderObsRows(): void {
    const flagText = (f: ObsCensorFlag) =>
      f === 'detection' ? 'Det' : f === 'upper_limit' ? '< Upper' : '> Lower';
    const flagClass = (f: ObsCensorFlag) =>
      f === 'detection' ? 'is-det' : f === 'upper_limit' ? 'is-ul' : 'is-ll';
    const flagLabel = (f: ObsCensorFlag) =>
      f === 'detection' ? 'Detection' : f === 'upper_limit' ? 'Upper limit' : 'Lower limit';

    this.obsTbodyEl.innerHTML = this.observations
      .map((row, idx) => {
        const safeIon = escapeHtml(row.ion);
        const safeLogN = safeFixed(row.log_n, 2, '13.50');
        const safeSigma = safeFixed(row.sigma, 2, '0.12');
        const ionOpts = ALL_16_IONS.map(
          (ion) => `<option value="${ion}" ${ion === row.ion ? 'selected' : ''}>${ion}</option>`,
        ).join('');
        return `
          <tr data-row="${idx}">
            <td>
              <select class="ba-select" data-col="ion" aria-label="Ion species for constraint row ${idx + 1}">${ionOpts}</select>
            </td>
            <td>
              <input type="number" step="0.05" min="8" max="23" class="ba-input" data-col="log_n" aria-label="Log10 column density for ${safeIon} row ${idx + 1}" value="${safeLogN}" />
            </td>
            <td>
              <input type="number" step="0.02" min="0.02" max="1.0" class="ba-input" data-col="sigma" aria-label="Column density uncertainty sigma for ${safeIon} row ${idx + 1}" value="${safeSigma}" />
            </td>
            <td>
              <button type="button" class="ba-flag-btn ${flagClass(row.flag)}" data-col="flag" data-cursor="pointer" aria-label="Constraint flag for ${safeIon}: ${flagLabel(row.flag)}" data-tooltip="Click to toggle Detection / Upper Limit (<) / Lower Limit (> sat)">${flagText(row.flag)}</button>
            </td>
            <td>
              <button type="button" class="ba-del-btn" data-col="del" data-cursor="pointer" ${this.observations.length <= 1 ? 'disabled' : ''} aria-label="Remove ${safeIon} constraint row ${idx + 1}" data-tooltip="Remove ion constraint">&times;</button>
            </td>
          </tr>
        `;
      })
      .join('');

    this.obsTbodyEl.querySelectorAll<HTMLTableRowElement>('tr').forEach((tr) => {
      const idx = Number(tr.dataset.row);
      if (!Number.isInteger(idx) || idx < 0 || idx >= this.observations.length) return;
      tr.querySelector<HTMLSelectElement>('[data-col="ion"]')?.addEventListener('change', (e) => {
        if (!this.observations[idx]) return;
        const nextIon = (e.target as HTMLSelectElement).value;
        if (!VALID_ION_SET.has(nextIon)) return;
        this.observations[idx].ion = nextIon;
        tr.querySelector<HTMLInputElement>('[data-col="log_n"]')?.setAttribute(
          'aria-label',
          `Log10 column density for ${nextIon} row ${idx + 1}`,
        );
        tr.querySelector<HTMLInputElement>('[data-col="sigma"]')?.setAttribute(
          'aria-label',
          `Column density uncertainty sigma for ${nextIon} row ${idx + 1}`,
        );
        tr.querySelector<HTMLButtonElement>('[data-col="flag"]')?.setAttribute(
          'aria-label',
          `Constraint flag for ${nextIon}: ${flagLabel(this.observations[idx].flag)}`,
        );
        tr.querySelector<HTMLButtonElement>('[data-col="del"]')?.setAttribute(
          'aria-label',
          `Remove ${nextIon} constraint row ${idx + 1}`,
        );
      });
      tr.querySelector<HTMLInputElement>('[data-col="log_n"]')?.addEventListener('change', (e) => {
        const input = e.target as HTMLInputElement;
        if (!this.observations[idx]) return;
        const v = parseFiniteInput(input.value);
        if (Number.isFinite(v)) {
          this.observations[idx].log_n = clampNumber(v, 8, 23);
        }
        input.value = this.observations[idx].log_n.toFixed(2);
      });
      tr.querySelector<HTMLInputElement>('[data-col="sigma"]')?.addEventListener('change', (e) => {
        const input = e.target as HTMLInputElement;
        if (!this.observations[idx]) return;
        const v = parseFiniteInput(input.value);
        if (Number.isFinite(v)) {
          this.observations[idx].sigma = clampNumber(v, 0.02, 1.0);
        }
        input.value = this.observations[idx].sigma.toFixed(2);
      });
      tr.querySelector<HTMLButtonElement>('[data-col="flag"]')?.addEventListener('click', () => {
        if (!this.observations[idx]) return;
        uisfx.play('click');
        const cur = this.observations[idx].flag;
        this.observations[idx].flag =
          cur === 'detection'
            ? 'upper_limit'
            : cur === 'upper_limit'
              ? 'lower_limit'
              : 'detection';
        this.renderObsRows();
      });
      tr.querySelector<HTMLButtonElement>('[data-col="del"]')?.addEventListener('click', () => {
        if (this.observations.length <= 1 || !this.observations[idx]) return;
        uisfx.play('click');
        this.observations.splice(idx, 1);
        this.renderObsRows();
      });
    });
  }

  private setStatus(text: string, kind: 'idle' | 'busy' | 'ok' | 'err'): void {
    if (!this.statusPillEl || this.destroyed) return;
    this.statusPillEl.textContent = text;
    this.statusPillEl.className = `ba-status-pill ${kind === 'ok' ? 'is-ok' : kind === 'busy' ? 'is-busy' : kind === 'err' ? 'is-err' : ''}`;
  }

  private buildPriorPayload() {
    this.priorNh = normalizePriorPair(
      this.priorNh[0],
      this.priorNh[1],
      PRIOR_LIMITS.nh[0],
      PRIOR_LIMITS.nh[1],
    );
    this.priorZ = normalizePriorPair(
      this.priorZ[0],
      this.priorZ[1],
      PRIOR_LIMITS.z[0],
      PRIOR_LIMITS.z[1],
    );
    this.priorT = normalizePriorPair(
      this.priorT[0],
      this.priorT[1],
      PRIOR_LIMITS.t[0],
      PRIOR_LIMITS.t[1],
    );
    this.priorNhi = normalizePriorPair(
      this.priorNhi[0],
      this.priorNhi[1],
      PRIOR_LIMITS.nhi[0],
      PRIOR_LIMITS.nhi[1],
    );
    return {
      log_nh: this.priorNh,
      log_z: this.priorZ,
      log_t: this.priorT,
      log_n_hi: this.priorNhi,
    };
  }

  async runInference(): Promise<void> {
    if (this.running || this.destroyed) return;
    const cleanObs = sanitizeObservations(this.observations);
    if (cleanObs.length === 0) {
      this.setStatus('Add at least one ion constraint before running inference', 'err');
      return;
    }
    this.observations = cleanObs;
    this.running = true;
    this.runBtn.disabled = true;
    this.setStatus('Sampling CLOUDY posterior (Goodman-Weare MCMC)...', 'busy');
    if (!this.result) {
      this.renderMetricsStrip();
      this.renderPredictiveTable();
    }

    this.inferAbortController?.abort();
    const controller = new AbortController();
    this.inferAbortController = controller;
    const seq = ++this.inferSeq;
    try {
      const payload = {
        observations: cleanObs,
        redshift: clampNumber(Number.isFinite(this.redshift) ? this.redshift : 0.22, 0, 3),
        cloudy_model: this.cloudyModel,
        model_kind: this.modelKind,
        fit_c_alpha: this.fitCAlpha,
        priors: this.buildPriorPayload(),
        n_walkers: clampNumber(Math.round((Number.isFinite(this.nWalkers) ? this.nWalkers : 40) / 2) * 2, 16, 128),
        n_burn: Math.round(clampNumber(Number.isFinite(this.nSteps) ? this.nSteps : 320, 80, 2000) * 0.65),
        n_steps: clampNumber(Math.round(Number.isFinite(this.nSteps) ? this.nSteps : 320), 80, 2000),
        seed: clampNumber(Math.round(Number.isFinite(this.seed) ? this.seed : 42043), 1, 2147483647),
        compute_evidence: true,
        n_live: 100,
        system_name: this.requestName(),
      };
      const resp = await fetch(`${API_BASE}/api/bayesian/infer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.inferSeq) return;
      if (!resp.ok) {
        const err = (await resp.json().catch(() => null)) as { error?: unknown } | null;
        const msg =
          err && typeof err === 'object' && typeof err.error === 'string' && err.error.trim()
            ? err.error
            : `HTTP ${resp.status}`;
        throw new Error(msg);
      }
      const data = (await resp.json()) as BayesianInferResult;
      if (this.destroyed || controller.signal.aborted || seq !== this.inferSeq) return;
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('Malformed inference response');
      }
      this.result = data;
      this.hoverCell = null;
      if (this.hoverReadoutEl) {
        this.hoverReadoutEl.textContent = 'Hover corner plot to inspect joint posterior density';
      }
      if (data.evidence_summary && !this.comparison) {
        this.updateBayesFactorCard(data.evidence_summary);
      }
      this.renderMetricsStrip();
      this.renderPredictiveTable();
      this.latexPreEl.textContent = typeof data.apj_latex === 'string' ? data.apj_latex : '';
      this.setStatus(
        `${typeof data.model_label === 'string' ? data.model_label : ''}\u2003R̂max ${safeFixed(data.diagnostics?.max_r_hat, 3)}\u2003${safeFixed(data.elapsed_ms, 0)} ms`,
        'ok',
      );
      this.scheduleRedraw();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.inferSeq) return;
      const msg = formatErrorMessage(err);
      this.setStatus(`Error: ${msg}`, 'err');
      this.opts.onNotify?.('Bayesian inference failed', msg);
    } finally {
      if (this.inferAbortController === controller) {
        this.inferAbortController = null;
      }
      if (seq === this.inferSeq) {
        this.running = false;
        if (!this.destroyed) {
          this.runBtn.disabled = false;
          if (!this.result) {
            this.renderMetricsStrip();
            this.renderPredictiveTable();
          }
        }
      }
    }
  }

  async runModelComparison(switchToTab: boolean): Promise<void> {
    if (this.comparing || this.destroyed) return;
    const cleanObs = sanitizeObservations(this.observations);
    if (cleanObs.length === 0) {
      this.setStatus('Add at least one ion constraint before comparing models', 'err');
      return;
    }
    this.observations = cleanObs;
    this.comparing = true;
    this.compareBtn.disabled = true;
    if (switchToTab) {
      this.switchTab('evidence');
    }
    this.setStatus('Running 4-model Skilling Nested Sampling (ln Z)...', 'busy');
    if (!this.comparison && !this.result?.evidence_summary) {
      this.renderEvidenceTable();
    }
    this.compareAbortController?.abort();
    const controller = new AbortController();
    this.compareAbortController = controller;
    const seq = ++this.compareSeq;
    try {
      const resp = await fetch(`${API_BASE}/api/bayes/model-compare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          observations: cleanObs,
          redshift: clampNumber(Number.isFinite(this.redshift) ? this.redshift : 0.22, 0, 3),
          priors: this.buildPriorPayload(),
          fit_c_alpha: this.fitCAlpha,
          n_live: 120,
          seed: clampNumber(Math.round(Number.isFinite(this.seed) ? this.seed : 42043), 1, 2147483647),
          system_name: this.requestName(),
        }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.compareSeq) return;
      if (!resp.ok) {
        const err = (await resp.json().catch(() => null)) as { error?: unknown } | null;
        const msg =
          err && typeof err === 'object' && typeof err.error === 'string' && err.error.trim()
            ? err.error
            : `HTTP ${resp.status}`;
        throw new Error(msg);
      }
      const cmp = (await resp.json()) as ModelComparisonResult;
      if (this.destroyed || controller.signal.aborted || seq !== this.compareSeq) return;
      if (!cmp || typeof cmp !== 'object' || Array.isArray(cmp)) {
        throw new Error('Malformed model comparison response');
      }
      this.comparison = cmp;
      this.updateBayesFactorCard(cmp);
      this.renderEvidenceTable();
      this.setStatus(`Nested Sampling complete (${safeFixed(cmp.elapsed_ms, 0)} ms)`, 'ok');
      this.scheduleRedraw();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.compareSeq) return;
      const msg = formatErrorMessage(err);
      this.setStatus(`Comparison error: ${msg}`, 'err');
    } finally {
      if (this.compareAbortController === controller) {
        this.compareAbortController = null;
      }
      if (seq === this.compareSeq) {
        this.comparing = false;
        if (!this.destroyed) {
          this.compareBtn.disabled = false;
          if (!this.comparison && !this.result?.evidence_summary) {
            this.renderEvidenceTable();
          }
        }
      }
    }
  }

  private updateBayesFactorCard(ev: ModelComparisonResult): void {
    const dz = ev.delta_ln_z_two_vs_one;
    const err = ev.delta_ln_z_two_vs_one_err;
    if (typeof dz === 'number' && Number.isFinite(dz)) {
      const sign = dz >= 0 ? '+' : '';
      const safeErr = typeof err === 'number' && Number.isFinite(err) ? err : 0;
      this.bfBadgeEl.innerHTML = formatMathHtml(
        `Δln Z = ${sign}${dz.toFixed(2)} ± ${safeErr.toFixed(2)}`,
      );
    } else {
      this.bfBadgeEl.innerHTML = formatMathHtml('Δln Z = --');
    }
    this.bfVerdictEl.innerHTML = formatMathHtml(
      typeof ev.verdict_summary === 'string' ? ev.verdict_summary : '',
    );
  }

  private renderMetricsStrip(): void {
    if (!this.metricsStripEl) return;
    const r = this.result;
    if (!r) {
      if (this.running) {
        this.metricsStripEl.innerHTML = `<div style="grid-column:1/-1;">${renderSkeletonCardStack({
          label: 'Sampling CLOUDY MCMC posterior metrics',
          cards: [
            { titleWidth: 50, lineWidths: [78], compact: true },
            { titleWidth: 44, lineWidths: [72], compact: true },
          ],
        })}</div>`;
        return;
      }
      this.metricsStripEl.innerHTML = `
        <div class="ba-metric-card"><div class="ba-metric-k">${formatMathHtml('log n_H')}</div><div class="ba-metric-v">--</div><div class="ba-metric-sub">Hydrogen density</div></div>
        <div class="ba-metric-card"><div class="ba-metric-k">${formatMathHtml('[Z/H]')}</div><div class="ba-metric-v">--</div><div class="ba-metric-sub">Gas metallicity</div></div>
        <div class="ba-metric-card"><div class="ba-metric-k">${formatMathHtml('log T')}</div><div class="ba-metric-v">--</div><div class="ba-metric-sub">Temperature [K]</div></div>
        <div class="ba-metric-card"><div class="ba-metric-k">${formatMathHtml('log U')}</div><div class="ba-metric-v">--</div><div class="ba-metric-sub">Ionization param</div></div>
        <div class="ba-metric-card"><div class="ba-metric-k">${formatMathHtml('log L_cloud')}</div><div class="ba-metric-v">--</div><div class="ba-metric-sub">Cloud size [kpc]</div></div>
        <div class="ba-metric-card"><div class="ba-metric-k">${formatMathHtml('R̂ / Acc')}</div><div class="ba-metric-v">--</div><div class="ba-metric-sub">Convergence</div></div>
      `;
      return;
    }

    const allParams = [
      ...(Array.isArray(r.parameters) ? r.parameters : []),
      ...(Array.isArray(r.extra_derived) ? r.extra_derived : []),
    ];
    const find = (k: string) => allParams.find((p) => p && typeof p === 'object' && p.key === k);
    const fmtMed = (p?: ParameterPosterior) => {
      if (!p || !Number.isFinite(p.median) || !Number.isFinite(p.p16) || !Number.isFinite(p.p84)) {
        return '--';
      }
      const hi = (p.p84 - p.median).toFixed(2);
      const lo = (p.median - p.p16).toFixed(2);
      return `${p.median.toFixed(2)} (+${hi}/-${lo})`;
    };

    const pNh = find('log_nh') ?? find('log_nh_col');
    const pZ = find('log_z');
    const pT = find('log_t');
    const pU = find('log_u');
    const pL = find('log_l_kpc');
    const pP = find('log_p_kb');

    const fmtHtmlParam = (lbl: string) => {
      switch (lbl) {
        case 'log n_H':
          return formatMathHtml('$\\log n_{\\rm H}$');
        case '[Z/H]':
          return formatMathHtml('$[Z/\\mathrm{H}]$');
        case 'log T':
          return formatMathHtml('$\\log T$');
        case 'log T_1':
          return formatMathHtml('$\\log T_1$');
        case 'log T_2':
          return formatMathHtml('$\\log T_2$');
        case 'log U':
          return formatMathHtml('$\\log U$');
        case 'log U_1':
          return formatMathHtml('$\\log U_1$');
        case 'log L_cloud':
          return formatMathHtml('$\\log L_{\\rm cloud}$');
        case 'log L_1':
          return formatMathHtml('$\\log L_1$');
        case 'log L_nom':
          return formatMathHtml('$\\log L_{\\rm nom}$');
        case 'log N_H':
          return formatMathHtml('$\\log N_{\\rm H}$');
        default:
          return formatMathHtml(lbl);
      }
    };

    this.metricsStripEl.innerHTML = `
      <div class="ba-metric-card">
        <div class="ba-metric-k">${fmtHtmlParam(pNh?.label ?? 'log n_H')}</div>
        <div class="ba-metric-v">${fmtMed(pNh)}</div>
        <div class="ba-metric-sub">${formatMathHtml(pNh?.unit ? `[${pNh.unit}]` : 'Density')}</div>
      </div>
      <div class="ba-metric-card">
        <div class="ba-metric-k">${fmtHtmlParam('[Z/H]')}</div>
        <div class="ba-metric-v">${fmtMed(pZ)}</div>
        <div class="ba-metric-sub">Solar-relative dex</div>
      </div>
      <div class="ba-metric-card">
        <div class="ba-metric-k">${fmtHtmlParam(pT?.label ?? 'log T')}</div>
        <div class="ba-metric-v">${fmtMed(pT)}</div>
        <div class="ba-metric-sub">${pP && Number.isFinite(pP.median) ? formatMathHtml(`$\\log(P/k_{\\rm B}) = ${pP.median.toFixed(2)}$`) : 'Temperature [K]'}</div>
      </div>
      <div class="ba-metric-card">
        <div class="ba-metric-k">${fmtHtmlParam(pU?.label ?? 'log U')}</div>
        <div class="ba-metric-v">${fmtMed(pU)}</div>
        <div class="ba-metric-sub">${escapeHtml(typeof r.cloudy_model_label === 'string' ? r.cloudy_model_label : '')}</div>
      </div>
      <div class="ba-metric-card">
        <div class="ba-metric-k">${fmtHtmlParam(pL?.label ?? 'log L_cloud')}</div>
        <div class="ba-metric-v">${fmtMed(pL)}</div>
        <div class="ba-metric-sub">Path length [kpc]</div>
      </div>
      <div class="ba-metric-card">
        <div class="ba-metric-k">${formatMathHtml('$\\hat{R}_{\\rm max}$ / Acc / ESS')}</div>
        <div class="ba-metric-v">${safeFixed(r.diagnostics?.max_r_hat, 3)} / ${typeof r.diagnostics?.acceptance_fraction === 'number' && Number.isFinite(r.diagnostics.acceptance_fraction) ? `${(r.diagnostics.acceptance_fraction * 100).toFixed(0)}%` : '--'}</div>
        <div class="ba-metric-sub">ESS ${typeof r.diagnostics?.min_ess === 'number' && Number.isFinite(r.diagnostics.min_ess) ? Math.round(r.diagnostics.min_ess) : '--'} (${r.diagnostics?.converged ? 'Converged' : 'Check steps'})</div>
      </div>
    `;
  }

  private renderPredictiveTable(): void {
    if (!this.predTableBodyEl) return;
    const r = this.result;
    if (!r) {
      this.predTableBodyEl.innerHTML = this.running
        ? `<tr><td colspan="6">${renderSkeletonLines({
            label: 'Computing posterior predictive ion column densities',
            widths: [60, 84, 52],
            includeTitle: true,
          })}</td></tr>`
        : '';
      return;
    }
    const checks = Array.isArray(r.predictive_checks) ? r.predictive_checks : [];
    this.predTableBodyEl.innerHTML = checks
      .map((c) => {
        if (!c || typeof c !== 'object') return '';
        const flagSym =
          c.flag === 'detection'
            ? `${safeFixed(c.obs_log_n, 2)} ± ${safeFixed(c.obs_sigma, 2)}`
            : c.flag === 'upper_limit'
              ? `< ${safeFixed(c.obs_log_n, 2)}`
              : c.flag === 'lower_limit'
                ? `> ${safeFixed(c.obs_log_n, 2)}`
                : safeFixed(c.obs_log_n, 2);
        const flagLbl =
          c.flag === 'detection'
            ? 'Detected'
            : c.flag === 'upper_limit'
              ? 'Upper Limit'
              : c.flag === 'lower_limit'
                ? 'Lower Limit'
                : 'Unknown';
        const statusColor = c.satisfied ? 'var(--emerald, #34d399)' : '#f59e0b';
        const resSign = typeof c.residual_sigma === 'number' && Number.isFinite(c.residual_sigma) && c.residual_sigma >= 0 ? '+' : '';
        return `
          <tr>
            <td class="is-text">${escapeHtml(typeof c.label === 'string' ? c.label : '')}</td>
            <td>${flagSym}</td>
            <td class="is-text">${flagLbl}</td>
            <td>${safeFixed(c.pred_median, 2)} [${safeFixed(c.pred_p16, 2)}, ${safeFixed(c.pred_p84, 2)}]</td>
            <td>${resSign}${safeFixed(c.residual_sigma, 2)}</td>
            <td class="is-text" style="color:${statusColor};font-weight:600;">${c.satisfied ? 'Consistent' : 'Tension'}</td>
          </tr>
        `;
      })
      .join('');
  }

  private renderEvidenceTable(): void {
    if (!this.evTableBodyEl) return;
    const ev = this.comparison ?? this.result?.evidence_summary;
    if (!ev) {
      this.evTableBodyEl.innerHTML = this.comparing
        ? `<tr><td colspan="6">${renderSkeletonLines({
            label: 'Running Skilling nested sampling model evidence',
            widths: [62, 86, 50],
            includeTitle: true,
          })}</td></tr>`
        : '';
      return;
    }
    const models = Array.isArray(ev.models) ? ev.models : [];
    this.evTableBodyEl.innerHTML = models
      .map((m) => {
        if (!m || typeof m !== 'object') return '';
        const isBest = m.model_id === ev.best_model_id;
        const probText =
          typeof m.posterior_prob === 'number' && Number.isFinite(m.posterior_prob)
            ? `${(m.posterior_prob * 100).toFixed(1)}%`
            : '--';
        const nParamsText =
          typeof m.n_params === 'number' && Number.isFinite(m.n_params) ? String(m.n_params) : '--';
        const dSign = typeof m.delta_ln_z === 'number' && Number.isFinite(m.delta_ln_z) && m.delta_ln_z >= 0 ? '+' : '';
        return `
          <tr style="${isBest ? 'font-weight:600;' : ''}">
            <td class="is-text">${escapeHtml(typeof m.model_label === 'string' ? m.model_label : '')}${isBest ? ' (Best)' : ''}</td>
            <td>${nParamsText}</td>
            <td>${safeFixed(m.ln_z, 2)} ± ${safeFixed(m.ln_z_err, 2)}</td>
            <td>${dSign}${safeFixed(m.delta_ln_z, 2)}</td>
            <td>${probText}</td>
            <td class="is-text">${escapeHtml(typeof m.jeffreys_verdict === 'string' ? m.jeffreys_verdict : '')}</td>
          </tr>
        `;
      })
      .join('');
  }

  private setupHiDpiCanvas(canvas: HTMLCanvasElement): {
    ctx: CanvasRenderingContext2D;
    w: number;
    h: number;
  } | null {
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const rawW = Number.isFinite(rect.width) ? rect.width : 0;
    const rawH = Number.isFinite(rect.height) ? rect.height : 0;
    const w = clampNumber(Math.floor(rawW), 300, MAX_CANVAS_DIM);
    const h = clampNumber(Math.floor(rawH), 240, MAX_CANVAS_DIM);
    const dpr = Math.min(Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private getThemeColors() {
    const st = store.get();
    const isLight = st.theme === 'light';
    const cvd = Boolean(st.colorblindSafe);
    return {
      isLight,
      cvd,
      bg: isLight ? '#ffffff' : '#090d16',
      panelBg: isLight ? '#fafaf7' : '#0e1422',
      grid: isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.12)',
      border: isLight ? 'rgba(15, 23, 42, 0.28)' : 'rgba(148, 163, 184, 0.32)',
      text: isLight ? '#0f172a' : '#f1f5f9',
      textMuted: isLight ? '#475569' : '#94a3b8',
      accent: cvd ? (isLight ? '#0072b2' : '#56b4e9') : isLight ? '#0369a1' : '#38bdf8',
      accentFill: cvd
        ? isLight
          ? 'rgba(0, 114, 178, 0.16)'
          : 'rgba(86, 180, 233, 0.22)'
        : isLight
          ? 'rgba(3, 105, 161, 0.16)'
          : 'rgba(56, 189, 248, 0.22)',
      contour68: isLight ? '#0f172a' : '#f8fafc',
      contour95: isLight ? '#475569' : 'rgba(203, 213, 225, 0.78)',
      mapColor: cvd ? '#d55e00' : isLight ? '#b45309' : '#fbbf24',
      phase2Color: cvd ? '#cc79a7' : isLight ? '#9333ea' : '#c084fc',
      okColor: cvd ? '#009e73' : isLight ? '#047857' : '#34d399',
      warnColor: cvd ? '#e69f00' : isLight ? '#b45309' : '#f59e0b',
    };
  }

  private redrawActiveCanvas(): void {
    if (this.activeTab === 'corner') {
      this.drawCornerPlot();
    } else if (this.activeTab === 'predictive') {
      this.drawPredictivePlot();
    } else if (this.activeTab === 'evidence') {
      this.renderEvidenceTable();
      this.drawEvidencePlot();
    } else if (this.activeTab === 'chains') {
      this.drawChainsPlot();
    }
  }

  private drawCornerPlot(): void {
    this.cornerCellRects = [];
    const setup = this.setupHiDpiCanvas(this.cornerCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const C = this.getThemeColors();
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);

    const res = this.result;
    const params = res && Array.isArray(res.parameters) ? res.parameters : [];
    if (!res || params.length === 0) {
      ctx.fillStyle = C.textMuted;
      ctx.font = `500 13px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Run MCMC Inference to generate CLOUDY Posterior Corner Plot', w * 0.5, h * 0.5);
      return;
    }

    const n = params.length;
    const padL = 62;
    const padB = 46;
    const padT = 30;
    const padR = 22;
    const gap = 11;

    const availW = w - padL - padR - gap * (n - 1);
    const availH = h - padT - padB - gap * (n - 1);
    const cellW = Math.max(46, availW / n);
    const cellH = Math.max(40, availH / n);

    const pairMap = new Map<string, CornerPair2D>();
    if (Array.isArray(res.corner_pairs)) {
      for (const pair of res.corner_pairs) {
        if (!pair || typeof pair !== 'object') continue;
        pairMap.set(`${pair.row_idx}_${pair.col_idx}`, pair);
      }
    }

    this.cornerCellRects = [];

    // Offscreen canvas for smooth bilinear KDE heatmap upscaling
    const heatCanvas = document.createElement('canvas');

    for (let row = 0; row < n; row++) {
      for (let col = 0; col <= row; col++) {
        const cx = padL + col * (cellW + gap);
        const cy = padT + row * (cellH + gap);
        const xp = params[col];
        const yp = params[row];
        if (!xp || !yp) continue;
        const xEdges = Array.isArray(xp.hist_edges) ? xp.hist_edges : [];
        const yEdges = Array.isArray(yp.hist_edges) ? yp.hist_edges : [];
        const rawXMin = xEdges[0] ?? xp.p025;
        const rawXMax = xEdges[xEdges.length - 1] ?? xp.p975;
        const rawYMin = yEdges[0] ?? yp.p025;
        const rawYMax = yEdges[yEdges.length - 1] ?? yp.p975;
        const xMin = Number.isFinite(rawXMin) ? rawXMin : 0;
        const xMax = Number.isFinite(rawXMax) && rawXMax > xMin ? rawXMax : xMin + 1;
        const yMin = Number.isFinite(rawYMin) ? rawYMin : 0;
        const yMax = Number.isFinite(rawYMax) && rawYMax > yMin ? rawYMax : yMin + 1;

        const pair = row > col ? pairMap.get(`${row}_${col}`) : undefined;
        this.cornerCellRects.push({
          row,
          col,
          x: cx,
          y: cy,
          w: cellW,
          h: cellH,
          xMin,
          xMax,
          yMin,
          yMax,
          corrR: pair?.corr_r,
        });

        ctx.save();
        ctx.fillStyle = C.panelBg;
        ctx.fillRect(cx, cy, cellW, cellH);

        if (row === col) {
          // 1D Marginalized Histogram + Smooth KDE
          const histCounts = Array.isArray(xp.hist_counts) ? xp.hist_counts : [];
          const nBins = histCounts.length;
          if (nBins > 0) {
            ctx.fillStyle = C.accentFill;
            for (let b = 0; b < nBins; b++) {
              const count = histCounts[b];
              if (!Number.isFinite(count)) continue;
              const bx0 = cx + (b / nBins) * cellW;
              const bw = cellW / nBins;
              const bh = Math.max(0, count) * (cellH * 0.84);
              ctx.fillRect(bx0, cy + cellH - bh, Math.max(1, bw - 0.5), bh);
            }
          }
          // Smooth KDE line
          const kdeX = Array.isArray(xp.kde_x) ? xp.kde_x : [];
          const kdeY = Array.isArray(xp.kde_y) ? xp.kde_y : [];
          if (kdeX.length > 1 && kdeY.length > 1) {
            ctx.beginPath();
            let kdeStarted = false;
            const kdeLen = Math.min(kdeX.length, kdeY.length);
            for (let i = 0; i < kdeLen; i++) {
              if (!Number.isFinite(kdeX[i]) || !Number.isFinite(kdeY[i])) {
                kdeStarted = false;
                continue;
              }
              const tx = (kdeX[i] - xMin) / Math.max(1e-9, xMax - xMin);
              const px = cx + tx * cellW;
              const py = cy + cellH - kdeY[i] * (cellH * 0.88);
              if (!kdeStarted) {
                ctx.moveTo(px, py);
                kdeStarted = true;
              } else {
                ctx.lineTo(px, py);
              }
            }
            ctx.strokeStyle = C.accent;
            ctx.lineWidth = 1.65;
            ctx.stroke();
          }

          // Vertical dashed 16th, 50th, 84th credible lines
          const drawVLine = (val: number, color: string, dashed: boolean, lw: number) => {
            if (!Number.isFinite(val)) return;
            const tx = (val - xMin) / Math.max(1e-9, xMax - xMin);
            if (tx < 0 || tx > 1) return;
            const px = cx + tx * cellW;
            ctx.save();
            ctx.strokeStyle = color;
            ctx.lineWidth = lw;
            ctx.setLineDash(dashed ? [3, 2.5] : []);
            ctx.beginPath();
            ctx.moveTo(px, cy + 2);
            ctx.lineTo(px, cy + cellH);
            ctx.stroke();
            ctx.restore();
          };
          drawVLine(xp.p16, C.textMuted, true, 1.0);
          drawVLine(xp.p84, C.textMuted, true, 1.0);
          drawVLine(xp.median, C.contour68, false, 1.35);

          // Title above diagonal cell: param = median +hi/-lo
          const hasMed =
            Number.isFinite(xp.median) && Number.isFinite(xp.p16) && Number.isFinite(xp.p84);
          const hi = hasMed ? (xp.p84 - xp.median).toFixed(2) : '--';
          const lo = hasMed ? (xp.median - xp.p16).toFixed(2) : '--';
          const xLbl = typeof xp.label === 'string' ? xp.label : '';
          const fmtLbl = xLbl
            .replace(/L_cloud/g, 'L_{cloud}')
            .replace(/N_HI/g, 'N_{HI}');
          const titleStr = hasMed
            ? `${fmtLbl} = ${xp.median.toFixed(2)} +${hi}/-${lo}`
            : `${fmtLbl} = --`;
          const titleAlign = col === n - 1 ? 'right' : 'center';
          const titleX = col === n - 1 ? cx + cellW : cx + cellW * 0.5;
          drawMathText(ctx, titleStr, titleX, cy - 4, {
            align: titleAlign,
            baseline: 'bottom',
            size: Math.min(10, Math.max(8.5, cellW * 0.082)),
            weight: 600,
            color: C.text,
            maxWidth: cellW + 10,
          });
        } else if (
          pair &&
          Number.isInteger(pair.nx) &&
          Number.isInteger(pair.ny) &&
          pair.nx > 0 &&
          pair.ny > 0 &&
          pair.nx <= MAX_HEATMAP_DIM &&
          pair.ny <= MAX_HEATMAP_DIM &&
          Array.isArray(pair.density) &&
          pair.density.length >= pair.nx * pair.ny
        ) {
          // 2D KDE Heatmap + 68% / 95% HPD Contours
          heatCanvas.width = pair.nx;
          heatCanvas.height = pair.ny;
          const hctx = heatCanvas.getContext('2d');
          if (hctx) {
            const img = hctx.createImageData(pair.nx, pair.ny);
            for (let iy = 0; iy < pair.ny; iy++) {
              // Flip Y so row 0 (y_min) sits at bottom of cell
              const srcRow = pair.ny - 1 - iy;
              for (let ix = 0; ix < pair.nx; ix++) {
                const dVal = pair.density[srcRow * pair.nx + ix];
                const [rr, gg, bb, aa] = kdeHeatColor(dVal, C.isLight, C.cvd);
                const o = (iy * pair.nx + ix) * 4;
                img.data[o] = rr;
                img.data[o + 1] = gg;
                img.data[o + 2] = bb;
                img.data[o + 3] = aa;
              }
            }
            hctx.putImageData(img, 0, 0);
            ctx.save();
            ctx.imageSmoothingEnabled = true;
            ctx.drawImage(heatCanvas, cx, cy, cellW, cellH);
            ctx.restore();
          }

          // Subtle scatter dots outside 95% contour for authentic corner.py texture
          ctx.fillStyle = C.isLight ? 'rgba(15,23,42,0.16)' : 'rgba(226,232,240,0.18)';
          const samples = Array.isArray(res.scatter_samples) ? res.scatter_samples : [];
          for (let s = 0; s < samples.length; s += 2) {
            const sample = samples[s];
            if (!Array.isArray(sample)) continue;
            const sx = sample[col];
            const sy = sample[row];
            if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;
            const tx = (sx - xMin) / Math.max(1e-9, xMax - xMin);
            const ty = (sy - yMin) / Math.max(1e-9, yMax - yMin);
            if (tx >= 0 && tx <= 1 && ty >= 0 && ty <= 1) {
              ctx.fillRect(cx + tx * cellW - 0.7, cy + (1 - ty) * cellH - 0.7, 1.4, 1.4);
            }
          }

          // 95% dashed contour & 68% solid contour via Marching Squares
          drawSmoothContour(
            ctx,
            pair.density,
            pair.nx,
            pair.ny,
            pair.level_95,
            cx,
            cy,
            cellW,
            cellH,
            C.contour95,
            1.1,
            true,
          );
          drawSmoothContour(
            ctx,
            pair.density,
            pair.nx,
            pair.ny,
            pair.level_68,
            cx,
            cy,
            cellW,
            cellH,
            C.contour68,
            1.55,
            false,
          );

          // MAP marker cross
          if (Number.isFinite(xp.map_value) && Number.isFinite(yp.map_value)) {
            const mx = (xp.map_value - xMin) / Math.max(1e-9, xMax - xMin);
            const my = (yp.map_value - yMin) / Math.max(1e-9, yMax - yMin);
            if (mx >= 0 && mx <= 1 && my >= 0 && my <= 1) {
              const px = cx + mx * cellW;
              const py = cy + (1 - my) * cellH;
              ctx.strokeStyle = C.mapColor;
              ctx.lineWidth = 1.4;
              ctx.beginPath();
              ctx.moveTo(px - 4, py);
              ctx.lineTo(px + 4, py);
              ctx.moveTo(px, py - 4);
              ctx.lineTo(px, py + 4);
              ctx.stroke();
            }
          }
        }

        // Hover crosshair inside cell
        if (this.hoverCell && this.hoverCell.row === row && this.hoverCell.col === col) {
          const hx =
            cx +
            ((this.hoverCell.xVal - xMin) / Math.max(1e-9, xMax - xMin)) * cellW;
          const hy =
            cy +
            (1 - (this.hoverCell.yVal - yMin) / Math.max(1e-9, yMax - yMin)) * cellH;
          ctx.strokeStyle = C.mapColor;
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 2]);
          ctx.beginPath();
          ctx.moveTo(hx, cy);
          ctx.lineTo(hx, cy + cellH);
          if (row > col) {
            ctx.moveTo(cx, hy);
            ctx.lineTo(cx + cellW, hy);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Cell frame border
        ctx.strokeStyle = C.border;
        ctx.lineWidth = 1;
        ctx.strokeRect(cx + 0.5, cy + 0.5, cellW - 1, cellH - 1);

        // X ticks & label on bottom row
        if (row === n - 1) {
          ctx.fillStyle = C.textMuted;
          ctx.font = `500 9.5px ${UI_MONO}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          const ticks = [xMin + 0.2 * (xMax - xMin), xMin + 0.8 * (xMax - xMin)];
          for (const tv of ticks) {
            const tx = cx + ((tv - xMin) / Math.max(1e-9, xMax - xMin)) * cellW;
            ctx.beginPath();
            ctx.moveTo(tx, cy + cellH);
            ctx.lineTo(tx, cy + cellH + 3.5);
            ctx.strokeStyle = C.border;
            ctx.stroke();
            ctx.fillText(tv.toFixed(1), tx, cy + cellH + 5);
          }
          const xAxisLbl = typeof xp.label === 'string' ? xp.label : '';
          const fmtAxis = (s: string) =>
            s.replace(/L_cloud/g, 'L_{cloud}').replace(/N_HI/g, 'N_{HI}');
          drawMathText(ctx, fmtAxis(xAxisLbl), cx + cellW * 0.5, cy + cellH + 22, {
            align: 'center',
            baseline: 'top',
            size: 11,
            weight: 600,
            color: C.text,
            maxWidth: cellW,
          });
        }

        // Y ticks & label on leftmost column (for 2D panels)
        if (col === 0 && row > 0) {
          ctx.fillStyle = C.textMuted;
          ctx.font = `500 9.5px ${UI_MONO}`;
          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';
          const ticks = [yMin + 0.2 * (yMax - yMin), yMin + 0.8 * (yMax - yMin)];
          for (const tv of ticks) {
            const ty = cy + (1 - (tv - yMin) / Math.max(1e-9, yMax - yMin)) * cellH;
            ctx.beginPath();
            ctx.moveTo(cx - 3.5, ty);
            ctx.lineTo(cx, ty);
            ctx.strokeStyle = C.border;
            ctx.stroke();
            ctx.fillText(tv.toFixed(1), cx - 5, ty);
          }
          ctx.save();
          ctx.translate(15, cy + cellH * 0.5);
          ctx.rotate(-Math.PI / 2);
          const rawYLabel = typeof yp.label === 'string' ? yp.label : '';
          const yAxisLbl = rawYLabel.replace(/L_cloud/g, 'L_{cloud}').replace(/N_HI/g, 'N_{HI}');
          drawMathText(ctx, yAxisLbl, 0, 0, {
            align: 'center',
            baseline: 'middle',
            size: 11,
            weight: 600,
            color: C.text,
            maxWidth: cellH + 8,
          });
          ctx.restore();
        }

        ctx.restore();
      }
    }

    // Upper-right empty triangle: Publication Legend & Physical Posterior Scorecard
    if (n >= 4) {
      const boxW = Math.min(310, Math.max(210, cellW * 2.15));
      const boxH = Math.min(205, Math.max(150, cellH * 2.05));
      const bx = w - padR - boxW - 4;
      const by = padT + 4;

      ctx.save();
      ctx.fillStyle = C.panelBg;
      ctx.strokeStyle = C.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, 8);
      ctx.fill();
      ctx.stroke();

      let ty = by + 17;
      ctx.fillStyle = C.text;
      ctx.font = `600 11.5px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(typeof res.system_name === 'string' ? res.system_name : '', bx + 12, ty, boxW - 24);
      ty += 16;

      drawMathText(
        ctx,
        `z = ${safeFixed(res.redshift, 2)}  \u2003  ${typeof res.cloudy_model_label === 'string' ? res.cloudy_model_label : ''}`,
        bx + 12,
        ty,
        { size: 10.5, color: C.textMuted, maxWidth: boxW - 24 },
      );
      ty += 15;

      // Legend row for 68% / 95% / MAP
      ctx.strokeStyle = C.contour68;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(bx + 12, ty - 3);
      ctx.lineTo(bx + 28, ty - 3);
      ctx.stroke();
      ctx.fillStyle = C.textMuted;
      ctx.font = `500 10px ${UI_SANS}`;
      ctx.fillText('68% HPD', bx + 32, ty);

      ctx.strokeStyle = C.contour95;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(bx + 92, ty - 3);
      ctx.lineTo(bx + 108, ty - 3);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillText('95% HPD', bx + 112, ty);

      ctx.strokeStyle = C.mapColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx + 172, ty - 3);
      ctx.lineTo(bx + 180, ty - 3);
      ctx.moveTo(bx + 176, ty - 7);
      ctx.lineTo(bx + 176, ty + 1);
      ctx.stroke();
      ctx.fillText('MAP', bx + 185, ty);
      ty += 17;

      // Divider
      ctx.strokeStyle = C.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(bx + 10, ty - 7);
      ctx.lineTo(bx + boxW - 10, ty - 7);
      ctx.stroke();

      const accPct =
        typeof res.diagnostics?.acceptance_fraction === 'number' &&
        Number.isFinite(res.diagnostics.acceptance_fraction)
          ? `${(res.diagnostics.acceptance_fraction * 100).toFixed(1)}%`
          : '--';
      const essText =
        typeof res.diagnostics?.min_ess === 'number' && Number.isFinite(res.diagnostics.min_ess)
          ? `${Math.round(res.diagnostics.min_ess)}`
          : '--';
      const diagLines: string[] = [
        `MCMC: ${res.diagnostics?.n_walkers ?? '--'} walkers, ${res.diagnostics?.n_steps ?? '--'} steps`,
        `Acc = ${accPct}   R̂_{max} = ${safeFixed(res.diagnostics?.max_r_hat, 3)}   ESS = ${essText}`,
        `Constraints: ${res.diagnostics?.n_detections ?? 0} det, ${res.diagnostics?.n_upper_limits ?? 0} <UL, ${res.diagnostics?.n_lower_limits ?? 0} >LL`,
      ];
      for (const line of diagLines) {
        drawMathText(ctx, line, bx + 12, ty, {
          size: 10,
          color: C.textMuted,
          maxWidth: boxW - 24,
        });
        ty += 15;
      }

      // Bayes factor highlight pill inside box
      const ev = this.comparison ?? res.evidence_summary;
      if (ev && typeof ev.delta_ln_z_two_vs_one === 'number' && Number.isFinite(ev.delta_ln_z_two_vs_one)) {
        const dz = ev.delta_ln_z_two_vs_one;
        const err =
          typeof ev.delta_ln_z_two_vs_one_err === 'number' && Number.isFinite(ev.delta_ln_z_two_vs_one_err)
            ? ev.delta_ln_z_two_vs_one_err
            : 0;
        const pillY = by + boxH - 36;
        ctx.fillStyle = C.accentFill;
        ctx.strokeStyle = C.accent;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(bx + 10, pillY, boxW - 20, 26, 6);
        ctx.fill();
        ctx.stroke();
        drawMathText(
          ctx,
          `Δln Z (2ph vs 1ph) = ${dz >= 0 ? '+' : ''}${dz.toFixed(2)} ± ${err.toFixed(2)}`,
          bx + 18,
          pillY + 16,
          { size: 10.5, weight: 600, color: C.accent, maxWidth: boxW - 36 },
        );
      }

      ctx.restore();
    }
  }

  private handleCornerHover(ev: MouseEvent): void {
    if (
      !this.cornerCanvas ||
      !this.result ||
      !Array.isArray(this.result.parameters) ||
      this.cornerCellRects.length === 0
    ) {
      return;
    }
    const rect = this.cornerCanvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;

    for (const c of this.cornerCellRects) {
      if (c.w <= 0 || c.h <= 0) continue;
      if (mx >= c.x && mx <= c.x + c.w && my >= c.y && my <= c.y + c.h) {
        const tx = (mx - c.x) / c.w;
        const ty = 1 - (my - c.y) / c.h;
        const xVal = c.xMin + tx * (c.xMax - c.xMin);
        const yVal = c.yMin + ty * (c.yMax - c.yMin);
        const xp = this.result.parameters[c.col];
        const yp = this.result.parameters[c.row];
        if (!xp || !yp || !Number.isFinite(xVal) || !Number.isFinite(yVal)) return;
        const xLbl = typeof xp.label === 'string' ? xp.label : '';
        const yLbl = typeof yp.label === 'string' ? yp.label : '';
        const corrText = typeof c.corrR === 'number' && Number.isFinite(c.corrR) ? c.corrR.toFixed(2) : '0.00';
        const info =
          c.row === c.col
            ? `${xLbl} = ${xVal.toFixed(2)} (median ${safeFixed(xp.median, 2)})`
            : `${xLbl} = ${xVal.toFixed(2)}  \u2003  ${yLbl} = ${yVal.toFixed(2)}  \u2003  r = ${corrText}`;
        this.hoverCell = { row: c.row, col: c.col, xVal, yVal, info };
        if (this.hoverReadoutEl) this.hoverReadoutEl.textContent = info;
        this.drawCornerPlot();
        return;
      }
    }
    if (this.hoverCell) {
      this.hoverCell = null;
      if (this.hoverReadoutEl) {
        this.hoverReadoutEl.textContent = 'Hover corner plot to inspect joint posterior density';
      }
      this.drawCornerPlot();
    }
  }

  private drawPredictivePlot(): void {
    const setup = this.setupHiDpiCanvas(this.predCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const C = this.getThemeColors();
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);

    const res = this.result;
    const checks = res && Array.isArray(res.predictive_checks) ? res.predictive_checks : [];
    if (!res || checks.length === 0) return;

    const n = checks.length;
    const padL = 62;
    const padR = 24;
    const padT = 32;
    const padB = 42;
    const gapY = 14;
    const plotW = w - padL - padR;
    const topH = Math.max(120, (h - padT - padB - gapY) * 0.68);
    const botY = padT + topH + gapY;
    const botH = Math.max(55, h - botY - padB);

    // Y range for column densities
    let yMin = 11.5;
    let yMax = 18.5;
    for (const c of checks) {
      if (!c || typeof c !== 'object') continue;
      if (Number.isFinite(c.obs_log_n)) {
        yMin = Math.min(yMin, c.obs_log_n - 0.8);
        yMax = Math.max(yMax, c.obs_log_n + 0.8);
      }
      if (Number.isFinite(c.pred_p025)) yMin = Math.min(yMin, c.pred_p025 - 0.5);
      if (Number.isFinite(c.pred_p975)) yMax = Math.max(yMax, c.pred_p975 + 0.5);
    }
    yMin = Math.max(9.0, Math.floor(yMin * 2) / 2);
    yMax = Math.min(22.0, Math.ceil(yMax * 2) / 2);
    if (yMax <= yMin) yMax = yMin + 1;

    const xOf = (i: number) => padL + ((i + 0.5) / n) * plotW;
    const yOf = (val: number) => padT + (1 - (val - yMin) / Math.max(1e-6, yMax - yMin)) * topH;

    // Top panel frame & grid
    ctx.fillStyle = C.panelBg;
    ctx.fillRect(padL, padT, plotW, topH);
    ctx.strokeStyle = C.grid;
    ctx.lineWidth = 1;
    const yStep = yMax - yMin > 6 ? 2 : 1;
    for (let yv = Math.ceil(yMin); yv <= Math.floor(yMax); yv += yStep) {
      const py = yOf(yv);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
      ctx.fillStyle = C.textMuted;
      ctx.font = `500 10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(yv.toFixed(0), padL - 7, py);
    }
    ctx.strokeStyle = C.border;
    ctx.strokeRect(padL, padT, plotW, topH);

    // Top panel Y label
    ctx.save();
    ctx.translate(18, padT + topH * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log N_ion [cm^-2]', 0, 0, {
      align: 'center',
      baseline: 'middle',
      size: 11.5,
      weight: 600,
      color: C.text,
    });
    ctx.restore();

    // Legend header
    drawMathText(
      ctx,
      'Posterior Predictive Check: Observed (circles / limit arrows) vs CLOUDY Posterior (68% & 95% CI)',
      padL,
      padT - 12,
      { size: 11.5, weight: 600, color: C.text, maxWidth: plotW },
    );

    // Draw predicted intervals + observed markers
    const barW = Math.min(22, (plotW / n) * 0.34);
    for (let i = 0; i < n; i++) {
      const c = checks[i];
      if (!c || typeof c !== 'object') continue;
      const cx = xOf(i);

      if (Number.isFinite(c.pred_p975) && Number.isFinite(c.pred_p025)) {
        // 95% posterior predictive band
        const y95Top = yOf(Math.min(yMax, c.pred_p975));
        const y95Bot = yOf(Math.max(yMin, c.pred_p025));
        ctx.fillStyle = C.accentFill;
        ctx.fillRect(cx - barW * 0.5, y95Top, barW, Math.max(2, y95Bot - y95Top));
      }

      if (Number.isFinite(c.pred_p84) && Number.isFinite(c.pred_p16)) {
        // 68% posterior predictive inner box
        const y68Top = yOf(Math.min(yMax, c.pred_p84));
        const y68Bot = yOf(Math.max(yMin, c.pred_p16));
        ctx.fillStyle = C.accent;
        ctx.globalAlpha = 0.42;
        ctx.fillRect(cx - barW * 0.35, y68Top, barW * 0.7, Math.max(2, y68Bot - y68Top));
        ctx.globalAlpha = 1.0;
      }

      if (Number.isFinite(c.pred_median)) {
        // Median bar
        const yMed = yOf(Math.max(yMin, Math.min(yMax, c.pred_median)));
        ctx.strokeStyle = C.accent;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(cx - barW * 0.5, yMed);
        ctx.lineTo(cx + barW * 0.5, yMed);
        ctx.stroke();
      }

      // Phase 2 warm marker if two-phase
      if (typeof c.phase2_median === 'number' && Number.isFinite(c.phase2_median) && c.phase2_median > yMin) {
        const yP2 = yOf(Math.min(yMax, c.phase2_median));
        ctx.fillStyle = C.phase2Color;
        ctx.beginPath();
        ctx.arc(cx + barW * 0.55, yP2, 3, 0, Math.PI * 2);
        ctx.fill();
      }

      if (!Number.isFinite(c.obs_log_n)) continue;
      // Observed point or censored arrow
      const yObs = yOf(Math.max(yMin, Math.min(yMax, c.obs_log_n)));
      if (c.flag === 'detection') {
        const safeSigma = Number.isFinite(c.obs_sigma) ? Math.max(0, c.obs_sigma) : 0;
        const yHi = yOf(Math.min(yMax, c.obs_log_n + safeSigma));
        const yLo = yOf(Math.max(yMin, c.obs_log_n - safeSigma));
        ctx.strokeStyle = C.text;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cx, yHi);
        ctx.lineTo(cx, yLo);
        ctx.stroke();
        ctx.fillStyle = C.mapColor;
        ctx.beginPath();
        ctx.arc(cx, yObs, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = C.text;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      } else if (c.flag === 'upper_limit') {
        // Horizontal cap + downward arrow
        ctx.strokeStyle = C.warnColor;
        ctx.fillStyle = C.warnColor;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(cx - 7, yObs);
        ctx.lineTo(cx + 7, yObs);
        ctx.moveTo(cx, yObs);
        ctx.lineTo(cx, yObs + 16);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx, yObs + 20);
        ctx.lineTo(cx - 4.5, yObs + 12);
        ctx.lineTo(cx + 4.5, yObs + 12);
        ctx.closePath();
        ctx.fill();
      } else {
        // Lower limit (saturated): cap + upward arrow
        ctx.strokeStyle = C.phase2Color;
        ctx.fillStyle = C.phase2Color;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(cx - 7, yObs);
        ctx.lineTo(cx + 7, yObs);
        ctx.moveTo(cx, yObs);
        ctx.lineTo(cx, yObs - 16);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx, yObs - 20);
        ctx.lineTo(cx - 4.5, yObs - 12);
        ctx.lineTo(cx + 4.5, yObs - 12);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Bottom panel: Normalized Residuals (sigma)
    ctx.fillStyle = C.panelBg;
    ctx.fillRect(padL, botY, plotW, botH);
    const resLim = 3.5;
    const yrOf = (rVal: number) =>
      botY + (1 - (Math.max(-resLim, Math.min(resLim, rVal)) + resLim) / (2 * resLim)) * botH;

    // +-1 sigma shaded band
    ctx.fillStyle = C.accentFill;
    ctx.fillRect(padL, yrOf(1), plotW, yrOf(-1) - yrOf(1));

    ctx.strokeStyle = C.border;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, yrOf(0));
    ctx.lineTo(padL + plotW, yrOf(0));
    ctx.stroke();
    ctx.setLineDash([]);

    for (const rv of [-2, 0, 2]) {
      const py = yrOf(rv);
      ctx.fillStyle = C.textMuted;
      ctx.font = `500 9.5px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${rv > 0 ? '+' : ''}${rv}`, padL - 7, py);
    }

    for (let i = 0; i < n; i++) {
      const c = checks[i];
      if (!c || typeof c !== 'object') continue;
      const cx = xOf(i);
      if (Number.isFinite(c.residual_sigma)) {
        const ry = yrOf(c.residual_sigma);
        ctx.fillStyle = c.satisfied ? C.okColor : C.warnColor;
        ctx.beginPath();
        ctx.arc(cx, ry, 4, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = C.text;
      ctx.font = `600 10.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(typeof c.ion === 'string' ? c.ion : '', cx, botY + botH + 7);
    }

    ctx.strokeStyle = C.border;
    ctx.strokeRect(padL, botY, plotW, botH);

    ctx.save();
    ctx.translate(18, botY + botH * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Δ / σ', 0, 0, {
      align: 'center',
      baseline: 'middle',
      size: 10.5,
      weight: 600,
      color: C.text,
    });
    ctx.restore();
  }

  private drawEvidencePlot(): void {
    const setup = this.setupHiDpiCanvas(this.evCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const C = this.getThemeColors();
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);

    const ev = this.comparison ?? this.result?.evidence_summary;
    const models = ev && Array.isArray(ev.models) ? ev.models : [];
    if (!ev || models.length === 0) {
      ctx.fillStyle = C.textMuted;
      ctx.font = `500 13px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Click "Compare All 4 Models" to run Skilling (2004) Nested Sampling', w * 0.5, h * 0.5);
      return;
    }

    const padL = 235;
    const padR = 64;
    const padT = 56;
    const padB = 50;
    const plotW = Math.max(180, w - padL - padR);
    const plotH = Math.max(120, h - padT - padB);

    // Header verdict banner
    const verdict = typeof ev.verdict_summary === 'string' ? ev.verdict_summary : '';
    drawMathText(ctx, `Skilling (2004) Nested Sampling Model Selection \u2003 ${verdict}`, 16, 26, {
      size: 12.5,
      weight: 600,
      color: C.text,
      maxWidth: w - 32,
    });

    let minDz = -6;
    let maxDz = 6;
    for (const m of models) {
      if (!m || typeof m !== 'object') continue;
      if (!Number.isFinite(m.delta_ln_z) || !Number.isFinite(m.ln_z_err)) continue;
      minDz = Math.min(minDz, m.delta_ln_z - m.ln_z_err - 1.5);
      maxDz = Math.max(maxDz, m.delta_ln_z + m.ln_z_err + 1.5);
    }
    const span = Math.max(4, maxDz - minDz);
    const xOf = (val: number) => padL + ((val - minDz) / span) * plotW;

    ctx.fillStyle = C.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    // Jeffreys reference lines at 0, +5, -5
    for (const ref of [-5, 0, 5]) {
      if (ref < minDz || ref > maxDz) continue;
      const rx = xOf(ref);
      ctx.strokeStyle = ref === 0 ? C.border : C.grid;
      ctx.lineWidth = ref === 0 ? 1.5 : 1;
      ctx.setLineDash(ref === 0 ? [] : [4, 3]);
      ctx.beginPath();
      ctx.moveTo(rx, padT);
      ctx.lineTo(rx, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = C.textMuted;
      ctx.font = `500 10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(`${ref > 0 ? '+' : ''}${ref}`, rx, padT + plotH + 6);
    }

    const rowH = plotH / models.length;
    const xZero = xOf(0);
    for (let i = 0; i < models.length; i++) {
      const m = models[i];
      if (!m || typeof m !== 'object') continue;
      const cy = padT + (i + 0.5) * rowH;
      const bh = Math.min(28, rowH * 0.54);
      const safeDz = Number.isFinite(m.delta_ln_z) ? m.delta_ln_z : 0;
      const safeErr = Number.isFinite(m.ln_z_err) ? Math.max(0, m.ln_z_err) : 0;
      const xEnd = xOf(safeDz);
      const isBest = m.model_id === ev.best_model_id;

      ctx.fillStyle = isBest ? C.okColor : C.accent;
      ctx.globalAlpha = isBest ? 0.85 : 0.6;
      const bx = Math.min(xZero, xEnd);
      const bw = Math.max(3, Math.abs(xEnd - xZero));
      ctx.beginPath();
      ctx.roundRect(bx, cy - bh * 0.5, bw, bh, 4);
      ctx.fill();
      ctx.globalAlpha = 1.0;

      // Error bar
      const xLo = xOf(safeDz - safeErr);
      const xHi = xOf(safeDz + safeErr);
      ctx.strokeStyle = C.text;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(xLo, cy);
      ctx.lineTo(xHi, cy);
      ctx.moveTo(xLo, cy - 5);
      ctx.lineTo(xLo, cy + 5);
      ctx.moveTo(xHi, cy - 5);
      ctx.lineTo(xHi, cy + 5);
      ctx.stroke();

      // Label left
      ctx.fillStyle = C.text;
      ctx.font = `${isBest ? 600 : 500} 11.5px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(typeof m.model_label === 'string' ? m.model_label : '', padL - 12, cy, padL - 22);

      // Value right
      const probPct =
        typeof m.posterior_prob === 'number' && Number.isFinite(m.posterior_prob)
          ? `${(m.posterior_prob * 100).toFixed(0)}%`
          : '--';
      ctx.fillStyle = isBest ? C.okColor : C.textMuted;
      ctx.font = `600 10.5px ${UI_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(
        `${safeDz >= 0 ? '+' : ''}${safeFixed(m.delta_ln_z, 1)} (${probPct})`,
        Math.max(padL + 4, Math.min(padL + plotW - 4, xHi + 6)),
        cy,
      );
    }

    ctx.strokeStyle = C.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    drawMathText(ctx, 'Δln Z relative to Single-Phase PIE Reference', padL + plotW * 0.5, padT + plotH + 26, {
      align: 'center',
      baseline: 'top',
      size: 11.5,
      weight: 600,
      color: C.text,
    });
  }

  private drawChainsPlot(): void {
    const setup = this.setupHiDpiCanvas(this.chainsCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const C = this.getThemeColors();
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);

    const res = this.result;
    const traces = res && Array.isArray(res.traces) ? res.traces : [];
    if (!res || traces.length === 0) return;

    const n = traces.length;
    const padL = 78;
    const padR = 110;
    const padT = 28;
    const padB = 34;
    const gap = 8;
    const plotW = Math.max(180, w - padL - padR);
    const panelH = Math.max(34, (h - padT - padB - gap * (n - 1)) / n);

    const accPct =
      typeof res.diagnostics?.acceptance_fraction === 'number' &&
      Number.isFinite(res.diagnostics.acceptance_fraction)
        ? `${(res.diagnostics.acceptance_fraction * 100).toFixed(1)}%`
        : '--';
    const essMin =
      typeof res.diagnostics?.min_ess === 'number' && Number.isFinite(res.diagnostics.min_ess)
        ? `${Math.round(res.diagnostics.min_ess)}`
        : '--';
    drawMathText(
      ctx,
      `Goodman-Weare Walker Trace Diagnostics (Acc = ${accPct}, R̂_max = ${safeFixed(res.diagnostics?.max_r_hat, 3)}, ESS_min = ${essMin})`,
      padL,
      15,
      { size: 11.5, weight: 600, color: C.text, maxWidth: w - padL - 16 },
    );

    const palette = C.cvd
      ? ['#0072b2', '#d55e00', '#009e73', '#cc79a7', '#e69f00', '#56b4e9']
      : C.isLight
        ? ['#0369a1', '#6d28d9', '#047857', '#b45309', '#be123c', '#0f766e']
        : ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#fb7185', '#2dd4bf'];

    for (let i = 0; i < n; i++) {
      const tr = traces[i];
      if (!tr || !Array.isArray(tr.chains)) continue;
      const py0 = padT + i * (panelH + gap);
      const param = Array.isArray(res.parameters)
        ? res.parameters.find((p) => p && p.key === tr.key)
        : undefined;

      let yMin = Infinity;
      let yMax = -Infinity;
      for (const ch of tr.chains) {
        if (!Array.isArray(ch)) continue;
        for (const v of ch) {
          if (!Number.isFinite(v)) continue;
          if (v < yMin) yMin = v;
          if (v > yMax) yMax = v;
        }
      }
      if (!Number.isFinite(yMin) || !Number.isFinite(yMax) || yMax <= yMin) {
        yMin = 0;
        yMax = 1;
      }
      const pad = (yMax - yMin) * 0.08;
      yMin -= pad;
      yMax += pad;

      ctx.fillStyle = C.panelBg;
      ctx.fillRect(padL, py0, plotW, panelH);

      const nPts = Array.isArray(tr.step_indices) ? tr.step_indices.length : 0;
      for (let wi = 0; wi < tr.chains.length; wi++) {
        const ch = tr.chains[wi];
        if (!Array.isArray(ch)) continue;
        const denom = Math.max(1, (nPts > 1 ? nPts : ch.length) - 1);
        ctx.strokeStyle = palette[wi % palette.length];
        ctx.globalAlpha = 0.48;
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        let chStarted = false;
        for (let k = 0; k < ch.length; k++) {
          if (!Number.isFinite(ch[k])) {
            chStarted = false;
            continue;
          }
          const x = padL + (k / denom) * plotW;
          const y = py0 + (1 - (ch[k] - yMin) / Math.max(1e-9, yMax - yMin)) * panelH;
          if (!chStarted) {
            ctx.moveTo(x, y);
            chStarted = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1.0;

      ctx.strokeStyle = C.border;
      ctx.lineWidth = 1;
      ctx.strokeRect(padL, py0, plotW, panelH);

      // Left parameter label
      drawMathText(ctx, typeof tr.label === 'string' ? tr.label : '', padL - 10, py0 + panelH * 0.5, {
        align: 'right',
        baseline: 'middle',
        size: 11,
        weight: 600,
        color: C.text,
        maxWidth: padL - 14,
      });

      // Right R-hat & ESS readout
      if (param) {
        const okR = Number.isFinite(param.r_hat) && param.r_hat < 1.1;
        ctx.fillStyle = okR ? C.okColor : C.warnColor;
        ctx.font = `600 10px ${UI_MONO}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(`R̂=${safeFixed(param.r_hat, 3)}`, padL + plotW + 8, py0 + panelH * 0.35);
        ctx.fillStyle = C.textMuted;
        const essText = Number.isFinite(param.ess) ? `${Math.round(param.ess)}` : '--';
        ctx.fillText(`ESS=${essText}`, padL + plotW + 8, py0 + panelH * 0.72);
      }
    }

    ctx.fillStyle = C.textMuted;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    const nSteps =
      typeof res.diagnostics?.n_steps === 'number' && Number.isFinite(res.diagnostics.n_steps)
        ? res.diagnostics.n_steps
        : '--';
    ctx.fillText(`Production Step (Post Burn-in: ${nSteps} steps)`, padL + plotW * 0.5, h - 12);
  }

  private async copyLatex(): Promise<void> {
    const latex = this.result?.apj_latex;
    if (this.destroyed || typeof latex !== 'string' || !latex) return;
    const systemName =
      typeof this.result?.system_name === 'string' && this.result.system_name
        ? this.result.system_name
        : this.systemName;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(latex);
      if (this.destroyed) return;
      uisfx.play('select');
      this.opts.onNotify?.('Copied ApJ LaTeX table', systemName);
    } catch {
      if (this.destroyed) return;
      this.downloadText(latex, 'halosight_bayesian_posterior.tex', 'text/plain');
    }
  }

  private downloadCsv(): void {
    if (!this.result?.csv) return;
    uisfx.play('select');
    this.downloadText(this.result.csv, 'halosight_bayesian_posterior.csv', 'text/csv');
    const nSamples = Array.isArray(this.result.scatter_samples) ? this.result.scatter_samples.length : 0;
    this.opts.onNotify?.('Exported MCMC Posterior CSV', `${nSamples} thinned draws`);
  }

  private downloadPng(): void {
    if (!this.result) {
      this.opts.onNotify?.('No posterior result to export', 'Run inference before exporting PNG');
      return;
    }
    const canvas =
      this.activeTab === 'corner'
        ? this.cornerCanvas
        : this.activeTab === 'predictive'
          ? this.predCanvas
          : this.activeTab === 'evidence'
            ? this.evCanvas
            : this.chainsCanvas;
    if (!canvas || canvas.width <= 0 || canvas.height <= 0) {
      this.opts.onNotify?.('Export failed', 'Active plot canvas unavailable');
      return;
    }
    const scale = 2;
    const baseW = clampNumber(canvas.clientWidth || Math.round(canvas.width) || 720, 720, 2048);
    const baseH = clampNumber(canvas.clientHeight || Math.round(canvas.height) || 480, 480, 2048);
    const off = document.createElement('canvas');
    // The corner plot carries the system's name itself; the other tabs get it on a line above.
    const head = this.activeTab === 'corner' ? 0 : 24;
    off.width = Math.round(baseW * scale);
    off.height = Math.round((baseH + head) * scale);
    const octx = off.getContext('2d');
    if (octx && canvas.width > 0 && canvas.height > 0) {
      octx.setTransform(scale, 0, 0, scale, 0, 0);
      const isLight = store.get().theme === 'light';
      octx.fillStyle = isLight ? '#ffffff' : '#090b10';
      octx.fillRect(0, 0, baseW, baseH + head);
      const ratio = Math.min(baseW / canvas.width, baseH / canvas.height);
      const dw = canvas.width * ratio;
      const dh = canvas.height * ratio;
      octx.imageSmoothingEnabled = true;
      octx.drawImage(canvas, (baseW - dw) * 0.5, head + (baseH - dh) * 0.5, dw, dh);
      if (head) {
        octx.fillStyle = isLight ? '#0f172a' : '#e2e8f0';
        octx.font = `600 12px ${UI_SANS}`;
        octx.fillText(this.result.system_name ?? this.systemName, 14, 17);
      }
    }
    try {
      const url = off.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = `halosight_bayesian_${this.activeTab}_2x.png`;
      if (!document.body) {
        this.opts.onNotify?.('PNG export failed', 'Document body unavailable');
        return;
      }
      try {
        document.body.appendChild(a);
        a.click();
      } finally {
        a.remove();
      }
      uisfx.play('select');
      this.opts.onNotify?.('Saved publication PNG', a.download);
    } catch (err) {
      this.opts.onNotify?.('PNG export failed', formatErrorMessage(err));
    }
  }

  private downloadText(content: string, filename: string, mime: string): void {
    if (!content || typeof document === 'undefined' || !document.body) return;
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      this.opts.onNotify?.('Download unavailable', 'Browser object URL API unavailable');
      return;
    }
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    let a: HTMLAnchorElement | null = null;
    try {
      a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
    } catch (err) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore teardown revoke errors
      }
      this.opts.onNotify?.('Download failed', formatErrorMessage(err));
      return;
    } finally {
      a?.remove();
    }
    const timer = setTimeout(() => {
      this.revokeTimers?.delete(timer);
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore teardown revoke errors
      }
    }, 1000);
    if (this.revokeTimers) {
      this.revokeTimers.set(timer, url);
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.openSeq += 1;
    this._unbindRovingTablists();
    this.cancelRedraw();
    this.listenerAbort.abort();
    this.close({ silent: true });
    this.abortPendingRequests();
    if (this.revokeTimers) {
      for (const [timer, url] of this.revokeTimers) {
        clearTimeout(timer);
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Ignore teardown revoke errors
          }
        }
      }
      this.revokeTimers.clear();
    }
    this.focusTrap.destroy();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }
}
