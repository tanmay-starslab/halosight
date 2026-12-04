/**
 * Wave 46A — Reactive ParaView-Style Python Pipeline Macro Recording Store.
 *
 * Tracks interactive HaloSight observatory operations into a deterministic
 * `MacroPipeline` AST (`schema_version: "1.0"`) compatible with the pure-Rust
 * Python (`.py`), Jupyter Notebook (`.ipynb`, nbformat 4.5), and Batch Sweep compilers.
 */

import { API_BASE } from '../api/coreClient';
import { APP_VERSION } from '../data/catalog';

export type MacroParamKind = 'string' | 'integer' | 'float' | 'boolean';

export interface MacroParam {
  name: string;
  label: string;
  kind: MacroParamKind;
  value: string | number | boolean;
  unit?: string | null;
  description: string;
}

export type MacroStepKind =
  | {
      type: 'load_snapshot';
      path?: string | null;
      object_id?: string | null;
      scale?: string | null;
      suite?: string | null;
      max_cells?: number | null;
      redshift?: number | null;
    }
  | {
      type: 'fetch_tng_subhalo';
      sim: string;
      snapshot: number;
      subhalo_id: number;
      cutout_fields?: string[] | null;
    }
  | {
      type: 'set_camera';
      preset?: string | null;
      projection?: string | null;
      azimuth_deg?: number | null;
      elevation_deg?: number | null;
      distance_kpc?: number | null;
      fov_deg?: number | null;
    }
  | {
      type: 'set_rendering';
      render_mode: string;
      field: string;
      colormap?: string | null;
      density_gain?: number | null;
      gamma?: number | null;
      cloudy_model?: string | null;
      emission_line?: string | null;
    }
  | {
      type: 'cast_sightline';
      object_id?: string | null;
      impact_kpc: number;
      azimuth_deg: number;
      inclination_deg: number;
      ion: string;
      resolving_power: number;
      snr: number;
      redshift?: number | null;
      cloudy_model?: string | null;
      lsf?: 'cos_g130m_lp4' | 'cos_g160m_lp4' | null;
    }
  | {
      type: 'fit_voigt_multiplet';
      ion: string;
      components: number;
      v_min_kms: number;
      v_max_kms: number;
      resolving_power: number;
      snr: number;
      tied_kinematics: boolean;
    }
  | {
      type: 'compute_radial_profiles';
      object_id?: string | null;
      n_bins: number;
      r_min_kpc?: number | null;
      r_max_kpc?: number | null;
      sector?: string | null;
    }
  | {
      type: 'compute_galaxy_props';
      object_id?: string | null;
      h2_model?: string | null;
      compute_ks: boolean;
    }
  | {
      type: 'run_bayesian_absorber';
      ion: string;
      log_n_prior: [number, number];
      log_t_prior: [number, number];
      n_walkers: number;
      n_steps: number;
      cloudy_model?: string | null;
    }
  | {
      type: 'run_outflow_analysis';
      object_id?: string | null;
      r_shell_kpc: number;
      v_cut_kms: number;
      phases: string[];
    }
  | {
      type: 'run_dm_halo_fit';
      object_id?: string | null;
      profile_model: string;
      r_max_kpc: number;
    }
  | {
      type: 'run_igm_p1d';
      redshift: number;
      n_skewers: number;
      k_min_s_km: number;
      k_max_s_km: number;
    }
  | {
      type: 'run_mhd_topology';
      object_id?: string | null;
      field: string;
      grid_size: number;
      compute_rm: boolean;
    }
  | {
      type: 'export_fits';
      kind: string;
      output_path: string;
      field?: string | null;
    }
  | {
      type: 'export_votable';
      kind: string;
      output_path: string;
      broadcast_samp: boolean;
    }
  | {
      type: 'generate_bibtex';
      suite: string;
      scale: string;
      cloudy_model: string;
      active_overlays: string[];
    };

export interface MacroStep {
  id: string;
  label: string;
  enabled: boolean;
  timestamp_iso?: string | null;
  kind: MacroStepKind;
}

export interface MacroPipeline {
  schema_version: string;
  title: string;
  description: string;
  cgs_version: string;
  created_at_iso: string;
  server_url: string;
  active_object_summary?: string | null;
  params: MacroParam[];
  steps: MacroStep[];
  sha256_fingerprint?: string | null;
}

export interface MacroStoreState {
  isRecording: boolean;
  title: string;
  description: string;
  activeObjectSummary: string;
  steps: MacroStep[];
  paramOverrides: Record<string, MacroParam>;
  replayingStepId: string | null;
  lastSha256: string | null;
}

type MacroListener = (state: MacroStoreState) => void;

const SESSION_STORAGE_KEY = 'cgs_macro_recorder_v1';
const MAX_STEPS = 500;
const COALESCE_WINDOW_MS = 1400;

