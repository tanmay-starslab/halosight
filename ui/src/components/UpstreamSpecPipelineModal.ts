/**
 * Phase B2: Real Upstream Absorption Spectroscopy Pipeline Wrapper Modal.
 *
 * Interactive 5-step spectroscopy pipeline operating on real user-supplied
 * FITS (x1d/spec1d/1D WCS), HDF5, or ASCII/CSV spectra via:
 *   - GET  /api/upstream-spec/status
 *   - POST /api/upstream-spec/load-spectrum
 *   - POST /api/upstream-spec/run-step
 *
 * Steps:
 *   1. Load Real FITS / ASCII / HDF5 Spectrum
 *   2. Continuum Normalization (rbcodes / linetools)
 *   3. Line Identification (linetools)
 *   4. Voigt / AODM / Trident / EW limit
 *   5. Export FITS-ready CSV, AASTeX LaTeX, and Reproducible Python Script
 *
 * UI invariants:
 *   - Tactile Elevated UI with WCAG 2.2 AA contrast in dark and light themes
 *   - Zero middle dots, bullets, or emojis
 *   - Single unified data-tooltip attribute only
 *   - Explicit Native Upstream vs Built-in Preview provenance badge
 */

import { API_BASE } from '../api/client';
import { type EnvGroup, fetchEnvs, followEnvOp, primaryEnvAction, startEnvAction } from '../lib/managedEnvs';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist } from '../lib/rovingTablist';

export type UpstreamEngineMode = 'upstream' | 'builtin_preview';

export type UpstreamStepName =
  | 'continuum_fit'
  | 'line_id'
  | 'aodm'
  | 'voigt_fit'
  | 'trident_ray'
  | 'salsa_absorbers'
  | 'ew_limit';

export type PipelineStageId = 1 | 2 | 3 | 4 | 5;

export interface PipelineStageMeta {
  id: PipelineStageId;
  shortLabel: string;
  title: string;
  packages: string;
}

export const PIPELINE_STEPS: readonly PipelineStageMeta[] = [
  { id: 1, shortLabel: '1. Load', title: 'Load Real FITS / ASCII Spectrum', packages: 'specutils / astropy / h5py' },
  { id: 2, shortLabel: '2. Continuum', title: 'Continuum Normalization', packages: 'rbcodes / linetools' },
  { id: 3, shortLabel: '3. Line ID', title: 'Line Identification', packages: 'linetools' },
  { id: 4, shortLabel: '4. Fit / Ray', title: 'Voigt / AODM / Trident / SALSA / EW limit', packages: 'VoigtFit / rbcodes / trident / salsa' },
  { id: 5, shortLabel: '5. Export', title: 'Export CSV / LaTeX / Python / FITS', packages: 'astropy / reproducible script' },
] as const;

export const UPSTREAM_SPEC_PACKAGES = [
  'trident',
  'linetools',
  'VoigtFit',
  'rbcodes',
  'pyigm',
  'salsa',
  'specutils',
  'astropy',
] as const;

export interface UpstreamPackageStatus {
  name: string;
  import_name: string;
  installed: boolean;
  version: string | null;
  role: string;
  pip_install: string;
  env_group?: string | null;
}

export interface UpstreamSpecStatusResponse {
  packages: Record<string, UpstreamPackageStatus>;
  core_runtime: {
    python_version: string;
    numpy_version: string;
    scipy_version: string | null;
    h5py_version: string | null;
  };
  native_packages_count: number;
  total_packages_count: number;
  any_upstream_available: boolean;
  supported_steps: UpstreamStepName[];
}

export interface LoadedSpectrumMetadata {
  filename: string;
  format: string;
  n_pixels: number;
  original_n_pixels: number;
  rebinned?: boolean;
  bin_factor?: number;
  wave_min_a: number;
  wave_max_a: number;
  delta_wave_median_a: number;
  has_file_error: boolean;
  has_file_continuum: boolean;
  hdu_used: string | null;
  object_name: string | null;
  instrument: string | null;
  telescope: string | null;
  astropy_version: string | null;
}

export interface LoadedSpectrumPayload {
  wave_a: number[];
  flux: number[];
  err: number[];
  continuum: number[];
  snr_median: number;
  metadata: LoadedSpectrumMetadata;
  engine_mode?: UpstreamEngineMode;
  engine_package?: string;
  engine_version?: string | null;
  provenance_label?: 'Native Upstream' | 'Built-in Preview';
  warnings?: string[];
  env_group?: string | null;
}

export interface IdentifiedLineRow {
  ion: string;
  transition: string;
  rest_wave_a: number;
  obs_wave_a: number;
  f_osc: number;
  gamma_s_inv: number;
  delta_v_kms: number;
  peak_depth: number;
  snr_peak: number;
  ew_est_ma: number;
  detected: boolean;
}

export interface VoigtComponentRow {
  component_id: number;
  v_center_kms: number;
  v_center_err_kms: number;
  log_n: number;
  log_n_err: number;
  b_kms: number;
  b_err_kms: number;
  z_comp: number;
}

export interface SalsaAbsorberRow {
  ion: string;
  wave_a: number;
  redshift: number;
  log_n: number;
  delta_v_kms: number;
  vel_dispersion_kms: number;
  interval_start: number;
  interval_end: number;
}

export interface StepPlotData {
  x_label: string;
  x_values: number[];
  data_flux: number[];
  data_err: number[];
  model_flux: number[];
  continuum: number[];
  residual: number[];
}

export interface RunStepResponse {
  step: UpstreamStepName;
  engine_mode: UpstreamEngineMode;
  engine_package: string;
  engine_version: string | null;
  provenance_label: 'Native Upstream' | 'Built-in Preview';
  summary: Record<string, unknown>;
  plot: StepPlotData;
  python_script: string;
  warnings: string[];
  env_group?: string | null;
  continuum?: number[];
  normalized_flux?: number[];
  normalized_err?: number[];
  identified_lines?: IdentifiedLineRow[];
  components?: VoigtComponentRow[];
  absorbers?: SalsaAbsorberRow[];
}

export interface UpstreamSpecPipelineModalOptions {
  onNotify?: (title: string, subtitle?: string) => void;
}

export function provenanceLabelForMode(mode: UpstreamEngineMode): 'Native Upstream' | 'Built-in Preview' {
  return mode === 'upstream' ? 'Native Upstream' : 'Built-in Preview';
}

export function buildDemoCosSpectrum(): LoadedSpectrumPayload {
  const n = 220;
  const zAbs = 0.226;
  const center1 = 1031.9261 * (1 + zAbs);
  const center2 = 1037.6167 * (1 + zAbs);
  const wMin = center1 - 4.5;
  const wMax = center2 + 4.5;
  const wave_a: number[] = [];
  const flux: number[] = [];
  const err: number[] = [];
  const continuum: number[] = [];

  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const w = wMin + t * (wMax - wMin);
    const cont = 1.02 + 0.08 * (t - 0.5) - 0.03 * (t - 0.5) * (t - 0.5);
    const dv1 = (299792.458 * (w - center1)) / center1;
    const dv2 = (299792.458 * (w - center2)) / center2;
    const tau1 = 1.35 * Math.exp(-Math.pow(dv1 / 34.0, 2)) + 0.45 * Math.exp(-Math.pow((dv1 - 58.0) / 22.0, 2));
    const tau2 = 0.68 * Math.exp(-Math.pow(dv2 / 34.0, 2)) + 0.22 * Math.exp(-Math.pow((dv2 - 58.0) / 22.0, 2));
    // Deterministic low-amplitude pseudo-noise so previews are reproducible
    const noise = 0.022 * Math.sin(i * 12.9898) * Math.cos(i * 78.233);
    wave_a.push(Number(w.toFixed(5)));
    continuum.push(Number(cont.toFixed(6)));
    flux.push(Number((cont * Math.exp(-(tau1 + tau2)) + noise).toFixed(6)));
    err.push(0.032);
  }

  return {
    engine_mode: 'builtin_preview',
    engine_package: 'analytical_preview',
    engine_version: null,
    provenance_label: 'Built-in Preview',
    wave_a,
    flux,
    err,
    continuum,
    snr_median: 31.2,
    metadata: {
      filename: 'computed_example_ovi.csv',
      format: 'synthetic_preview',
      n_pixels: n,
      original_n_pixels: n,
      wave_min_a: wave_a[0],
      wave_max_a: wave_a[wave_a.length - 1],
      delta_wave_median_a: Number(((wMax - wMin) / (n - 1)).toFixed(5)),
      has_file_error: true,
      has_file_continuum: true,
      hdu_used: 'preview',
      object_name: 'Computed example (O VI at z = 0.226)',
      instrument: null,
      telescope: null,
      astropy_version: null,
    },
  };
}

function csvXColumnForLabel(label: string): string {
  const lower = label.toLowerCase();
  if (lower.includes('wavelength') || lower.includes('angstrom')) return 'wave_a';
  if (lower.includes('velocity') || lower.includes('km/s')) return 'velocity_kms';
  if (lower.includes('ray distance') || lower.includes('kpc')) return 'ray_distance_kpc';
  return 'x_value';
}

/** Whether the numbers of `step` (or of the loaded spectrum) come from the built-in example; a sightline has its own source. */
function isComputedExample(spectrum: LoadedSpectrumPayload | null, step: RunStepResponse | null): boolean {
  return spectrum?.metadata.format === 'synthetic_preview' && step?.step !== 'trident_ray' && step?.step !== 'salsa_absorbers';
}

export function buildPipelineCsv(
  spectrum: LoadedSpectrumPayload,
  activeStep: RunStepResponse | null,
): string {
  const note = isComputedExample(spectrum, activeStep) ? ['# Computed example, not observed'] : [];
  if (activeStep && activeStep.plot && activeStep.plot.x_values.length > 0) {
    const p = activeStep.plot;
    const xCol = csvXColumnForLabel(p.x_label || '');
    const header = `${xCol},data_flux,data_err,model_flux,continuum,residual`;
    const rows = p.x_values.map((x, idx) =>
      [
        x,
        p.data_flux[idx] ?? '',
        p.data_err[idx] ?? '',
        p.model_flux[idx] ?? '',
        p.continuum[idx] ?? '',
        p.residual[idx] ?? '',
      ].join(','),
    );
    return [...note, header, ...rows].join('\n') + '\n';
  }
  const header = 'wave_a,flux,err,continuum';
  const rows = spectrum.wave_a.map((w, idx) =>
    [w, spectrum.flux[idx] ?? '', spectrum.err[idx] ?? '', spectrum.continuum[idx] ?? ''].join(','),
  );
  return [...note, header, ...rows].join('\n') + '\n';
}

const LATEX_ESCAPE_MAP: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '&': '\\&',
  $: '\\$',
  '#': '\\#',
  _: '\\_',
  '%': '\\%',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
};

