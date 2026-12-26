import { API_BASE } from '../api/client';
import { triggerBlobDownload } from '../lib/exportUtils';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { UI_MONO, UI_SANS } from '../utils/typography';
import { uisfx } from '../utils/uisfx';

export type UpstreamSedEngineId =
  | 'msaexp'
  | 'grizli'
  | 'galapy'
  | 'dsps'
  | 'prospector'
  | 'bagpipes'
  | 'ppxf';

export type UpstreamSedSamplerId = 'auto' | 'emcee' | 'dynesty' | 'nautilus' | 'builtin_affine_mcmc';
export type UpstreamSedDataKind = 'photometry' | 'spectrum_1d';
export type UpstreamSedGratingId = 'prism' | 'g140m' | 'g235m' | 'g395m';

export interface UpstreamSedPackageStatus {
  name: string;
  display_name: string;
  category: string;
  installed: boolean;
  version: string | null;
  install_command: string;
  env_group?: string | null;
}

export interface UpstreamSedStatusResponse {
  python_version: string;
  packages: UpstreamSedPackageStatus[];
  installed_count: number;
  total_count: number;
  upstream_engines_available: string[];
  samplers_available: string[];
}

export interface PhotometryPoint {
  label: string;
  wave_um: number;
  flux_ujy: number;
  err_ujy: number;
  snr?: number;
}

export interface LoadPhotometryResponse {
  file_name: string;
  source_format: string;
  data_kind: UpstreamSedDataKind;
  n_points: number;
  wave_min_um: number;
  wave_max_um: number;
  median_snr: number;
  points: PhotometryPoint[];
  summary: string;
}

export interface UpstreamSedPriors {
  z: [number, number];
  log_mstar: [number, number];
  av_mag: [number, number];
  log_age_gyr: [number, number];
  log_z_zsun: [number, number];
}

export interface UpstreamSedRunRequest {
  engine: UpstreamSedEngineId;
  sampler: UpstreamSedSamplerId;
  data_kind: UpstreamSedDataKind;
  points: PhotometryPoint[];
  priors: UpstreamSedPriors;
  n_walkers: number;
  n_steps: number;
  seed: number;
  sfh_model?: string;
  dust_law?: string;
  grating?: UpstreamSedGratingId;
  ssp_file?: string;
  force_analytical_preview?: boolean;
}

export interface SedCurvePoint {
  wave_um: number;
  model_ujy: number;
  continuum_ujy: number;
}

export interface ObsResidualPoint {
  label: string;
  wave_um: number;
  obs_ujy: number;
  err_ujy: number;
  model_ujy: number;
  residual_sigma: number;
}

export interface PosteriorQuantile {
  name: string;
  label: string;
  unit: string;
  p16: number;
  p50: number;
  p84: number;
  best_fit: number;
  prior_min: number;
  prior_max: number;
}

export interface CornerHist1D {
  centers: number[];
  density: number[];
}

export interface CornerPair2D {
  x_param: string;
  y_param: string;
  x_edges: number[];
  y_edges: number[];
  grid: number[][];
  levels: number[];
}

export interface CornerMarginals {
  params: string[];
  hist_1d: Record<string, CornerHist1D>;
  pairs_2d: CornerPair2D[];
}

/** Non-redshift fields are null when the engine does not fit them (upstream msaexp fits z only). */
export interface BestFitSummary {
  z: number;
  log_mstar: number | null;
  av_mag: number | null;
  log_age_gyr: number | null;
  log_z_zsun: number | null;
  sfr_msun_yr: number | null;
  m_uv: number | null;
}

export interface UpstreamSedRunResponse {
  engine: string;
  engine_mode: 'upstream' | 'analytical_preview' | 'builtin_preview';
  engine_version: string | null;
  sampler_used: string;
  sampler_version: string | null;
  provenance_note: string;
  /** Set by the page when the fitted points are one of the built-in examples. */
  input_note?: string | null;
  fallback_reason?: string | null;
  env_group?: string | null;
  data_kind: UpstreamSedDataKind;
  n_points: number;
  n_samples: number;
  chi2: number;
  reduced_chi2: number;
  dof: number;
  bic: number;
  log_evidence: number | null;
  best_fit: BestFitSummary;
  sed_curve: SedCurvePoint[];
  obs_residuals: ObsResidualPoint[];
  posterior_summary: PosteriorQuantile[];
  corner_marginals: CornerMarginals;
  reproducible_script: string;
  bibtex: string;
}

export interface UpstreamSedEngineMeta {
  id: UpstreamSedEngineId;
  label: string;
  domain: string;
  tooltip: string;
}

export const UPSTREAM_SED_ENGINES: readonly UpstreamSedEngineMeta[] = [
  {
    id: 'msaexp',
    label: 'msaexp',
    domain: 'JWST NIRSpec MSA',
    tooltip: 'JWST NIRSpec PRISM and grating 1D extraction and redshift template fitting',
  },
  {
    id: 'grizli',
    label: 'grizli',
    domain: 'JWST / HST Grism',
    tooltip: 'Slitless grism spectroscopy redshift and emission-line map fitting',
  },
  {
    id: 'galapy',
    label: 'GalaPy',
    domain: 'Panchromatic SED',
    tooltip: 'UV-to-radio panchromatic galaxy SED modeling with dust and radio emission',
  },
  {
    id: 'dsps',
    label: 'DSPS',
    domain: 'Differentiable SPS',
    tooltip: 'Differentiable stellar population synthesis with flexible SFH and metallicity',
  },
  {
    id: 'prospector',
    label: 'Prospector',
    domain: 'Bayesian SED',
    tooltip: 'FSPS-based Bayesian stellar population inference with MCMC or nested sampling',
  },
  {
    id: 'bagpipes',
    label: 'Bagpipes',
    domain: 'Bayesian SED',
    tooltip: 'Bayesian analysis of galaxies for physical inference and parameter estimation',
  },
  {
    id: 'ppxf',
    label: 'pPXF',
    domain: 'Full-Spectrum Fit',
    tooltip: 'Penalized pixel-fitting for stellar kinematics and joint photometry-spectra',
  },
];

export const UPSTREAM_SED_SAMPLERS: readonly { id: UpstreamSedSamplerId; label: string; tooltip: string }[] = [
  { id: 'auto', label: 'Auto', tooltip: 'Prefer installed nautilus, emcee, or dynesty, otherwise use built-in affine MCMC' },
  { id: 'nautilus', label: 'nautilus', tooltip: 'Neural network-boosted importance nested sampling (BAGPIPES native)' },
  { id: 'emcee', label: 'emcee', tooltip: 'Affine-invariant ensemble MCMC sampler' },
  { id: 'dynesty', label: 'dynesty', tooltip: 'Dynamic nested sampling for Bayesian evidence and posteriors' },
  { id: 'builtin_affine_mcmc', label: 'Built-in MCMC', tooltip: 'Pure-NumPy Goodman-Weare stretch-move ensemble sampler' },
];

export const UPSTREAM_SED_HANDOFF_CHANNEL = 'halosight:sed-handoff';

export interface UpstreamSedHandOffPayload {
  source: 'upstream_sed_workbench';
  engine: string;
  engine_mode: UpstreamSedRunResponse['engine_mode'];
  engine_version: string | null;
  env_group: string | null;
  data_kind: UpstreamSedDataKind;
  input_note: string | null;
  best_fit: BestFitSummary;
  points: PhotometryPoint[];
  timestamp_iso: string;
}

export function serializeUpstreamSedProvenanceJson(res: UpstreamSedRunResponse): string {
  return JSON.stringify(
    {
      schema: 'halosight.upstream_sed.provenance.v1',
      engine: res.engine,
      engine_mode: res.engine_mode,
      engine_version: res.engine_version,
      env_group: res.env_group ?? null,
      sampler_used: res.sampler_used,
      sampler_version: res.sampler_version,
      provenance_note: res.provenance_note,
      fallback_reason: res.fallback_reason ?? null,
      data_kind: res.data_kind,
      input_note: res.input_note ?? null,
      n_points: res.n_points,
      n_samples: res.n_samples,
      chi2: res.chi2,
      reduced_chi2: res.reduced_chi2,
      dof: res.dof,
      bic: res.bic,
      log_evidence: res.log_evidence,
      best_fit: res.best_fit,
      posterior_summary: res.posterior_summary,
      obs_residuals: res.obs_residuals,
      sed_curve: res.sed_curve,
      bibtex: res.bibtex,
    },
    null,
    2,
  ) + '\n';
}

export function broadcastUpstreamSedHandOff(
  res: UpstreamSedRunResponse,
  points: PhotometryPoint[],
): UpstreamSedHandOffPayload {
  const payload: UpstreamSedHandOffPayload = {
    source: 'upstream_sed_workbench',
    engine: res.engine,
    engine_mode: res.engine_mode,
    engine_version: res.engine_version,
    env_group: res.env_group ?? null,
    data_kind: res.data_kind,
    input_note: res.input_note ?? null,
    best_fit: res.best_fit,
    points,
    timestamp_iso: new Date().toISOString(),
  };
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(UPSTREAM_SED_HANDOFF_CHANNEL);
      ch.postMessage(payload);
      ch.close();
    } catch {
      // BroadcastChannel unavailable in restricted environments
    }
  }
  return payload;
}