const KNOWN_MACRO_STEP_TYPES: ReadonlySet<string> = new Set<MacroStepKind['type']>([
  'load_snapshot',
  'fetch_tng_subhalo',
  'set_camera',
  'set_rendering',
  'cast_sightline',
  'fit_voigt_multiplet',
  'compute_radial_profiles',
  'compute_galaxy_props',
  'run_bayesian_absorber',
  'run_outflow_analysis',
  'run_dm_halo_fit',
  'run_igm_p1d',
  'run_mhd_topology',
  'export_fits',
  'export_votable',
  'generate_bibtex',
]);

const FORBIDDEN_PARAM_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const VALID_MACRO_PARAM_KINDS: ReadonlySet<MacroParamKind> = new Set([
  'string',
  'integer',
  'float',
  'boolean',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function optString(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return value;
  return typeof value === 'string' ? value : undefined;
}

function optFiniteNum(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return value;
  return isFiniteNum(value) ? value : undefined;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isFinitePair(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    isFiniteNum(value[0]) &&
    isFiniteNum(value[1])
  );
}

export function validateMacroStepKind(
  kind: unknown,
): { ok: true; value: MacroStepKind } | { ok: false; error: string } {
  if (!isPlainObject(kind)) {
    return { ok: false, error: 'missing or invalid "kind" object' };
  }
  if (typeof kind.type !== 'string' || !KNOWN_MACRO_STEP_TYPES.has(kind.type)) {
    return { ok: false, error: `unknown step kind "${String(kind.type)}"` };
  }

  switch (kind.type as MacroStepKind['type']) {
    case 'load_snapshot':
      return {
        ok: true,
        value: {
          type: 'load_snapshot',
          path: optString(kind.path),
          object_id: optString(kind.object_id),
          scale: optString(kind.scale),
          suite: optString(kind.suite),
          max_cells: optFiniteNum(kind.max_cells),
          redshift: optFiniteNum(kind.redshift),
        },
      };
    case 'fetch_tng_subhalo':
      if (!isNonEmptyString(kind.sim)) return { ok: false, error: 'fetch_tng_subhalo requires non-empty string "sim"' };
      if (!isFiniteNum(kind.snapshot)) return { ok: false, error: 'fetch_tng_subhalo requires finite number "snapshot"' };
      if (!isFiniteNum(kind.subhalo_id)) return { ok: false, error: 'fetch_tng_subhalo requires finite number "subhalo_id"' };
      return {
        ok: true,
        value: {
          type: 'fetch_tng_subhalo',
          sim: kind.sim.trim(),
          snapshot: kind.snapshot,
          subhalo_id: kind.subhalo_id,
          cutout_fields: isStringArray(kind.cutout_fields) ? [...kind.cutout_fields] : null,
        },
      };
    case 'set_camera':
      return {
        ok: true,
        value: {
          type: 'set_camera',
          preset: optString(kind.preset),
          projection: optString(kind.projection),
          azimuth_deg: optFiniteNum(kind.azimuth_deg),
          elevation_deg: optFiniteNum(kind.elevation_deg),
          distance_kpc: optFiniteNum(kind.distance_kpc),
          fov_deg: optFiniteNum(kind.fov_deg),
        },
      };
    case 'set_rendering':
      if (!isNonEmptyString(kind.render_mode)) return { ok: false, error: 'set_rendering requires non-empty string "render_mode"' };
      if (!isNonEmptyString(kind.field)) return { ok: false, error: 'set_rendering requires non-empty string "field"' };
      return {
        ok: true,
        value: {
          type: 'set_rendering',
          render_mode: kind.render_mode.trim(),
          field: kind.field.trim(),
          colormap: optString(kind.colormap),
          density_gain: optFiniteNum(kind.density_gain),
          gamma: optFiniteNum(kind.gamma),
          cloudy_model: optString(kind.cloudy_model),
          emission_line: optString(kind.emission_line),
        },
      };
    case 'cast_sightline': {
      if (!isFiniteNum(kind.impact_kpc)) return { ok: false, error: 'cast_sightline requires finite number "impact_kpc"' };
      if (!isFiniteNum(kind.azimuth_deg)) return { ok: false, error: 'cast_sightline requires finite number "azimuth_deg"' };
      if (!isFiniteNum(kind.inclination_deg)) return { ok: false, error: 'cast_sightline requires finite number "inclination_deg"' };
      if (!isNonEmptyString(kind.ion)) return { ok: false, error: 'cast_sightline requires non-empty string "ion"' };
      if (!isFiniteNum(kind.resolving_power)) return { ok: false, error: 'cast_sightline requires finite number "resolving_power"' };
      if (!isFiniteNum(kind.snr)) return { ok: false, error: 'cast_sightline requires finite number "snr"' };
      const lsf =
        kind.lsf === 'cos_g130m_lp4' || kind.lsf === 'cos_g160m_lp4' ? kind.lsf : null;
      return {
        ok: true,
        value: {
          type: 'cast_sightline',
          object_id: optString(kind.object_id),
          impact_kpc: kind.impact_kpc,
          azimuth_deg: kind.azimuth_deg,
          inclination_deg: kind.inclination_deg,
          ion: kind.ion.trim(),
          resolving_power: kind.resolving_power,
          snr: kind.snr,
          redshift: optFiniteNum(kind.redshift),
          cloudy_model: optString(kind.cloudy_model),
          lsf,
        },
      };
    }
    case 'fit_voigt_multiplet':
      if (!isNonEmptyString(kind.ion)) return { ok: false, error: 'fit_voigt_multiplet requires non-empty string "ion"' };
      if (!isFiniteNum(kind.components)) return { ok: false, error: 'fit_voigt_multiplet requires finite number "components"' };
      if (!isFiniteNum(kind.v_min_kms)) return { ok: false, error: 'fit_voigt_multiplet requires finite number "v_min_kms"' };
      if (!isFiniteNum(kind.v_max_kms)) return { ok: false, error: 'fit_voigt_multiplet requires finite number "v_max_kms"' };
      if (!isFiniteNum(kind.resolving_power)) return { ok: false, error: 'fit_voigt_multiplet requires finite number "resolving_power"' };
      if (!isFiniteNum(kind.snr)) return { ok: false, error: 'fit_voigt_multiplet requires finite number "snr"' };
      return {
        ok: true,
        value: {
          type: 'fit_voigt_multiplet',
          ion: kind.ion.trim(),
          components: kind.components,
          v_min_kms: kind.v_min_kms,
          v_max_kms: kind.v_max_kms,
          resolving_power: kind.resolving_power,
          snr: kind.snr,
          tied_kinematics: typeof kind.tied_kinematics === 'boolean' ? kind.tied_kinematics : true,
        },
      };
    case 'compute_radial_profiles':
      if (!isFiniteNum(kind.n_bins)) return { ok: false, error: 'compute_radial_profiles requires finite number "n_bins"' };
      return {
        ok: true,
        value: {
          type: 'compute_radial_profiles',
          object_id: optString(kind.object_id),
          n_bins: kind.n_bins,
          r_min_kpc: optFiniteNum(kind.r_min_kpc),
          r_max_kpc: optFiniteNum(kind.r_max_kpc),
          sector: optString(kind.sector),
        },
      };
    case 'compute_galaxy_props':
      return {
        ok: true,
        value: {
          type: 'compute_galaxy_props',
          object_id: optString(kind.object_id),
          h2_model: optString(kind.h2_model),
          compute_ks: typeof kind.compute_ks === 'boolean' ? kind.compute_ks : true,
        },
      };
    case 'run_bayesian_absorber':
      if (!isNonEmptyString(kind.ion)) return { ok: false, error: 'run_bayesian_absorber requires non-empty string "ion"' };
      if (!isFinitePair(kind.log_n_prior)) return { ok: false, error: 'run_bayesian_absorber requires finite pair "log_n_prior"' };
      if (!isFinitePair(kind.log_t_prior)) return { ok: false, error: 'run_bayesian_absorber requires finite pair "log_t_prior"' };
      if (!isFiniteNum(kind.n_walkers)) return { ok: false, error: 'run_bayesian_absorber requires finite number "n_walkers"' };
      if (!isFiniteNum(kind.n_steps)) return { ok: false, error: 'run_bayesian_absorber requires finite number "n_steps"' };
      return {
        ok: true,
        value: {
          type: 'run_bayesian_absorber',
          ion: kind.ion.trim(),
          log_n_prior: [kind.log_n_prior[0], kind.log_n_prior[1]],
          log_t_prior: [kind.log_t_prior[0], kind.log_t_prior[1]],
          n_walkers: kind.n_walkers,
          n_steps: kind.n_steps,
          cloudy_model: optString(kind.cloudy_model),
        },
      };
    case 'run_outflow_analysis':
      if (!isFiniteNum(kind.r_shell_kpc)) return { ok: false, error: 'run_outflow_analysis requires finite number "r_shell_kpc"' };
      if (!isFiniteNum(kind.v_cut_kms)) return { ok: false, error: 'run_outflow_analysis requires finite number "v_cut_kms"' };
      return {
        ok: true,
        value: {
          type: 'run_outflow_analysis',
          object_id: optString(kind.object_id),
          r_shell_kpc: kind.r_shell_kpc,
          v_cut_kms: kind.v_cut_kms,
          phases: isStringArray(kind.phases) ? [...kind.phases] : [],
        },
      };
    case 'run_dm_halo_fit':
      if (!isNonEmptyString(kind.profile_model)) return { ok: false, error: 'run_dm_halo_fit requires non-empty string "profile_model"' };
      if (!isFiniteNum(kind.r_max_kpc)) return { ok: false, error: 'run_dm_halo_fit requires finite number "r_max_kpc"' };
      return {
        ok: true,
        value: {
          type: 'run_dm_halo_fit',
          object_id: optString(kind.object_id),
          profile_model: kind.profile_model.trim(),
          r_max_kpc: kind.r_max_kpc,
        },
      };
    case 'run_igm_p1d':
      if (!isFiniteNum(kind.redshift)) return { ok: false, error: 'run_igm_p1d requires finite number "redshift"' };
      if (!isFiniteNum(kind.n_skewers)) return { ok: false, error: 'run_igm_p1d requires finite number "n_skewers"' };
      if (!isFiniteNum(kind.k_min_s_km)) return { ok: false, error: 'run_igm_p1d requires finite number "k_min_s_km"' };
      if (!isFiniteNum(kind.k_max_s_km)) return { ok: false, error: 'run_igm_p1d requires finite number "k_max_s_km"' };
      return {
        ok: true,
        value: {
          type: 'run_igm_p1d',
          redshift: kind.redshift,
          n_skewers: kind.n_skewers,
          k_min_s_km: kind.k_min_s_km,
          k_max_s_km: kind.k_max_s_km,
        },
      };
    case 'run_mhd_topology':
      if (!isNonEmptyString(kind.field)) return { ok: false, error: 'run_mhd_topology requires non-empty string "field"' };
      if (!isFiniteNum(kind.grid_size)) return { ok: false, error: 'run_mhd_topology requires finite number "grid_size"' };
      return {
        ok: true,
        value: {
          type: 'run_mhd_topology',
          object_id: optString(kind.object_id),
          field: kind.field.trim(),
          grid_size: kind.grid_size,
          compute_rm: typeof kind.compute_rm === 'boolean' ? kind.compute_rm : false,
        },
      };
    case 'export_fits':
      if (!isNonEmptyString(kind.kind)) return { ok: false, error: 'export_fits requires non-empty string "kind"' };
      if (!isNonEmptyString(kind.output_path)) return { ok: false, error: 'export_fits requires non-empty string "output_path"' };
      return {
        ok: true,
        value: {
          type: 'export_fits',
          kind: kind.kind.trim(),
          output_path: kind.output_path.trim(),
          field: optString(kind.field),
        },
      };
    case 'export_votable':
      if (!isNonEmptyString(kind.kind)) return { ok: false, error: 'export_votable requires non-empty string "kind"' };
      if (!isNonEmptyString(kind.output_path)) return { ok: false, error: 'export_votable requires non-empty string "output_path"' };
      return {
        ok: true,
        value: {
          type: 'export_votable',
          kind: kind.kind.trim(),
          output_path: kind.output_path.trim(),
          broadcast_samp: typeof kind.broadcast_samp === 'boolean' ? kind.broadcast_samp : false,
        },
      };
    case 'generate_bibtex':
      if (!isNonEmptyString(kind.suite)) return { ok: false, error: 'generate_bibtex requires non-empty string "suite"' };
      if (!isNonEmptyString(kind.scale)) return { ok: false, error: 'generate_bibtex requires non-empty string "scale"' };
      if (!isNonEmptyString(kind.cloudy_model)) return { ok: false, error: 'generate_bibtex requires non-empty string "cloudy_model"' };
      return {
        ok: true,
        value: {
          type: 'generate_bibtex',
          suite: kind.suite.trim(),
          scale: kind.scale.trim(),
          cloudy_model: kind.cloudy_model.trim(),
          active_overlays: isStringArray(kind.active_overlays) ? [...kind.active_overlays] : [],
        },
      };
  }
}

function validateMacroStep(
  raw: unknown,
  idx: number,
): { ok: true; value: MacroStep } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: `Malformed step at index ${idx}: expected a plain object` };
  }
  const kindRes = validateMacroStepKind(raw.kind);
  if (!kindRes.ok) {
    return { ok: false, error: `Malformed step at index ${idx}: ${kindRes.error}` };
  }
  return {
    ok: true,
    value: {
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `step-${idx + 1}`,
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : `Step ${idx + 1}`,
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
      timestamp_iso: typeof raw.timestamp_iso === 'string' ? raw.timestamp_iso : null,
      kind: kindRes.value,
    },
  };
}

