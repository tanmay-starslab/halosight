/**
 * Shared Real-Tools helpers for Wave 3E SED, Grism, and Halo Equilibrium modals
 * (`Bagpipes`, `Prospector`, `DSPS`, `GalaPy`, `grizli`, `PIANISTpy`).
 */

import {
  isAbortError,
  readApiErrorMessage,
  readJsonPayload,
  sanitizeApiErrorText,
} from '../api/client';
import {
  createScopedAbort,
  hasControlChars,
  normalizeApiBase,
  raceWithAbort,
  redactInstallLogLine,
  rethrowScopedAbort,
} from './backendInstall';
import { fetchEnvs } from './managedEnvs';
import {
  findMatchingColumn,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from './toolkitRealTools';

export interface SedPhotometryInputPoint {
  label: string;
  wave_um: number;
  flux_ujy: number;
  err_ujy: number;
}

export interface SedSpectrum1dPoint {
  wave_um: number;
  flux: number;
  err: number;
}

export interface UpstreamSedAvailability {
  installed: boolean;
  version: string | null;
  env_group: string | null;
}

export interface UpstreamSedBestFit {
  z: number;
  log_mstar: number | null;
  av_mag: number | null;
  log_age_gyr: number | null;
  log_z_zsun: number | null;
  sfr_msun_yr: number | null;
  m_uv: number | null;
}

export interface UpstreamSedPosteriorItem {
  name: string;
  label: string;
  unit: string;
  p16: number;
  p50: number;
  p84: number;
  best_fit: number;
}

export interface UpstreamSedExecutionResult {
  ok: boolean;
  engine: string;
  engine_mode: EngineProvenanceMode;
  engine_version: string | null;
  sampler_used: string;
  provenance_note: string;
  fallback_reason: string | null;
  env_group: string | null;
  chi2: number;
  reduced_chi2: number;
  best_fit: UpstreamSedBestFit | null;
  sed_curve: Array<{ wave_um: number; model_ujy: number; continuum_ujy: number }>;
  obs_residuals: Array<{
    label: string;
    wave_um: number;
    obs_ujy: number;
    err_ujy: number;
    model_ujy: number;
    residual_sigma: number;
  }>;
  posterior_summary: UpstreamSedPosteriorItem[];
  reproducible_script: string;
  bibtex: string;
  error: string | null;
}

export interface UpstreamPianistpyResult {
  ok: boolean;
  engine_mode: EngineProvenanceMode;
  job_id: string | null;
  stdout_tail: string;
  elapsed_ms: number | null;
  error: string | null;
}

const URL_USERINFO_RE = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@?#]+@/gi;
const DANGEROUS_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_STDOUT_TAIL_CHARS = 16_384;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSafeJobId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('/') &&
    !value.includes('\\') &&
    !hasControlChars(value)
  );
}

function sanitizeSedError(raw: string): string {
  if (typeof raw !== 'string') return '';
  return sanitizeApiErrorText(raw.replace(URL_USERINFO_RE, '$1[redacted]@'));
}

function redactMultiLineLog(raw: unknown): string {
  if (typeof raw !== 'string' || !raw) return '';
  const lines = raw.split(/\r?\n/).map((line) => redactInstallLogLine(line));
  const joined = lines.join('\n');
  return joined.length > MAX_STDOUT_TAIL_CHARS
    ? `${joined.slice(0, MAX_STDOUT_TAIL_CHARS - 3)}...`
    : joined;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeSedBestFit(raw: unknown): UpstreamSedBestFit | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.z !== 'number' || !Number.isFinite(raw.z)) return null;
  return {
    z: raw.z,
    log_mstar: finiteOrNull(raw.log_mstar),
    av_mag: finiteOrNull(raw.av_mag),
    log_age_gyr: finiteOrNull(raw.log_age_gyr),
    log_z_zsun: finiteOrNull(raw.log_z_zsun),
    sfr_msun_yr: finiteOrNull(raw.sfr_msun_yr),
    m_uv: finiteOrNull(raw.m_uv),
  };
}