export function escapeLatex(raw: string): string {
  return raw.replace(/[\\{}&$#_%~^]/g, (ch) => LATEX_ESCAPE_MAP[ch] ?? ch);
}

function parseFiniteOr(raw: string, fallback: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function buildPipelineLatex(
  spectrum: LoadedSpectrumPayload,
  stepResults: Partial<Record<UpstreamStepName, RunStepResponse>>,
): string {
  const voigt = stepResults.voigt_fit;
  const aodm = stepResults.aodm;
  const lineId = stepResults.line_id;
  const trident = stepResults.trident_ray;
  const salsa = stepResults.salsa_absorbers;
  const ewLimit = stepResults.ew_limit;
  const continuum = stepResults.continuum_fit;
  const fname = escapeLatex(spectrum.metadata.filename);
  const lines: string[] = [
    '\\begin{deluxetable}{lcccc}',
    `\\tablecaption{Upstream Absorption Spectroscopy Measurements for ${fname}}`,
    '\\tablehead{\\colhead{Component / Method} & \\colhead{$v$ (km s$^{-1}$)} & \\colhead{$\\log_{10}(N/\\mathrm{cm}^{-2})$} & \\colhead{$b$ (km s$^{-1}$)} & \\colhead{Provenance}}',
    '\\startdata',
  ];

  if (voigt && Array.isArray(voigt.components) && voigt.components.length > 0) {
    const prov = escapeLatex(voigt.provenance_label);
    for (const c of voigt.components) {
      lines.push(
        `Voigt Comp ${c.component_id} & $${c.v_center_kms.toFixed(1)} \\pm ${c.v_center_err_kms.toFixed(1)}$ & $${c.log_n.toFixed(2)} \\pm ${c.log_n_err.toFixed(2)}$ & $${c.b_kms.toFixed(1)} \\pm ${c.b_err_kms.toFixed(1)}$ & ${prov} \\\\`,
      );
    }
  }
  if (aodm && aodm.summary) {
    const vc = Number(aodm.summary.v_centroid_kms ?? 0);
    const logN = Number(aodm.summary.log_n_aodm ?? 0);
    const logNErr = Number(aodm.summary.log_n_aodm_err ?? 0);
    const v90 = Number(aodm.summary.v_90_kms ?? 0);
    const ionEsc = escapeLatex(String(aodm.summary.ion_name ?? 'Ion'));
    const prov = escapeLatex(aodm.provenance_label);
    lines.push(
      `AODM (${ionEsc}) & $${vc.toFixed(1)}$ & $${logN.toFixed(2)} \\pm ${logNErr.toFixed(2)}$ & $v_{90}=${v90.toFixed(1)}$ & ${prov} \\\\`,
    );
  }
  if (lineId) {
    const prov = escapeLatex(lineId.provenance_label);
    const detected = (lineId.identified_lines ?? []).filter((ln) => ln.detected);
    if (detected.length > 0) {
      for (const ln of detected.slice(0, 12)) {
        lines.push(
          `Line ID (${escapeLatex(ln.transition)}) & $${ln.delta_v_kms.toFixed(1)}$ & $\\lambda_{\\rm obs}=${ln.obs_wave_a.toFixed(2)}\\,\\mathrm{\\AA}$ & $W_r=${ln.ew_est_ma.toFixed(1)}\\,\\mathrm{m\\AA}$ & ${prov} \\\\`,
        );
      }
    } else if (lineId.summary) {
      const ll = escapeLatex(String(lineId.summary.linelist ?? 'ISM'));
      const nDet = Number(lineId.summary.n_detected ?? 0);
      const nCov = Number(lineId.summary.n_covered_transitions ?? 0);
      const zAbsVal = Number(lineId.summary.z_abs ?? 0);
      lines.push(
        `Line ID (${ll}) & $z=${zAbsVal.toFixed(4)}$ & ${nDet}/${nCov} det & -- & ${prov} \\\\`,
      );
    }
  }
  if (trident && trident.summary) {
    const prov = escapeLatex(trident.provenance_label);
    const ionEsc = escapeLatex(String(trident.summary.ion_name ?? 'Ion'));
    const logNCol =
      trident.summary.log_n !== undefined
        ? `$${Number(trident.summary.log_n).toFixed(2)}$`
        : `${Number(trident.summary.n_ray_cells ?? 0)} cells`;
    const ewStr = `$W_r=${Number(trident.summary.ew_synth_ma ?? 0).toFixed(1)}\\,\\mathrm{m\\AA}$`;
    lines.push(`Trident Ray (${ionEsc}) & -- & ${logNCol} & ${ewStr} & ${prov} \\\\`);
  }
  if (salsa) {
    const prov = escapeLatex(salsa.provenance_label);
    if (Array.isArray(salsa.absorbers) && salsa.absorbers.length > 0) {
      for (const ab of salsa.absorbers.slice(0, 12)) {
        lines.push(
          `SALSA (${escapeLatex(ab.ion)}) & $${ab.delta_v_kms.toFixed(1)}$ & $${ab.log_n.toFixed(2)}$ & $\\sigma_v=${ab.vel_dispersion_kms.toFixed(1)}$ & ${prov} \\\\`,
        );
      }
    } else if (salsa.summary) {
      const ionEsc = escapeLatex(String(salsa.summary.ion_name ?? 'Ion'));
      const nAbs = Number(salsa.summary.n_absorbers ?? 0);
      const vRes = Number(salsa.summary.velocity_res_kms ?? 10);
      lines.push(
        `SALSA (${ionEsc}) & -- & ${nAbs} abs & $\\Delta v_{\\rm res}=${vRes.toFixed(1)}$ & ${prov} \\\\`,
      );
    }
  }
  if (ewLimit && ewLimit.summary) {
    const prov = escapeLatex(ewLimit.provenance_label);
    const ionEsc = escapeLatex(String(ewLimit.summary.ion_name ?? 'Ion'));
    const isDet = Boolean(ewLimit.summary.is_detection_3sigma);
    const logNCog = ewLimit.summary.log_n_linear_cog;
    const logNCol =
      isDet && logNCog !== null && logNCog !== undefined
        ? `$${Number(logNCog).toFixed(2)}$`
        : `$<${Number(ewLimit.summary.log_n_3sigma_upper ?? 0).toFixed(2)}$`;
    const ewVal = Number(ewLimit.summary.ew_rest_ma ?? 0);
    const ewErr = Number(ewLimit.summary.ew_rest_err_ma ?? 0);
    lines.push(
      `EW Limit (${ionEsc}) & -- & ${logNCol} & $W_r=${ewVal.toFixed(1)} \\pm ${ewErr.toFixed(1)}\\,\\mathrm{m\\AA}$ & ${prov} \\\\`,
    );
  }
  if (continuum && continuum.summary && lines.length === 4) {
    const prov = escapeLatex(continuum.provenance_label);
    const basisEsc = escapeLatex(String(continuum.summary.basis ?? 'legendre'));
    const order = Number(continuum.summary.poly_order ?? 3);
    const rms = Number(continuum.summary.continuum_rms ?? 0);
    const chi2 = Number(continuum.summary.chi2_red ?? 0);
    lines.push(
      `Continuum (${basisEsc} n=${order}) & -- & $\\chi^2_{\\nu}=${chi2.toFixed(3)}$ & $\\mathrm{RMS}=${rms.toFixed(4)}$ & ${prov} \\\\`,
    );
  }
  if (lines.length === 4) {
    lines.push(
      `Spectrum Loaded & -- & -- & S/N=${spectrum.snr_median.toFixed(1)} & ${escapeLatex(spectrum.metadata.format)} \\\\`,
    );
  }

  lines.push('\\enddata');
  lines.push('\\tablecomments{Generated by HaloSight Phase B2 Upstream Absorption Spectroscopy Pipeline Wrapper.' +
    (isComputedExample(spectrum, null) ? ' The spectrum is a computed example, not observed.}' : '}'));
  lines.push('\\end{deluxetable}');
  return lines.join('\n') + '\n';
}

function buildSpectrumLoaderPreamble(spectrum: LoadedSpectrumPayload): string {
  const fmt = spectrum.metadata.format.toLowerCase();
  const fnameLit = JSON.stringify(spectrum.metadata.filename);
  const waveLit = JSON.stringify(spectrum.wave_a);
  const fluxLit = JSON.stringify(spectrum.flux);
  const errLit = JSON.stringify(spectrum.err);
  const contLit = JSON.stringify(spectrum.continuum);

  let diskLoader = '';
  if (fmt === 'fits') {
    diskLoader = [
      '    if Path(SPECTRUM_PATH).is_file():',
      '        try:',
      '            from astropy import units as u',
      '            from specutils import Spectrum',
      '            _sp = Spectrum.read(SPECTRUM_PATH)',
      '            _w = np.asarray(_sp.spectral_axis.to_value(u.AA), dtype=float)',
      '            _f = np.asarray(_sp.flux.value, dtype=float)',
      '            _e = np.asarray(_sp.uncertainty.array, dtype=float) if getattr(_sp, "uncertainty", None) is not None else np.array(_EMBEDDED_ERR, dtype=float)',
      '            return _w, _f, _e, np.interp(_w, _EMBEDDED_WAVE_A, _EMBEDDED_CONTINUUM)',
      '        except Exception:',
      '            pass',
    ].join('\n');
  } else if (fmt === 'hdf5') {
    diskLoader = [
      '    if Path(SPECTRUM_PATH).is_file():',
      '        try:',
      '            import h5py',
      '            with h5py.File(SPECTRUM_PATH, "r") as _hf:',
      '                _w = np.asarray(_hf["wavelength"][:], dtype=float)',
      '                _f = np.asarray(_hf["flux"][:], dtype=float)',
      '                _e = np.asarray(_hf["error"][:], dtype=float) if "error" in _hf else np.array(_EMBEDDED_ERR, dtype=float)',
      '            return _w, _f, _e, np.interp(_w, _EMBEDDED_WAVE_A, _EMBEDDED_CONTINUUM)',
      '        except Exception:',
      '            pass',
    ].join('\n');
  } else if (fmt !== 'synthetic_preview') {
    diskLoader = [
      '    if Path(SPECTRUM_PATH).is_file():',
      '        try:',
      '            from astropy.table import Table',
      '            _tbl = Table.read(SPECTRUM_PATH)',
      '            _cols = list(_tbl.colnames)',
      '            _w = np.asarray(_tbl[_cols[0]], dtype=float)',
      '            _f = np.asarray(_tbl[_cols[1]], dtype=float)',
      '            _e = np.asarray(_tbl[_cols[2]], dtype=float) if len(_cols) > 2 else np.array(_EMBEDDED_ERR, dtype=float)',
      '            return _w, _f, _e, np.interp(_w, _EMBEDDED_WAVE_A, _EMBEDDED_CONTINUUM)',
      '        except Exception:',
      '            pass',
    ].join('\n');
  }

  return [
    'from pathlib import Path',
    'import numpy as np',
    '',
    `SPECTRUM_PATH = ${fnameLit}`,
    `SPECTRUM_FORMAT = ${JSON.stringify(spectrum.metadata.format)}`,
    `_EMBEDDED_WAVE_A = np.array(${waveLit}, dtype=float)`,
    `_EMBEDDED_FLUX = np.array(${fluxLit}, dtype=float)`,
    `_EMBEDDED_ERR = np.array(${errLit}, dtype=float)`,
    `_EMBEDDED_CONTINUUM = np.array(${contLit}, dtype=float)`,
    '',
    'def load_spectrum_arrays():',
    ...(diskLoader ? [diskLoader] : []),
    '    return _EMBEDDED_WAVE_A.copy(), _EMBEDDED_FLUX.copy(), _EMBEDDED_ERR.copy(), _EMBEDDED_CONTINUUM.copy()',
    '',
    'wave_a, raw_flux, err, continuum = load_spectrum_arrays()',
    'norm_flux = raw_flux / np.maximum(continuum, 1e-12)',
    'norm_err = err / np.maximum(continuum, 1e-12)',
    'flux = norm_flux',
  ].join('\n');
}

export function buildCombinedPythonScript(
  spectrum: LoadedSpectrumPayload,
  stepResults: Partial<Record<UpstreamStepName, RunStepResponse>>,
): string {
  const header = [
    '#!/usr/bin/env python3',
    '"""Reproducible HaloSight Phase B2 Upstream Absorption Spectroscopy Pipeline.',
    `Spectrum: ${spectrum.metadata.filename} (${spectrum.metadata.n_pixels} pixels, median S/N=${spectrum.snr_median})${isComputedExample(spectrum, null) ? ', a computed example, not observed' : ''}`,
    '"""',
    '',
  ].join('\n');

  const preamble = buildSpectrumLoaderPreamble(spectrum);

  const ordered: UpstreamStepName[] = [
    'continuum_fit',
    'line_id',
    'aodm',
    'voigt_fit',
    'trident_ray',
    'salsa_absorbers',
    'ew_limit',
  ];
  const sections: string[] = [];
  for (const key of ordered) {
    const res = stepResults[key];
    if (res && res.python_script) {
      sections.push(`# === Step: ${key} (${res.provenance_label}: ${res.engine_package}) ===\n${res.python_script.trim()}`);
    }
  }
  if (sections.length === 0) {
    sections.push(
      `print(f"Loaded {SPECTRUM_PATH} ({SPECTRUM_FORMAT}): {wave_a.size} pixels")`,
    );
  }
  return header + preamble + '\n\n' + sections.join('\n\n') + '\n';
}

const STYLE_ID = 'upstream-spec-pipeline-modal-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.usp-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 1220);
  background: rgba(3, 7, 18, 0.74);
  backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.usp-backdrop.hidden { display: none; }
.usp-dialog {
  width: min(1320px, 96vw);
  height: min(880px, 93vh);
  background: var(--bg-surface, #0d1424);
  color: var(--text-primary, #e2e8f0);
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.24));
  border-radius: 16px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.56);
}
.usp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 20px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  background: var(--bg-elevated, #111b31);
}
.usp-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary, #f8fafc);
}
.usp-subtitle {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-secondary, #94a3b8);
}
.usp-header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.usp-provenance-badge {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(14, 116, 144, 0.24);
  color: #bae6fd;
  white-space: nowrap;
}
.usp-provenance-badge.mode-upstream {
  border-color: rgba(52, 211, 153, 0.55);
  background: rgba(6, 95, 70, 0.36);
  color: #a7f3d0;
}
.usp-provenance-badge.mode-preview {
  border-color: rgba(251, 191, 36, 0.55);
  background: rgba(146, 64, 14, 0.34);
  color: #fde68a;
}
.usp-stepper {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
  padding: 10px 20px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
  background: var(--bg-surface, #0d1424);
}
.usp-step-btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
  background: var(--bg-elevated, #111b31);
  color: var(--text-primary, #e2e8f0);
  cursor: pointer;
  text-align: left;
  transition: border-color 140ms ease, background-color 140ms ease, transform 120ms ease;
}
.usp-step-btn:hover {
  border-color: rgba(56, 189, 248, 0.55);
  transform: translateY(-1px);
}
.usp-step-btn.active {
  border-color: #38bdf8;
  background: rgba(14, 165, 233, 0.16);
}
.usp-step-btn.done {
  border-color: rgba(52, 211, 153, 0.45);
}
.usp-step-label {
  font-size: 12px;
  font-weight: 700;
}
.usp-step-pkg {
  font-size: 10px;
  color: var(--text-secondary, #94a3b8);
}
.usp-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 380px minmax(0, 1fr);
  overflow: hidden;
}
.usp-sidebar {
  padding: 16px;
  border-right: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
  background: var(--bg-elevated, #10192d);
}
.usp-main {
  padding: 16px 18px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.usp-card {
  background: var(--bg-surface, #0d1424);
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  border-radius: 12px;
  padding: 12px 14px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18);
}
.usp-card-title {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary, #f1f5f9);
}
.usp-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 10px;
}
.usp-field label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary, #cbd5e1);
}
.usp-input, .usp-select {
  width: 100%;
  box-sizing: border-box;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
  background: var(--bg-base, #070b14);
  color: var(--text-primary, #f8fafc);
  font-size: 12px;
}
.usp-row-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.usp-btn {
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
  background: var(--bg-elevated, #16223a);
  color: var(--text-primary, #f8fafc);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.usp-btn:hover {
  border-color: #38bdf8;
}
.usp-btn-primary {
  background: #0369a1;
  border-color: #38bdf8;
  color: #ffffff;
}
.usp-btn-primary:hover {
  background: #075985;
}
.usp-btn-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.usp-pkg-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.usp-pkg-chip {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 5px 8px;
  border-radius: 8px;
  font-size: 11px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  background: var(--bg-base, #09101f);
}
.usp-pkg-chip.installed {
  border-color: rgba(52, 211, 153, 0.45);
  color: #a7f3d0;
}
.usp-pkg-chip.missing {
  color: var(--text-secondary, #cbd5e1);
}
.usp-canvas-wrap {
  width: 100%;
  height: 360px;
  background: #060b16;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
  border-radius: 10px;
  overflow: hidden;
}
.usp-canvas {
  width: 100%;
  height: 100%;
  display: block;
}
.usp-metrics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
}
.usp-metric {
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--bg-elevated, #111b31);
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
}
.usp-metric-k {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-secondary, #94a3b8);
}
.usp-metric-v {
  margin-top: 3px;
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary, #f8fafc);
}
.usp-table-wrap {
  max-height: 200px;
  overflow: auto;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  border-radius: 8px;
}
.usp-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
}
.usp-table th, .usp-table td {
  padding: 6px 8px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.14));
  text-align: left;
}
.usp-table tbody tr:hover,
.usp-table tbody tr:focus-visible {
  background: rgba(56, 189, 248, 0.14);
  outline: 2px solid #38bdf8;
  outline-offset: -2px;
  cursor: pointer;
}
.usp-env-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.16));
  font-size: 11px;
  color: var(--text-secondary, #cbd5e1);
}
.usp-code {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: #060b16;
  color: #e2e8f0;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.45;
  max-height: 220px;
  overflow: auto;
  white-space: pre;
}
.usp-status-bar {
  font-size: 12px;
  color: var(--text-secondary, #cbd5e1);
  min-height: 18px;
}
.usp-status-bar.error {
  color: #fca5a5;
}
[data-theme="light"] .usp-dialog {
  background: #f8fafc;
  color: #0f172a;
  border-color: #cbd5e1;
}
[data-theme="light"] .usp-header,
[data-theme="light"] .usp-sidebar,
[data-theme="light"] .usp-step-btn,
[data-theme="light"] .usp-metric {
  background: #ffffff;
  color: #0f172a;
  border-color: #cbd5e1;
}
[data-theme="light"] .usp-card {
  background: #ffffff;
  color: #0f172a;
  border-color: #cbd5e1;
}
[data-theme="light"] .usp-title,
[data-theme="light"] .usp-card-title,
[data-theme="light"] .usp-metric-v {
  color: #0f172a;
}
[data-theme="light"] .usp-subtitle,
[data-theme="light"] .usp-step-pkg,
[data-theme="light"] .usp-field label,
[data-theme="light"] .usp-metric-k,
[data-theme="light"] .usp-status-bar {
  color: #334155;
}
[data-theme="light"] .usp-env-bar {
  color: #334155;
}
[data-theme="light"] .usp-input,
[data-theme="light"] .usp-select,
[data-theme="light"] .usp-pkg-chip {
  background: #f1f5f9;
  color: #0f172a;
  border-color: #94a3b8;
}
[data-theme="light"] .usp-btn {
  background: #f1f5f9;
  color: #0f172a;
  border-color: #94a3b8;
}
[data-theme="light"] .usp-btn-primary {
  background: #0369a1;
  color: #ffffff;
  border-color: #0369a1;
}
[data-theme="light"] .usp-provenance-badge.mode-upstream {
  background: #dcfce7;
  color: #14532d;
  border-color: #15803d;
}
[data-theme="light"] .usp-provenance-badge.mode-preview {
  background: #fef3c7;
  color: #78350f;
  border-color: #b45309;
}
[data-theme="light"] .usp-pkg-chip.installed {
  background: #dcfce7;
  color: #14532d;
  border-color: #15803d;
}
[data-theme="light"] .usp-status-bar.error {
  color: #b91c1c;
}
@media (max-width: 860px) {
  .usp-body {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
  .usp-sidebar {
    border-right: none;
    border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
    overflow-y: visible;
  }
  .usp-main {
    overflow-y: visible;
  }
  .usp-stepper {
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  }
}
@media (prefers-reduced-motion: reduce) {
  .usp-step-btn {
    transition: none;
  }
}
`;
  document.head.appendChild(style);
}

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export class UpstreamSpecPipelineModal {
  public readonly el: HTMLDivElement;
  private readonly opts: UpstreamSpecPipelineModalOptions;
  private domBuilt = false;
  private openState = false;
  private activeStage: PipelineStageId = 1;
  private statusData: UpstreamSpecStatusResponse | null = null;
  private spectrum: LoadedSpectrumPayload | null = null;
  private stepResults: Partial<Record<UpstreamStepName, RunStepResponse>> = {};
  private lastStep: RunStepResponse | null = null;
  private lastStage4Step: UpstreamStepName | null = null;
  private selectedFitStep: 'voigt_fit' | 'aodm' | 'trident_ray' | 'salsa_absorbers' | 'ew_limit' = 'voigt_fit';
  private busy = false;
  private envInstallBusy = false;
  private cgmEnvGroup: EnvGroup | null = null;
  private statusMessage = 'Load a local FITS, HDF5, or ASCII/CSV spectrum to begin.';
  private statusIsError = false;

  // User parameters
  private filePath = '';
  private loadedSourcePath: string | null = null;
  private polyOrder = 3;
  private basis: 'legendre' | 'chebyshev' = 'legendre';
  private sigmaLow = 2.0;
  private sigmaHigh = 3.0;
  private linelist: 'ISM' | 'HI' | 'Strong' | 'EUV' | 'Galaxy' = 'ISM';
  private zAbs = 0.226;
  private snrThreshold = 3.0;
  private velTolKms = 150.0;
  private ionName = 'O VI 1031.93';
  private restWaveA = 1031.9261;
  private fOsc = 0.13254;
  private gammaSInv = 4.149e8;
  private vMinKms = -150.0;
  private vMaxKms = 150.0;
  private nComponents = 1;
  private fwhmKms = 17.0;
  private tridentLogN = 14.3;
  private tridentBKms = 25.0;
  private snapshotPath = '';
  private rayPath = '';
  private ionizationTable = '';
  private rayStartStr = '';
  private rayEndStr = '';
  private dlambdaA = 0.05;
  private tridentSnrStr = '';
  private velocityResKms = 10.0;
  private absorberMinLogN = 12.0;
  private salsaFrac = 0.8;

  private renderedSidebarStage: PipelineStageId | null = null;
  private renderedSidebarFitStep: string | null = null;
  private pendingSidebarFocusId: string | null = null;

  private readonly focusTrap: ModalFocusTrap;
  private unbindTablist: (() => void) | null = null;
  private statusAbortController: AbortController | null = null;
  private statusReqSeq = 0;
  private loadAbortController: AbortController | null = null;
  private loadReqSeq = 0;
  private stepAbortController: AbortController | null = null;
  private stepReqSeq = 0;
  private envAbortController: AbortController | null = null;

  constructor(opts: UpstreamSpecPipelineModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'usp-backdrop hidden';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.setAttribute('aria-labelledby', 'usp-modal-title');
    this.focusTrap = new ModalFocusTrap(this.el, { onEscape: () => this.close() });
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public open(): void {
    ensureStyles();
    if (!this.domBuilt) {
      this.buildDom();
    }
    this.el.classList.remove('hidden');
    this.el.setAttribute('aria-hidden', 'false');
    this.openState = true;
    this.focusTrap.activate();
    if (!this.statusData) {
      void this.probeUpstreamStatus();
    }
    this.render();
  }

  public openWithPath(path: string): void {
    const trimmed = path.trim();
    if (trimmed) {
      this.filePath = trimmed;
      this.activeStage = 1;
    }
    this.open();
    if (trimmed) {
      void this.loadSpectrumFromPath();
    }
  }

  public abortPendingRequests(): void {
    this.statusReqSeq += 1;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    this.loadReqSeq += 1;
    this.loadAbortController?.abort();
    this.loadAbortController = null;
    this.stepReqSeq += 1;
    this.stepAbortController?.abort();
    this.stepAbortController = null;
    this.envAbortController?.abort();
    this.envAbortController = null;
    this.busy = false;
    this.envInstallBusy = false;
  }

  public close(opts?: { silent?: boolean }): void {
    this.abortPendingRequests();
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.add('hidden');
    this.el.setAttribute('aria-hidden', 'true');
    this.focusTrap.deactivate({ restoreFocus: !opts?.silent });
  }

  public destroy(): void {
    this.close();
    this.abortPendingRequests();
    this.unbindTablist?.();
    this.unbindTablist = null;
    this.focusTrap.destroy();
    this.el.remove();
    this.domBuilt = false;
    this.renderedSidebarStage = null;
    this.renderedSidebarFitStep = null;
    this.pendingSidebarFocusId = null;
  }

  private buildDom(): void {
    const backdrop = this.el;
    backdrop.innerHTML = `
      <div class="usp-dialog">
        <div class="usp-header">
          <div>
            <h2 class="usp-title" id="usp-modal-title">Upstream Absorption Spectroscopy Pipeline</h2>
            <p class="usp-subtitle">Real FITS / HDF5 / ASCII spectra through Trident, linetools, VoigtFit, rbcodes, pyigm, specutils, and astro-salsa</p>
          </div>
          <div class="usp-header-actions">
            <span class="usp-provenance-badge" id="usp-provenance-badge" data-tooltip="Execution provenance of the active spectroscopy step">Awaiting Step</span>
            <button type="button" class="usp-btn" id="usp-refresh-status" data-tooltip="Re-probe installed local upstream Python packages">Probe Packages</button>
            <button type="button" class="usp-btn" id="usp-close-btn" data-tooltip="Close pipeline modal (Esc)" aria-label="Close">Close</button>
          </div>
        </div>
        <div class="usp-stepper" id="usp-stepper" role="tablist" aria-label="Spectroscopy pipeline stages"></div>
        <div class="usp-body">
          <div class="usp-sidebar" id="usp-sidebar">
            <div id="usp-sidebar-stage"></div>
            <div id="usp-sidebar-packages"></div>
          </div>
          <div class="usp-main">
            <div class="usp-status-bar" id="usp-status-bar" role="status" aria-live="polite"></div>
            <div class="usp-card">
              <h3 class="usp-card-title" id="usp-plot-title">Spectrum and Live Residual View</h3>
              <div class="usp-canvas-wrap">
                <canvas role="img" class="usp-canvas" id="usp-canvas" aria-label="Spectrum and Live Residual View plot"></canvas>
              </div>
            </div>
            <div class="usp-metrics-grid" id="usp-metrics"></div>
            <div class="usp-card" id="usp-results-card">
              <h3 class="usp-card-title" id="usp-results-title">Step Output and Reproducible Python Script</h3>
              <div id="usp-table-container"></div>
              <pre class="usp-code" id="usp-code-preview"></pre>
            </div>
          </div>
        </div>
      </div>
    `;

    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) this.close();
    });
    backdrop.querySelector('#usp-close-btn')?.addEventListener('click', () => this.close());
    backdrop.querySelector('#usp-refresh-status')?.addEventListener('click', () => {
      void this.probeUpstreamStatus(true);
    });

    this.unbindTablist?.();
    this.unbindTablist = bindRovingTablist(backdrop.querySelector<HTMLElement>('#usp-stepper'));
    if (!backdrop.parentNode) {
      document.body.appendChild(backdrop);
    }
    this.domBuilt = true;
  }

  private async probeUpstreamStatus(refresh = false): Promise<void> {
    const seq = ++this.statusReqSeq;
    this.statusAbortController?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.statusAbortController = controller;
    this.setStatus('Probing installed upstream Python spectroscopy packages...', false);
    try {
      const url = `${API_BASE}/api/upstream-spec/status${refresh ? '?refresh=true' : ''}`;
      const resp = await fetch(url, { signal: controller?.signal });
      if (!this.openState || seq !== this.statusReqSeq) return;
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        if (!this.openState || seq !== this.statusReqSeq) return;
        throw new Error(String(errBody.error || `HTTP ${resp.status}`));
      }
      const nextStatus = (await resp.json()) as UpstreamSpecStatusResponse;
      if (!this.openState || seq !== this.statusReqSeq) return;
      this.statusData = nextStatus;
      try {
        const envData = await fetchEnvs(false, { signal: controller?.signal });
        if (this.openState && seq === this.statusReqSeq) {
          this.cgmEnvGroup = Array.isArray(envData.groups)
            ? envData.groups.find((g) => g.id === 'cgm') ?? null
            : null;
        }
      } catch {
        // Optional managed-env probe; status endpoint remains authoritative
      }
      if (!this.openState || seq !== this.statusReqSeq) return;
      this.setStatus(
        `Detected ${this.statusData.native_packages_count} of ${this.statusData.total_packages_count} upstream packages locally.`,
        false,
      );
    } catch (err) {
      if (!this.openState || seq !== this.statusReqSeq) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      this.setStatus(`Status probe failed: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      if (this.statusAbortController === controller) {
        this.statusAbortController = null;
      }
      if (this.openState && seq === this.statusReqSeq) {
        this.render();
      }
    }
  }

  private async installCgmEnv(): Promise<void> {
    if (this.envInstallBusy) return;
    this.captureSidebarFocus();
    const action = this.cgmEnvGroup ? (primaryEnvAction(this.cgmEnvGroup) ?? 'install') : 'install';
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.envAbortController?.abort();
    this.envAbortController = controller;
    this.envInstallBusy = true;
    this.setStatus(`Starting managed cgm environment ${action}...`, false);
    this.render();
    try {
      const started = await startEnvAction('cgm', action, { signal: controller?.signal });
      if (!this.openState) return;
      if (started.error || !started.opId) {
        throw new Error(started.error ?? `Failed to start cgm ${action}`);
      }
      const res = await followEnvOp(
        started.opId,
        (p) => {
          if (!this.openState) return;
          const phase = p.phase ? `${p.phase}` : action;
          const stepInfo = p.of > 0 ? ` (${p.step}/${p.of})` : '';
          const line = p.line ? `: ${p.line.slice(0, 80)}` : '';
          this.setStatus(`cgm env ${phase}${stepInfo}${line}`, false);
          this.renderStatusAndMetrics();
        },
        { signal: controller?.signal },
      );
      if (!this.openState) return;
      if (!res.ok) {
        throw new Error(res.cancelled ? 'Install cancelled' : (res.error ?? 'Managed cgm env install failed'));
      }
      this.opts.onNotify?.('Managed cgm environment ready', 'Re-probing upstream spectroscopy packages');
      this.envInstallBusy = false;
      await this.probeUpstreamStatus(true);
    } catch (err) {
      if (!this.openState) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      this.setStatus(`cgm env install failed: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      if (this.envAbortController === controller) {
        this.envAbortController = null;
      }
      this.envInstallBusy = false;
      if (this.openState) {
        this.render();
      }
    }
  }

  private async loadSpectrumFromPath(): Promise<void> {
    const trimmed = this.filePath.trim();
    if (!trimmed) {
      this.setStatus('Enter a local FITS, HDF5, or ASCII/CSV spectrum path first.', true);
      this.render();
      return;
    }
    this.captureSidebarFocus();
    const seq = ++this.loadReqSeq;
    this.loadAbortController?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.loadAbortController = controller;
    this.busy = true;
    this.setStatus('Loading spectrum through confined local reader...', false);
    this.render();
    try {
      const resp = await fetch(`${API_BASE}/api/upstream-spec/load-spectrum`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: trimmed, max_points: 4096 }),
        signal: controller?.signal,
      });
      if (!this.openState || seq !== this.loadReqSeq) return;
      const data = await resp.json();
      if (!this.openState || seq !== this.loadReqSeq) return;
      if (!resp.ok) {
        throw new Error(String(data.error || `HTTP ${resp.status}`));
      }
      this.spectrum = data as LoadedSpectrumPayload;
      this.loadedSourcePath = trimmed;
      this.stepResults = {};
      this.lastStep = null;
      this.lastStage4Step = null;
      const loadProv = this.spectrum.engine_mode
        ? provenanceLabelForMode(this.spectrum.engine_mode)
        : (this.spectrum.provenance_label ?? 'Built-in Preview');
      const loadPkg = this.spectrum.engine_package ?? 'reader';
      this.setStatus(
        `Loaded ${this.spectrum.metadata.filename} via ${loadProv} (${loadPkg}, ${this.spectrum.metadata.n_pixels} pixels, median S/N ${this.spectrum.snr_median.toFixed(1)}).`,
        false,
      );
      this.opts.onNotify?.('Spectrum loaded', `${this.spectrum.metadata.filename} (${loadProv})`);
    } catch (err) {
      if (!this.openState || seq !== this.loadReqSeq) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      this.setStatus(`Load failed: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      if (this.loadAbortController === controller) {
        this.loadAbortController = null;
      }
      if (this.openState && seq === this.loadReqSeq) {
        this.busy = false;
        this.render();
      }
    }
  }

  private loadDemoSpectrum(): void {
    this.spectrum = buildDemoCosSpectrum();
    this.loadedSourcePath = null;
    this.stepResults = {};
    this.lastStep = null;
    this.lastStage4Step = null;
    this.zAbs = 0.226;
    this.ionName = 'O VI 1031.93';
    this.restWaveA = 1031.9261;
    this.fOsc = 0.13254;
    this.gammaSInv = 4.149e8;
    this.setStatus(
      `Loaded a computed example, not an observed spectrum (${this.spectrum.metadata.n_pixels} pixels). Advance to Step 2 or load your own FITS file.`,
      false,
    );
    this.render();
  }

  private parseRayTuple(raw: string): [number, number, number] | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parts = trimmed.split(/[\s,]+/).filter(Boolean).map(Number);
    if (parts.length !== 3 || !parts.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) {
      return null;
    }
    return [parts[0], parts[1], parts[2]];
  }

  private async runPipelineStep(step: UpstreamStepName): Promise<void> {
    const snap = this.snapshotPath.trim();
    const ray = this.rayPath.trim();
    const hasSimInput = Boolean(snap || ray);
    const allowSimOnly = (step === 'trident_ray' || step === 'salsa_absorbers') && hasSimInput;
    if (!this.spectrum && !allowSimOnly) {
      this.setStatus('Load a spectrum in Step 1 (or supply a Snapshot/LightRay path for Trident/SALSA) before running.', true);
      this.render();
      return;
    }
    this.captureSidebarFocus();
    this.busy = true;
    this.setStatus(`Executing ${step}...`, false);
    this.render();

    const parsedStart = this.parseRayTuple(this.rayStartStr);
    const parsedEnd = this.parseRayTuple(this.rayEndStr);
    const parsedSnr = this.tridentSnrStr.trim() ? Number(this.tridentSnrStr.trim()) : NaN;
    const ionTable = this.ionizationTable.trim();

    const body: Record<string, unknown> = {
      step,
      wave_a: this.spectrum ? this.spectrum.wave_a : [],
      flux: this.spectrum ? this.spectrum.flux : [],
      ...(this.spectrum
        ? {
            err: this.spectrum.err,
            continuum: this.spectrum.continuum,
            filename: this.spectrum.metadata.filename,
          }
        : {}),
      ...(step !== 'continuum_fit' && this.spectrum?.metadata.rebinned && this.loadedSourcePath
        ? { source_path: this.loadedSourcePath }
        : {}),
      ...(snap ? { snapshot_path: snap } : {}),
      ...(ray ? { ray_path: ray } : {}),
      ...(ionTable ? { ionization_table: ionTable } : {}),
      ...(parsedStart ? { ray_start: parsedStart } : {}),
      ...(parsedEnd ? { ray_end: parsedEnd } : {}),
      poly_order: this.polyOrder,
      basis: this.basis,
      sigma_low: this.sigmaLow,
      sigma_high: this.sigmaHigh,
      linelist: this.linelist,
      z_abs: this.zAbs,
      snr_threshold: this.snrThreshold,
      velocity_tol_kms: this.velTolKms,
      ion_name: this.ionName,
      rest_wave_a: this.restWaveA,
      f_osc: this.fOsc,
      gamma_s_inv: this.gammaSInv,
      v_min_kms: this.vMinKms,
      v_max_kms: this.vMaxKms,
      n_components: this.nComponents,
      fwhm_kms: this.fwhmKms,
      log_n: this.tridentLogN,
      b_kms: this.tridentBKms,
      dlambda_a: this.dlambdaA,
      ...(Number.isFinite(parsedSnr) && parsedSnr > 0 ? { snr: parsedSnr } : {}),
      velocity_res_kms: this.velocityResKms,
      absorber_min_log_n: this.absorberMinLogN,
      salsa_frac: this.salsaFrac,
    };

    const seq = ++this.stepReqSeq;
    this.stepAbortController?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.stepAbortController = controller;
    try {
      const resp = await fetch(`${API_BASE}/api/upstream-spec/run-step`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller?.signal,
      });
      if (!this.openState || seq !== this.stepReqSeq) return;
      const data = await resp.json();
      if (!this.openState || seq !== this.stepReqSeq) return;
      if (!resp.ok) {
        throw new Error(String(data.error || `HTTP ${resp.status}`));
      }
      const res = data as RunStepResponse;
      this.stepResults[step] = res;
      this.lastStep = res;
      if (
        step === 'voigt_fit' ||
        step === 'aodm' ||
        step === 'trident_ray' ||
        step === 'salsa_absorbers' ||
        step === 'ew_limit'
      ) {
        this.lastStage4Step = step;
      }
      if (step === 'continuum_fit' && Array.isArray(res.continuum) && this.spectrum && res.continuum.length === this.spectrum.wave_a.length) {
        this.spectrum = { ...this.spectrum, continuum: res.continuum };
      }
      const prov = provenanceLabelForMode(res.engine_mode);
      this.setStatus(
        `Completed ${step} via ${prov} (${res.engine_package}${res.engine_version ? ` v${res.engine_version}` : ''}).`,
        false,
      );
    } catch (err) {
      if (!this.openState || seq !== this.stepReqSeq) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      this.setStatus(`Step ${step} failed: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      if (this.stepAbortController === controller) {
        this.stepAbortController = null;
      }
      if (this.openState && seq === this.stepReqSeq) {
        this.busy = false;
        this.render();
      }
    }
  }

  private setStatus(msg: string, isError: boolean): void {
    this.statusMessage = msg;
    this.statusIsError = isError;
  }

  private getActiveDisplayStep(): RunStepResponse | null {
    if (this.activeStage === 1) return null;
    if (this.activeStage === 2) return this.stepResults.continuum_fit ?? null;
    if (this.activeStage === 3) return this.stepResults.line_id ?? null;
    if (this.activeStage === 4) {
      return (
        this.stepResults[this.selectedFitStep] ??
        (this.lastStage4Step ? (this.stepResults[this.lastStage4Step] ?? null) : null)
      );
    }
    return this.lastStep;
  }

  private captureSidebarFocus(): void {
    if (typeof document === 'undefined') return;
    const sb = this.el.querySelector('#usp-sidebar');
    const active = document.activeElement;
    if (sb && active instanceof HTMLElement && sb.contains(active) && active.id) {
      this.pendingSidebarFocusId = active.id;
    }
  }

  private restoreSidebarFocusIfIdle(): void {
    if (this.busy || this.envInstallBusy || !this.pendingSidebarFocusId || typeof document === 'undefined') return;
    const targetId = this.pendingSidebarFocusId;
    const active = document.activeElement;
    const sb = this.el.querySelector('#usp-sidebar');
    if (sb && (!active || active === document.body || active === document.documentElement || active === this.el)) {
      const target = sb.querySelector<HTMLElement>(`#${targetId}`);
      if (target && !(target as HTMLButtonElement).disabled) {
        try {
          target.focus({ preventScroll: true });
        } catch {
          // Ignore focus errors in headless DOM
        }
      }
    }
    this.pendingSidebarFocusId = null;
  }

  private render(): void {
    if (!this.domBuilt) return;
    this.renderBadge();
    this.renderStepper();
    this.renderSidebar();
    this.renderStatusAndMetrics();
    this.renderTableAndCode();
    this.drawCanvas();
    this.restoreSidebarFocusIfIdle();
  }

  private renderBadge(): void {
    const badge = this.el.querySelector('#usp-provenance-badge');
    if (!badge) return;
    badge.classList.remove('mode-upstream', 'mode-preview');
    const displayStep = this.getActiveDisplayStep();
    if (displayStep) {
      const label = provenanceLabelForMode(displayStep.engine_mode);
      badge.textContent = `${label} (${displayStep.engine_package})`;
      badge.classList.add(displayStep.engine_mode === 'upstream' ? 'mode-upstream' : 'mode-preview');
      return;
    }
    if (this.spectrum) {
      const mode: UpstreamEngineMode = this.spectrum.engine_mode ?? 'builtin_preview';
      const label = provenanceLabelForMode(mode);
      const pkg = this.spectrum.engine_package || 'analytical_preview';
      badge.textContent = `${label} (${pkg})`;
      badge.classList.add(mode === 'upstream' ? 'mode-upstream' : 'mode-preview');
      return;
    }
    badge.textContent = this.statusData?.any_upstream_available
      ? `Upstream Ready (${this.statusData.native_packages_count}/${this.statusData.total_packages_count})`
      : 'Awaiting Step';
  }

  private renderStepper(): void {
    const container = this.el.querySelector('#usp-stepper');
    if (!container) return;
    const existing = Array.from(container.querySelectorAll<HTMLButtonElement>('.usp-step-btn'));
    if (existing.length === PIPELINE_STEPS.length) {
      existing.forEach((btn, idx) => {
        const st = PIPELINE_STEPS[idx];
        const isActive = st.id === this.activeStage;
        const isDone = this.isStageDone(st.id);
        btn.classList.toggle('active', isActive);
        btn.classList.toggle('done', isDone);
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        btn.tabIndex = isActive ? 0 : -1;
        btn.setAttribute('tabindex', isActive ? '0' : '-1');
      });
      return;
    }
    container.innerHTML = PIPELINE_STEPS.map((st) => {
      const isActive = st.id === this.activeStage;
      const active = isActive ? 'active' : '';
      const done = this.isStageDone(st.id) ? 'done' : '';
      return `
        <button type="button" class="usp-step-btn ${active} ${done}" data-stage="${st.id}"
          role="tab" aria-selected="${isActive ? 'true' : 'false'}"
          tabindex="${isActive ? '0' : '-1'}"
          data-tooltip="${st.title} (${st.packages})">
          <span class="usp-step-label">${st.shortLabel}</span>
          <span class="usp-step-pkg">${st.packages}</span>
        </button>
      `;
    }).join('');
    container.querySelectorAll<HTMLButtonElement>('.usp-step-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stage = Number(btn.dataset.stage) as PipelineStageId;
        this.activeStage = stage;
        this.render();
      });
    });
  }

  private isStageDone(stage: PipelineStageId): boolean {
    if (stage === 1) return this.spectrum !== null;
    if (stage === 2) return Boolean(this.stepResults.continuum_fit);
    if (stage === 3) return Boolean(this.stepResults.line_id);
    if (stage === 4) {
      return Boolean(
        this.stepResults.voigt_fit ||
          this.stepResults.aodm ||
          this.stepResults.trident_ray ||
          this.stepResults.salsa_absorbers ||
          this.stepResults.ew_limit,
      );
    }
    return false;
  }

  private renderFitExtraHtml(): string {
    if (this.selectedFitStep !== 'trident_ray' && this.selectedFitStep !== 'salsa_absorbers') {
      return '';
    }
    const simFields = `
      <div class="usp-field">
        <label for="usp-snapshot-path">Simulation Snapshot Path (optional for native yt/Trident/SALSA)</label>
        <input id="usp-snapshot-path" class="usp-input" type="text" value="${this.escapeAttr(this.snapshotPath)}"
          placeholder="/path/to/snapshot.h5 or dd0030" />
      </div>
      <div class="usp-row-2">
        <div class="usp-field">
          <label for="usp-ray-path">LightRay HDF5 Path (optional)</label>
          <input id="usp-ray-path" class="usp-input" type="text" value="${this.escapeAttr(this.rayPath)}"
            placeholder="/path/to/ray0.h5" />
        </div>
        <div class="usp-field">
          <label for="usp-ion-table">Ionization Table HDF5 (optional)</label>
          <input id="usp-ion-table" class="usp-input" type="text" value="${this.escapeAttr(this.ionizationTable)}"
            placeholder="/path/to/hm2012_hr.h5" />
        </div>
      </div>
      <div class="usp-row-2">
        <div class="usp-field">
          <label for="usp-ray-start">Ray Start [0..1]^3 (optional)</label>
          <input id="usp-ray-start" class="usp-input" type="text" value="${this.escapeAttr(this.rayStartStr)}"
            placeholder="0.1, 0.5, 0.5" />
        </div>
        <div class="usp-field">
          <label for="usp-ray-end">Ray End [0..1]^3 (optional)</label>
          <input id="usp-ray-end" class="usp-input" type="text" value="${this.escapeAttr(this.rayEndStr)}"
            placeholder="0.9, 0.5, 0.5" />
        </div>
      </div>
    `;
    if (this.selectedFitStep === 'trident_ray') {
      return `${simFields}
        <div class="usp-row-2">
          <div class="usp-field">
            <label for="usp-trident-logn">Trident log<sub>10</sub>(N / cm<sup>-2</sup>)</label>
            <input id="usp-trident-logn" class="usp-input" type="number" step="0.1" min="5" max="25" value="${this.tridentLogN}" />
          </div>
          <div class="usp-field">
            <label for="usp-trident-b">Trident Doppler b (km/s)</label>
            <input id="usp-trident-b" class="usp-input" type="number" step="1" min="0.5" max="1000" value="${this.tridentBKms}" />
          </div>
        </div>
        <div class="usp-row-2">
          <div class="usp-field">
            <label for="usp-dlambda">dlambda (A)</label>
            <input id="usp-dlambda" class="usp-input" type="number" step="0.01" min="0.005" max="5" value="${this.dlambdaA}" />
          </div>
          <div class="usp-field">
            <label for="usp-trident-snr">Synthetic S/N (optional)</label>
            <input id="usp-trident-snr" class="usp-input" type="number" step="5" min="1" max="100000" value="${this.escapeAttr(this.tridentSnrStr)}" placeholder="none" />
          </div>
        </div>`;
    }
    return `${simFields}
      <div class="usp-row-2">
        <div class="usp-field">
          <label for="usp-salsa-vres">SALSA Velocity Res (km/s)</label>
          <input id="usp-salsa-vres" class="usp-input" type="number" step="1" min="0.5" max="500" value="${this.velocityResKms}" />
        </div>
        <div class="usp-field">
          <label for="usp-salsa-min-logn">Min log<sub>10</sub>(N / cm<sup>-2</sup>)</label>
          <input id="usp-salsa-min-logn" class="usp-input" type="number" step="0.5" min="8" max="22" value="${this.absorberMinLogN}" />
        </div>
      </div>
      <div class="usp-field">
        <label for="usp-salsa-frac">SALSA SPICE Fraction (0.1 to 0.99)</label>
        <input id="usp-salsa-frac" class="usp-input" type="number" step="0.05" min="0.1" max="0.99" value="${this.salsaFrac}" />
      </div>`;
  }

  private renderSidebar(): void {
    const sb = this.el.querySelector('#usp-sidebar');
    if (!sb) return;
    let stageHost = sb.querySelector<HTMLElement>('#usp-sidebar-stage');
    let pkgHost = sb.querySelector<HTMLElement>('#usp-sidebar-packages');
    if (!stageHost || !pkgHost) {
      sb.innerHTML = '<div id="usp-sidebar-stage"></div><div id="usp-sidebar-packages"></div>';
      stageHost = sb.querySelector<HTMLElement>('#usp-sidebar-stage')!;
      pkgHost = sb.querySelector<HTMLElement>('#usp-sidebar-packages')!;
      this.renderedSidebarStage = null;
      this.renderedSidebarFitStep = null;
    }

    if (this.renderedSidebarStage !== this.activeStage) {
      let stageHtml = '';
      if (this.activeStage === 1) {
        stageHtml = `
          <div class="usp-card">
            <h3 class="usp-card-title">Step 1: Load Real FITS / HDF5 / ASCII Spectrum</h3>
            <div class="usp-field">
              <label for="usp-path-input">Local Spectrum File Path (confined to allowed data roots)</label>
              <input id="usp-path-input" class="usp-input" type="text" value="${this.escapeAttr(this.filePath)}"
                placeholder="/path/to/cos_x1d.fits or spectrum.csv" />
            </div>
            <div class="usp-btn-row">
              <button type="button" class="usp-btn usp-btn-primary" id="usp-load-btn" ${this.busy ? 'disabled' : ''}
                data-tooltip="Load real local FITS, HDF5, or ASCII/CSV spectrum via server">Load Spectrum</button>
              <button type="button" class="usp-btn" id="usp-demo-btn" ${this.busy ? 'disabled' : ''}
                data-tooltip="Load a computed O VI doublet at z = 0.226, not an observed spectrum">Load Computed Example</button>
            </div>
          </div>
        `;
      } else if (this.activeStage === 2) {
        stageHtml = `
          <div class="usp-card">
            <h3 class="usp-card-title">Step 2: Continuum Normalization</h3>
            <div class="usp-row-2">
              <div class="usp-field">
                <label for="usp-basis">Polynomial Basis</label>
                <select id="usp-basis" class="usp-select">
                  <option value="legendre" ${this.basis === 'legendre' ? 'selected' : ''}>Legendre</option>
                  <option value="chebyshev" ${this.basis === 'chebyshev' ? 'selected' : ''}>Chebyshev</option>
                </select>
              </div>
              <div class="usp-field">
                <label for="usp-order">Order (0 to 9)</label>
                <input id="usp-order" class="usp-input" type="number" min="0" max="9" value="${this.polyOrder}" />
              </div>
            </div>
            <div class="usp-row-2">
              <div class="usp-field">
                <label for="usp-sig-low">Sigma Clip Low</label>
                <input id="usp-sig-low" class="usp-input" type="number" step="0.1" min="0.5" max="10" value="${this.sigmaLow}" />
              </div>
              <div class="usp-field">
                <label for="usp-sig-high">Sigma Clip High</label>
                <input id="usp-sig-high" class="usp-input" type="number" step="0.1" min="0.5" max="10" value="${this.sigmaHigh}" />
              </div>
            </div>
            <div class="usp-btn-row">
              <button type="button" class="usp-btn usp-btn-primary" id="usp-run-cont" ${this.busy ? 'disabled' : ''}
                data-tooltip="Run sigma-clipped continuum normalization">Run Continuum Fit</button>
            </div>
          </div>
        `;
      } else if (this.activeStage === 3) {
        stageHtml = `
          <div class="usp-card">
            <h3 class="usp-card-title">Step 3: Line Identification (linetools)</h3>
            <div class="usp-row-2">
              <div class="usp-field">
                <label for="usp-zabs">Absorber Redshift (z_abs)</label>
                <input id="usp-zabs" class="usp-input" type="number" step="0.001" value="${this.zAbs}" />
              </div>
              <div class="usp-field">
                <label for="usp-linelist">Atomic LineList</label>
                <select id="usp-linelist" class="usp-select">
                  ${(['ISM', 'HI', 'Strong', 'EUV', 'Galaxy'] as const)
                    .map((ll) => `<option value="${ll}" ${this.linelist === ll ? 'selected' : ''}>${ll}</option>`)
                    .join('')}
                </select>
              </div>
            </div>
            <div class="usp-row-2">
              <div class="usp-field">
                <label for="usp-snr-thresh">Detection S/N Threshold</label>
                <input id="usp-snr-thresh" class="usp-input" type="number" step="0.5" min="1" max="50" value="${this.snrThreshold}" />
              </div>
              <div class="usp-field">
                <label for="usp-vel-tol">Velocity Tolerance (km/s)</label>
                <input id="usp-vel-tol" class="usp-input" type="number" step="10" min="10" max="1000" value="${this.velTolKms}" />
              </div>
            </div>
            <div class="usp-btn-row">
              <button type="button" class="usp-btn usp-btn-primary" id="usp-run-lineid" ${this.busy ? 'disabled' : ''}
                data-tooltip="Identify absorption lines against linetools / Morton atomic catalog">Run Line ID</button>
            </div>
          </div>
        `;
      } else if (this.activeStage === 4) {
        stageHtml = `
          <div class="usp-card">
            <h3 class="usp-card-title">Step 4: Voigt / AODM / Trident / SALSA / EW limit</h3>
            <div class="usp-field">
              <label for="usp-fit-method">Upstream Engine Operation</label>
              <select id="usp-fit-method" class="usp-select">
                <option value="voigt_fit" ${this.selectedFitStep === 'voigt_fit' ? 'selected' : ''}>VoigtFit Multi-Component Profile Fit</option>
                <option value="aodm" ${this.selectedFitStep === 'aodm' ? 'selected' : ''}>rbcodes AODM Column Density & v90</option>
                <option value="trident_ray" ${this.selectedFitStep === 'trident_ray' ? 'selected' : ''}>Trident Synthetic Ray Overlay</option>
                <option value="salsa_absorbers" ${this.selectedFitStep === 'salsa_absorbers' ? 'selected' : ''}>astro-salsa SPICE Absorber Extraction</option>
                <option value="ew_limit" ${this.selectedFitStep === 'ew_limit' ? 'selected' : ''}>Analytical Preview Equivalent Width & 3σ Upper Limit</option>
              </select>
            </div>
            <div class="usp-row-2">
              <div class="usp-field">
                <label for="usp-ion">Ion / Transition</label>
                <input id="usp-ion" class="usp-input" type="text" value="${this.escapeAttr(this.ionName)}" />
              </div>
              <div class="usp-field">
                <label for="usp-rest-wave">Rest Wavelength (A)</label>
                <input id="usp-rest-wave" class="usp-input" type="number" step="0.001" value="${this.restWaveA}" />
              </div>
            </div>
            <div class="usp-row-2">
              <div class="usp-field">
                <label for="usp-fosc">Oscillator Strength (f)</label>
                <input id="usp-fosc" class="usp-input" type="number" step="0.001" value="${this.fOsc}" />
              </div>
              <div class="usp-field">
                <label for="usp-zabs-fit">Redshift (z_abs)</label>
                <input id="usp-zabs-fit" class="usp-input" type="number" step="0.001" value="${this.zAbs}" />
              </div>
            </div>
            <div class="usp-row-2">
              <div class="usp-field">
                <label for="usp-vmin">v_min (km/s)</label>
                <input id="usp-vmin" class="usp-input" type="number" step="10" value="${this.vMinKms}" />
              </div>
              <div class="usp-field">
                <label for="usp-vmax">v_max (km/s)</label>
                <input id="usp-vmax" class="usp-input" type="number" step="10" value="${this.vMaxKms}" />
              </div>
            </div>
            <div class="usp-row-2">
              <div class="usp-field">
                <label for="usp-ncomp">Components (1 to 3)</label>
                <input id="usp-ncomp" class="usp-input" type="number" min="1" max="3" value="${this.nComponents}" />
              </div>
              <div class="usp-field">
                <label for="usp-fwhm">LSF FWHM (km/s)</label>
                <input id="usp-fwhm" class="usp-input" type="number" step="1" min="0" max="250" value="${this.fwhmKms}" />
              </div>
            </div>
            <div id="usp-fit-extra">${this.renderFitExtraHtml()}</div>
            <div class="usp-btn-row">
              <button type="button" class="usp-btn usp-btn-primary" id="usp-run-fit" ${this.busy ? 'disabled' : ''}
                data-tooltip="Execute selected upstream spectroscopy fitting step">Run Fitting Step</button>
            </div>
          </div>
        `;
      } else {
        stageHtml = `
          <div class="usp-card">
            <h3 class="usp-card-title">Step 5: Export Results and Reproducible Script</h3>
            <p class="usp-subtitle" style="margin-bottom:10px;">Export spectrum, continuum, model residuals, AASTeX LaTeX table, or reproducible Python pipeline script.</p>
            <div class="usp-btn-row">
              <button type="button" class="usp-btn usp-btn-primary" id="usp-export-py" data-tooltip="Download reproducible upstream Python pipeline script">Export Python (.py)</button>
              <button type="button" class="usp-btn" id="usp-export-csv" data-tooltip="Download spectrum, model, and residuals as CSV">Export CSV</button>
              <button type="button" class="usp-btn" id="usp-export-latex" data-tooltip="Download AASTeX deluxetable LaTeX summary">Export LaTeX (.tex)</button>
              <button type="button" class="usp-btn" id="usp-export-fits-json" data-tooltip="Download FITS-compatible spectral product bundle (JSON)">Export FITS Bundle</button>
            </div>
          </div>
        `;
      }
      stageHost.innerHTML = stageHtml;
      this.renderedSidebarStage = this.activeStage;
      this.renderedSidebarFitStep = this.activeStage === 4 ? this.selectedFitStep : null;
      this.bindSidebarEvents(stageHost);
      if (this.activeStage === 4) {
        this.bindFitExtraEvents(stageHost);
      }
    } else {
      if (this.activeStage === 4 && this.renderedSidebarFitStep !== this.selectedFitStep) {
        const extraHost = stageHost.querySelector<HTMLElement>('#usp-fit-extra');
        if (extraHost) {
          extraHost.innerHTML = this.renderFitExtraHtml();
          this.bindFitExtraEvents(extraHost);
        }
        this.renderedSidebarFitStep = this.selectedFitStep;
      }
      stageHost
        .querySelectorAll<HTMLButtonElement>('#usp-load-btn, #usp-demo-btn, #usp-run-cont, #usp-run-lineid, #usp-run-fit')
        .forEach((btn) => {
          btn.disabled = this.busy;
        });
    }

    this.renderPackagesCard(pkgHost);
  }

  private renderPackagesCard(pkgHost: HTMLElement): void {
    const pkgChips = UPSTREAM_SPEC_PACKAGES.map((name) => {
      const info = this.statusData?.packages?.[name];
      const installed = Boolean(info?.installed);
      const ver = installed ? info?.version || 'ok' : 'preview';
      const tip = `${info?.role ?? name} (${info?.pip_install ?? `pip install ${name}`})`;
      return `<div class="usp-pkg-chip ${installed ? 'installed' : 'missing'}" data-tooltip="${this.escapeAttr(tip)}">
        <span>${this.escapeHtml(name)}</span><span>${this.escapeHtml(ver)}</span>
      </div>`;
    }).join('');

    const envState = this.cgmEnvGroup?.state;
    const anyMissing = !this.statusData || this.statusData.native_packages_count < this.statusData.total_packages_count;
    const envAction = this.cgmEnvGroup ? primaryEnvAction(this.cgmEnvGroup) : (anyMissing ? 'install' : null);
    const envStatusText =
      envState === 'ready'
        ? 'cgm env: Ready'
        : envState === 'update-available'
          ? 'cgm env: Update available'
          : envState === 'broken'
            ? 'cgm env: Repair needed'
            : envState === 'installing'
              ? 'cgm env: Installing...'
              : anyMissing
                ? 'cgm env: Not installed'
                : 'cgm env: Ready';
    const actionLabel = this.envInstallBusy
      ? 'Installing cgm...'
      : envAction === 'update'
        ? 'Update cgm env'
        : envAction === 'repair'
          ? 'Repair cgm env'
          : 'Install cgm env';

    let grid = pkgHost.querySelector<HTMLElement>('.usp-pkg-grid');
    let envBar = pkgHost.querySelector<HTMLElement>('.usp-env-bar');
    if (!grid || !envBar) {
      pkgHost.innerHTML = `
        <div class="usp-card">
          <h3 class="usp-card-title">Local Upstream Package Probes (cgm env)</h3>
          <div class="usp-pkg-grid">${pkgChips}</div>
          <div class="usp-env-bar">
            <span id="usp-cgm-env-status">${this.escapeHtml(envStatusText)}</span>
            <button type="button" class="usp-btn" id="usp-install-cgm-env" data-action="install-cgm-env"
              data-tooltip="Install or update the isolated uv-managed cgm Python environment">${this.escapeHtml(actionLabel)}</button>
          </div>
        </div>
      `;
      pkgHost.querySelector('#usp-install-cgm-env')?.addEventListener('click', () => void this.installCgmEnv());
      grid = pkgHost.querySelector<HTMLElement>('.usp-pkg-grid');
      envBar = pkgHost.querySelector<HTMLElement>('.usp-env-bar');
    } else {
      grid.innerHTML = pkgChips;
      const stEl = envBar.querySelector('#usp-cgm-env-status');
      if (stEl) stEl.textContent = envStatusText;
    }

    const installBtn = pkgHost.querySelector<HTMLButtonElement>('#usp-install-cgm-env');
    if (installBtn) {
      installBtn.textContent = actionLabel;
      installBtn.disabled = this.envInstallBusy || this.busy;
      installBtn.style.display = envAction || this.envInstallBusy ? 'inline-block' : 'none';
    }
  }

  private bindFitExtraEvents(scope: Element): void {
    const snapEl = scope.querySelector<HTMLInputElement>('#usp-snapshot-path');
    snapEl?.addEventListener('input', () => {
      this.snapshotPath = snapEl.value;
    });
    const rayEl = scope.querySelector<HTMLInputElement>('#usp-ray-path');
    rayEl?.addEventListener('input', () => {
      this.rayPath = rayEl.value;
    });
    const ionTblEl = scope.querySelector<HTMLInputElement>('#usp-ion-table');
    ionTblEl?.addEventListener('input', () => {
      this.ionizationTable = ionTblEl.value;
    });
    const rayStartEl = scope.querySelector<HTMLInputElement>('#usp-ray-start');
    rayStartEl?.addEventListener('change', () => {
      this.rayStartStr = rayStartEl.value;
    });
    const rayEndEl = scope.querySelector<HTMLInputElement>('#usp-ray-end');
    rayEndEl?.addEventListener('change', () => {
      this.rayEndStr = rayEndEl.value;
    });
    const triLogNEl = scope.querySelector<HTMLInputElement>('#usp-trident-logn');
    triLogNEl?.addEventListener('change', () => {
      this.tridentLogN = Math.max(5, Math.min(25, parseFiniteOr(triLogNEl.value, 14.3)));
    });
    const triBEl = scope.querySelector<HTMLInputElement>('#usp-trident-b');
    triBEl?.addEventListener('change', () => {
      this.tridentBKms = Math.max(0.5, Math.min(1000, parseFiniteOr(triBEl.value, 25.0)));
    });
    const dlEl = scope.querySelector<HTMLInputElement>('#usp-dlambda');
    dlEl?.addEventListener('change', () => {
      this.dlambdaA = Math.max(0.005, Math.min(5.0, parseFiniteOr(dlEl.value, 0.05)));
    });
    const snrEl = scope.querySelector<HTMLInputElement>('#usp-trident-snr');
    snrEl?.addEventListener('change', () => {
      this.tridentSnrStr = snrEl.value;
    });
    const vresEl = scope.querySelector<HTMLInputElement>('#usp-salsa-vres');
    vresEl?.addEventListener('change', () => {
      this.velocityResKms = Math.max(0.5, Math.min(500, parseFiniteOr(vresEl.value, 10.0)));
    });
    const minLogNEl = scope.querySelector<HTMLInputElement>('#usp-salsa-min-logn');
    minLogNEl?.addEventListener('change', () => {
      this.absorberMinLogN = Math.max(8, Math.min(22, parseFiniteOr(minLogNEl.value, 12.0)));
    });
    const fracEl = scope.querySelector<HTMLInputElement>('#usp-salsa-frac');
    fracEl?.addEventListener('change', () => {
      this.salsaFrac = Math.max(0.1, Math.min(0.99, parseFiniteOr(fracEl.value, 0.8)));
    });
  }

  private bindSidebarEvents(sb: Element): void {
    const pathIn = sb.querySelector<HTMLInputElement>('#usp-path-input');
    pathIn?.addEventListener('input', () => {
      this.filePath = pathIn.value;
    });
    sb.querySelector('#usp-load-btn')?.addEventListener('click', () => void this.loadSpectrumFromPath());
    sb.querySelector('#usp-demo-btn')?.addEventListener('click', () => this.loadDemoSpectrum());

    const basisEl = sb.querySelector<HTMLSelectElement>('#usp-basis');
    basisEl?.addEventListener('change', () => {
      this.basis = basisEl.value === 'chebyshev' ? 'chebyshev' : 'legendre';
    });
    const orderEl = sb.querySelector<HTMLInputElement>('#usp-order');
    orderEl?.addEventListener('change', () => {
      this.polyOrder = Math.max(0, Math.min(9, Math.round(parseFiniteOr(orderEl.value, 3))));
    });
    const sigLowEl = sb.querySelector<HTMLInputElement>('#usp-sig-low');
    sigLowEl?.addEventListener('change', () => {
      this.sigmaLow = Math.max(0.5, parseFiniteOr(sigLowEl.value, 2.0));
    });
    const sigHighEl = sb.querySelector<HTMLInputElement>('#usp-sig-high');
    sigHighEl?.addEventListener('change', () => {
      this.sigmaHigh = Math.max(0.5, parseFiniteOr(sigHighEl.value, 3.0));
    });
    sb.querySelector('#usp-run-cont')?.addEventListener('click', () => void this.runPipelineStep('continuum_fit'));

    const zEl = sb.querySelector<HTMLInputElement>('#usp-zabs');
    zEl?.addEventListener('change', () => {
      this.zAbs = parseFiniteOr(zEl.value, 0);
    });
    const linelistEl = sb.querySelector<HTMLSelectElement>('#usp-linelist');
    linelistEl?.addEventListener('change', () => {
      const v = linelistEl.value;
      if (v === 'ISM' || v === 'HI' || v === 'Strong' || v === 'EUV' || v === 'Galaxy') {
        this.linelist = v;
      }
    });
    const snrEl = sb.querySelector<HTMLInputElement>('#usp-snr-thresh');
    snrEl?.addEventListener('change', () => {
      this.snrThreshold = Math.max(1, parseFiniteOr(snrEl.value, 3.0));
    });
    const tolEl = sb.querySelector<HTMLInputElement>('#usp-vel-tol');
    tolEl?.addEventListener('change', () => {
      this.velTolKms = Math.max(10, parseFiniteOr(tolEl.value, 150.0));
    });
    sb.querySelector('#usp-run-lineid')?.addEventListener('click', () => void this.runPipelineStep('line_id'));

    const fitMethodEl = sb.querySelector<HTMLSelectElement>('#usp-fit-method');
    fitMethodEl?.addEventListener('change', () => {
      const v = fitMethodEl.value;
      if (v === 'voigt_fit' || v === 'aodm' || v === 'trident_ray' || v === 'salsa_absorbers' || v === 'ew_limit') {
        this.selectedFitStep = v;
        this.render();
      }
    });
    const ionEl = sb.querySelector<HTMLInputElement>('#usp-ion');
    ionEl?.addEventListener('change', () => {
      this.ionName = ionEl.value.trim() || 'O VI 1031.93';
    });
    const rwEl = sb.querySelector<HTMLInputElement>('#usp-rest-wave');
    rwEl?.addEventListener('change', () => {
      this.restWaveA = Math.max(1, parseFiniteOr(rwEl.value, 1031.9261));
    });
    const fEl = sb.querySelector<HTMLInputElement>('#usp-fosc');
    fEl?.addEventListener('change', () => {
      this.fOsc = Math.max(1e-6, parseFiniteOr(fEl.value, 0.13254));
    });
    const zFitEl = sb.querySelector<HTMLInputElement>('#usp-zabs-fit');
    zFitEl?.addEventListener('change', () => {
      this.zAbs = parseFiniteOr(zFitEl.value, 0);
    });
    const vminEl = sb.querySelector<HTMLInputElement>('#usp-vmin');
    vminEl?.addEventListener('change', () => {
      this.vMinKms = parseFiniteOr(vminEl.value, -150);
    });
    const vmaxEl = sb.querySelector<HTMLInputElement>('#usp-vmax');
    vmaxEl?.addEventListener('change', () => {
      this.vMaxKms = parseFiniteOr(vmaxEl.value, 150);
    });
    const nCompEl = sb.querySelector<HTMLInputElement>('#usp-ncomp');
    nCompEl?.addEventListener('change', () => {
      this.nComponents = Math.max(1, Math.min(3, Math.round(parseFiniteOr(nCompEl.value, 1))));
    });
    const fwhmEl = sb.querySelector<HTMLInputElement>('#usp-fwhm');
    fwhmEl?.addEventListener('change', () => {
      this.fwhmKms = Math.max(0, Math.min(250, parseFiniteOr(fwhmEl.value, 17)));
    });
    sb.querySelector('#usp-run-fit')?.addEventListener('click', () => void this.runPipelineStep(this.selectedFitStep));

    sb.querySelector('#usp-export-py')?.addEventListener('click', () => {
      if (!this.spectrum) return;
      downloadTextFile('upstream_spec_pipeline.py', buildCombinedPythonScript(this.spectrum, this.stepResults));
      this.opts.onNotify?.('Exported Python script', 'upstream_spec_pipeline.py');
    });
    sb.querySelector('#usp-export-csv')?.addEventListener('click', () => {
      if (!this.spectrum) return;
      downloadTextFile('upstream_spec_result.csv', buildPipelineCsv(this.spectrum, this.getActiveDisplayStep()), 'text/csv;charset=utf-8');
      this.opts.onNotify?.('Exported CSV', 'upstream_spec_result.csv');
    });
    sb.querySelector('#usp-export-latex')?.addEventListener('click', () => {
      if (!this.spectrum) return;
      downloadTextFile('upstream_spec_table.tex', buildPipelineLatex(this.spectrum, this.stepResults));
      this.opts.onNotify?.('Exported LaTeX table', 'upstream_spec_table.tex');
    });
    sb.querySelector('#usp-export-fits-json')?.addEventListener('click', () => {
      if (!this.spectrum) return;
      const bundle = {
        schema: 'halosight.upstream_spec.v1',
        metadata: this.spectrum.metadata,
        snr_median: this.spectrum.snr_median,
        steps: this.stepResults,
      };
      downloadTextFile(
        'upstream_spec_fits_bundle.json',
        JSON.stringify(bundle, null, 2),
        'application/json;charset=utf-8',
      );
      this.opts.onNotify?.('Exported FITS bundle', 'upstream_spec_fits_bundle.json');
    });
  }

  private renderStatusAndMetrics(): void {
    const sb = this.el.querySelector('#usp-status-bar');
    if (sb) {
      sb.textContent = this.statusMessage;
      sb.classList.toggle('error', this.statusIsError);
    }

    const metricsEl = this.el.querySelector('#usp-metrics');
    if (!metricsEl) return;

    const cards: Array<{ k: string; v: string }> = [];
    if (this.spectrum) {
      cards.push({ k: 'Spectrum', v: this.spectrum.metadata.filename });
      cards.push({ k: 'Pixels', v: String(this.spectrum.metadata.n_pixels) });
      cards.push({ k: 'Median S/N', v: this.spectrum.snr_median.toFixed(1) });
      if (this.spectrum.provenance_label || this.spectrum.engine_mode) {
        const loadProv = this.spectrum.engine_mode
          ? provenanceLabelForMode(this.spectrum.engine_mode)
          : String(this.spectrum.provenance_label);
        cards.push({ k: 'Loader', v: `${loadProv}${this.spectrum.engine_package ? ` (${this.spectrum.engine_package})` : ''}` });
      }
    }
    const displayStep = this.getActiveDisplayStep();
    if (displayStep) {
      cards.push({ k: 'Provenance', v: displayStep.provenance_label });
      for (const [k, v] of Object.entries(displayStep.summary).slice(0, 4)) {
        cards.push({ k: k.replace(/_/g, ' '), v: String(v) });
      }
    }
    metricsEl.innerHTML = cards
      .map((c) => `<div class="usp-metric"><div class="usp-metric-k">${this.escapeHtml(c.k)}</div><div class="usp-metric-v">${this.escapeHtml(c.v)}</div></div>`)
      .join('');
  }

  private renderTableAndCode(): void {
    const tableHost = this.el.querySelector('#usp-table-container');
    const codeEl = this.el.querySelector('#usp-code-preview');
    const displayStep = this.getActiveDisplayStep();
    if (tableHost) {
      if (displayStep?.identified_lines && displayStep.identified_lines.length > 0) {
        const rows = displayStep.identified_lines
          .map(
            (ln, idx) => `<tr data-line-idx="${idx}" tabindex="0" role="button" aria-label="Select ${this.escapeAttr(ln.transition)} for Step 4 fitting">
              <td>${this.escapeHtml(ln.transition)}</td>
              <td>${ln.rest_wave_a.toFixed(2)} A</td>
              <td>${ln.obs_wave_a.toFixed(2)} A</td>
              <td>${ln.snr_peak.toFixed(1)}</td>
              <td>${ln.ew_est_ma.toFixed(1)} mA</td>
              <td>${ln.detected ? 'Detected' : 'Covered'}</td>
            </tr>`,
          )
          .join('');
        tableHost.innerHTML = `
          <div class="usp-table-wrap" style="margin-bottom:10px;">
            <table class="usp-table">
              <thead><tr><th>Transition</th><th>Rest Wave</th><th>Obs Wave</th><th>Peak S/N</th><th>Est EW</th><th>Status</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        `;
        const selectLineRow = (tr: HTMLTableRowElement) => {
          const idx = Number(tr.dataset.lineIdx);
          const chosen = displayStep.identified_lines?.[idx];
          if (!chosen) return;
          this.ionName = chosen.transition;
          this.restWaveA = chosen.rest_wave_a;
          this.fOsc = chosen.f_osc;
          this.gammaSInv = chosen.gamma_s_inv;
          this.activeStage = 4;
          this.setStatus(`Selected ${chosen.transition} for Step 4 fitting.`, false);
          this.render();
        };
        tableHost.querySelectorAll<HTMLTableRowElement>('tbody tr').forEach((tr) => {
          tr.addEventListener('click', () => selectLineRow(tr));
          tr.addEventListener('keydown', (ev: KeyboardEvent) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              selectLineRow(tr);
            }
          });
        });
      } else if (displayStep?.components && displayStep.components.length > 0) {
        const rows = displayStep.components
          .map(
            (c) => `<tr>
              <td>Comp ${c.component_id}</td>
              <td>${c.v_center_kms.toFixed(1)} +/- ${c.v_center_err_kms.toFixed(1)} km/s</td>
              <td>${c.log_n.toFixed(2)} +/- ${c.log_n_err.toFixed(2)}</td>
              <td>${c.b_kms.toFixed(1)} +/- ${c.b_err_kms.toFixed(1)} km/s</td>
              <td>${c.z_comp.toFixed(6)}</td>
            </tr>`,
          )
          .join('');
        tableHost.innerHTML = `
          <div class="usp-table-wrap" style="margin-bottom:10px;">
            <table class="usp-table">
              <thead><tr><th>Component</th><th>Velocity</th><th>log N</th><th>Doppler b</th><th>z</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        `;
      } else if (displayStep?.absorbers && displayStep.absorbers.length > 0) {
        const rows = displayStep.absorbers
          .map(
            (ab) => `<tr>
              <td>${this.escapeHtml(ab.ion)}</td>
              <td>${ab.wave_a.toFixed(2)} A</td>
              <td>${ab.redshift.toFixed(4)}</td>
              <td>${ab.log_n.toFixed(2)}</td>
              <td>${ab.delta_v_kms.toFixed(1)} km/s</td>
              <td>${ab.vel_dispersion_kms.toFixed(1)} km/s</td>
            </tr>`,
          )
          .join('');
        tableHost.innerHTML = `
          <div class="usp-table-wrap" style="margin-bottom:10px;">
            <table class="usp-table">
              <thead><tr><th>Ion</th><th>Wave</th><th>z</th><th>log N</th><th>dv</th><th>sigma_v</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        `;
      } else {
        tableHost.innerHTML = '';
      }
    }

    if (codeEl) {
      if (this.activeStage === 5 && this.spectrum) {
        codeEl.textContent = buildCombinedPythonScript(this.spectrum, this.stepResults);
      } else if (displayStep?.python_script) {
        codeEl.textContent = displayStep.python_script;
      } else {
        codeEl.textContent = '# Run any spectroscopy pipeline step to generate an exact reproducible upstream Python script.';
      }
    }
  }

  private drawCanvas(): void {
    const canvas = this.el.querySelector<HTMLCanvasElement>('#usp-canvas');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(320, Math.floor(rect.width || 720));
    const h = Math.max(240, Math.floor(rect.height || 360));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#060b16';
    ctx.fillRect(0, 0, w, h);

    const displayStep = this.getActiveDisplayStep();
    let xVals: number[] = [];
    let dataFlux: number[] = [];
    let dataErr: number[] = [];
    let modelFlux: number[] = [];
    let residual: number[] = [];
    let xLabel = 'Wavelength (Angstrom)';

    if (displayStep && displayStep.plot.x_values.length >= 2) {
      xVals = displayStep.plot.x_values;
      dataFlux = displayStep.plot.data_flux;
      dataErr = displayStep.plot.data_err;
      modelFlux = displayStep.plot.model_flux;
      residual = displayStep.plot.residual;
      xLabel = displayStep.plot.x_label;
    } else if (this.spectrum && this.spectrum.wave_a.length >= 2) {
      xVals = this.spectrum.wave_a;
      dataFlux = this.spectrum.flux;
      dataErr = this.spectrum.err;
      modelFlux = this.spectrum.continuum;
      residual = dataFlux.map((f, i) => f - (modelFlux[i] ?? 0));
    } else {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '13px sans-serif';
      ctx.fillText('Load a FITS, HDF5, or ASCII/CSV spectrum to display flux and live residuals.', 24, h / 2);
      return;
    }

    const padL = 62;
    const padR = 18;
    const padT = 26;
    const padB = 34;
    const gap = 16;
    const plotW = w - padL - padR;
    const topH = Math.floor((h - padT - padB - gap) * 0.68);
    const botTop = padT + topH + gap;
    const botH = h - padB - botTop;

    let xMin = Infinity;
    let xMax = -Infinity;
    for (let i = 0; i < xVals.length; i++) {
      const v = xVals[i];
      if (Number.isFinite(v)) {
        if (v < xMin) xMin = v;
        if (v > xMax) xMax = v;
      }
    }
    if (!Number.isFinite(xMin) || !Number.isFinite(xMax)) {
      xMin = 0;
      xMax = 1;
    }
    const xSpan = Math.max(xMax - xMin, 1e-6);

    let rawYMin = Infinity;
    let rawYMax = -Infinity;
    for (let i = 0; i < dataFlux.length; i++) {
      const v = dataFlux[i];
      if (Number.isFinite(v)) {
        if (v < rawYMin) rawYMin = v;
        if (v > rawYMax) rawYMax = v;
      }
    }
    for (let i = 0; i < modelFlux.length; i++) {
      const v = modelFlux[i];
      if (Number.isFinite(v)) {
        if (v < rawYMin) rawYMin = v;
        if (v > rawYMax) rawYMax = v;
      }
    }
    if (!Number.isFinite(rawYMin) || !Number.isFinite(rawYMax)) {
      rawYMin = 0;
      rawYMax = 1;
    }
    const yPad = 0.08 * Math.max(rawYMax - rawYMin, 1e-6);
    const yMin = rawYMin - yPad;
    const yMax = rawYMax + yPad;
    const ySpan = Math.max(yMax - yMin, 1e-6);

    let rMax = 0.08;
    for (let i = 0; i < residual.length; i++) {
      const a = Math.abs(residual[i]);
      if (Number.isFinite(a) && a > rMax) rMax = a;
    }
    for (let i = 0; i < dataErr.length; i++) {
      const e2 = Math.abs(dataErr[i]) * 2;
      if (Number.isFinite(e2) && e2 > rMax) rMax = e2;
    }

    const mapX = (x: number) => padL + ((x - xMin) / xSpan) * plotW;
    const mapYTop = (y: number) => padT + topH - ((y - yMin) / ySpan) * topH;
    const mapYBot = (r: number) => botTop + botH / 2 - (r / rMax) * (botH * 0.44);

    // Panel frames
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, topH);
    ctx.strokeRect(padL, botTop, plotW, botH);

    // Residual zero line
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.beginPath();
    ctx.moveTo(padL, botTop + botH / 2);
    ctx.lineTo(padL + plotW, botTop + botH / 2);
    ctx.stroke();

    const strokeSeries = (yArr: number[], mapY: (v: number) => number, color: string, lw: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < xVals.length; i++) {
        const xv = xVals[i];
        const yv = yArr[i];
        if (!Number.isFinite(xv) || !Number.isFinite(yv)) {
          started = false;
          continue;
        }
        const px = mapX(xv);
        const py = mapY(yv);
        if (!Number.isFinite(px) || !Number.isFinite(py)) {
          started = false;
          continue;
        }
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    };

    // Flux trace (stepped spectrum)
    strokeSeries(dataFlux, mapYTop, '#38bdf8', 1.5);
    // Model / continuum overlay
    strokeSeries(modelFlux, mapYTop, '#fbbf24', 1.8);
    // Residual trace
    strokeSeries(residual, mapYBot, '#34d399', 1.3);

    // Y-axis numeric ticks (Flux & Residual)
    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px sans-serif';
    const yMid = 0.5 * (yMin + yMax);
    for (const [val, py] of [
      [yMax, padT + 9],
      [yMid, padT + topH / 2 + 3],
      [yMin, padT + topH - 2],
    ] as const) {
      ctx.fillText(val.toFixed(2), 6, py);
    }
    for (const [val, py] of [
      [rMax, botTop + 10],
      [0, botTop + botH / 2 + 3],
      [-rMax, botTop + botH - 2],
    ] as const) {
      ctx.fillText(val.toFixed(2), 6, py);
    }

    // Legend
    const legendItems: Array<{ label: string; color: string }> = [
      { label: 'Data', color: '#38bdf8' },
      { label: 'Model', color: '#fbbf24' },
      { label: 'Residual', color: '#34d399' },
    ];
    let lx = padL + plotW - 180;
    ctx.font = '10px sans-serif';
    for (const item of legendItems) {
      ctx.fillStyle = item.color;
      ctx.fillRect(lx, 8, 10, 3);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(item.label, lx + 14, 13);
      lx += 58;
    }

    // Labels
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '11px sans-serif';
    ctx.fillText('Flux', padL + 6, padT + 14);
    if (isComputedExample(this.spectrum, displayStep)) ctx.fillText('Computed example, not observed', padL, 13);
    ctx.fillText('Resid', padL + 6, botTop + 14);
    ctx.fillText(xLabel, padL + plotW / 2 - 55, h - 10);
    ctx.fillText(xMin.toFixed(1), padL, h - 10);
    ctx.fillText(xMax.toFixed(1), padL + plotW - 42, h - 10);
  }

  private escapeHtml(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private escapeAttr(text: string): string {
    return this.escapeHtml(text).replace(/'/g, '&#39;');
  }
}
