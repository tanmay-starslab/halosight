/**
 * Automatic Voigt fits for the Spectra pane ("Fitted components"), the app counterpart of the
 * website's portals/shared/js/fit.js. The fit itself runs in Rust: `POST /api/spectra/auto-deblend`
 * (cgs-core `auto_deblend_voigt`): damped Levenberg-Marquardt (`fit_voigt_lm`) with the instrument
 * LSF, components added while BIC(k) = chi2 + 3k ln N drops by >= 6, and a no-absorption model
 * (k = 0) so a clean panel gets no component. This module builds the request from the noisy
 * spectrum the pane shows, derives the website's quality flags and writes the CSV export.
 */
import { API_BASE } from '../../api/coreClient';
import { escapeCsvCell } from '../../lib/exportUtils';
import { AOD_CONST, getIonAtomicLine, snrPerPixel } from '../../lib/kinematics';
import type { IonSpectrum } from '../../types';

/** Flag bits: values as fit.js / tngsight.vpfit FLAGS, plus CAP for "hit the component limit". */
export const FIT_FLAGS = { SAT: 1, BOUND: 2, POORFIT: 8, NOERR: 32, DAMPED: 64, CAP: 256 } as const;
export const FIT_MAX_COMPONENTS = 6;
const SAT_FLUX = 0.05;
const SAT_TAU0 = 5;
const DAMPED_LOGN = 19;
const LOOSE_DEX = 1;
const CHI2NU_POOR = 2;
const BOUND_TOL = 1e-3;
// cgs-core voigt_fit LOG_N_MIN/MAX and B_KMS_MIN/MAX: the LM box limits.
const LOG_N_LIM = [10, 22.5] as const;
const B_LIM = [0.5, 250] as const;

export type CosLsfId = 'cos_g130m_lp4' | 'cos_g160m_lp4';

export interface FitComponent {
  v: number;
  dv: number | null;
  logN: number;
  dlogN: number | null;
  b: number;
  db: number | null;
  flags: number;
  /** Lower limit (NOERR, or SAT without DAMPED), as the website's `isLowerLimit`. */
  limit: boolean;
  /** The column a limit reports: min(fitted log N, its AOD share), never a fitted value alone. */
  logNLo: number | null;
}

/** Server verdict on the summed column, from the spectra alone (cgs-core `fit_check`). */
export interface ColumnCheck {
  status: 'measured' | 'lower_limit' | 'not_detected';
  log10_n_fit: number;
  log10_n_limit?: number;
  weaker_line?: string;
  reasons?: string[];
}

/** Fit and gas column further apart than this are flagged (cgs-core `GAS_DISAGREEMENT_DEX`). */
export const GAS_DISAGREEMENT_DEX = 0.3;

export interface IonFit {
  ionId: string;
  label: string;
  nComp: number;
  chi2nu: number;
  nPix: number;
  bic: number;
  bicNull: number | null;
  resolvingPower: number;
  lsf: CosLsfId | null;
  components: FitComponent[];
  /** Total LSF-convolved model and one profile per component, on `spec.velocity`. */
  model: Float32Array;
  profiles: Float32Array[];
  column: ColumnCheck | null;
  /** What the fit could not establish, in the engine's words. */
  warnings: string[];
  /** Column the simulated gas holds; null when the spectrum has no known truth. */
  gasLogN: number | null;
}

export type FitQuality = 'sat' | 'bound' | 'unconstrained' | 'ok';

/** As fit.js `fitQuality`: SAT (not damped) is a lower limit; BOUND or CAP; no column error or > 1 dex. */
export function fitQuality(c: FitComponent): FitQuality {
  if (c.flags & FIT_FLAGS.SAT && !(c.flags & FIT_FLAGS.DAMPED)) return 'sat';
  if (c.flags & (FIT_FLAGS.BOUND | FIT_FLAGS.CAP)) return 'bound';
  if (c.flags & FIT_FLAGS.NOERR || c.dlogN === null || !Number.isFinite(c.dlogN) || c.dlogN > LOOSE_DEX) {
    return 'unconstrained';
  }
  return 'ok';
}