function sanitizeMacroParam(raw: unknown): MacroParam | null {
  if (!isPlainObject(raw)) return null;
  if (!isNonEmptyString(raw.name)) return null;
  const name = raw.name.trim();
  if (FORBIDDEN_PARAM_KEYS.has(name)) return null;
  const kind: MacroParamKind =
    typeof raw.kind === 'string' && VALID_MACRO_PARAM_KINDS.has(raw.kind as MacroParamKind)
      ? (raw.kind as MacroParamKind)
      : typeof raw.value === 'boolean'
        ? 'boolean'
        : typeof raw.value === 'number'
          ? Number.isInteger(raw.value)
            ? 'integer'
            : 'float'
          : 'string';
  let value: string | number | boolean;
  if (kind === 'boolean') {
    value = Boolean(raw.value);
  } else if (kind === 'integer' || kind === 'float') {
    if (!isFiniteNum(raw.value)) return null;
    value = kind === 'integer' ? Math.round(raw.value) : raw.value;
  } else {
    value = typeof raw.value === 'string' ? raw.value : String(raw.value ?? '');
  }
  return {
    name,
    label: isNonEmptyString(raw.label) ? raw.label.trim() : name,
    kind,
    value,
    unit: typeof raw.unit === 'string' ? raw.unit : null,
    description: typeof raw.description === 'string' ? raw.description : '',
  };
}

