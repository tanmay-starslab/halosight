/**
 * Shared Real-Tools helpers for Wave 3E SED, Grism, and Halo Equilibrium modals
 * (`Bagpipes`, `Prospector`, `DSPS`, `GalaPy`, `grizli`, `PIANISTpy`).
 */

import { API_BASE } from '../api/client';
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

/**
 * Extract finite broadband photometry or 1D spectrum points in `(wave_um, flux_ujy, err_ujy)`
 * from an uploaded CSV/TSV/ECSV/JSON/FITS table. Returns `null` when required columns are absent.
 */
export function extractPhotometryPointsFromDataset(
  dataset: UploadedToolkitDataset,
): SedPhotometryInputPoint[] | null {
  if (dataset.rows.length === 0) return null;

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
  ]) ?? dataset.numericColumns[0] ?? null;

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
  ]) ?? dataset.numericColumns.find((c) => c !== waveCol) ?? null;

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
    const wRaw = row[waveCol];
    const fRaw = row[fluxCol];
    if (typeof wRaw !== 'number' || !Number.isFinite(wRaw) || wRaw <= 0) continue;
    if (typeof fRaw !== 'number' || !Number.isFinite(fRaw)) continue;

    const waveUm = waveIsAngstrom || wRaw > 500 ? wRaw / 1e4 : wRaw;
    const fluxScale = fluxIsMjy ? 1e3 : fluxIsJy ? 1e6 : 1;
    const fluxUjy = fRaw * fluxScale;
    const eRaw = errCol ? row[errCol] : null;
    const errUjy =
      typeof eRaw === 'number' && Number.isFinite(eRaw) && eRaw > 0
        ? eRaw * fluxScale
        : Math.max(Math.abs(fluxUjy) * 0.1, 1e-3);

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
  opts: { apiBase?: string; fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<UpstreamSedAvailability | null> {
  try {
    const fetcher = opts.fetchImpl ?? fetch;
    const resp = await fetcher(`${opts.apiBase ?? API_BASE}/api/upstream-sed/status`, {
      signal: opts.signal,
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      packages?: Array<{
        name: string;
        installed: boolean;
        version: string | null;
        env_group?: string | null;
      }>;
    };
    const needle = engineName.toLowerCase();
    const row = data.packages?.find((p) => p.name.toLowerCase() === needle) ?? null;
    if (!row) return null;
    return {
      installed: Boolean(row.installed),
      version: row.version ?? null,
      env_group: row.env_group ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * Check whether a managed `uv` environment group (e.g. `sed`, `jax`) is `ready` in `/api/envs`.
 */
export async function isManagedEnvReady(
  envGroup: string,
  opts: { apiBase?: string; fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<boolean> {
  try {
    const status = await fetchEnvs(false, opts);
    return status.groups.some((g) => g.id === envGroup && g.state === 'ready');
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
}): Promise<UpstreamSedExecutionResult> {
  const fetcher = opts.fetchImpl ?? fetch;
  const body: Record<string, unknown> = {
    engine: opts.engine,
    sampler: opts.sampler ?? 'auto',
    data_kind: opts.dataKind ?? 'photometry',
    points: opts.points.slice(0, 4096),
    priors: opts.priors,
    n_walkers: opts.nWalkers ?? 16,
    n_steps: opts.nSteps ?? 80,
    seed: opts.seed ?? 42,
  };
  if (opts.sfhModel) body.sfh_model = opts.sfhModel;
  if (opts.dustLaw) body.dust_law = opts.dustLaw;
  if (opts.sspFile?.trim()) body.ssp_file = opts.sspFile.trim();

  try {
    const resp = await fetcher(`${opts.apiBase ?? API_BASE}/api/upstream-sed/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: opts.signal,
    });
    const raw = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    if (!resp.ok) {
      const errMsg = typeof raw.error === 'string' ? raw.error : `HTTP ${resp.status}`;
      return {
        ok: false,
        engine: opts.engine,
        engine_mode: 'analytical_preview',
        engine_version: null,
        sampler_used: 'analytical_preview',
        provenance_note: errMsg,
        fallback_reason: errMsg,
        env_group: null,
        chi2: 0,
        reduced_chi2: 0,
        best_fit: null,
        sed_curve: [],
        obs_residuals: [],
        posterior_summary: [],
        reproducible_script: '',
        bibtex: '',
        error: errMsg,
      };
    }

    const mode: EngineProvenanceMode =
      raw.engine_mode === 'upstream' ? 'upstream' : 'analytical_preview';

    return {
      ok: true,
      engine: typeof raw.engine === 'string' ? raw.engine : opts.engine,
      engine_mode: mode,
      engine_version: typeof raw.engine_version === 'string' ? raw.engine_version : null,
      sampler_used: typeof raw.sampler_used === 'string' ? raw.sampler_used : 'auto',
      provenance_note: typeof raw.provenance_note === 'string' ? raw.provenance_note : '',
      fallback_reason: typeof raw.fallback_reason === 'string' ? raw.fallback_reason : null,
      env_group: typeof raw.env_group === 'string' ? raw.env_group : null,
      chi2: typeof raw.chi2 === 'number' ? raw.chi2 : 0,
      reduced_chi2: typeof raw.reduced_chi2 === 'number' ? raw.reduced_chi2 : 0,
      best_fit: (raw.best_fit as UpstreamSedBestFit | undefined) ?? null,
      sed_curve: Array.isArray(raw.sed_curve)
        ? (raw.sed_curve as UpstreamSedExecutionResult['sed_curve'])
        : [],
      obs_residuals: Array.isArray(raw.obs_residuals)
        ? (raw.obs_residuals as UpstreamSedExecutionResult['obs_residuals'])
        : [],
      posterior_summary: Array.isArray(raw.posterior_summary)
        ? (raw.posterior_summary as UpstreamSedExecutionResult['posterior_summary'])
        : [],
      reproducible_script:
        typeof raw.reproducible_script === 'string' ? raw.reproducible_script : '',
      bibtex: typeof raw.bibtex === 'string' ? raw.bibtex : '',
      error: null,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      engine: opts.engine,
      engine_mode: 'analytical_preview',
      engine_version: null,
      sampler_used: 'analytical_preview',
      provenance_note: errMsg,
      fallback_reason: errMsg,
      env_group: null,
      chi2: 0,
      reduced_chi2: 0,
      best_fit: null,
      sed_curve: [],
      obs_residuals: [],
      posterior_summary: [],
      reproducible_script: '',
      bibtex: '',
      error: errMsg,
    };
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
}): Promise<UpstreamPianistpyResult> {
  const fetcher = opts.fetchImpl ?? fetch;
  const base = opts.apiBase ?? API_BASE;
  const method =
    opts.profile === 'dehnen' ? 'DoublePowerLaw' : `DoublePowerLaw.${opts.profile}`;
  const kwargs =
    opts.profile === 'dehnen'
      ? { rho_alpha: 1.0, rho_beta: 4.0, rho_gamma: opts.dehnenGamma ?? 1.0 }
      : {};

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
      signal: opts.signal,
    });
    const startJson = (await startResp.json().catch(() => ({}))) as {
      job_id?: string;
      error?: string;
    };
    if (!startResp.ok || !startJson.job_id) {
      return {
        ok: false,
        engine_mode: 'analytical_preview',
        job_id: null,
        stdout_tail: '',
        elapsed_ms: null,
        error: startJson.error ?? `HTTP ${startResp.status}`,
      };
    }

    const jobId = startJson.job_id;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (opts.signal?.aborted) {
        return {
          ok: false,
          engine_mode: 'analytical_preview',
          job_id: jobId,
          stdout_tail: '',
          elapsed_ms: null,
          error: 'Aborted',
        };
      }
      const pollResp = await fetcher(`${base}/api/upstream/jobs/${encodeURIComponent(jobId)}`, {
        signal: opts.signal,
      });
      if (!pollResp.ok) break;
      const job = (await pollResp.json()) as {
        status?: string;
        stdout_tail?: string;
        stderr_tail?: string;
        elapsed_ms?: number;
        error?: string | null;
      };
      if (job.status === 'succeeded') {
        return {
          ok: true,
          engine_mode: 'upstream',
          job_id: jobId,
          stdout_tail: job.stdout_tail ?? '',
          elapsed_ms: typeof job.elapsed_ms === 'number' ? job.elapsed_ms : null,
          error: null,
        };
      }
      if (job.status === 'failed' || job.status === 'cancelled' || job.status === 'timed_out') {
        return {
          ok: false,
          engine_mode: 'analytical_preview',
          job_id: jobId,
          stdout_tail: job.stdout_tail ?? '',
          elapsed_ms: typeof job.elapsed_ms === 'number' ? job.elapsed_ms : null,
          error: job.error || job.stderr_tail || `Upstream job ${job.status}`,
        };
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    return {
      ok: false,
      engine_mode: 'analytical_preview',
      job_id: jobId,
      stdout_tail: '',
      elapsed_ms: null,
      error: 'Timed out waiting for upstream pianistpy job',
    };
  } catch (err) {
    return {
      ok: false,
      engine_mode: 'analytical_preview',
      job_id: null,
      stdout_tail: '',
      elapsed_ms: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