export interface FitInput {
  spec: IonSpectrum;
  /** Resolving power the spectrum was degraded with (0 = no LSF). */
  resolvingPower: number;
  /** Tabulated COS LSF, only when the spectrum was made with it (server rays). */
  lsf: CosLsfId | null;
  /** S/N per resolution element, used when the spectrum carries no `fluxErr`. */
  snr: number;
  /** Observed redshift z_obs used for observed-frame COS grating gating and pixel scale. */
  redshift?: number;
  /** Weaker lines of the same ion on the same sightline, weakest first: they test the column. */
  weaker?: IonSpectrum[];
}

/** Per-pixel 1 sigma: the error array the noise was drawn with, else the constant continuum sigma. */
export function fitSigma(inp: FitInput): Float64Array {
  const { spec } = inp;
  const n = spec.velocity.length;
  if (spec.fluxErr && spec.fluxErr.length === n) return Float64Array.from(spec.fluxErr);
  const dv = n > 1 ? Math.abs(spec.velocity[n - 1] - spec.velocity[0]) / (n - 1) : 1;
  return new Float64Array(n).fill(1 / snrPerPixel(Math.max(2, inp.snr), dv, inp.resolvingPower));
}

function atomOf(spec: IonSpectrum): { lam0_A: number; f: number; gamma_s: number } {
  if (spec.atom) return spec.atom;
  const a = getIonAtomicLine(spec.ionId, spec.wavelengthA);
  return { lam0_A: a.lambda0A, f: a.fOsc, gamma_s: a.gammaS };
}

/**
 * The other lines of the same ion in `all` with 0.002 to 0.8 of the strength of `spec`, weakest first. On a
 * library ray, library and generated lines come from different ion models, so they do not test each other.
 */
export function weakerLinesOf(spec: IonSpectrum, all: IonSpectrum[], libraryRay = false): IonSpectrum[] {
  const ion = (s: IonSpectrum): string => s.ionId.split('_')[0];
  const strength = (s: IonSpectrum): number => {
    const a = atomOf(s);
    return a.f * a.lam0_A;
  };
  const ratio = (s: IonSpectrum): number => strength(s) / strength(spec);
  return all
    .filter((s) => s !== spec && ion(s) === ion(spec) && s.noisy.length === s.velocity.length)
    .filter((s) => !libraryRay || Boolean(s.line) === Boolean(spec.line))
    .filter((s) => ratio(s) >= 0.002 && ratio(s) < 0.8)
    .sort((a, b) => ratio(a) - ratio(b))
    .slice(0, 16);
}

export function buildFitRequest(inp: FitInput): Record<string, unknown> {
  const { spec } = inp;
  const transition = (s: IonSpectrum): Record<string, unknown> => {
    const atom = atomOf(s);
    return {
      label: s.label,
      lambda_rest_a: atom.lam0_A,
      f_osc: atom.f,
      gamma_s: atom.gamma_s,
      vel_kms: Array.from(s.velocity),
      flux: Array.from(s.noisy),
      flux_err: Array.from(fitSigma({ ...inp, spec: s })),
      resolving_power: inp.resolvingPower > 10 ? inp.resolvingPower : null,
    };
  };
  const n = spec.velocity.length;
  const vWin = n > 1 ? Math.max(Math.abs(spec.velocity[0]), Math.abs(spec.velocity[n - 1])) : 600;
  return {
    line_ids: [],
    transitions: [transition(spec)],
    ...(inp.weaker?.length ? { weaker_lines: inp.weaker.map(transition) } : {}),
    ...(inp.lsf ? { lsf: inp.lsf } : {}),
    ...(inp.redshift && Number.isFinite(inp.redshift) && inp.redshift > 0 ? { redshift: inp.redshift } : {}),
    v_window_kms: vWin,
    max_components: FIT_MAX_COMPONENTS,
    delta_bic_threshold: 6,
    null_test: true,
    object_name: spec.label,
  };
}

interface RawComp {
  v_center_kms: number;
  v_err_kms: number;
  log10_n_cm2: number;
  log_n_err_dex: number;
  b_kms: number;
  b_err_kms: number;
}
interface RawFit {
  optimal_n_comp: number;
  chi2_red: number;
  n_pix: number;
  bic: number;
  bic_null?: number;
  components: RawComp[];
  warnings?: string[];
  column?: ColumnCheck;
  transitions: { vel_kms: number[]; model_flux: number[]; component_fluxes: number[][] }[];
}

const finiteOrNull = (x: number): number | null => (Number.isFinite(x) && x > 0 ? x : null);