function sanitizeParamOverrides(raw: unknown): Record<string, MacroParam> {
  const overrides: Record<string, MacroParam> = Object.create(null);
  const entries: unknown[] = Array.isArray(raw)
    ? raw
    : isPlainObject(raw)
      ? Object.entries(raw)
          .filter(([k]) => !FORBIDDEN_PARAM_KEYS.has(k))
          .map(([, v]) => v)
      : [];
  for (const item of entries) {
    const clean = sanitizeMacroParam(item);
    if (clean) {
      overrides[clean.name] = clean;
    }
  }
  return overrides;
}

function defaultServerUrl(): string {
  if (API_BASE && /^https?:\/\//i.test(API_BASE)) {
    return API_BASE.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location?.origin && /^https?:\/\//i.test(window.location.origin)) {
    return window.location.origin;
  }
  return 'http://127.0.0.1:8795';
}

function nowIso(): string {
  return new Date().toISOString();
}

export function describeMacroStep(step: MacroStep): string {
  const k = step.kind;
  switch (k.type) {
    case 'load_snapshot':
      return k.path
        ? `path=${k.path}`
        : `${k.object_id ?? 'active'} (${k.suite ?? 'Atlas'} / ${k.scale ?? 'CGM'})`;
    case 'fetch_tng_subhalo':
      return `${k.sim} snap=${k.snapshot} subhalo=#${k.subhalo_id}`;
    case 'set_camera':
      return k.preset
        ? `preset=${k.preset}${k.projection ? ` / ${k.projection}` : ''}`
        : `az=${isFiniteNum(k.azimuth_deg) ? Math.round(k.azimuth_deg) : 0} deg el=${isFiniteNum(k.elevation_deg) ? Math.round(k.elevation_deg) : 0} deg`;
    case 'set_rendering':
      return `${k.render_mode} | ${k.field}${k.colormap ? ` | ${k.colormap}` : ''}`;
    case 'cast_sightline':
      return `b=${isFiniteNum(k.impact_kpc) ? k.impact_kpc.toFixed(1) : '0.0'} kpc | ${k.ion ?? 'OVI'} | ${k.lsf ? (k.lsf === 'cos_g160m_lp4' ? 'COS G160M' : 'COS G130M') : `R=${isFiniteNum(k.resolving_power) ? Math.round(k.resolving_power) : 18000}`} SNR=${isFiniteNum(k.snr) ? Math.round(k.snr) : 25}`;
    case 'fit_voigt_multiplet':
      return `${k.ion ?? 'OVI'} | ${isFiniteNum(k.components) ? k.components : 1} comp | [${isFiniteNum(k.v_min_kms) ? Math.round(k.v_min_kms) : -300}, ${isFiniteNum(k.v_max_kms) ? Math.round(k.v_max_kms) : 300}] km/s`;
    case 'compute_radial_profiles':
      return `${isFiniteNum(k.n_bins) ? k.n_bins : 24} shells${isFiniteNum(k.r_max_kpc) && k.r_max_kpc > 0 ? ` (r <= ${Math.round(k.r_max_kpc)} kpc)` : ''}`;
    case 'compute_galaxy_props':
      return `H2=${k.h2_model ?? 'BR06'}${k.compute_ks ? ' + KS' : ''}`;
    case 'run_bayesian_absorber':
      return `${k.ion ?? 'OVI'} | ${isFiniteNum(k.n_walkers) ? k.n_walkers : 0} walkers x ${isFiniteNum(k.n_steps) ? k.n_steps : 0} steps`;
    case 'run_outflow_analysis':
      return `r=${isFiniteNum(k.r_shell_kpc) ? k.r_shell_kpc.toFixed(1) : '0.0'} kpc | v>${isFiniteNum(k.v_cut_kms) ? Math.round(k.v_cut_kms) : 0} km/s`;
    case 'run_dm_halo_fit':
      return `${k.profile_model ?? 'NFW'} (r <= ${isFiniteNum(k.r_max_kpc) ? Math.round(k.r_max_kpc) : 0} kpc)`;
    case 'run_igm_p1d':
      return `z=${isFiniteNum(k.redshift) ? k.redshift.toFixed(2) : '0.00'} | ${isFiniteNum(k.n_skewers) ? k.n_skewers : 0} skewers`;
    case 'run_mhd_topology':
      return `${k.field} | ${isFiniteNum(k.grid_size) ? k.grid_size : 0}^3${k.compute_rm ? ' + RM' : ''}`;
    case 'export_fits':
      return `${k.kind} -> ${k.output_path}`;
    case 'export_votable':
      return `${k.kind} -> ${k.output_path}${k.broadcast_samp ? ' (+SAMP)' : ''}`;
    case 'generate_bibtex':
      return `${k.suite} | ${k.cloudy_model}`;
  }
}