export function defaultUpstreamSedRequest(): UpstreamSedRunRequest {
  return {
    engine: 'prospector',
    sampler: 'auto',
    data_kind: 'photometry',
    points: buildUpstreamSedPresetPoints('jades_z7'),
    priors: {
      z: [0.5, 11.0],
      log_mstar: [7.5, 11.5],
      av_mag: [0.0, 3.0],
      log_age_gyr: [-2.0, 0.5],
      log_z_zsun: [-2.0, 0.3],
    },
    n_walkers: 20,
    n_steps: 120,
    seed: 42,
  };
}

type UpstreamSedPresetId = 'jades_z7' | 'ceers_prism' | 'dusty_z2';

/** Points made up for this window: no object, survey or instrument stands behind them. */
const UPSTREAM_SED_EXAMPLES: Record<UpstreamSedPresetId, { label: string; tooltip: string; note: string }> = {
  jades_z7: {
    label: 'Example: 10 bands',
    tooltip: 'Load ten made-up photometry points, not observed',
    note: 'Example photometry, not observed',
  },
  ceers_prism: {
    label: 'Computed example: spectrum',
    tooltip: 'Load a spectrum of 42 channels computed from a formula, not observed',
    note: 'Computed example spectrum, not observed',
  },
  dusty_z2: {
    label: 'Example: 8 bands',
    tooltip: 'Load eight made-up photometry points of a red SED, not observed',
    note: 'Example photometry, not observed',
  },
};

export function buildUpstreamSedPresetPoints(
  presetId: UpstreamSedPresetId,
): PhotometryPoint[] {
  if (presetId === 'ceers_prism') {
    const pts: PhotometryPoint[] = [];
    for (let i = 0; i < 42; i++) {
      const wave = 0.75 + (4.95 - 0.75) * (i / 41);
      const breakDrop = wave < 1.01 ? 0.04 : 1.0;
      const oiii = Math.exp(-0.5 * ((wave - 4.15) / 0.07) ** 2) * 0.42;
      const flux = Math.max(0.01, breakDrop * (0.24 + 0.05 * wave) + oiii);
      const err = Math.max(0.018, flux * 0.07);
      pts.push({
        label: `ch_${i + 1}`,
        wave_um: Number(wave.toFixed(4)),
        flux_ujy: Number(flux.toFixed(5)),
        err_ujy: Number(err.toFixed(5)),
        snr: Number((flux / err).toFixed(2)),
      });
    }
    return pts;
  }

  if (presetId === 'dusty_z2') {
    return [
      { label: 'F090W', wave_um: 0.902, flux_ujy: 0.14, err_ujy: 0.02, snr: 7.0 },
      { label: 'F115W', wave_um: 1.154, flux_ujy: 0.29, err_ujy: 0.03, snr: 9.7 },
      { label: 'F150W', wave_um: 1.501, flux_ujy: 0.72, err_ujy: 0.05, snr: 14.4 },
      { label: 'F200W', wave_um: 1.989, flux_ujy: 1.48, err_ujy: 0.09, snr: 16.4 },
      { label: 'F277W', wave_um: 2.762, flux_ujy: 2.95, err_ujy: 0.18, snr: 16.4 },
      { label: 'F356W', wave_um: 3.568, flux_ujy: 4.10, err_ujy: 0.24, snr: 17.1 },
      { label: 'F444W', wave_um: 4.421, flux_ujy: 5.35, err_ujy: 0.30, snr: 17.8 },
      { label: 'F770W', wave_um: 7.700, flux_ujy: 6.40, err_ujy: 0.52, snr: 12.3 },
    ];
  }

  return [
    { label: 'F090W', wave_um: 0.902, flux_ujy: 0.012, err_ujy: 0.011, snr: 1.1 },
    { label: 'F115W', wave_um: 1.154, flux_ujy: 0.148, err_ujy: 0.016, snr: 9.3 },
    { label: 'F150W', wave_um: 1.501, flux_ujy: 0.172, err_ujy: 0.017, snr: 10.1 },
    { label: 'F200W', wave_um: 1.989, flux_ujy: 0.185, err_ujy: 0.018, snr: 10.3 },
    { label: 'F277W', wave_um: 2.762, flux_ujy: 0.215, err_ujy: 0.020, snr: 10.8 },
    { label: 'F335M', wave_um: 3.362, flux_ujy: 0.295, err_ujy: 0.026, snr: 11.3 },
    { label: 'F356W', wave_um: 3.568, flux_ujy: 0.340, err_ujy: 0.028, snr: 12.1 },
    { label: 'F410M', wave_um: 4.082, flux_ujy: 0.465, err_ujy: 0.036, snr: 12.9 },
    { label: 'F444W', wave_um: 4.421, flux_ujy: 0.375, err_ujy: 0.030, snr: 12.5 },
    { label: 'F770W', wave_um: 7.700, flux_ujy: 0.310, err_ujy: 0.048, snr: 6.5 },
  ];
}