function normalizeSedCurve(raw: unknown): UpstreamSedExecutionResult['sed_curve'] {
  if (!Array.isArray(raw)) return [];
  const out: UpstreamSedExecutionResult['sed_curve'] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const waveUm = item.wave_um;
    const modelUjy = item.model_ujy;
    const continuumUjy = item.continuum_ujy;
    if (
      typeof waveUm === 'number' && Number.isFinite(waveUm) &&
      typeof modelUjy === 'number' && Number.isFinite(modelUjy) &&
      typeof continuumUjy === 'number' && Number.isFinite(continuumUjy)
    ) {
      out.push({ wave_um: waveUm, model_ujy: modelUjy, continuum_ujy: continuumUjy });
    }
  }
  return out;
}

function normalizeObsResiduals(raw: unknown): UpstreamSedExecutionResult['obs_residuals'] {
  if (!Array.isArray(raw)) return [];
  const out: UpstreamSedExecutionResult['obs_residuals'] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    if (
      typeof item.wave_um === 'number' && Number.isFinite(item.wave_um) &&
      typeof item.obs_ujy === 'number' && Number.isFinite(item.obs_ujy) &&
      typeof item.err_ujy === 'number' && Number.isFinite(item.err_ujy) &&
      typeof item.model_ujy === 'number' && Number.isFinite(item.model_ujy) &&
      typeof item.residual_sigma === 'number' && Number.isFinite(item.residual_sigma)
    ) {
      out.push({
        label: typeof item.label === 'string' ? item.label : '',
        wave_um: item.wave_um,
        obs_ujy: item.obs_ujy,
        err_ujy: item.err_ujy,
        model_ujy: item.model_ujy,
        residual_sigma: item.residual_sigma,
      });
    }
  }
  return out;
}

function normalizePosteriorSummary(raw: unknown): UpstreamSedPosteriorItem[] {
  if (!Array.isArray(raw)) return [];
  const out: UpstreamSedPosteriorItem[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    if (
      typeof item.name === 'string' &&
      typeof item.p16 === 'number' && Number.isFinite(item.p16) &&
      typeof item.p50 === 'number' && Number.isFinite(item.p50) &&
      typeof item.p84 === 'number' && Number.isFinite(item.p84) &&
      typeof item.best_fit === 'number' && Number.isFinite(item.best_fit)
    ) {
      out.push({
        name: item.name,
        label: typeof item.label === 'string' ? item.label : item.name,
        unit: typeof item.unit === 'string' ? item.unit : '',
        p16: item.p16,
        p50: item.p50,
        p84: item.p84,
        best_fit: item.best_fit,
      });
    }
  }
  return out;
}

function makeSedFailure(engine: string, errMsg: string): UpstreamSedExecutionResult {
  const clean = sanitizeSedError(errMsg) || 'Upstream SED request failed';
  return {
    ok: false,
    engine,
    engine_mode: 'analytical_preview',
    engine_version: null,
    sampler_used: 'analytical_preview',
    provenance_note: clean,
    fallback_reason: clean,
    env_group: null,
    chi2: 0,
    reduced_chi2: 0,
    best_fit: null,
    sed_curve: [],
    obs_residuals: [],
    posterior_summary: [],
    reproducible_script: '',
    bibtex: '',
    error: clean,
  };
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  }
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Extract finite broadband photometry or 1D spectrum points in `(wave_um, flux_ujy, err_ujy)`
 * from an uploaded CSV/TSV/ECSV/JSON/FITS table. Returns `null` when required columns are absent.
 */