export function stepKindBadge(kind: MacroStepKind['type']): string {
  switch (kind) {
    case 'load_snapshot':
      return 'LOAD';
    case 'fetch_tng_subhalo':
      return 'TNG';
    case 'set_camera':
      return 'CAM';
    case 'set_rendering':
      return 'RENDER';
    case 'cast_sightline':
      return 'RAY';
    case 'fit_voigt_multiplet':
      return 'VOIGT';
    case 'compute_radial_profiles':
      return 'RADIAL';
    case 'compute_galaxy_props':
      return 'DISK';
    case 'run_bayesian_absorber':
      return 'MCMC';
    case 'run_outflow_analysis':
      return 'OUTFLOW';
    case 'run_dm_halo_fit':
      return 'DM';
    case 'run_igm_p1d':
      return 'IGM';
    case 'run_mhd_topology':
      return 'MHD';
    case 'export_fits':
      return 'FITS';
    case 'export_votable':
      return 'VOTABLE';
    case 'generate_bibtex':
      return 'BIBTEX';
  }
}

export function buildDemoCgmSteps(): MacroStep[] {
  const ts = nowIso();
  return [
    {
      id: 'step-1',
      label: 'Fetch TNG50-1 Subhalo #472 Cutout',
      enabled: true,
      timestamp_iso: ts,
      kind: {
        type: 'fetch_tng_subhalo',
        sim: 'TNG50-1',
        snapshot: 84,
        subhalo_id: 472,
      },
    },
    {
      id: 'step-2',
      label: 'Set 3D Camera (Edge-On View)',
      enabled: true,
      timestamp_iso: ts,
      kind: {
        type: 'set_camera',
        preset: 'edge-on',
        projection: 'perspective',
        azimuth_deg: 38,
        elevation_deg: 18,
        distance_kpc: 260,
        fov_deg: 42,
      },
    },
    {
      id: 'step-3',
      label: 'Configure O VI Volume Transfer & CLOUDY c23.01 / FG20 (c23-fg20)',
      enabled: true,
      timestamp_iso: ts,
      kind: {
        type: 'set_rendering',
        render_mode: 'volume',
        field: 'OVI',
        colormap: 'inferno',
        density_gain: 1.65,
        gamma: 0.95,
        cloudy_model: 'c23-fg20',
      },
    },
    {
      id: 'step-4',
      label: 'Cast CGM Sightline at b = 45 kpc (HST/COS R=18000)',
      enabled: true,
      timestamp_iso: ts,
      kind: {
        type: 'cast_sightline',
        object_id: 'native-tng50-472',
        impact_kpc: 45,
        azimuth_deg: 38,
        inclination_deg: 64,
        ion: 'OVI',
        resolving_power: 18000,
        snr: 25,
        redshift: 0.2,
        cloudy_model: 'c23-fg20',
      },
    },
    {
      id: 'step-5',
      label: 'Fit Joint O VI 1032/1038 Voigt Multiplet',
      enabled: true,
      timestamp_iso: ts,
      kind: {
        type: 'fit_voigt_multiplet',
        ion: 'OVI',
        components: 2,
        v_min_kms: -300,
        v_max_kms: 300,
        resolving_power: 18000,
        snr: 25,
        tied_kinematics: true,
      },
    },
    {
      id: 'step-6',
      label: 'Compute 24-Shell Radial Thermodynamic Profiles',
      enabled: true,
      timestamp_iso: ts,
      kind: {
        type: 'compute_radial_profiles',
        object_id: 'native-tng50-472',
        n_bins: 24,
        r_min_kpc: 5,
        r_max_kpc: 250,
        sector: 'all',
      },
    },
    {
      id: 'step-7',
      label: 'Export IVOA VOTable 1.4 Absorber Table',
      enabled: true,
      timestamp_iso: ts,
      kind: {
        type: 'export_votable',
        kind: 'components',
        output_path: 'tng50_472_ovi_components.vot',
        broadcast_samp: false,
      },
    },
  ];
}