/** Server result -> IonFit with fit.js flags. `atomF`, `atomLam` give the line-centre optical depth. */
export function parseFitResult(raw: RawFit, inp: FitInput): IonFit {
  const { spec } = inp;
  const tr = raw.transitions[0];
  const model = Float32Array.from(tr?.model_flux ?? []);
  const vel = tr?.vel_kms ?? Array.from(spec.velocity);
  const atom = atomOf(spec);
  const vLo = vel[0] ?? -Infinity;
  const vHi = vel[vel.length - 1] ?? Infinity;
  // auto_deblend sorts components by velocity but keeps component_fluxes in fit order: match by centre.
  const profilesRaw = (tr?.component_fluxes ?? []).map((p) => Float32Array.from(p));
  const centreOf = (p: Float32Array): number => {
    let iMin = 0;
    for (let i = 1; i < p.length; i++) if (p[i] < p[iMin]) iMin = i;
    return vel[iMin] ?? 0;
  };
  const unused = profilesRaw.map((p, i) => ({ p, i, vc: centreOf(p) }));
  const profiles: Float32Array[] = [];
  const poor = raw.chi2_red > CHI2NU_POOR;
  const capped = raw.components.length >= FIT_MAX_COMPONENTS;
  const components = raw.components.map((c) => {
    let flags = 0;
    if (c.log10_n_cm2 >= DAMPED_LOGN) flags |= FIT_FLAGS.DAMPED;
    // Doppler-core line-centre optical depth (H(a, 0) ~ 1 for a << 1), or a black LSF-convolved core.
    const tau0 = (1.4975e-15 * 10 ** c.log10_n_cm2 * atom.f * atom.lam0_A) / Math.max(c.b_kms, 1e-3);
    let mn = Infinity;
    for (let i = 0; i < vel.length; i++) {
      if (Math.abs(vel[i] - c.v_center_kms) <= c.b_kms && model[i] < mn) mn = model[i];
    }
    if (tau0 >= SAT_TAU0 || mn < SAT_FLUX) flags |= FIT_FLAGS.SAT;
    if (
      Math.min(c.v_center_kms - vLo, vHi - c.v_center_kms) < BOUND_TOL ||
      Math.min(c.log10_n_cm2 - LOG_N_LIM[0], LOG_N_LIM[1] - c.log10_n_cm2) < BOUND_TOL ||
      Math.min(c.b_kms - B_LIM[0], B_LIM[1] - c.b_kms) < BOUND_TOL
    ) {
      flags |= FIT_FLAGS.BOUND;
    }
    if (poor) flags |= FIT_FLAGS.POORFIT;
    if (capped) flags |= FIT_FLAGS.CAP;
    const satNoErr = Boolean(flags & FIT_FLAGS.SAT) && !(flags & FIT_FLAGS.DAMPED);
    const dlogN = finiteOrNull(c.log_n_err_dex);
    // Saturated (not damped): log N and b are degenerate both ways, so no formal errors, as fit.js.
    if (dlogN === null || satNoErr) flags |= FIT_FLAGS.NOERR;
    if (unused.length > 0) {
      let k = 0;
      for (let j = 1; j < unused.length; j++) {
        if (Math.abs(unused[j].vc - c.v_center_kms) < Math.abs(unused[k].vc - c.v_center_kms)) k = j;
      }
      profiles.push(unused.splice(k, 1)[0].p);
    }
    return {
      v: c.v_center_kms,
      dv: finiteOrNull(c.v_err_kms),
      logN: c.log10_n_cm2,
      dlogN: satNoErr ? null : dlogN,
      b: c.b_kms,
      db: satNoErr ? null : finiteOrNull(c.b_err_kms),
      flags,
      limit:
        raw.column?.status === 'lower_limit' ||
        Boolean(flags & FIT_FLAGS.NOERR) ||
        (Boolean(flags & FIT_FLAGS.SAT) && !(flags & FIT_FLAGS.DAMPED)),
      logNLo: null as number | null,
    };
  });
  // the components share the server's limit of the total, so they never add up to more than it
  annotateLimits(components, raw.column?.log10_n_limit ?? aodLogN(inp, vel, model, atom));
  return {
    ionId: spec.ionId,
    label: spec.label,
    nComp: components.length,
    chi2nu: raw.chi2_red,
    nPix: raw.n_pix,
    bic: raw.bic,
    bicNull: typeof raw.bic_null === 'number' ? raw.bic_null : null,
    resolvingPower: inp.resolvingPower,
    lsf: inp.lsf,
    components,
    model,
    profiles,
    column: raw.column ?? null,
    warnings: raw.warnings ?? [],
    gasLogN: spec.gasLogN ?? null,
  };
}