export function extractPhotometryPointsFromDataset(
  dataset: UploadedToolkitDataset,
): SedPhotometryInputPoint[] | null {
  if (!dataset || !Array.isArray(dataset.rows) || dataset.rows.length === 0) return null;
  const numericColumns = Array.isArray(dataset.numericColumns) ? dataset.numericColumns : [];

  const waveCol = findMatchingColumn(dataset, [
    'wave_um',
    'lambda_um',
    'lambda_eff_um',
    'wavelength_um',
    'lam_um',
    'wave_obs_a',
    'wave_rest_a',
    'wave_eff_a',
    'lambda_a',
    'wavelength_a',
    'wave',
    'lambda',
    'wavelength',
  ]) ?? numericColumns[0] ?? null;

  const fluxCol = findMatchingColumn(dataset, [
    'flux_ujy',
    'flux_obs_ujy',
    'obs_flux_ujy',
    'fnu_ujy',
    'f_nu_ujy',
    'fnu_mjy',
    'flux_mjy',
    'flux_jy',
    'flux',
    'fnu',
    'f_nu',
    'flux_flam_1e19',
    'f_lambda',
  ]) ?? numericColumns.find((c) => c !== waveCol) ?? null;

  if (!waveCol || !fluxCol) return null;

  const errCol = findMatchingColumn(dataset, [
    'err_ujy',
    'flux_err_ujy',
    'obs_err_ujy',
    'fnu_err',
    'flux_err',
    'err_flam_1e19',
    'err',
    'sigma',
  ]);
  const labelCol = findMatchingColumn(dataset, ['band', 'band_name', 'band_label', 'filter', 'label', 'id']);

  const waveLower = waveCol.toLowerCase();
  const fluxLower = fluxCol.toLowerCase();
  const waveIsAngstrom = waveLower.includes('_a') || waveLower.includes('ang');
  const fluxIsMjy = fluxLower.includes('mjy');
  const fluxIsJy = !fluxIsMjy && !fluxLower.includes('ujy') && fluxLower.endsWith('_jy');

  const out: SedPhotometryInputPoint[] = [];
  for (let i = 0; i < dataset.rows.length && out.length < 4096; i += 1) {
    const row = dataset.rows[i];
    if (!row || typeof row !== 'object') continue;
    const wRaw = row[waveCol];
    const fRaw = row[fluxCol];
    if (typeof wRaw !== 'number' || !Number.isFinite(wRaw) || wRaw <= 0) continue;
    if (typeof fRaw !== 'number' || !Number.isFinite(fRaw)) continue;

    const waveUm = waveIsAngstrom || wRaw > 500 ? wRaw / 1e4 : wRaw;
    if (!Number.isFinite(waveUm) || waveUm <= 0) continue;
    const fluxScale = fluxIsMjy ? 1e3 : fluxIsJy ? 1e6 : 1;
    const fluxUjy = fRaw * fluxScale;
    if (!Number.isFinite(fluxUjy)) continue;
    const eRaw = errCol ? row[errCol] : null;
    const scaledErr =
      typeof eRaw === 'number' && Number.isFinite(eRaw) && eRaw > 0
        ? eRaw * fluxScale
        : NaN;
    const fallbackErr = Math.max(Math.abs(fluxUjy) * 0.1, 1e-3);
    const errUjy = Number.isFinite(scaledErr) && scaledErr > 0 ? scaledErr : fallbackErr;
    if (!Number.isFinite(errUjy) || errUjy <= 0) continue;

    const lblRaw = labelCol ? row[labelCol] : null;
    const label =
      typeof lblRaw === 'string' && lblRaw.trim()
        ? lblRaw.trim().slice(0, 32)
        : `PT_${out.length + 1}`;

    out.push({ label, wave_um: waveUm, flux_ujy: fluxUjy, err_ujy: errUjy });
  }
  return out.length > 0 ? out : null;
}

/**
 * Extract 1D spectral points `(wave_um, flux, err)` for grism/spectrum canvas overlays.
 */