export class MacroStore {
  private state: MacroStoreState;
  private listeners = new Set<MacroListener>();
  private seq = 1;
  private lastRecordAt = 0;
  private createdAtIso: string = nowIso();

  constructor() {
    this.state = {
      isRecording: false,
      title: 'HaloSight Analysis Pipeline',
      description: 'Reproducible multi-ion CGM/ICM pipeline recorded from HaloSight.',
      activeObjectSummary: 'TNG50-1 #472 (CGM)',
      steps: [],
      paramOverrides: {},
      replayingStepId: null,
      lastSha256: null,
    };
    this.restoreFromSession();
  }

  get(): MacroStoreState {
    return this.state;
  }

  subscribe(listener: MacroListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    this.persistToSession();
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  private persistToSession(): boolean {
    try {
      if (typeof sessionStorage === 'undefined') return true;
      sessionStorage.setItem(
        SESSION_STORAGE_KEY,
        JSON.stringify({
          title: this.state.title,
          description: this.state.description,
          activeObjectSummary: this.state.activeObjectSummary,
          steps: this.state.steps,
          paramOverrides: this.state.paramOverrides,
        }),
      );
      return true;
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[MacroStore] Failed to persist macro session to sessionStorage:', err);
      }
      return false;
    }
  }

  private restoreFromSession(): void {
    try {
      if (typeof sessionStorage === 'undefined') return;
      const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<MacroStoreState> | null;
      if (!isPlainObject(parsed)) return;
      if (typeof parsed.title === 'string' && parsed.title.trim()) {
        this.state.title = parsed.title;
      }
      if (typeof parsed.description === 'string') {
        this.state.description = parsed.description;
      }
      if (typeof parsed.activeObjectSummary === 'string' && parsed.activeObjectSummary.trim()) {
        this.state.activeObjectSummary = parsed.activeObjectSummary;
      }
      if (Array.isArray(parsed.steps)) {
        const cleanSteps: MacroStep[] = [];
        for (let idx = 0; idx < Math.min(parsed.steps.length, MAX_STEPS); idx++) {
          const validated = validateMacroStep(parsed.steps[idx], idx);
          if (validated.ok) {
            cleanSteps.push(validated.value);
          }
        }
        this.state.steps = cleanSteps;
        this.seq = this.state.steps.length + 1;
      }
      if (parsed.paramOverrides && typeof parsed.paramOverrides === 'object') {
        this.state.paramOverrides = sanitizeParamOverrides(parsed.paramOverrides);
      }
    } catch {
      // ignore corrupt session state
    }
  }