/** The run's script with the note on its input after the shebang line. */
export function withScriptNote(res: UpstreamSedRunResponse): string {
  return res.input_note
    ? res.reproducible_script.replace(/^(#!.*\n)?/, (m) => `${m}# ${res.input_note}\n`)
    : res.reproducible_script;
}

function escapeCsvField(raw: string): string {
  const str = String(raw ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(neutralized) || neutralized !== str) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

function escapeLatexText(raw: string): string {
  return String(raw ?? '').replace(/_/g, '\\_');
}

/**
 * Choose decimal places for a posterior quantile so tight uncertainties
 * (e.g. spectroscopic z error ~5e-5 from msaexp) do not round to +0.000 / -0.000.
 */
export function posteriorQuantileDecimals(q: PosteriorQuantile): number {
  const errUp = Math.max(0, q.p84 - q.p50);
  const errLo = Math.max(0, q.p50 - q.p16);
  const posErrs = [errUp, errLo].filter((e) => Number.isFinite(e) && e > 0);
  if (posErrs.length === 0) return 3;
  const minErr = Math.min(...posErrs);
  const needed = Math.floor(-Math.log10(minErr)) + 2;
  return Math.max(3, Math.min(6, needed));
}

export function formatPosteriorQuantile(q: PosteriorQuantile): {
  decimals: number;
  median: string;
  errUp: string;
  errLo: string;
  bestFit: string;
} {
  const decimals = posteriorQuantileDecimals(q);
  return {
    decimals,
    median: q.p50.toFixed(decimals),
    errUp: Math.max(0, q.p84 - q.p50).toFixed(decimals),
    errLo: Math.max(0, q.p50 - q.p16).toFixed(decimals),
    bestFit: q.best_fit.toFixed(decimals),
  };
}

export function serializeUpstreamSedCsv(res: UpstreamSedRunResponse): string {
  const lines = [
    '# HaloSight Phase B5 Upstream JWST / SED Workbench Posterior & Residual Export',
    `# engine=${res.engine} engine_mode=${res.engine_mode} sampler=${res.sampler_used} chi2=${res.chi2} reduced_chi2=${res.reduced_chi2}`,
    ...(res.input_note ? [`# ${res.input_note}`] : []),
    'section,name,wave_um,obs_ujy,err_ujy,model_ujy,residual_sigma,p16,p50,p84',
  ];
  for (const q of res.posterior_summary) {
    const dec = Math.max(4, posteriorQuantileDecimals(q));
    lines.push(
      `posterior,${escapeCsvField(q.name)},,,,,,${q.p16.toFixed(dec)},${q.p50.toFixed(dec)},${q.p84.toFixed(dec)}`,
    );
  }
  for (const r of res.obs_residuals) {
    lines.push(
      `residual,${escapeCsvField(r.label)},${r.wave_um.toFixed(5)},${r.obs_ujy.toFixed(6)},${r.err_ujy.toFixed(6)},${r.model_ujy.toFixed(6)},${r.residual_sigma.toFixed(4)},,,`,
    );
  }
  return lines.join('\n') + '\n';
}

export function serializeUpstreamSedLatex(res: UpstreamSedRunResponse): string {
  const rows = res.posterior_summary.map((q) => {
    const fmt = formatPosteriorQuantile(q);
    return `${escapeLatexText(q.name)} & $${fmt.median}^{+${fmt.errUp}}_{-${fmt.errLo}}$ & ${fmt.bestFit} & $[${q.prior_min.toFixed(2)}, ${q.prior_max.toFixed(2)}]$ \\\\`;
  });
  return [
    '\\begin{deluxetable}{lccc}',
    `\\tablecaption{HaloSight Upstream SED Posterior Summary (${escapeLatexText(res.engine)}, ${escapeLatexText(res.engine_mode)})}`,
    '\\tablehead{\\colhead{Parameter} & \\colhead{Median ($16$th--$84$th)} & \\colhead{Best Fit} & \\colhead{Prior}}',
    '\\startdata',
    ...rows,
    '\\enddata',
    `\\tablecomments{Sampler: ${escapeLatexText(res.sampler_used)}; $\\chi^2 / \\mathrm{dof} = ${res.chi2.toFixed(2)} / ${res.dof}$${res.log_evidence === null ? '' : `; $\\ln Z = ${res.log_evidence.toFixed(2)}$`}.${res.input_note ? ` ${escapeLatexText(res.input_note)}.` : ''}}`,
    '\\end{deluxetable}',
  ].join('\n');
}

function formatParamShortLabel(param: string): string {
  switch (param) {
    case 'z':
      return 'z';
    case 'log_mstar':
      return 'log₁₀ M★';
    case 'av_mag':
      return 'Aᵥ (mag)';
    case 'log_age_gyr':
      return 'log₁₀ Age';
    case 'log_z_zsun':
      return 'log₁₀ Z';
    default:
      return param;
  }
}

export interface UpstreamSedWorkbenchModalOptions {
  onPopOut?: () => void;
  onNotify?: (title: string, subtitle?: string) => void;
  onHandOffToLab?: (payload: UpstreamSedHandOffPayload) => void;
}

export class UpstreamSedWorkbenchModal {
  public readonly el: HTMLDivElement;
  private isOpen = false;
  private req: UpstreamSedRunRequest = defaultUpstreamSedRequest();
  private status: UpstreamSedStatusResponse | null = null;
  private result: UpstreamSedRunResponse | null = null;
  /** The points `result` was fitted to; `req.points` may already be the next ones. */
  private fittedPoints: PhotometryPoint[] = [];
  private exampleNote: string | null = UPSTREAM_SED_EXAMPLES.jades_z7.note;
  private loadedFileNote = `${UPSTREAM_SED_EXAMPLES.jades_z7.note} (10 points)`;
  private filePathInputValue = '';
  private loadingStatus = false;
  private loadingFile = false;
  private runningFit = false;
  private errorMessage: string | null = null;
  private sedCanvas: HTMLCanvasElement | null = null;
  private cornerCanvas: HTMLCanvasElement | null = null;
  private resizeObservers: ResizeObserver[] = [];
  private readonly focusTrap: ModalFocusTrap;
  private statusAbortController: AbortController | null = null;
  private statusReqSeq = 0;
  private fileAbortController: AbortController | null = null;
  private fileReqSeq = 0;
  private fitAbortController: AbortController | null = null;
  private fitReqSeq = 0;
  private readonly opts: UpstreamSedWorkbenchModalOptions;

  constructor(opts: UpstreamSedWorkbenchModalOptions = {}) {
    this.opts = opts;
    this.el = this.createOverlay();
    this.focusTrap = new ModalFocusTrap(this.el, {
      onEscape: (ev) => {
        consumeEscapeEvent(ev);
        this.close();
      },
    });
  }

  public get openState(): boolean {
    return this.isOpen;
  }

  public isModalOpen(): boolean {
    return this.isOpen;
  }

  public open(options?: { skipAutoRun?: boolean }): void {
    if (this.isOpen) return;
    this.isOpen = true;
    if (!this.el.isConnected) {
      document.body.appendChild(this.el);
    }
    this.el.style.display = 'flex';
    this.el.setAttribute('aria-hidden', 'false');
    this.focusTrap.activate();
    void this.fetchStatus();
    if (!options?.skipAutoRun && !this.result) {
      void this.runFit();
    } else {
      this.renderBody();
    }
  }

  public openWithPath(path: string): void {
    const trimmed = path.trim();
    if (!trimmed) {
      this.open();
      return;
    }
    this.filePathInputValue = trimmed;
    this.result = null;
    this.open({ skipAutoRun: true });
    const input = this.el.querySelector<HTMLInputElement>('#used-file-path-input');
    if (input) input.value = trimmed;
    void this.loadLocalPhotometry(trimmed).then((loaded) => {
      if (loaded && !this.runningFit) {
        void this.runFit();
      }
    });
  }

  public openWithEngine(
    engine: UpstreamSedEngineId,
    opts?: {
      path?: string;
      points?: PhotometryPoint[];
      dataKind?: UpstreamSedDataKind;
      priors?: Partial<UpstreamSedPriors>;
      labelNote?: string;
    },
  ): void {
    this.req.engine = engine;
    if (opts?.points && opts.points.length >= 2) {
      this.req.points = opts.points;
      this.req.data_kind = opts.dataKind ?? 'photometry';
      this.exampleNote = null;
      this.loadedFileNote =
        opts.labelNote ?? `Handed off ${opts.points.length} ${this.req.data_kind} points to ${engine}`;
    }
    if (opts?.priors) {
      this.req.priors = { ...this.req.priors, ...opts.priors };
    }
    this.result = null;
    if (opts?.path && opts.path.trim()) {
      this.openWithPath(opts.path);
      return;
    }
    this.open({ skipAutoRun: false });
    this.renderBody();
  }

  public close(opts?: { silent?: boolean }): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.abortPendingRequests();
    this.teardownResizeObservers();
    this.focusTrap.deactivate({ restoreFocus: !opts?.silent });
    this.el.style.display = 'none';
    this.el.setAttribute('aria-hidden', 'true');
  }

  public destroy(): void {
    this.close();
    this.abortPendingRequests();
    this.focusTrap.destroy();
    this.el.remove();
  }

  private abortPendingRequests(): void {
    this.statusReqSeq += 1;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    this.fileReqSeq += 1;
    this.fileAbortController?.abort();
    this.fileAbortController = null;
    this.fitReqSeq += 1;
    this.fitAbortController?.abort();
    this.fitAbortController = null;
    this.loadingStatus = false;
    this.loadingFile = false;
    this.runningFit = false;
  }

  private teardownResizeObservers(): void {
    for (const ro of this.resizeObservers) {
      ro.disconnect();
    }
    this.resizeObservers = [];
  }

  private createOverlay(): HTMLDivElement {
    const overlay = document.createElement('div');
    overlay.id = 'upstream-sed-workbench-overlay';
    overlay.className = 'cgs-modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'upstream-sed-workbench-title');
    overlay.style.cssText = [
      'position:fixed;inset:0;z-index:var(--z-modal);display:none;align-items:center;justify-content:center;',
      'background:rgba(5,8,16,0.72);backdrop-filter:blur(8px);padding:16px;',
    ].join('');

    overlay.addEventListener('click', (ev) => {
      if (ev.target === overlay) {
        this.close();
      }
    });

    const card = document.createElement('div');
    card.className = 'cgs-tactile-modal upstream-sed-workbench-card';
    card.style.cssText = [
      'width:min(1260px,96vw);max-height:92vh;display:flex;flex-direction:column;',
      'background:var(--bg-surface,#121722);color:var(--text-primary,#eef2fa);',
      'border:1px solid var(--border-subtle,rgba(148,163,184,0.24));border-radius:16px;',
      'box-shadow:0 24px 64px rgba(0,0,0,0.55);overflow:hidden;font-family:' + UI_SANS + ';',
    ].join('');

    overlay.appendChild(card);
    return overlay;
  }

  private async fetchStatus(): Promise<void> {
    const seq = ++this.statusReqSeq;
    this.statusAbortController?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.statusAbortController = controller;
    this.loadingStatus = true;
    this.renderBody();
    try {
      const resp = await fetch(`${API_BASE}/api/upstream-sed/status`, {
        signal: controller?.signal,
      });
      if (!this.isOpen || seq !== this.statusReqSeq) return;
      if (!resp.ok) {
        throw new Error(`Status probe failed (${resp.status})`);
      }
      const nextStatus = (await resp.json()) as UpstreamSedStatusResponse;
      if (!this.isOpen || seq !== this.statusReqSeq) return;
      this.status = nextStatus;
    } catch (err) {
      if (!this.isOpen || seq !== this.statusReqSeq) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      this.errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      if (this.statusAbortController === controller) {
        this.statusAbortController = null;
      }
      if (this.isOpen && seq === this.statusReqSeq) {
        this.loadingStatus = false;
        this.renderBody();
      }
    }
  }

  private async loadLocalPhotometry(path: string): Promise<boolean> {
    const trimmed = path.trim();
    this.filePathInputValue = trimmed;
    if (!trimmed) {
      this.errorMessage = 'Enter a local FITS, CSV, or TSV file path first.';
      this.renderBody();
      return false;
    }
    const seq = ++this.fileReqSeq;
    this.fileAbortController?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.fileAbortController = controller;
    this.loadingFile = true;
    this.errorMessage = null;
    this.renderBody();
    let ok = false;
    try {
      const resp = await fetch(`${API_BASE}/api/upstream-sed/load-photometry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: trimmed }),
        signal: controller?.signal,
      });
      if (!this.isOpen || seq !== this.fileReqSeq) return false;
      const data = (await resp.json()) as LoadPhotometryResponse & { error?: string };
      if (!this.isOpen || seq !== this.fileReqSeq) return false;
      if (!resp.ok) {
        throw new Error(data.error || `Failed to load photometry (${resp.status})`);
      }
      this.req.points = data.points;
      this.req.data_kind = data.data_kind;
      this.exampleNote = null;
      this.loadedFileNote = data.summary;
      uisfx.play('click');
      this.opts.onNotify?.('Photometry Loaded', data.summary);
      ok = true;
    } catch (err) {
      if (!this.isOpen || seq !== this.fileReqSeq) return false;
      if (err instanceof Error && err.name === 'AbortError') return false;
      this.errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      if (this.fileAbortController === controller) {
        this.fileAbortController = null;
      }
      if (this.isOpen && seq === this.fileReqSeq) {
        this.loadingFile = false;
        this.renderBody();
      }
    }
    return ok;
  }

  private async runFit(): Promise<void> {
    const seq = ++this.fitReqSeq;
    this.fitAbortController?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.fitAbortController = controller;
    const inputNote = this.exampleNote;
    const points = this.req.points;
    this.runningFit = true;
    this.errorMessage = null;
    this.renderBody();
    try {
      const resp = await fetch(`${API_BASE}/api/upstream-sed/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.req),
        signal: controller?.signal,
      });
      if (!this.isOpen || seq !== this.fitReqSeq) return;
      const data = (await resp.json()) as UpstreamSedRunResponse & { error?: string };
      if (!this.isOpen || seq !== this.fitReqSeq) return;
      if (!resp.ok) {
        throw new Error(data.error || `SED run failed (${resp.status})`);
      }
      this.result = { ...data, input_note: inputNote };
      this.fittedPoints = points;
      uisfx.play('click');
    } catch (err) {
      if (!this.isOpen || seq !== this.fitReqSeq) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      this.errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      if (this.fitAbortController === controller) {
        this.fitAbortController = null;
      }
      if (this.isOpen && seq === this.fitReqSeq) {
        this.runningFit = false;
        this.renderBody();
      }
    }
  }

  private renderBody(): void {
    const card = this.el.querySelector('.upstream-sed-workbench-card') as HTMLDivElement | null;
    if (!card) return;
    this.teardownResizeObservers();

    const isUpstream = this.result?.engine_mode === 'upstream';
    const envSuffix = this.result?.env_group ? ` (${this.result.env_group} env)` : '';
    const modeBadgeText = this.result
      ? isUpstream
        ? `Upstream ${this.result.engine} ${this.result.engine_version ?? ''}${envSuffix}`.trim()
        : `Analytical Preview (not ${this.result.engine})`
      : 'Probing environment';
    const modeBadgeBg = isUpstream
      ? 'rgba(16,185,129,0.20)'
      : 'rgba(245,158,11,0.20)';
    const modeBadgeFg = isUpstream ? '#34d399' : '#fbbf24';

    const pkgChips = (this.status?.packages ?? [])
      .map((pkg) => {
        const bg = pkg.installed ? 'rgba(16,185,129,0.16)' : 'rgba(148,163,184,0.12)';
        const fg = pkg.installed ? '#34d399' : 'var(--text-secondary,#94a3b8)';
        const tip = pkg.installed
          ? `${pkg.display_name} installed (${pkg.version ?? 'ok'})`
          : `${pkg.display_name} not installed. Run: ${pkg.install_command}`;
        return `<span class="used-pkg-chip" data-tooltip="${escapeHtml(tip)}" style="display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;font-size:11px;font-family:${UI_MONO};background:${bg};color:${fg};border:1px solid rgba(148,163,184,0.22);">${escapeHtml(pkg.name)} ${escapeHtml(pkg.installed ? (pkg.version ?? 'ok') : 'absent')}</span>`;
      })
      .join('');

    const engineButtons = UPSTREAM_SED_ENGINES.map((eng) => {
      const active = this.req.engine === eng.id;
      const border = active ? 'var(--accent,#38bdf8)' : 'var(--border-subtle,rgba(148,163,184,0.22))';
      const bg = active ? 'rgba(56,189,248,0.16)' : 'var(--bg-elevated,#1a2232)';
      return `<button type="button" class="used-engine-btn" data-engine="${eng.id}" data-tooltip="${escapeHtml(eng.tooltip)}" aria-pressed="${active ? 'true' : 'false'}" style="text-align:left;padding:8px 10px;border-radius:10px;border:1px solid ${border};background:${bg};color:var(--text-primary,#eef2fa);cursor:pointer;display:flex;flex-direction:column;gap:2px;">
        <span style="font-weight:600;font-size:12.5px;">${escapeHtml(eng.label)}</span>
        <span style="font-size:11px;color:var(--text-secondary,#94a3b8);">${escapeHtml(eng.domain)}</span>
      </button>`;
    }).join('');

    const samplerOptions = UPSTREAM_SED_SAMPLERS.map(
      (s) =>
        `<option value="${s.id}" ${this.req.sampler === s.id ? 'selected' : ''}>${escapeHtml(s.label)}</option>`,
    ).join('');

    const priorRows: Array<{ key: keyof UpstreamSedPriors; label: string; step: string }> = [
      { key: 'z', label: 'Redshift z', step: '0.1' },
      { key: 'log_mstar', label: 'Stellar Mass log₁₀(M★ / M☉)', step: '0.1' },
      { key: 'av_mag', label: 'Dust Attenuation Aᵥ (mag)', step: '0.1' },
      { key: 'log_age_gyr', label: 'Age log₁₀(Age / Gyr)', step: '0.1' },
      { key: 'log_z_zsun', label: 'Metallicity log₁₀(Z / Z☉)', step: '0.1' },
    ];

    const priorsHtml = priorRows
      .map((row) => {
        const [lo, hi] = this.req.priors[row.key];
        return `<div style="display:grid;grid-template-columns:1fr 78px 78px;gap:8px;align-items:center;">
          <label style="font-size:12px;color:var(--text-secondary,#cbd5e1);">${row.label}</label>
          <input type="number" step="${row.step}" data-prior-min="${row.key}" value="${lo}" aria-label="${escapeHtml(row.label)} minimum" style="width:100%;padding:5px 7px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-elevated,#0f1522);color:var(--text-primary,#eef2fa);font-family:${UI_MONO};font-size:12px;" />
          <input type="number" step="${row.step}" data-prior-max="${row.key}" value="${hi}" aria-label="${escapeHtml(row.label)} maximum" style="width:100%;padding:5px 7px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-elevated,#0f1522);color:var(--text-primary,#eef2fa);font-family:${UI_MONO};font-size:12px;" />
        </div>`;
      })
      .join('');

    const res = this.result;
    const zQuantile = res?.posterior_summary.find((q) => q.name === 'z');
    const zDecimals = zQuantile ? posteriorQuantileDecimals(zQuantile) : 3;
    const fmtNullable = (v: number | null | undefined, digits: number, suffix = ''): string =>
      v !== null && v !== undefined && Number.isFinite(v) ? `${v.toFixed(digits)}${suffix}` : 'n/a';
    const kpiHtml = res
      ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:10px;margin-bottom:14px;">
          <div class="used-kpi" style="padding:10px 12px;border-radius:10px;background:var(--bg-elevated,#1a2232);border:1px solid var(--border-subtle,rgba(148,163,184,0.2));">
            <div style="font-size:11px;color:var(--text-secondary,#94a3b8);">Best-Fit Redshift</div>
            <div style="font-size:18px;font-weight:700;font-family:${UI_MONO};">z = ${res.best_fit.z.toFixed(zDecimals)}</div>
          </div>
          ${res.best_fit.log_mstar === null ? '' : `          <div class="used-kpi" style="padding:10px 12px;border-radius:10px;background:var(--bg-elevated,#1a2232);border:1px solid var(--border-subtle,rgba(148,163,184,0.2));">
            <div style="font-size:11px;color:var(--text-secondary,#94a3b8);">Stellar Mass</div>
            <div style="font-size:18px;font-weight:700;font-family:${UI_MONO};">${fmtNullable(res.best_fit.log_mstar, 2, ' dex')}</div>
          </div>
          <div class="used-kpi" style="padding:10px 12px;border-radius:10px;background:var(--bg-elevated,#1a2232);border:1px solid var(--border-subtle,rgba(148,163,184,0.2));">
            <div style="font-size:11px;color:var(--text-secondary,#94a3b8);">Dust Attenuation</div>
            <div style="font-size:18px;font-weight:700;font-family:${UI_MONO};">${fmtNullable(res.best_fit.av_mag, 2, ' mag')}</div>
          </div>
          <div class="used-kpi" style="padding:10px 12px;border-radius:10px;background:var(--bg-elevated,#1a2232);border:1px solid var(--border-subtle,rgba(148,163,184,0.2));">
            <div style="font-size:11px;color:var(--text-secondary,#94a3b8);">SFR / UV Mag</div>
            <div style="font-size:16px;font-weight:700;font-family:${UI_MONO};">${fmtNullable(res.best_fit.sfr_msun_yr, 1)}, ${fmtNullable(res.best_fit.m_uv, 1)}</div>
          </div>`}
          <div class="used-kpi" style="padding:10px 12px;border-radius:10px;background:var(--bg-elevated,#1a2232);border:1px solid var(--border-subtle,rgba(148,163,184,0.2));">
            <div style="font-size:11px;color:var(--text-secondary,#94a3b8);">Fit Quality χ²/dof</div>
            <div style="font-size:18px;font-weight:700;font-family:${UI_MONO};">${res.reduced_chi2.toFixed(2)} (${res.dof})</div>
          </div>
        </div>`
      : '';

    const posteriorRowsHtml = (res?.posterior_summary ?? [])
      .map((q) => {
        const fmt = formatPosteriorQuantile(q);
        return `<tr>
          <td style="padding:6px 8px;border-bottom:1px solid rgba(148,163,184,0.14);font-weight:500;">${escapeHtml(formatParamShortLabel(q.name))}</td>
          <td style="padding:6px 8px;border-bottom:1px solid rgba(148,163,184,0.14);font-family:${UI_MONO};">${fmt.median} +${fmt.errUp} / -${fmt.errLo}</td>
          <td style="padding:6px 8px;border-bottom:1px solid rgba(148,163,184,0.14);font-family:${UI_MONO};">${fmt.bestFit}</td>
          <td style="padding:6px 8px;border-bottom:1px solid rgba(148,163,184,0.14);font-family:${UI_MONO};color:var(--text-secondary,#94a3b8);">[${q.prior_min.toFixed(2)}, ${q.prior_max.toFixed(2)}]</td>
        </tr>`;
      })
      .join('');

    card.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid var(--border-subtle,rgba(148,163,184,0.2));background:var(--bg-elevated,#182030);">
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <h2 id="upstream-sed-workbench-title" style="margin:0;font-size:16px;font-weight:700;letter-spacing:-0.01em;">Upstream JWST, Broadband SED &amp; Cosmology Workbench</h2>
          <span class="used-provenance-badge" data-tooltip="${escapeHtml(res?.provenance_note ?? 'Probes installed Python packages and tags results with execution provenance')}" style="padding:3px 10px;border-radius:999px;font-size:11.5px;font-weight:600;background:${modeBadgeBg};color:${modeBadgeFg};border:1px solid rgba(148,163,184,0.2);">${escapeHtml(modeBadgeText)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          ${this.opts.onPopOut ? `<button type="button" id="used-popout-btn" data-tooltip="Open workbench in a floating window" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:transparent;color:var(--text-primary,#eef2fa);cursor:pointer;font-size:12px;">Pop Out</button>` : ''}
          <button type="button" id="used-close-btn" data-tooltip="Close workbench (Escape)" aria-label="Close Upstream SED Workbench" style="padding:6px 12px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:transparent;color:var(--text-primary,#eef2fa);cursor:pointer;font-size:12px;font-weight:600;">Close</button>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:360px 1fr;gap:0;flex:1;min-height:0;overflow:hidden;">
        <aside style="padding:14px 16px;border-right:1px solid var(--border-subtle,rgba(148,163,184,0.2));overflow-y:auto;display:flex;flex-direction:column;gap:14px;background:var(--bg-surface,#121722);">
          <section>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
              <h3 style="margin:0;font-size:12px;text-transform:uppercase;letter-spacing:0.06em;color:var(--text-secondary,#94a3b8);">Step 1: Engine &amp; Package Probe</h3>
              <button type="button" id="used-refresh-status-btn" data-tooltip="Re-probe installed Python JWST, SED, and MCMC packages" style="padding:3px 8px;border-radius:6px;border:1px solid var(--border-subtle,rgba(148,163,184,0.25));background:transparent;color:var(--text-secondary,#cbd5e1);font-size:11px;cursor:pointer;">${this.loadingStatus ? 'Probing...' : 'Refresh'}</button>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px;">
              ${engineButtons}
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
              <label for="used-sampler-select" style="font-size:12px;color:var(--text-secondary,#cbd5e1);">Posterior Sampler</label>
              <select id="used-sampler-select" data-tooltip="Choose MCMC or nested sampling backend" style="padding:5px 8px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-elevated,#1a2232);color:var(--text-primary,#eef2fa);font-size:12px;">
                ${samplerOptions}
              </select>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:5px;">
              ${pkgChips || '<span style="font-size:11px;color:var(--text-secondary,#94a3b8);">Probing Python packages...</span>'}
            </div>
          </section>

          <section style="border-top:1px solid var(--border-subtle,rgba(148,163,184,0.16));padding-top:12px;">
            <h3 style="margin:0 0 8px 0;font-size:12px;text-transform:uppercase;letter-spacing:0.06em;color:var(--text-secondary,#94a3b8);">Step 2: Local Photometry / JWST 1D Loader</h3>
            <div style="display:flex;gap:6px;margin-bottom:8px;">
              <input id="used-file-path-input" type="text" value="${escapeHtml(this.filePathInputValue)}" placeholder="/path/to/jades_phot.csv or x1d.fits" aria-label="Local photometry or JWST 1D FITS path" style="flex:1;padding:6px 8px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-elevated,#0f1522);color:var(--text-primary,#eef2fa);font-family:${UI_MONO};font-size:11.5px;" />
              <button type="button" id="used-load-file-btn" data-tooltip="Load path-confined local FITS, CSV, or TSV photometry or 1D spectrum" style="padding:6px 10px;border-radius:8px;border:1px solid var(--accent,#38bdf8);background:rgba(56,189,248,0.16);color:var(--text-primary,#eef2fa);font-size:12px;font-weight:600;cursor:pointer;">${this.loadingFile ? 'Loading...' : 'Load'}</button>
              <label for="used-upload-file" data-tooltip="Upload CSV, TSV, or DAT photometry or 1D spectrum from your computer" style="padding:6px 10px;border-radius:8px;border:1px solid rgba(56,189,248,0.4);background:rgba(14,165,233,0.16);color:#bae6fd;font-size:12px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;">Upload</label>
              <input id="used-upload-file" type="file" accept=".csv,.tsv,.txt,.dat" style="display:none;" />
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px;">
              ${Object.entries(UPSTREAM_SED_EXAMPLES).map(([id, ex]) => `<button type="button" class="used-preset-btn" data-preset="${id}" data-tooltip="${ex.tooltip}" style="padding:4px 8px;border-radius:7px;border:1px solid var(--border-subtle,rgba(148,163,184,0.25));background:var(--bg-elevated,#1a2232);color:var(--text-primary,#eef2fa);font-size:11px;cursor:pointer;">${ex.label}</button>`).join('')}
            </div>
            <div style="font-size:11.5px;color:var(--text-secondary,#94a3b8);">${escapeHtml(this.loadedFileNote)}</div>
          </section>

          <section style="border-top:1px solid var(--border-subtle,rgba(148,163,184,0.16));padding-top:12px;">
            <h3 style="margin:0 0 8px 0;font-size:12px;text-transform:uppercase;letter-spacing:0.06em;color:var(--text-secondary,#94a3b8);">Step 3: Priors &amp; Sampler Controls</h3>
            <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:10px;">
              ${priorsHtml}
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:10px;">
              <label style="font-size:11px;color:var(--text-secondary,#94a3b8);display:flex;flex-direction:column;gap:3px;">SFH Model
                <select id="used-sfh-select" data-tooltip="Star formation history model passed to upstream BAGPIPES / Prospector / GalaPy" style="padding:5px 7px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-elevated,#1a2232);color:var(--text-primary,#eef2fa);font-size:11.5px;">
                  <option value="exponential" ${(this.req.sfh_model ?? 'exponential') === 'exponential' ? 'selected' : ''}>Exponential</option>
                  <option value="delayed" ${this.req.sfh_model === 'delayed' ? 'selected' : ''}>Delayed-tau</option>
                  <option value="parametric_sfh" ${this.req.sfh_model === 'parametric_sfh' ? 'selected' : ''}>Parametric SFH</option>
                  <option value="in_situ" ${this.req.sfh_model === 'in_situ' ? 'selected' : ''}>In-situ (GalaPy)</option>
                </select>
              </label>
              <label style="font-size:11px;color:var(--text-secondary,#94a3b8);display:flex;flex-direction:column;gap:3px;">Dust Law
                <select id="used-dust-select" data-tooltip="Dust attenuation law for upstream SED modeling" style="padding:5px 7px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-elevated,#1a2232);color:var(--text-primary,#eef2fa);font-size:11.5px;">
                  <option value="Calzetti" ${(this.req.dust_law ?? 'Calzetti') === 'Calzetti' ? 'selected' : ''}>Calzetti</option>
                  <option value="Salim" ${this.req.dust_law === 'Salim' ? 'selected' : ''}>Salim</option>
                  <option value="Cardelli" ${this.req.dust_law === 'Cardelli' ? 'selected' : ''}>Cardelli</option>
                  <option value="CF00" ${this.req.dust_law === 'CF00' ? 'selected' : ''}>Charlot-Fall</option>
                </select>
              </label>
              <label style="font-size:11px;color:var(--text-secondary,#94a3b8);display:flex;flex-direction:column;gap:3px;grid-column:1 / -1;">NIRSpec Grating (msaexp 1D)
                <select id="used-grating-select" data-tooltip="JWST NIRSpec disperser passed to upstream msaexp spectrum.fit_redshift" style="padding:5px 7px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-elevated,#1a2232);color:var(--text-primary,#eef2fa);font-size:11.5px;">
                  <option value="prism" ${(this.req.grating ?? 'prism') === 'prism' ? 'selected' : ''}>PRISM/CLEAR</option>
                  <option value="g140m" ${this.req.grating === 'g140m' ? 'selected' : ''}>G140M</option>
                  <option value="g235m" ${this.req.grating === 'g235m' ? 'selected' : ''}>G235M</option>
                  <option value="g395m" ${this.req.grating === 'g395m' ? 'selected' : ''}>G395M</option>
                </select>
              </label>
            </div>
            ${this.req.engine === 'dsps' ? `<div style="margin-bottom:10px;">
              <label style="font-size:11px;color:var(--text-secondary,#94a3b8);display:flex;flex-direction:column;gap:3px;">DSPS SSP Template (.h5 / .hdf5)
                <input id="used-ssp-file-input" type="text" value="${escapeHtml(this.req.ssp_file ?? '')}" placeholder="/path/to/ssp_data_fsps_v3.2_lgmet_age.h5" data-tooltip="Path-confined DSPS SSP template HDF5 file for real upstream DSPS execution" style="padding:5px 7px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-elevated,#0f1522);color:var(--text-primary,#eef2fa);font-family:${UI_MONO};font-size:11px;" />
              </label>
            </div>` : ''}
            <label style="display:flex;align-items:center;gap:6px;margin-bottom:10px;font-size:11.5px;color:var(--text-secondary,#cbd5e1);cursor:pointer;" data-tooltip="Force HaloSight built-in analytical preview instead of executing the managed upstream Python environment">
              <input id="used-force-preview-chk" type="checkbox" ${this.req.force_analytical_preview ? 'checked' : ''} />
              <span>Force Analytical Preview fallback</span>
            </label>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;margin-bottom:12px;">
              <label style="font-size:11px;color:var(--text-secondary,#94a3b8);display:flex;flex-direction:column;gap:3px;">Walkers
                <input id="used-walkers-input" type="number" min="10" max="64" step="2" value="${this.req.n_walkers}" style="padding:5px 7px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-elevated,#0f1522);color:var(--text-primary,#eef2fa);font-family:${UI_MONO};font-size:12px;" />
              </label>
              <label style="font-size:11px;color:var(--text-secondary,#94a3b8);display:flex;flex-direction:column;gap:3px;">Steps
                <input id="used-steps-input" type="number" min="40" max="600" step="20" value="${this.req.n_steps}" style="padding:5px 7px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-elevated,#0f1522);color:var(--text-primary,#eef2fa);font-family:${UI_MONO};font-size:12px;" />
              </label>
              <label style="font-size:11px;color:var(--text-secondary,#94a3b8);display:flex;flex-direction:column;gap:3px;">Seed
                <input id="used-seed-input" type="number" min="1" max="99999" value="${this.req.seed}" style="padding:5px 7px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-elevated,#0f1522);color:var(--text-primary,#eef2fa);font-family:${UI_MONO};font-size:12px;" />
              </label>
            </div>
            <button type="button" id="used-run-btn" ${this.runningFit ? 'disabled' : ''} data-tooltip="Execute SED or JWST spectroscopic fit and posterior sampling" style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid var(--accent,#38bdf8);background:linear-gradient(180deg,rgba(56,189,248,0.28),rgba(14,165,233,0.20));color:var(--text-primary,#ffffff);font-weight:700;font-size:13px;cursor:${this.runningFit ? 'wait' : 'pointer'};opacity:${this.runningFit ? '0.68' : '1'};">${this.runningFit ? 'Running Posterior Fit...' : 'Run SED &amp; Posterior Fit'}</button>
          </section>
        </aside>

        <main style="padding:16px 18px;overflow-y:auto;display:flex;flex-direction:column;gap:14px;">
          ${this.errorMessage ? `<div role="alert" style="padding:10px 12px;border-radius:10px;background:rgba(239,68,68,0.16);border:1px solid rgba(239,68,68,0.45);color:#fca5a5;font-size:12.5px;">${escapeHtml(this.errorMessage)}</div>` : ''}
          ${res && res.engine_mode !== 'upstream' ? `<div role="status" class="used-preview-banner" style="padding:8px 12px;border-radius:10px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.38);color:#fde68a;font-size:12px;"><strong>Analytical Preview Fallback (not ${escapeHtml(res.engine)}):</strong> ${escapeHtml(res.fallback_reason || res.provenance_note)}</div>` : ''}
          ${kpiHtml}

          <div style="display:grid;grid-template-columns:1.25fr 1fr;gap:14px;">
            <div style="background:var(--bg-elevated,#161d2b);border:1px solid var(--border-subtle,rgba(148,163,184,0.2));border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:6px;">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span style="font-size:12.5px;font-weight:600;">Best-Fit SED &amp; Normalized Residuals</span>
                <span style="font-size:11px;color:var(--text-secondary,#94a3b8);font-family:${UI_MONO};">${res ? `${res.n_points} pts, ${res.sampler_used}` : 'Ready'}</span>
              </div>
              <canvas role="img" id="used-sed-canvas" style="width:100%;height:310px;display:block;" aria-label="Upstream Sed Workbench used SED plot"></canvas>
            </div>

            <div style="background:var(--bg-elevated,#161d2b);border:1px solid var(--border-subtle,rgba(148,163,184,0.2));border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:6px;">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span style="font-size:12.5px;font-weight:600;">2D Posterior Corner Marginals</span>
                <span style="font-size:11px;color:var(--text-secondary,#94a3b8);font-family:${UI_MONO};">${res ? (res.log_evidence === null ? 'χ² grid' : `${res.n_samples} draws, ln Z = ${res.log_evidence.toFixed(1)}`) : ''}</span>
              </div>
              <canvas role="img" id="used-corner-canvas" style="width:100%;height:310px;display:block;" aria-label="Upstream Sed Workbench used corner posterior plot"></canvas>
            </div>
          </div>

          <div style="background:var(--bg-elevated,#161d2b);border:1px solid var(--border-subtle,rgba(148,163,184,0.2));border-radius:12px;padding:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px;">
              <span style="font-size:12.5px;font-weight:600;">Posterior Quantiles (16th / 50th / 84th Percentile)</span>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" id="used-export-py" data-tooltip="Download reproducible Python script for selected upstream engine" style="padding:5px 10px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-surface,#121722);color:var(--text-primary,#eef2fa);font-size:11.5px;font-weight:600;cursor:pointer;">Export .py</button>
                <button type="button" id="used-export-json" data-tooltip="Download full provenance JSON bundle with posterior, residuals, and SED curve" style="padding:5px 10px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-surface,#121722);color:var(--text-primary,#eef2fa);font-size:11.5px;font-weight:600;cursor:pointer;">Export .json</button>
                <button type="button" id="used-export-csv" data-tooltip="Download posterior summary and SED residuals as CSV" style="padding:5px 10px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-surface,#121722);color:var(--text-primary,#eef2fa);font-size:11.5px;font-weight:600;cursor:pointer;">Export .csv</button>
                <button type="button" id="used-export-tex" data-tooltip="Download AASTeX LaTeX posterior table" style="padding:5px 10px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-surface,#121722);color:var(--text-primary,#eef2fa);font-size:11.5px;font-weight:600;cursor:pointer;">Export .tex</button>
                <button type="button" id="used-export-bib" data-tooltip="Download BibTeX citations for engine and sampler" style="padding:5px 10px;border-radius:8px;border:1px solid var(--border-subtle,rgba(148,163,184,0.28));background:var(--bg-surface,#121722);color:var(--text-primary,#eef2fa);font-size:11.5px;font-weight:600;cursor:pointer;">Export .bib</button>
                <button type="button" id="used-handoff-btn" data-tooltip="Hand off fitted SED parameters and photometry to downstream HaloSight labs" style="padding:5px 10px;border-radius:8px;border:1px solid var(--accent,#38bdf8);background:rgba(56,189,248,0.14);color:var(--text-primary,#eef2fa);font-size:11.5px;font-weight:600;cursor:pointer;">Hand Off</button>
              </div>
            </div>
            <table style="width:100%;border-collapse:collapse;font-size:12px;">
              <thead>
                <tr style="text-align:left;color:var(--text-secondary,#94a3b8);border-bottom:1px solid rgba(148,163,184,0.25);">
                  <th style="padding:6px 8px;">Parameter</th>
                  <th style="padding:6px 8px;">Median +/- 1σ</th>
                  <th style="padding:6px 8px;">MAP Best Fit</th>
                  <th style="padding:6px 8px;">Prior Range</th>
                </tr>
              </thead>
              <tbody>
                ${posteriorRowsHtml || '<tr><td colspan="4" style="padding:10px;color:var(--text-secondary,#94a3b8);">Run a fit to populate posterior quantiles.</td></tr>'}
              </tbody>
            </table>
          </div>
        </main>
      </div>
    `;

    this.bindEvents(card);
    this.sedCanvas = card.querySelector('#used-sed-canvas') as HTMLCanvasElement | null;
    this.cornerCanvas = card.querySelector('#used-corner-canvas') as HTMLCanvasElement | null;
    if (this.sedCanvas) {
      const ro = observeElementResize(this.sedCanvas, () => this.drawSedCanvas());
      if (ro) this.resizeObservers.push(ro);
    }
    if (this.cornerCanvas) {
      const ro = observeElementResize(this.cornerCanvas, () => this.drawCornerCanvas());
      if (ro) this.resizeObservers.push(ro);
    }
    this.drawSedCanvas();
    this.drawCornerCanvas();
  }

  private parseUploadedTable(text: string): PhotometryPoint[] {
    const out: PhotometryPoint[] = [];
    const lines = text.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const cols = line.split(/[,\t\s]+/).filter(Boolean);
      if (cols.length < 2) continue;
      const c0 = Number(cols[0]);
      const c1 = Number(cols[1]);
      if (Number.isFinite(c0) && Number.isFinite(c1) && c0 > 0) {
        const err = cols.length >= 3 && Number.isFinite(Number(cols[2])) && Number(cols[2]) > 0
          ? Number(cols[2])
          : Math.max(Math.abs(c1) * 0.1, 1e-4);
        const label = cols.length >= 4 ? cols[3] : `pt_${out.length + 1}`;
        out.push({ label, wave_um: c0, flux_ujy: c1, err_ujy: err });
      } else if (cols.length >= 3) {
        // Handle label, wave_um, flux_ujy[, err_ujy]
        const w = Number(cols[1]);
        const f = Number(cols[2]);
        if (Number.isFinite(w) && Number.isFinite(f) && w > 0) {
          const err = cols.length >= 4 && Number.isFinite(Number(cols[3])) && Number(cols[3]) > 0
            ? Number(cols[3])
            : Math.max(Math.abs(f) * 0.1, 1e-4);
          out.push({ label: cols[0], wave_um: w, flux_ujy: f, err_ujy: err });
        }
      }
      if (out.length >= 4096) break;
    }
    return out;
  }

  private bindEvents(card: HTMLDivElement): void {
    card.querySelector('#used-close-btn')?.addEventListener('click', () => this.close());
    card.querySelector('#used-popout-btn')?.addEventListener('click', () => {
      this.close();
      this.opts.onPopOut?.();
    });
    card.querySelector('#used-refresh-status-btn')?.addEventListener('click', () => {
      void this.fetchStatus();
    });

    card.querySelectorAll<HTMLButtonElement>('.used-engine-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const eng = btn.dataset.engine as UpstreamSedEngineId | undefined;
        if (eng) {
          this.req.engine = eng;
          uisfx.play('click');
          this.renderBody();
        }
      });
    });

    const samplerSel = card.querySelector('#used-sampler-select') as HTMLSelectElement | null;
    samplerSel?.addEventListener('change', () => {
      this.req.sampler = samplerSel.value as UpstreamSedSamplerId;
    });

    const pathInput = card.querySelector('#used-file-path-input') as HTMLInputElement | null;
    pathInput?.addEventListener('input', () => {
      this.filePathInputValue = pathInput.value;
    });
    card.querySelector('#used-load-file-btn')?.addEventListener('click', () => {
      this.filePathInputValue = pathInput?.value ?? this.filePathInputValue;
      void this.loadLocalPhotometry(this.filePathInputValue);
    });
    const uploadInp = card.querySelector('#used-upload-file') as HTMLInputElement | null;
    uploadInp?.addEventListener('change', () => {
      const file = uploadInp.files?.[0];
      if (!file) return;
      void file.text().then((text) => {
        const parsed = this.parseUploadedTable(text);
        if (parsed.length < 2) {
          this.errorMessage = `Uploaded file '${file.name}' must contain at least 2 valid (wave_um, flux_ujy[, err_ujy]) rows.`;
          this.renderBody();
          return;
        }
        this.errorMessage = null;
        this.req.points = parsed;
        this.req.data_kind = parsed.length >= 25 ? 'spectrum_1d' : 'photometry';
        this.exampleNote = null;
        this.loadedFileNote = `Uploaded ${file.name} (${parsed.length} ${this.req.data_kind === 'spectrum_1d' ? 'channels' : 'bands'})`;
        this.renderBody();
      });
    });

    card.querySelectorAll<HTMLButtonElement>('.used-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.preset as UpstreamSedPresetId | undefined;
        if (!preset) return;
        this.req.points = buildUpstreamSedPresetPoints(preset);
        this.req.data_kind = preset === 'ceers_prism' ? 'spectrum_1d' : 'photometry';
        this.exampleNote = UPSTREAM_SED_EXAMPLES[preset].note;
        this.loadedFileNote = `${this.exampleNote} (${this.req.points.length} points)`;
        uisfx.play('click');
        this.renderBody();
      });
    });

    card.querySelectorAll<HTMLInputElement>('[data-prior-min]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const key = inp.dataset.priorMin as keyof UpstreamSedPriors;
        const val = Number(inp.value);
        if (Number.isFinite(val)) {
          this.req.priors[key] = [val, this.req.priors[key][1]];
        }
      });
    });
    card.querySelectorAll<HTMLInputElement>('[data-prior-max]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const key = inp.dataset.priorMax as keyof UpstreamSedPriors;
        const val = Number(inp.value);
        if (Number.isFinite(val)) {
          this.req.priors[key] = [this.req.priors[key][0], val];
        }
      });
    });

    const sfhSel = card.querySelector('#used-sfh-select') as HTMLSelectElement | null;
    sfhSel?.addEventListener('change', () => {
      this.req.sfh_model = sfhSel.value;
    });
    const dustSel = card.querySelector('#used-dust-select') as HTMLSelectElement | null;
    dustSel?.addEventListener('change', () => {
      this.req.dust_law = dustSel.value;
    });
    const gratingSel = card.querySelector('#used-grating-select') as HTMLSelectElement | null;
    gratingSel?.addEventListener('change', () => {
      this.req.grating = gratingSel.value as UpstreamSedGratingId;
    });
    const sspInp = card.querySelector('#used-ssp-file-input') as HTMLInputElement | null;
    sspInp?.addEventListener('input', () => {
      const trimmed = sspInp.value.trim();
      this.req.ssp_file = trimmed ? trimmed : undefined;
    });
    const forcePreviewChk = card.querySelector('#used-force-preview-chk') as HTMLInputElement | null;
    forcePreviewChk?.addEventListener('change', () => {
      this.req.force_analytical_preview = forcePreviewChk.checked;
    });

    const walkersInp = card.querySelector('#used-walkers-input') as HTMLInputElement | null;
    walkersInp?.addEventListener('change', () => {
      const v = Number(walkersInp.value);
      if (Number.isFinite(v)) this.req.n_walkers = Math.max(10, Math.min(64, Math.round(v)));
    });
    const stepsInp = card.querySelector('#used-steps-input') as HTMLInputElement | null;
    stepsInp?.addEventListener('change', () => {
      const v = Number(stepsInp.value);
      if (Number.isFinite(v)) this.req.n_steps = Math.max(40, Math.min(600, Math.round(v)));
    });
    const seedInp = card.querySelector('#used-seed-input') as HTMLInputElement | null;
    seedInp?.addEventListener('change', () => {
      const v = Number(seedInp.value);
      if (Number.isFinite(v)) this.req.seed = Math.max(1, Math.round(v));
    });

    card.querySelector('#used-run-btn')?.addEventListener('click', () => {
      void this.runFit();
    });

    card.querySelector('#used-export-py')?.addEventListener('click', () => {
      if (!this.result) return;
      triggerBlobDownload(
        new Blob([withScriptNote(this.result)], { type: 'text/x-python;charset=utf-8' }),
        `halosight_${this.result.engine}_sed.py`,
      );
    });
    card.querySelector('#used-export-json')?.addEventListener('click', () => {
      if (!this.result) return;
      triggerBlobDownload(
        new Blob([serializeUpstreamSedProvenanceJson(this.result)], {
          type: 'application/json;charset=utf-8',
        }),
        `halosight_${this.result.engine}_provenance.json`,
      );
    });
    card.querySelector('#used-handoff-btn')?.addEventListener('click', () => {
      if (!this.result) return;
      const payload = broadcastUpstreamSedHandOff(this.result, this.fittedPoints);
      this.opts.onHandOffToLab?.(payload);
      this.opts.onNotify?.(
        'SED Fit Handed Off',
        `Broadcast ${this.result.engine} (${this.result.engine_mode}) z=${this.result.best_fit.z.toFixed(3)} to downstream labs`,
      );
      uisfx.play('click');
    });
    card.querySelector('#used-export-csv')?.addEventListener('click', () => {
      if (!this.result) return;
      triggerBlobDownload(
        new Blob([serializeUpstreamSedCsv(this.result)], { type: 'text/csv;charset=utf-8' }),
        `halosight_${this.result.engine}_posterior.csv`,
      );
    });
    card.querySelector('#used-export-tex')?.addEventListener('click', () => {
      if (!this.result) return;
      triggerBlobDownload(
        new Blob([serializeUpstreamSedLatex(this.result)], { type: 'application/x-tex;charset=utf-8' }),
        `halosight_${this.result.engine}_table.tex`,
      );
    });
    card.querySelector('#used-export-bib')?.addEventListener('click', () => {
      if (!this.result) return;
      triggerBlobDownload(
        new Blob([this.result.bibtex + '\n'], { type: 'application/x-bibtex;charset=utf-8' }),
        `halosight_${this.result.engine}_citations.bib`,
      );
    });
  }

  private drawSedCanvas(): void {
    const canvas = this.sedCanvas;
    if (!canvas) return;
    const prep = prepareHiDpiCanvas(canvas, { fallbackW: 560, fallbackH: 310 });
    if (!prep) return;
    const { ctx, w: W, h: H } = prep;

    ctx.fillStyle = '#0d1320';
    ctx.fillRect(0, 0, W, H);

    const res = this.result;
    if (!res || res.sed_curve.length === 0) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = `12px ${UI_SANS}`;
      ctx.fillText('Run SED fit to inspect best-fit spectrum and residuals', 20, H / 2);
      return;
    }

    const padL = 54;
    const padR = 16;
    const padT = 16;
    const padB = 30;
    const residH = 68;
    const gap = 12;
    const sedH = H - padT - padB - residH - gap;
    const plotW = W - padL - padR;

    const waves = [
      ...res.sed_curve.map((p) => p.wave_um),
      ...res.obs_residuals.map((p) => p.wave_um),
    ].filter((v) => Number.isFinite(v) && v > 0);
    const waveFloor = 1e-3;
    const fluxFloor = 1e-8;
    const wMinLin = Math.max(waveFloor, Math.min(...waves));
    const wMaxLin = Math.max(wMinLin * 1.1, Math.max(...waves));
    const wMin = Math.log10(wMinLin);
    const wMax = Math.log10(wMaxLin);
    const allFlux = [
      ...res.sed_curve.map((p) => p.model_ujy),
      ...res.obs_residuals.map((p) => p.obs_ujy + p.err_ujy),
      ...res.obs_residuals.map((p) => p.obs_ujy),
    ].filter((v) => Number.isFinite(v) && v > 0);
    const fMinLin = allFlux.length > 0 ? Math.max(fluxFloor, Math.min(...allFlux) * 0.6) : 1e-4;
    const fMaxLin = allFlux.length > 0 ? Math.max(fMinLin * 10, Math.max(...allFlux) * 1.4) : 1.0;
    const fMin = Math.log10(fMinLin);
    const fMax = Math.log10(fMaxLin);

    const mapX = (w: number) =>
      padL + ((Math.log10(Math.max(waveFloor, w)) - wMin) / Math.max(wMax - wMin, 1e-4)) * plotW;
    const mapY = (f: number) =>
      padT + sedH - ((Math.log10(Math.max(fluxFloor, f)) - fMin) / Math.max(fMax - fMin, 1e-4)) * sedH;

    // Grid & axes
    ctx.strokeStyle = 'rgba(148,163,184,0.18)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, sedH);
    if (res.input_note) {
      ctx.font = `11px ${UI_SANS}`;
      ctx.fillStyle = '#e2e8f0';
      ctx.textAlign = 'left';
      ctx.fillText(res.input_note, padL + 6, padT + 14);
    }

    // Numeric Y-axis ticks on SED panel
    const nYTicks = 4;
    ctx.font = `10px ${UI_MONO}`;
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    for (let i = 0; i < nYTicks; i += 1) {
      const frac = i / (nYTicks - 1);
      const logF = fMin + frac * (fMax - fMin);
      const fVal = 10 ** logF;
      const yPos = padT + sedH - frac * sedH;
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(148,163,184,0.12)';
      ctx.moveTo(padL, yPos);
      ctx.lineTo(padL + plotW, yPos);
      ctx.stroke();
      const label = fVal >= 10 || fVal < 0.01 ? fVal.toExponential(0) : fVal.toPrecision(2);
      ctx.fillText(label, padL - 5, yPos + 3);
    }

    // Continuum curve (dashed)
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(148,163,184,0.55)';
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.25;
    res.sed_curve.forEach((pt, idx) => {
      const x = mapX(pt.wave_um);
      const y = mapY(pt.continuum_ujy);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Best-fit total SED curve
    ctx.beginPath();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    res.sed_curve.forEach((pt, idx) => {
      const x = mapX(pt.wave_um);
      const y = mapY(pt.model_ujy);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Observed photometry / spectrum points with error bars
    for (const pt of res.obs_residuals) {
      const x = mapX(pt.wave_um);
      const y = mapY(Math.max(fluxFloor, pt.obs_ujy));
      const yHi = mapY(Math.max(fluxFloor, pt.obs_ujy + pt.err_ujy));
      const yLo = mapY(Math.max(fluxFloor, pt.obs_ujy - pt.err_ujy));

      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, yHi);
      ctx.lineTo(x, yLo);
      ctx.stroke();

      ctx.fillStyle = '#fbbf24';
      ctx.beginPath();
      ctx.arc(x, y, res.data_kind === 'photometry' ? 4 : 2.3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Residual sub-panel
    const residTop = padT + sedH + gap;
    ctx.strokeStyle = 'rgba(148,163,184,0.22)';
    ctx.strokeRect(padL, residTop, plotW, residH);
    const zeroY = residTop + residH / 2;
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(148,163,184,0.4)';
    ctx.setLineDash([3, 3]);
    ctx.moveTo(padL, zeroY);
    ctx.lineTo(padL + plotW, zeroY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Numeric Y-axis ticks on residual panel (+3, 0, -3 sigma)
    ctx.font = `10px ${UI_MONO}`;
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    for (const sig of [3, 0, -3]) {
      const ySig = zeroY - (sig / 3.8) * (residH / 2);
      ctx.fillText(sig > 0 ? `+${sig}` : `${sig}`, padL - 5, ySig + 3);
    }

    // Numeric X-axis wavelength ticks along bottom of residual panel
    const nXTicks = 5;
    ctx.textAlign = 'center';
    for (let i = 0; i < nXTicks; i += 1) {
      const frac = i / (nXTicks - 1);
      const wTick = 10 ** (wMin + frac * (wMax - wMin));
      const xPos = padL + frac * plotW;
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(148,163,184,0.35)';
      ctx.moveTo(xPos, residTop + residH);
      ctx.lineTo(xPos, residTop + residH + 4);
      ctx.stroke();
      const wLbl = wTick >= 100 ? wTick.toFixed(0) : wTick >= 10 ? wTick.toFixed(1) : wTick.toFixed(2);
      ctx.fillText(wLbl, xPos, residTop + residH + 13);
    }
    ctx.textAlign = 'left';

    for (const pt of res.obs_residuals) {
      const x = mapX(pt.wave_um);
      const clamped = Math.max(-3.5, Math.min(3.5, pt.residual_sigma));
      const y = zeroY - (clamped / 3.8) * (residH / 2);
      ctx.fillStyle = Math.abs(pt.residual_sigma) > 2 ? '#f87171' : '#34d399';
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Labels using drawMathText / clean Unicode
    ctx.fillStyle = '#cbd5e1';
    ctx.font = `11px ${UI_MONO}`;
    drawMathText(ctx, 'Observed Wavelength (μm)', padL + plotW / 2 - 70, H - 3);
    ctx.save();
    ctx.translate(12, padT + sedH / 2 + 28);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'F_ν (μJy)', 0, 0);
    ctx.restore();
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('Δ/σ', 6, residTop + residH / 2 + 4);
  }

  private drawCornerCanvas(): void {
    const canvas = this.cornerCanvas;
    if (!canvas) return;
    const prep = prepareHiDpiCanvas(canvas, { fallbackW: 440, fallbackH: 310 });
    if (!prep) return;
    const { ctx, w: W, h: H } = prep;

    ctx.fillStyle = '#0d1320';
    ctx.fillRect(0, 0, W, H);

    const res = this.result;
    if (!res || res.corner_marginals.params.length === 0) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = `12px ${UI_SANS}`;
      ctx.fillText('Posterior corner marginals appear after fit completes', 16, H / 2);
      return;
    }

    const params = res.corner_marginals.params;
    const n = params.length;
    const padL = 44;
    const padT = 12;
    const padR = 10;
    const padB = 26;
    const gap = 6;
    const cellW = (W - padL - padR - gap * (n - 1)) / n;
    const cellH = (H - padT - padB - gap * (n - 1)) / n;

    const pairMap = new Map<string, CornerPair2D>();
    for (const pair of res.corner_marginals.pairs_2d) {
      pairMap.set(`${pair.x_param}|${pair.y_param}`, pair);
    }

    for (let row = 0; row < n; row++) {
      for (let col = 0; col <= row; col++) {
        const x0 = padL + col * (cellW + gap);
        const y0 = padT + row * (cellH + gap);

        ctx.strokeStyle = 'rgba(148,163,184,0.22)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x0, y0, cellW, cellH);

        if (row === col) {
          const hist = res.corner_marginals.hist_1d[params[row]];
          if (hist && hist.density.length > 0) {
            const maxD = Math.max(...hist.density, 1e-6);
            ctx.beginPath();
            ctx.moveTo(x0, y0 + cellH);
            hist.density.forEach((d, idx) => {
              const px = x0 + (idx / Math.max(hist.density.length - 1, 1)) * cellW;
              const py = y0 + cellH - (d / maxD) * (cellH - 6);
              ctx.lineTo(px, py);
            });
            ctx.lineTo(x0 + cellW, y0 + cellH);
            ctx.closePath();
            ctx.fillStyle = 'rgba(56,189,248,0.28)';
            ctx.fill();
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 1.4;
            ctx.stroke();
          }
        } else {
          const pair = pairMap.get(`${params[col]}|${params[row]}`);
          if (pair && pair.grid.length > 0) {
            const ny = pair.grid.length;
            const nx = pair.grid[0].length;
            const bw = cellW / nx;
            const bh = cellH / ny;
            for (let iy = 0; iy < ny; iy++) {
              for (let ix = 0; ix < nx; ix++) {
                const v = pair.grid[iy][ix];
                if (v <= 0.02) continue;
                const alpha = Math.min(0.92, 0.12 + 0.8 * v);
                ctx.fillStyle = v > 0.606 ? `rgba(56,189,248,${alpha})` : `rgba(99,102,241,${alpha * 0.8})`;
                ctx.fillRect(x0 + ix * bw, y0 + (ny - 1 - iy) * bh, bw + 0.5, bh + 0.5);
              }
            }
          }
        }

        if (row === n - 1) {
          ctx.fillStyle = '#cbd5e1';
          ctx.font = `10px ${UI_MONO}`;
          ctx.fillText(formatParamShortLabel(params[col]), x0 + 2, H - 8);
        }
        if (col === 0 && row > 0) {
          ctx.fillStyle = '#cbd5e1';
          ctx.font = `10px ${UI_MONO}`;
          ctx.fillText(formatParamShortLabel(params[row]).slice(0, 7), 4, y0 + cellH / 2 + 3);
        }
      }
    }
  }
}