/** Fit minus gas column [dex]; null when either is unknown. */
export function gasOffsetDex(fit: IonFit): number | null {
  return fit.column && fit.gasLogN !== null ? fit.column.log10_n_fit - fit.gasLogN : null;
}

/** The readout's column row: fitted total or its lower limit, the gas column, and what is wrong. */
export function formatFitColumn(fit: IonFit): { total: string; gas: string; apart: string; notes: string } {
  const c = fit.column;
  const d = gasOffsetDex(fit);
  let total = '';
  if (c?.status === 'measured') total = `Total log N ${c.log10_n_fit.toFixed(2)}`;
  else if (c?.status === 'not_detected') total = 'Not detected';
  else if (c) total = c.log10_n_limit === undefined ? 'Total log N not constrained' : `Total log N > ${c.log10_n_limit.toFixed(2)}`;
  return {
    total,
    gas: fit.gasLogN !== null ? `Gas ${fit.gasLogN.toFixed(2)}` : '',
    apart:
      d !== null && Math.abs(d) > GAS_DISAGREEMENT_DEX
        ? `Fit ${Math.abs(d).toFixed(2)} dex ${d < 0 ? 'below' : 'above'} the gas`
        : '',
    notes: fit.warnings.join(' '),
  };
}

/**
 * Apparent optical depth column of the noisy data over the pixels the model absorbs (model < 0.99), with
 * F clipped below at its 1 sigma (Savage & Sembach 1991). For saturated or unresolved lines this underestimates
 * the column, which is what a lower limit needs.
 */
export function aodLogN(
  inp: FitInput,
  vel: ArrayLike<number>,
  model: ArrayLike<number>,
  atom: { lam0_A: number; f: number },
): number | null {
  const { noisy } = inp.spec;
  const sigma = fitSigma(inp);
  let integral = 0;
  for (let i = 1; i < vel.length && i < noisy.length; i++) {
    if (!(model[i] < 0.99)) continue;
    const f = Math.min(1, Math.max(noisy[i], sigma[i], 1e-3));
    integral += -Math.log(f) * Math.abs(vel[i] - vel[i - 1]);
  }
  const n = (AOD_CONST / (atom.f * atom.lam0_A)) * integral;
  return n > 0 ? Math.log10(n) : null;
}

/**
 * Lower limits as the website (portals/cgm/js/state.js shareLimits, tngsight.search.annotate_limits): the AOD
 * column minus the measured components is shared among the limits in proportion to their fitted N, and each
 * limit reports min(fitted log N, its share), so the limits never add up to more than the AOD column.
 */
function annotateLimits(comps: FitComponent[], aod: number | null): void {
  let measured = 0;
  let limits = 0;
  for (const c of comps) {
    if (c.limit) limits += 10 ** c.logN;
    else measured += 10 ** c.logN;
  }
  if (!(limits > 0)) return;
  if (aod === null) {
    for (const c of comps) if (c.limit) c.logNLo = null;
    return;
  }
  const total = 10 ** aod;
  const pool = total - measured > 0 ? total - measured : (total * limits) / (limits + measured);
  for (const c of comps) {
    if (c.limit) c.logNLo = Math.min(c.logN, Math.log10(pool) + c.logN - Math.log10(limits));
  }
}

/** Cache key: the noisy flux and its errors carry the ray, R, S/N, window and seed. */
export function fitCacheKey(inp: FitInput): string {
  let h = 0x811c9dc5;
  const mix = (arr: ArrayLike<number>): void => {
    for (let i = 0; i < arr.length; i++) {
      h ^= Math.round(arr[i] * 1e6) | 0;
      h = Math.imul(h, 0x01000193);
    }
  };
  mix(inp.spec.velocity);
  mix(inp.spec.noisy);
  mix(fitSigma(inp));
  for (const w of inp.weaker ?? []) mix(w.noisy);
  return `${inp.spec.ionId}|${inp.resolvingPower}|${inp.lsf ?? ''}|${inp.redshift ?? 0}|${(h >>> 0).toString(16)}`;
}