  start(activeObjectSummary?: string): void {
    if (activeObjectSummary && activeObjectSummary.trim()) {
      this.state = {
        ...this.state,
        isRecording: true,
        activeObjectSummary: activeObjectSummary.trim(),
      };
    } else {
      this.state = { ...this.state, isRecording: true };
    }
    this.emit();
  }

  stop(): void {
    if (!this.state.isRecording) return;
    this.state = { ...this.state, isRecording: false };
    this.emit();
  }

  toggleRecording(activeObjectSummary?: string): boolean {
    if (this.state.isRecording) {
      this.stop();
      return false;
    }
    this.start(activeObjectSummary);
    return true;
  }

  setTitle(title: string): void {
    this.state = { ...this.state, title };
    this.emit();
  }

  setActiveObjectSummary(summary: string): void {
    if (!summary.trim() || summary === this.state.activeObjectSummary) return;
    this.state = { ...this.state, activeObjectSummary: summary.trim() };
    this.emit();
  }

  setLastSha256(sha: string | null): void {
    if (this.state.lastSha256 === sha) return;
    this.state = { ...this.state, lastSha256: sha };
  }

  setReplayingStepId(stepId: string | null): void {
    if (this.state.replayingStepId === stepId) return;
    this.state = { ...this.state, replayingStepId: stepId };
    this.emit();
  }

  recordStep(label: string, kind: MacroStepKind, opts?: { force?: boolean }): MacroStep | null {
    if (!this.state.isRecording && !opts?.force) {
      return null;
    }
    const now = Date.now();
    const ts = nowIso();
    const steps = [...this.state.steps];
    const last = steps[steps.length - 1];

    // Coalesce rapid camera/rendering/sightline slider drags within 1.4s
    const coalesceable =
      kind.type === 'set_camera' || kind.type === 'set_rendering' || kind.type === 'cast_sightline';
    if (
      coalesceable &&
      last &&
      last.kind.type === kind.type &&
      now - this.lastRecordAt <= COALESCE_WINDOW_MS
    ) {
      const updated: MacroStep = { ...last, label, kind, timestamp_iso: ts };
      steps[steps.length - 1] = updated;
      this.lastRecordAt = now;
      this.state = { ...this.state, steps };
      this.emit();
      return updated;
    }

    if (steps.length >= MAX_STEPS) {
      return null;
    }

    const step: MacroStep = {
      id: `step-${this.seq++}-${now.toString(36).slice(-4)}`,
      label,
      enabled: true,
      timestamp_iso: ts,
      kind,
    };
    steps.push(step);
    this.lastRecordAt = now;
    this.state = { ...this.state, steps };
    this.emit();
    return step;
  }