export function extractSpectrum1dFromDataset(
  dataset: UploadedToolkitDataset,
): SedSpectrum1dPoint[] | null {
  const pts = extractPhotometryPointsFromDataset(dataset);
  if (!pts) return null;
  return pts.map((p) => ({
    wave_um: p.wave_um,
    flux: p.flux_ujy,
    err: p.err_ujy,
  }));
}

/**
 * Probe `/api/upstream-sed/status` (which overlays managed `sed`/`jax` uv envs) for a specific engine.
 */
export async function probeUpstreamSedPackage(
  engineName: string,
  opts: { apiBase?: string; fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<UpstreamSedAvailability | null> {
  if (typeof engineName !== 'string' || !engineName.trim()) return null;
  const safeOpts = opts ?? {};
  const scoped = createScopedAbort(safeOpts.signal, safeOpts.timeoutMs);
  try {
    const fetcher = safeOpts.fetchImpl ?? fetch;
    const resp = await fetcher(`${normalizeApiBase(safeOpts.apiBase)}/api/upstream-sed/status`, {
      signal: scoped.signal,
    });
    if (!resp.ok) return null;
    const data = await raceWithAbort(
      readJsonPayload<unknown>(resp, 'Upstream SED status'),
      scoped.signal,
    );
    if (!isPlainRecord(data) || !Array.isArray(data.packages)) return null;
    const needle = engineName.trim().toLowerCase();
    const row = data.packages.find(
      (p): p is Record<string, unknown> =>
        isPlainRecord(p) && typeof p.name === 'string' && p.name.toLowerCase() === needle,
    );
    if (!row) return null;
    return {
      installed: row.installed === true,
      version: typeof row.version === 'string' ? row.version : null,
      env_group: typeof row.env_group === 'string' ? row.env_group : null,
    };
  } catch {
    return null;
  } finally {
    scoped.cleanup();
  }
}

/**
 * Check whether a managed `uv` environment group (e.g. `sed`, `jax`) is `ready` in `/api/envs`.
 */
export async function isManagedEnvReady(
  envGroup: string,
  opts: { apiBase?: string; fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<boolean> {
  if (typeof envGroup !== 'string' || !envGroup.trim()) return false;
  try {
    const status = await fetchEnvs(false, opts);
    return Array.isArray(status?.groups) && status.groups.some((g) => g.id === envGroup && g.state === 'ready');
  } catch {
    return false;
  }
}

/**
 * Execute a real upstream SED fit via `POST /api/upstream-sed/run`.
 * Returns `engine_mode === 'upstream'` ONLY when the backend actually ran the upstream package.
 */
export async function runUpstreamSedEngine(opts: {
  engine: 'bagpipes' | 'prospector' | 'dsps' | 'galapy';
  sampler?: 'auto' | 'emcee' | 'dynesty' | 'nautilus' | 'builtin_affine_mcmc';
  dataKind?: 'photometry' | 'spectrum_1d';
  points: SedPhotometryInputPoint[];
  priors: Record<string, [number, number]>;
  sfhModel?: string;
  dustLaw?: string;
  sspFile?: string;
  nWalkers?: number;
  nSteps?: number;
  seed?: number;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<UpstreamSedExecutionResult> {
  if (opts.signal?.aborted) {
    return makeSedFailure(opts.engine, 'Aborted');
  }
  const safePoints: SedPhotometryInputPoint[] = [];
  if (Array.isArray(opts.points)) {
    for (const p of opts.points) {
      if (safePoints.length >= 4096) break;
      if (!p || typeof p !== 'object') continue;
      if (
        typeof p.wave_um !== 'number' || !Number.isFinite(p.wave_um) || p.wave_um <= 0 ||
        typeof p.flux_ujy !== 'number' || !Number.isFinite(p.flux_ujy) ||
        typeof p.err_ujy !== 'number' || !Number.isFinite(p.err_ujy) || p.err_ujy <= 0
      ) {
        continue;
      }
      safePoints.push({
        label: typeof p.label === 'string' ? p.label : `PT_${safePoints.length + 1}`,
        wave_um: p.wave_um,
        flux_ujy: p.flux_ujy,
        err_ujy: p.err_ujy,
      });
    }
  }
  const safePriors: Record<string, [number, number]> = {};
  if (isPlainRecord(opts.priors)) {
    for (const [k, v] of Object.entries(opts.priors)) {
      if (DANGEROUS_RECORD_KEYS.has(k)) continue;
      if (
        Array.isArray(v) &&
        v.length === 2 &&
        typeof v[0] === 'number' && Number.isFinite(v[0]) &&
        typeof v[1] === 'number' && Number.isFinite(v[1])
      ) {
        safePriors[k] = [v[0], v[1]];
      }
    }
  }
  const fetcher = opts.fetchImpl ?? fetch;
  const body: Record<string, unknown> = {
    engine: opts.engine,
    sampler: opts.sampler ?? 'auto',
    data_kind: opts.dataKind ?? 'photometry',
    points: safePoints,
    priors: safePriors,
    n_walkers: typeof opts.nWalkers === 'number' && Number.isFinite(opts.nWalkers) && opts.nWalkers > 0 ? opts.nWalkers : 16,
    n_steps: typeof opts.nSteps === 'number' && Number.isFinite(opts.nSteps) && opts.nSteps > 0 ? opts.nSteps : 80,
    seed: typeof opts.seed === 'number' && Number.isFinite(opts.seed) ? opts.seed : 42,
  };
  if (opts.sfhModel) body.sfh_model = opts.sfhModel;
  if (opts.dustLaw) body.dust_law = opts.dustLaw;
  if (opts.sspFile?.trim()) body.ssp_file = opts.sspFile.trim();

  const scoped = createScopedAbort(opts.signal, opts.timeoutMs);
  try {
    const resp = await fetcher(`${normalizeApiBase(opts.apiBase)}/api/upstream-sed/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: scoped.signal,
    });
    if (!resp.ok) {
      const status = typeof resp.status === 'number' && Number.isFinite(resp.status) ? resp.status : 0;
      const fallback = status > 0 ? `HTTP ${status}` : 'HTTP error';
      const errMsg = await readApiErrorMessage(resp, {
        jsonOnly: true,
        fields: ['error', 'detail', 'message'],
        fallback,
        signal: scoped.signal,
      });
      return makeSedFailure(opts.engine, errMsg);
    }

    const raw = await raceWithAbort(
      readJsonPayload<unknown>(resp, 'Upstream SED run'),
      scoped.signal,
    );
    if (!isPlainRecord(raw)) {
      return makeSedFailure(opts.engine, 'Malformed upstream SED response');
    }
    if (raw.ok === false) {
      return makeSedFailure(
        opts.engine,
        typeof raw.error === 'string' ? raw.error : 'Upstream SED run failed',
      );
    }

    const mode: EngineProvenanceMode =
      raw.engine_mode === 'upstream' ? 'upstream' : 'analytical_preview';

    return {
      ok: true,
      engine: typeof raw.engine === 'string' ? raw.engine : opts.engine,
      engine_mode: mode,
      engine_version: typeof raw.engine_version === 'string' ? raw.engine_version : null,
      sampler_used: typeof raw.sampler_used === 'string' ? raw.sampler_used : 'auto',
      provenance_note: typeof raw.provenance_note === 'string' ? sanitizeSedError(raw.provenance_note) : '',
      fallback_reason: typeof raw.fallback_reason === 'string' ? sanitizeSedError(raw.fallback_reason) : null,
      env_group: typeof raw.env_group === 'string' ? raw.env_group : null,
      chi2: typeof raw.chi2 === 'number' && Number.isFinite(raw.chi2) ? raw.chi2 : 0,
      reduced_chi2: typeof raw.reduced_chi2 === 'number' && Number.isFinite(raw.reduced_chi2) ? raw.reduced_chi2 : 0,
      best_fit: normalizeSedBestFit(raw.best_fit),
      sed_curve: normalizeSedCurve(raw.sed_curve),
      obs_residuals: normalizeObsResiduals(raw.obs_residuals),
      posterior_summary: normalizePosteriorSummary(raw.posterior_summary),
      reproducible_script:
        typeof raw.reproducible_script === 'string' ? raw.reproducible_script : '',
      bibtex: typeof raw.bibtex === 'string' ? raw.bibtex : '',
      error: null,
    };
  } catch (err) {
    try {
      rethrowScopedAbort(err, scoped, 'Upstream SED request timed out');
    } catch (normalizedErr) {
      if (isAbortError(normalizedErr) || opts.signal?.aborted) {
        return makeSedFailure(opts.engine, 'Aborted');
      }
      const errMsg = normalizedErr instanceof Error ? normalizedErr.message : String(normalizedErr);
      return makeSedFailure(opts.engine, errMsg);
    }
  } finally {
    scoped.cleanup();
  }
}

/**
 * Execute upstream `pianistpy` profile construction via `POST /api/upstream/run` + job polling.
 */
export async function runUpstreamPianistpyProfile(opts: {
  profile: 'nfw' | 'hernquist' | 'dehnen' | 'plummer';
  dehnenGamma?: number;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<UpstreamPianistpyResult> {
  if (opts.signal?.aborted) {
    return {
      ok: false,
      engine_mode: 'analytical_preview',
      job_id: null,
      stdout_tail: '',
      elapsed_ms: null,
      error: 'Aborted',
    };
  }
  const fetcher = opts.fetchImpl ?? fetch;
  const base = normalizeApiBase(opts.apiBase);
  const method =
    opts.profile === 'dehnen' ? 'DoublePowerLaw' : `DoublePowerLaw.${opts.profile}`;
  const safeGamma =
    typeof opts.dehnenGamma === 'number' && Number.isFinite(opts.dehnenGamma)
      ? opts.dehnenGamma
      : 1.0;
  const kwargs =
    opts.profile === 'dehnen'
      ? { rho_alpha: 1.0, rho_beta: 4.0, rho_gamma: safeGamma }
      : {};

  let activeJobId: string | null = null;
  const scoped = createScopedAbort(opts.signal, opts.timeoutMs);
  try {
    const startResp = await fetcher(`${base}/api/upstream/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        module: 'pianistpy',
        method,
        kwargs,
        timeout_secs: 30,
      }),
      signal: scoped.signal,
    });
    if (!startResp.ok) {
      const status = typeof startResp.status === 'number' && Number.isFinite(startResp.status) ? startResp.status : 0;
      const fallback = status > 0 ? `HTTP ${status}` : 'HTTP error';
      const errMsg = await readApiErrorMessage(startResp, {
        jsonOnly: true,
        fields: ['error', 'detail', 'message'],
        fallback,
        signal: scoped.signal,
      });
      return {
        ok: false,
        engine_mode: 'analytical_preview',
        job_id: null,
        stdout_tail: '',
        elapsed_ms: null,
        error: sanitizeSedError(errMsg) || fallback,
      };
    }
    const startJson = await raceWithAbort(
      readJsonPayload<unknown>(startResp, 'Upstream pianistpy start'),
      scoped.signal,
    );
    if (!isPlainRecord(startJson) || !isSafeJobId(startJson.job_id)) {
      return {
        ok: false,
        engine_mode: 'analytical_preview',
        job_id: null,
        stdout_tail: '',
        elapsed_ms: null,
        error: 'Invalid job id from server',
      };
    }

    const jobId = startJson.job_id;
    activeJobId = jobId;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (scoped.signal?.aborted) {
        return {
          ok: false,
          engine_mode: 'analytical_preview',
          job_id: jobId,
          stdout_tail: '',
          elapsed_ms: null,
          error: scoped.timedOut() ? 'Timed out waiting for upstream pianistpy job' : 'Aborted',
        };
      }
      const pollResp = await fetcher(`${base}/api/upstream/jobs/${encodeURIComponent(jobId)}`, {
        signal: scoped.signal,
      });
      if (!pollResp.ok) {
        const status = typeof pollResp.status === 'number' && Number.isFinite(pollResp.status) ? pollResp.status : 0;
        const fallback = status > 0 ? `HTTP ${status}` : 'HTTP error';
        const pollErr = await readApiErrorMessage(pollResp, {
          jsonOnly: true,
          fields: ['error', 'detail', 'message'],
          fallback,
          signal: scoped.signal,
        });
        return {
          ok: false,
          engine_mode: 'analytical_preview',
          job_id: jobId,
          stdout_tail: '',
          elapsed_ms: null,
          error: sanitizeSedError(pollErr) || fallback,
        };
      }
      const job = await raceWithAbort(
        readJsonPayload<unknown>(pollResp, 'Upstream pianistpy job status'),
        scoped.signal,
      );
      if (!isPlainRecord(job)) {
        return {
          ok: false,
          engine_mode: 'analytical_preview',
          job_id: jobId,
          stdout_tail: '',
          elapsed_ms: null,
          error: 'Malformed upstream pianistpy job response',
        };
      }
      const elapsedMs =
        typeof job.elapsed_ms === 'number' && Number.isFinite(job.elapsed_ms) && job.elapsed_ms >= 0
          ? job.elapsed_ms
          : null;
      const stdoutTail = redactMultiLineLog(job.stdout_tail);
      if (job.status === 'succeeded') {
        return {
          ok: true,
          engine_mode: 'upstream',
          job_id: jobId,
          stdout_tail: stdoutTail,
          elapsed_ms: elapsedMs,
          error: null,
        };
      }
      if (job.status === 'failed' || job.status === 'cancelled' || job.status === 'timed_out') {
        const rawErr =
          typeof job.error === 'string' && job.error.trim()
            ? job.error
            : typeof job.stderr_tail === 'string' && job.stderr_tail.trim()
              ? job.stderr_tail
              : '';
        return {
          ok: false,
          engine_mode: 'analytical_preview',
          job_id: jobId,
          stdout_tail: stdoutTail,
          elapsed_ms: elapsedMs,
          error: sanitizeSedError(rawErr) || `Upstream job ${job.status}`,
        };
      }
      await sleepWithAbort(250, scoped.signal);
    }

    return {
      ok: false,
      engine_mode: 'analytical_preview',
      job_id: jobId,
      stdout_tail: '',
      elapsed_ms: null,
      error: scoped.signal?.aborted && !scoped.timedOut()
        ? 'Aborted'
        : 'Timed out waiting for upstream pianistpy job',
    };
  } catch (err) {
    try {
      rethrowScopedAbort(err, scoped, 'Timed out waiting for upstream pianistpy job');
    } catch (normalizedErr) {
      if (scoped.timedOut()) {
        return {
          ok: false,
          engine_mode: 'analytical_preview',
          job_id: activeJobId,
          stdout_tail: '',
          elapsed_ms: null,
          error: 'Timed out waiting for upstream pianistpy job',
        };
      }
      if (isAbortError(normalizedErr) || opts.signal?.aborted) {
        return {
          ok: false,
          engine_mode: 'analytical_preview',
          job_id: activeJobId,
          stdout_tail: '',
          elapsed_ms: null,
          error: 'Aborted',
        };
      }
      const rawMsg = normalizedErr instanceof Error ? normalizedErr.message : String(normalizedErr);
      return {
        ok: false,
        engine_mode: 'analytical_preview',
        job_id: activeJobId,
        stdout_tail: '',
        elapsed_ms: null,
        error: sanitizeSedError(rawMsg) || 'Upstream pianistpy request failed',
      };
    }
  } finally {
    scoped.cleanup();
  }
}