export async function requestIonFit(inp: FitInput, signal?: AbortSignal): Promise<IonFit> {
  const res = await fetch(`${API_BASE}/api/spectra/auto-deblend`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(buildFitRequest(inp)),
    signal,
  });
  if (!res.ok) {
    const msg = await res.json().then((j: { error?: string }) => j.error, () => null);
    throw new Error(msg || `fit failed (HTTP ${res.status})`);
  }
  return parseFitResult((await res.json()) as RawFit, inp);
}

/** One readout string per component, e.g. "v = +12.3 ± 1.1, log N = 13.82 ± 0.05, b = 21.4 ± 2.0". */
export function formatFitComponent(c: FitComponent): string {
  const q = fitQuality(c);
  const pm = (x: number | null, d: number): string => (x === null ? '' : ` ± ${x.toFixed(d)}`);
  const v = `v = ${c.v >= 0 ? '+' : ''}${c.v.toFixed(1)}${pm(c.dv, 1)}`;
  const sat = c.flags & FIT_FLAGS.SAT ? ' sat' : '';
  const n = c.limit
    ? c.logNLo === null
      ? `log N: lower limit${sat}`
      : `log N > ${c.logNLo.toFixed(2)}${sat}`
    : `log N = ${c.logN.toFixed(2)}${pm(c.dlogN, 2)}`;
  const tag = q === 'bound' ? ' [bound]' : q === 'unconstrained' ? ' [unconstrained]' : '';
  return `${v}, ${n}, b = ${c.b.toFixed(1)}${pm(c.db, 1)}${tag}`;
}

const csvCell = (x: number | null, d: number): string => (x === null || !Number.isFinite(x) ? '' : x.toFixed(d));

/** CSV of every fitted component; `meta` lines go in a leading `#` header (ray, source, R, S/N). */
export function fitsToCsv(fits: IonFit[], meta: string[]): string {
  const rows = [
    ...meta.map((m) => `# ${m.replace(/[\r\n]+/g, ' ')}`),
    '# fitter: cgs-core auto_deblend_voigt (LM + LSF, BIC k=0..6); flags: 1 SAT (log N lower limit), 2 BOUND, 8 POORFIT, 32 NOERR, 64 DAMPED, 256 CAP',
    '# logN_lower: lower limit for saturated or degenerate components (logN and errors left empty); AOD share as the website',
    '# column_status: the summed column judged from the spectra alone; logN_total_lower: its lower limit when it is not a measurement',
    `# logN_gas: column of the simulated gas; fit_disagrees: 1 when it is more than ${GAS_DISAGREEMENT_DEX} dex from the fit`,
    'ion,component,v_kms,v_err_kms,logN_cm2,logN_err_dex,logN_lower,b_kms,b_err_kms,quality,flags,n_comp,chi2_nu,n_pix,R,lsf,column_status,logN_total,logN_total_lower,logN_gas,fit_minus_gas_dex,fit_disagrees,warnings',
  ];
  for (const f of fits) {
    const d = gasOffsetDex(f);
    f.components.forEach((c, i) => {
      rows.push(
        [
          escapeCsvCell(f.label),
          i + 1,
          csvCell(c.v, 2),
          csvCell(c.limit ? null : c.dv, 2),
          csvCell(c.limit ? null : c.logN, 3),
          csvCell(c.limit ? null : c.dlogN, 3),
          csvCell(c.limit ? c.logNLo : null, 3),
          csvCell(c.b, 2),
          csvCell(c.limit ? null : c.db, 2),
          fitQuality(c),
          c.flags,
          f.nComp,
          csvCell(f.chi2nu, 3),
          f.nPix,
          f.resolvingPower > 10 ? Math.round(f.resolvingPower) : '',
          f.lsf ?? '',
          f.column?.status ?? '',
          csvCell(f.column?.log10_n_fit ?? null, 3),
          csvCell(f.column?.log10_n_limit ?? null, 3),
          csvCell(f.gasLogN, 3),
          csvCell(d, 3),
          d === null ? '' : Number(Math.abs(d) > GAS_DISAGREEMENT_DEX),
          escapeCsvCell(f.warnings.join(' ')),
        ].join(','),
      );
    });
  }
  return `${rows.join('\n')}\n`;
}