  toggleStep(stepId: string): void {
    const steps = this.state.steps.map((s) =>
      s.id === stepId ? { ...s, enabled: !s.enabled } : s,
    );
    this.state = { ...this.state, steps };
    this.emit();
  }

  removeStep(stepId: string): void {
    const steps = this.state.steps.filter((s) => s.id !== stepId);
    this.state = { ...this.state, steps };
    this.emit();
  }

  moveStep(stepId: string, direction: 'up' | 'down'): void {
    const idx = this.state.steps.findIndex((s) => s.id === stepId);
    if (idx < 0) return;
    const nextIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (nextIdx < 0 || nextIdx >= this.state.steps.length) return;
    const steps = [...this.state.steps];
    const [moved] = steps.splice(idx, 1);
    steps.splice(nextIdx, 0, moved);
    this.state = { ...this.state, steps };
    this.emit();
  }

  setParamOverride(param: MacroParam): void {
    const clean = sanitizeMacroParam(param);
    if (!clean) return;
    const nextOverrides: Record<string, MacroParam> = Object.assign(
      Object.create(null),
      this.state.paramOverrides,
    );
    nextOverrides[clean.name] = clean;
    this.state = {
      ...this.state,
      paramOverrides: nextOverrides,
    };
    this.emit();
  }

  clear(): void {
    this.createdAtIso = nowIso();
    this.state = {
      ...this.state,
      steps: [],
      paramOverrides: {},
      replayingStepId: null,
      lastSha256: null,
    };
    this.seq = 1;
    this.emit();
  }

  loadDemoPipeline(): void {
    const demoSteps = buildDemoCgmSteps();
    this.seq = demoSteps.length + 1;
    this.createdAtIso = nowIso();
    this.state = {
      ...this.state,
      title: 'TNG50-1 CGM O VI Sightline & Radial Profile Pipeline',
      description:
        'End-to-end reproducible circumgalactic absorption spectroscopy and thermodynamic shell analysis.',
      activeObjectSummary: 'TNG50-1 Subhalo #472 (CGM, z = 0.20)',
      steps: demoSteps,
      paramOverrides: {},
      replayingStepId: null,
    };
    this.emit();
  }

  buildPipelinePayload(): MacroPipeline {
    return {
      schema_version: '1.0',
      title: this.state.title.trim() || 'HaloSight Pipeline',
      description: this.state.description,
      cgs_version: APP_VERSION,
      created_at_iso: this.createdAtIso,
      server_url: defaultServerUrl(),
      active_object_summary: this.state.activeObjectSummary,
      params: Object.values(this.state.paramOverrides),
      steps: this.state.steps,
      sha256_fingerprint: this.state.lastSha256,
    };
  }

  exportBundle(): string {
    return JSON.stringify(this.buildPipelinePayload(), null, 2);
  }

  importBundle(rawJson: string): { ok: boolean; error?: string; stepCount?: number } {
    try {
      const parsed = JSON.parse(rawJson) as Partial<MacroPipeline> | null;
      if (!isPlainObject(parsed)) {
        return { ok: false, error: 'JSON root must be an object' };
      }
      if (parsed.schema_version && parsed.schema_version !== '1.0') {
        return {
          ok: false,
          error: `Unsupported schema_version "${String(parsed.schema_version)}" (expected "1.0")`,
        };
      }
      if (!Array.isArray(parsed.steps)) {
        return { ok: false, error: 'Missing "steps" array in .cgs-macro.json bundle' };
      }
      const cleanSteps: MacroStep[] = [];
      const rawSteps = parsed.steps.slice(0, MAX_STEPS);
      for (let idx = 0; idx < rawSteps.length; idx++) {
        const validated = validateMacroStep(rawSteps[idx], idx);
        if (!validated.ok) {
          return { ok: false, error: validated.error };
        }
        cleanSteps.push(validated.value);
      }
      const overrides = sanitizeParamOverrides(parsed.params);
      this.seq = cleanSteps.length + 1;
      this.state = {
        ...this.state,
        title:
          typeof parsed.title === 'string' && parsed.title.trim()
            ? parsed.title.trim()
            : 'Imported CGS Macro Pipeline',
        description: typeof parsed.description === 'string' ? parsed.description : '',
        activeObjectSummary:
          typeof parsed.active_object_summary === 'string' && parsed.active_object_summary.trim()
            ? parsed.active_object_summary.trim()
            : this.state.activeObjectSummary,
        steps: cleanSteps,
        paramOverrides: overrides,
        replayingStepId: null,
        lastSha256:
          typeof parsed.sha256_fingerprint === 'string' ? parsed.sha256_fingerprint : null,
      };
      this.emit();
      return { ok: true, stepCount: cleanSteps.length };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid JSON syntax',
      };
    }
  }
}

export const macroStore = new MacroStore();
