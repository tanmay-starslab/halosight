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
      b_turb_kms?: number;
      estimator?: 'auto' | 'kernel' | 'nearest_cell' | null;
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
export const MAX_MACRO_STEPS = 500;
export const MAX_MACRO_PARAMS = 200;
export const MAX_MACRO_BUNDLE_BYTES = 2 * 1024 * 1024;
const MAX_STEPS = MAX_MACRO_STEPS;
const MAX_TITLE_CHARS = 512;
const MAX_DESCRIPTION_CHARS = 16_384;
const MAX_STEP_ID_CHARS = 256;
const COALESCE_WINDOW_MS = 1400;

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length;
}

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

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

function isControlCharCode(code: number): boolean {
  return (code >= 0 && code <= 0x1f) || code === 0x7f;
}

function hasControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    if (isControlCharCode(raw.charCodeAt(i))) return true;
  }
  return false;
}

const VALID_MACRO_PARAM_KINDS: ReadonlySet<MacroParamKind> = new Set([
  'string',
  'integer',
  'float',
  'boolean',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function emptyParamOverrides(): Record<string, MacroParam> {
  return Object.create(null) as Record<string, MacroParam>;
}

function nextSeqFromSteps(steps: readonly MacroStep[]): number {
  let maxNum = steps.length;
  for (const step of steps) {
    const match = /^step-(\d+)(?:-|$)/.exec(step.id);
    if (match) {
      const n = Number.parseInt(match[1], 10);
      if (Number.isSafeInteger(n) && n > maxNum && n < 1_000_000_000) {
        maxNum = n;
      }
    }
  }
  return maxNum + 1;
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

type FieldCheck<T> = { ok: true; value: T } | { ok: false; error: string };

function optString(
  value: unknown,
  stepType: string,
  fieldName: string,
): FieldCheck<string | null | undefined> {
  if (value === undefined || value === null) return { ok: true, value };
  if (typeof value === 'string') return { ok: true, value };
  return { ok: false, error: `${stepType} field "${fieldName}" must be a string` };
}

function optFiniteNum(
  value: unknown,
  stepType: string,
  fieldName: string,
): FieldCheck<number | null | undefined> {
  if (value === undefined || value === null) return { ok: true, value };
  if (isFiniteNum(value)) return { ok: true, value };
  return { ok: false, error: `${stepType} field "${fieldName}" must be a finite number` };
}

function optStringArray(
  value: unknown,
  stepType: string,
  fieldName: string,
): FieldCheck<string[] | null> {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (isStringArray(value)) return { ok: true, value: [...value] };
  return { ok: false, error: `${stepType} field "${fieldName}" must be an array of strings` };
}

function optBoolean(
  value: unknown,
  stepType: string,
  fieldName: string,
  fallback: boolean,
): FieldCheck<boolean> {
  if (value === undefined || value === null) return { ok: true, value: fallback };
  if (typeof value === 'boolean') return { ok: true, value };
  return { ok: false, error: `${stepType} field "${fieldName}" must be a boolean` };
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
    case 'load_snapshot': {
      const path = optString(kind.path, 'load_snapshot', 'path');
      if (!path.ok) return path;
      const objectId = optString(kind.object_id, 'load_snapshot', 'object_id');
      if (!objectId.ok) return objectId;
      const scale = optString(kind.scale, 'load_snapshot', 'scale');
      if (!scale.ok) return scale;
      const suite = optString(kind.suite, 'load_snapshot', 'suite');
      if (!suite.ok) return suite;
      const maxCells = optFiniteNum(kind.max_cells, 'load_snapshot', 'max_cells');
      if (!maxCells.ok) return maxCells;
      const redshift = optFiniteNum(kind.redshift, 'load_snapshot', 'redshift');
      if (!redshift.ok) return redshift;
      if (
        !isNonEmptyString(path.value) &&
        !isNonEmptyString(objectId.value) &&
        !isNonEmptyString(scale.value)
      ) {
        return {
          ok: false,
          error: 'load_snapshot requires at least one non-empty "path", "object_id", or "scale"',
        };
      }
      return {
        ok: true,
        value: {
          type: 'load_snapshot',
          path: path.value,
          object_id: objectId.value,
          scale: scale.value,
          suite: suite.value,
          max_cells: maxCells.value,
          redshift: redshift.value,
        },
      };
    }
    case 'fetch_tng_subhalo': {
      if (!isNonEmptyString(kind.sim)) return { ok: false, error: 'fetch_tng_subhalo requires non-empty string "sim"' };
      if (!isFiniteNum(kind.snapshot)) return { ok: false, error: 'fetch_tng_subhalo requires finite number "snapshot"' };
      if (!isFiniteNum(kind.subhalo_id)) return { ok: false, error: 'fetch_tng_subhalo requires finite number "subhalo_id"' };
      const cutoutFields = optStringArray(kind.cutout_fields, 'fetch_tng_subhalo', 'cutout_fields');
      if (!cutoutFields.ok) return cutoutFields;
      return {
        ok: true,
        value: {
          type: 'fetch_tng_subhalo',
          sim: kind.sim.trim(),
          snapshot: kind.snapshot,
          subhalo_id: kind.subhalo_id,
          cutout_fields: cutoutFields.value,
        },
      };
    }
    case 'set_camera': {
      const preset = optString(kind.preset, 'set_camera', 'preset');
      if (!preset.ok) return preset;
      const projection = optString(kind.projection, 'set_camera', 'projection');
      if (!projection.ok) return projection;
      const azimuth = optFiniteNum(kind.azimuth_deg, 'set_camera', 'azimuth_deg');
      if (!azimuth.ok) return azimuth;
      const elevation = optFiniteNum(kind.elevation_deg, 'set_camera', 'elevation_deg');
      if (!elevation.ok) return elevation;
      const distance = optFiniteNum(kind.distance_kpc, 'set_camera', 'distance_kpc');
      if (!distance.ok) return distance;
      const fov = optFiniteNum(kind.fov_deg, 'set_camera', 'fov_deg');
      if (!fov.ok) return fov;
      if (
        !isNonEmptyString(preset.value) &&
        !isNonEmptyString(projection.value) &&
        !isFiniteNum(azimuth.value) &&
        !isFiniteNum(elevation.value) &&
        !isFiniteNum(distance.value) &&
        !isFiniteNum(fov.value)
      ) {
        return {
          ok: false,
          error:
            'set_camera requires at least one parameter (preset, projection, azimuth_deg, elevation_deg, distance_kpc, or fov_deg)',
        };
      }
      return {
        ok: true,
        value: {
          type: 'set_camera',
          preset: preset.value,
          projection: projection.value,
          azimuth_deg: azimuth.value,
          elevation_deg: elevation.value,
          distance_kpc: distance.value,
          fov_deg: fov.value,
        },
      };
    }
    case 'set_rendering': {
      if (!isNonEmptyString(kind.render_mode)) return { ok: false, error: 'set_rendering requires non-empty string "render_mode"' };
      if (!isNonEmptyString(kind.field)) return { ok: false, error: 'set_rendering requires non-empty string "field"' };
      const colormap = optString(kind.colormap, 'set_rendering', 'colormap');
      if (!colormap.ok) return colormap;
      const densityGain = optFiniteNum(kind.density_gain, 'set_rendering', 'density_gain');
      if (!densityGain.ok) return densityGain;
      const gamma = optFiniteNum(kind.gamma, 'set_rendering', 'gamma');
      if (!gamma.ok) return gamma;
      const cloudyModel = optString(kind.cloudy_model, 'set_rendering', 'cloudy_model');
      if (!cloudyModel.ok) return cloudyModel;
      const emissionLine = optString(kind.emission_line, 'set_rendering', 'emission_line');
      if (!emissionLine.ok) return emissionLine;
      return {
        ok: true,
        value: {
          type: 'set_rendering',
          render_mode: kind.render_mode.trim(),
          field: kind.field.trim(),
          colormap: colormap.value,
          density_gain: densityGain.value,
          gamma: gamma.value,
          cloudy_model: cloudyModel.value,
          emission_line: emissionLine.value,
        },
      };
    }
    case 'cast_sightline': {
      if (!isFiniteNum(kind.impact_kpc)) return { ok: false, error: 'cast_sightline requires finite number "impact_kpc"' };
      if (!isFiniteNum(kind.azimuth_deg)) return { ok: false, error: 'cast_sightline requires finite number "azimuth_deg"' };
      if (!isFiniteNum(kind.inclination_deg)) return { ok: false, error: 'cast_sightline requires finite number "inclination_deg"' };
      if (!isNonEmptyString(kind.ion)) return { ok: false, error: 'cast_sightline requires non-empty string "ion"' };
      if (!isFiniteNum(kind.resolving_power)) return { ok: false, error: 'cast_sightline requires finite number "resolving_power"' };
      if (!isFiniteNum(kind.snr)) return { ok: false, error: 'cast_sightline requires finite number "snr"' };
      const objectId = optString(kind.object_id, 'cast_sightline', 'object_id');
      if (!objectId.ok) return objectId;
      const redshift = optFiniteNum(kind.redshift, 'cast_sightline', 'redshift');
      if (!redshift.ok) return redshift;
      const cloudyModel = optString(kind.cloudy_model, 'cast_sightline', 'cloudy_model');
      if (!cloudyModel.ok) return cloudyModel;
      let lsf: 'cos_g130m_lp4' | 'cos_g160m_lp4' | null = null;
      if (kind.lsf !== undefined && kind.lsf !== null) {
        if (kind.lsf !== 'cos_g130m_lp4' && kind.lsf !== 'cos_g160m_lp4') {
          return { ok: false, error: 'cast_sightline field "lsf" must be "cos_g130m_lp4" or "cos_g160m_lp4"' };
        }
        lsf = kind.lsf;
      }
      const bTurb = optFiniteNum(kind.b_turb_kms, 'cast_sightline', 'b_turb_kms');
      if (!bTurb.ok) return bTurb;
      const estimator = kind.estimator ?? null;
      if (estimator !== null && estimator !== 'auto' && estimator !== 'kernel' && estimator !== 'nearest_cell') {
        return { ok: false, error: 'cast_sightline field "estimator" must be "auto", "kernel" or "nearest_cell"' };
      }
      return {
        ok: true,
        value: {
          type: 'cast_sightline',
          object_id: objectId.value,
          impact_kpc: kind.impact_kpc,
          azimuth_deg: kind.azimuth_deg,
          inclination_deg: kind.inclination_deg,
          ion: kind.ion.trim(),
          resolving_power: kind.resolving_power,
          snr: kind.snr,
          redshift: redshift.value,
          cloudy_model: cloudyModel.value,
          lsf,
          ...(bTurb.value != null ? { b_turb_kms: bTurb.value } : {}),
          ...(estimator ? { estimator } : {}),
        },
      };
    }
    case 'fit_voigt_multiplet': {
      if (!isNonEmptyString(kind.ion)) return { ok: false, error: 'fit_voigt_multiplet requires non-empty string "ion"' };
      if (!isFiniteNum(kind.components)) return { ok: false, error: 'fit_voigt_multiplet requires finite number "components"' };
      if (!isFiniteNum(kind.v_min_kms)) return { ok: false, error: 'fit_voigt_multiplet requires finite number "v_min_kms"' };
      if (!isFiniteNum(kind.v_max_kms)) return { ok: false, error: 'fit_voigt_multiplet requires finite number "v_max_kms"' };
      if (!isFiniteNum(kind.resolving_power)) return { ok: false, error: 'fit_voigt_multiplet requires finite number "resolving_power"' };
      if (!isFiniteNum(kind.snr)) return { ok: false, error: 'fit_voigt_multiplet requires finite number "snr"' };
      const tied = optBoolean(kind.tied_kinematics, 'fit_voigt_multiplet', 'tied_kinematics', true);
      if (!tied.ok) return tied;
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
          tied_kinematics: tied.value,
        },
      };
    }
    case 'compute_radial_profiles': {
      if (!isFiniteNum(kind.n_bins)) return { ok: false, error: 'compute_radial_profiles requires finite number "n_bins"' };
      const objectId = optString(kind.object_id, 'compute_radial_profiles', 'object_id');
      if (!objectId.ok) return objectId;
      const rMin = optFiniteNum(kind.r_min_kpc, 'compute_radial_profiles', 'r_min_kpc');
      if (!rMin.ok) return rMin;
      const rMax = optFiniteNum(kind.r_max_kpc, 'compute_radial_profiles', 'r_max_kpc');
      if (!rMax.ok) return rMax;
      const sector = optString(kind.sector, 'compute_radial_profiles', 'sector');
      if (!sector.ok) return sector;
      return {
        ok: true,
        value: {
          type: 'compute_radial_profiles',
          object_id: objectId.value,
          n_bins: kind.n_bins,
          r_min_kpc: rMin.value,
          r_max_kpc: rMax.value,
          sector: sector.value,
        },
      };
    }
    case 'compute_galaxy_props': {
      const objectId = optString(kind.object_id, 'compute_galaxy_props', 'object_id');
      if (!objectId.ok) return objectId;
      const h2Model = optString(kind.h2_model, 'compute_galaxy_props', 'h2_model');
      if (!h2Model.ok) return h2Model;
      const computeKs = optBoolean(kind.compute_ks, 'compute_galaxy_props', 'compute_ks', true);
      if (!computeKs.ok) return computeKs;
      return {
        ok: true,
        value: {
          type: 'compute_galaxy_props',
          object_id: objectId.value,
          h2_model: h2Model.value,
          compute_ks: computeKs.value,
        },
      };
    }
    case 'run_bayesian_absorber': {
      if (!isNonEmptyString(kind.ion)) return { ok: false, error: 'run_bayesian_absorber requires non-empty string "ion"' };
      if (!isFinitePair(kind.log_n_prior)) return { ok: false, error: 'run_bayesian_absorber requires finite pair "log_n_prior"' };
      if (!isFinitePair(kind.log_t_prior)) return { ok: false, error: 'run_bayesian_absorber requires finite pair "log_t_prior"' };
      if (!isFiniteNum(kind.n_walkers)) return { ok: false, error: 'run_bayesian_absorber requires finite number "n_walkers"' };
      if (!isFiniteNum(kind.n_steps)) return { ok: false, error: 'run_bayesian_absorber requires finite number "n_steps"' };
      const cloudyModel = optString(kind.cloudy_model, 'run_bayesian_absorber', 'cloudy_model');
      if (!cloudyModel.ok) return cloudyModel;
      return {
        ok: true,
        value: {
          type: 'run_bayesian_absorber',
          ion: kind.ion.trim(),
          log_n_prior: [kind.log_n_prior[0], kind.log_n_prior[1]],
          log_t_prior: [kind.log_t_prior[0], kind.log_t_prior[1]],
          n_walkers: kind.n_walkers,
          n_steps: kind.n_steps,
          cloudy_model: cloudyModel.value,
        },
      };
    }
    case 'run_outflow_analysis': {
      if (!isFiniteNum(kind.r_shell_kpc)) return { ok: false, error: 'run_outflow_analysis requires finite number "r_shell_kpc"' };
      if (!isFiniteNum(kind.v_cut_kms)) return { ok: false, error: 'run_outflow_analysis requires finite number "v_cut_kms"' };
      const objectId = optString(kind.object_id, 'run_outflow_analysis', 'object_id');
      if (!objectId.ok) return objectId;
      const phases = optStringArray(kind.phases, 'run_outflow_analysis', 'phases');
      if (!phases.ok) return phases;
      return {
        ok: true,
        value: {
          type: 'run_outflow_analysis',
          object_id: objectId.value,
          r_shell_kpc: kind.r_shell_kpc,
          v_cut_kms: kind.v_cut_kms,
          phases: phases.value ?? [],
        },
      };
    }
    case 'run_dm_halo_fit': {
      if (!isNonEmptyString(kind.profile_model)) return { ok: false, error: 'run_dm_halo_fit requires non-empty string "profile_model"' };
      if (!isFiniteNum(kind.r_max_kpc)) return { ok: false, error: 'run_dm_halo_fit requires finite number "r_max_kpc"' };
      const objectId = optString(kind.object_id, 'run_dm_halo_fit', 'object_id');
      if (!objectId.ok) return objectId;
      return {
        ok: true,
        value: {
          type: 'run_dm_halo_fit',
          object_id: objectId.value,
          profile_model: kind.profile_model.trim(),
          r_max_kpc: kind.r_max_kpc,
        },
      };
    }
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
    case 'run_mhd_topology': {
      if (!isNonEmptyString(kind.field)) return { ok: false, error: 'run_mhd_topology requires non-empty string "field"' };
      if (!isFiniteNum(kind.grid_size)) return { ok: false, error: 'run_mhd_topology requires finite number "grid_size"' };
      const objectId = optString(kind.object_id, 'run_mhd_topology', 'object_id');
      if (!objectId.ok) return objectId;
      const computeRm = optBoolean(kind.compute_rm, 'run_mhd_topology', 'compute_rm', false);
      if (!computeRm.ok) return computeRm;
      return {
        ok: true,
        value: {
          type: 'run_mhd_topology',
          object_id: objectId.value,
          field: kind.field.trim(),
          grid_size: kind.grid_size,
          compute_rm: computeRm.value,
        },
      };
    }
    case 'export_fits': {
      if (!isNonEmptyString(kind.kind)) return { ok: false, error: 'export_fits requires non-empty string "kind"' };
      if (!isNonEmptyString(kind.output_path)) return { ok: false, error: 'export_fits requires non-empty string "output_path"' };
      const field = optString(kind.field, 'export_fits', 'field');
      if (!field.ok) return field;
      return {
        ok: true,
        value: {
          type: 'export_fits',
          kind: kind.kind.trim(),
          output_path: kind.output_path.trim(),
          field: field.value,
        },
      };
    }
    case 'export_votable': {
      if (!isNonEmptyString(kind.kind)) return { ok: false, error: 'export_votable requires non-empty string "kind"' };
      if (!isNonEmptyString(kind.output_path)) return { ok: false, error: 'export_votable requires non-empty string "output_path"' };
      const broadcastSamp = optBoolean(kind.broadcast_samp, 'export_votable', 'broadcast_samp', false);
      if (!broadcastSamp.ok) return broadcastSamp;
      return {
        ok: true,
        value: {
          type: 'export_votable',
          kind: kind.kind.trim(),
          output_path: kind.output_path.trim(),
          broadcast_samp: broadcastSamp.value,
        },
      };
    }
    case 'generate_bibtex': {
      if (!isNonEmptyString(kind.suite)) return { ok: false, error: 'generate_bibtex requires non-empty string "suite"' };
      if (!isNonEmptyString(kind.scale)) return { ok: false, error: 'generate_bibtex requires non-empty string "scale"' };
      if (!isNonEmptyString(kind.cloudy_model)) return { ok: false, error: 'generate_bibtex requires non-empty string "cloudy_model"' };
      const activeOverlays = optStringArray(kind.active_overlays, 'generate_bibtex', 'active_overlays');
      if (!activeOverlays.ok) return activeOverlays;
      return {
        ok: true,
        value: {
          type: 'generate_bibtex',
          suite: kind.suite.trim(),
          scale: kind.scale.trim(),
          cloudy_model: kind.cloudy_model.trim(),
          active_overlays: activeOverlays.value ?? [],
        },
      };
    }
  }
}

function validateMacroStep(
  raw: unknown,
  idx: number,
): { ok: true; value: MacroStep; hasExplicitId: boolean } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: `Malformed step at index ${idx}: expected a plain object` };
  }
  let explicitId: string | null = null;
  if (raw.id !== undefined && raw.id !== null) {
    if (typeof raw.id !== 'string' || !raw.id.trim()) {
      return { ok: false, error: `Malformed step at index ${idx}: "id" must be a non-empty string` };
    }
    if (raw.id.length > MAX_STEP_ID_CHARS) {
      return { ok: false, error: `Malformed step at index ${idx}: "id" exceeds ${MAX_STEP_ID_CHARS} characters` };
    }
    const trimmedId = raw.id.trim();
    if (FORBIDDEN_KEYS.has(trimmedId)) {
      return { ok: false, error: `Malformed step at index ${idx}: reserved step id "${trimmedId}"` };
    }
    if (hasControlChars(raw.id)) {
      return { ok: false, error: `Malformed step at index ${idx}: "id" contains control characters` };
    }
    explicitId = trimmedId;
  }
  if (raw.label !== undefined && raw.label !== null) {
    if (typeof raw.label !== 'string' || !raw.label.trim()) {
      return { ok: false, error: `Malformed step at index ${idx}: "label" must be a non-empty string` };
    }
    if (raw.label.length > MAX_TITLE_CHARS) {
      return { ok: false, error: `Malformed step at index ${idx}: "label" exceeds ${MAX_TITLE_CHARS} characters` };
    }
  }
  if (raw.enabled !== undefined && raw.enabled !== null && typeof raw.enabled !== 'boolean') {
    return { ok: false, error: `Malformed step at index ${idx}: "enabled" must be a boolean` };
  }
  if (
    raw.timestamp_iso !== undefined &&
    raw.timestamp_iso !== null &&
    (typeof raw.timestamp_iso !== 'string' || raw.timestamp_iso.length > 128)
  ) {
    return { ok: false, error: `Malformed step at index ${idx}: "timestamp_iso" must be a valid timestamp string` };
  }
  const kindRes = validateMacroStepKind(raw.kind);
  if (!kindRes.ok) {
    return { ok: false, error: `Malformed step at index ${idx}: ${kindRes.error}` };
  }
  return {
    ok: true,
    hasExplicitId: explicitId !== null,
    value: {
      id: explicitId ?? `step-${idx + 1}`,
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : `Step ${idx + 1}`,
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
      timestamp_iso: typeof raw.timestamp_iso === 'string' ? raw.timestamp_iso : null,
      kind: kindRes.value,
    },
  };
}

function allocateUniqueStepId(usedIds: Set<string>, preferredNum: number): string {
  let n = Math.max(1, preferredNum);
  let candidate = `step-${n}`;
  while (usedIds.has(candidate)) {
    n += 1;
    candidate = `step-${n}`;
  }
  usedIds.add(candidate);
  return candidate;
}

function finalizeValidatedSteps(
  drafts: Array<{ step: MacroStep; hasExplicitId: boolean }>,
  usedIds: Set<string>,
): MacroStep[] {
  return drafts.map((draft, idx) =>
    draft.hasExplicitId
      ? draft.step
      : { ...draft.step, id: allocateUniqueStepId(usedIds, idx + 1) },
  );
}

function validateMacroParamEntry(
  raw: unknown,
  idx: number,
): { ok: true; value: MacroParam | null } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: `Malformed param at index ${idx}: expected a plain object` };
  }
  if (!isNonEmptyString(raw.name) || raw.name.trim().length > MAX_STEP_ID_CHARS) {
    return { ok: false, error: `Malformed param at index ${idx}: missing or invalid "name"` };
  }
  const name = raw.name.trim();
  if (FORBIDDEN_KEYS.has(name)) {
    return { ok: true, value: null };
  }
  if (hasControlChars(raw.name)) {
    return { ok: false, error: `Malformed param at index ${idx}: "name" contains control characters` };
  }
  if (
    raw.kind !== undefined &&
    raw.kind !== null &&
    (typeof raw.kind !== 'string' || !VALID_MACRO_PARAM_KINDS.has(raw.kind as MacroParamKind))
  ) {
    return { ok: false, error: `Malformed param "${name}": unsupported kind "${String(raw.kind)}"` };
  }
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
    if (typeof raw.value !== 'boolean') {
      return { ok: false, error: `Malformed param "${name}": expected boolean value` };
    }
    value = raw.value;
  } else if (kind === 'integer' || kind === 'float') {
    if (!isFiniteNum(raw.value)) {
      return { ok: false, error: `Malformed param "${name}": expected finite ${kind} value` };
    }
    const normalized = kind === 'integer' ? Math.round(raw.value) : raw.value;
    value = normalized === 0 ? 0 : normalized;
  } else {
    if (
      raw.value !== undefined &&
      raw.value !== null &&
      typeof raw.value !== 'string' &&
      typeof raw.value !== 'number' &&
      typeof raw.value !== 'boolean'
    ) {
      return { ok: false, error: `Malformed param "${name}": expected string value` };
    }
    if (typeof raw.value === 'number' && !Number.isFinite(raw.value)) {
      return { ok: false, error: `Malformed param "${name}": expected finite numeric value` };
    }
    const strVal = typeof raw.value === 'string' ? raw.value : String(raw.value ?? '');
    if (strVal.length > MAX_DESCRIPTION_CHARS) {
      return { ok: false, error: `Malformed param "${name}": value exceeds maximum length` };
    }
    value = strVal;
  }

  return {
    ok: true,
    value: {
      name,
      label: isNonEmptyString(raw.label) ? raw.label.trim().slice(0, MAX_TITLE_CHARS) : name,
      kind,
      value,
      unit: typeof raw.unit === 'string' ? raw.unit.slice(0, MAX_STEP_ID_CHARS) : null,
      description:
        typeof raw.description === 'string' ? raw.description.slice(0, MAX_DESCRIPTION_CHARS) : '',
    },
  };
}

function sanitizeMacroParam(raw: unknown): MacroParam | null {
  const checked = validateMacroParamEntry(raw, 0);
  return checked.ok ? checked.value : null;
}

function validateParamOverrides(
  raw: unknown,
): { ok: true; value: Record<string, MacroParam> } | { ok: false; error: string } {
  const overrides = emptyParamOverrides();
  if (raw === undefined || raw === null) {
    return { ok: true, value: overrides };
  }
  let entries: unknown[];
  if (Array.isArray(raw)) {
    entries = raw;
  } else if (isPlainObject(raw)) {
    entries = Object.entries(raw)
      .filter(([k]) => !FORBIDDEN_KEYS.has(k))
      .map(([, v]) => v);
  } else {
    return { ok: false, error: 'Invalid "params" field: expected an array or object' };
  }

  if (entries.length > MAX_MACRO_PARAMS) {
    return {
      ok: false,
      error: `Pipeline defines ${entries.length} params, exceeding maximum allowed (${MAX_MACRO_PARAMS})`,
    };
  }

  for (let idx = 0; idx < entries.length; idx++) {
    const checked = validateMacroParamEntry(entries[idx], idx);
    if (!checked.ok) return checked;
    if (checked.value) {
      overrides[checked.value.name] = checked.value;
    }
  }
  return { ok: true, value: overrides };
}

function sanitizeParamOverridesWithStatus(
  raw: unknown,
): { value: Record<string, MacroParam>; didRepair: boolean } {
  const overrides = emptyParamOverrides();
  let didRepair = false;
  let entries: Array<{ key: string | null; entry: unknown }>;
  if (Array.isArray(raw)) {
    entries = raw.map((entry) => ({ key: null, entry }));
  } else if (isPlainObject(raw)) {
    const allEntries = Object.entries(raw);
    const safeEntries = allEntries.filter(([k]) => !FORBIDDEN_KEYS.has(k));
    if (safeEntries.length !== allEntries.length) {
      didRepair = true;
    }
    entries = safeEntries.map(([key, entry]) => ({ key, entry }));
  } else {
    return { value: overrides, didRepair: true };
  }
  if (entries.length > MAX_MACRO_PARAMS) {
    didRepair = true;
  }
  const limit = Math.min(entries.length, MAX_MACRO_PARAMS);
  for (let idx = 0; idx < limit; idx++) {
    const { key, entry } = entries[idx];
    const checked = validateMacroParamEntry(entry, idx);
    if (!checked.ok || !checked.value) {
      didRepair = true;
      continue;
    }
    const param = checked.value;
    if (key !== null && key !== param.name) {
      didRepair = true;
    }
    if (isPlainObject(entry)) {
      if (
        entry.name !== param.name ||
        (typeof entry.label === 'string'
          ? entry.label !== param.label
          : entry.label !== undefined) ||
        (typeof entry.unit === 'string'
          ? entry.unit !== param.unit
          : entry.unit !== undefined && entry.unit !== null) ||
        (typeof entry.description === 'string'
          ? entry.description !== param.description
          : entry.description !== undefined)
      ) {
        didRepair = true;
      }
    }
    overrides[param.name] = param;
  }
  return { value: overrides, didRepair };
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
  if (!step || !isPlainObject(step.kind)) {
    return 'Unknown macro step';
  }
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
      return `${k.render_mode}, ${k.field}${k.colormap ? `, ${k.colormap}` : ''}`;
    case 'cast_sightline':
      return `b=${isFiniteNum(k.impact_kpc) ? k.impact_kpc.toFixed(1) : '0.0'} kpc, ${k.ion ?? 'OVI'}, ${k.lsf ? (k.lsf === 'cos_g160m_lp4' ? 'COS G160M' : 'COS G130M') : `R=${isFiniteNum(k.resolving_power) ? Math.round(k.resolving_power) : 18000}`} SNR=${isFiniteNum(k.snr) ? Math.round(k.snr) : 25}`;
    case 'fit_voigt_multiplet':
      return `${k.ion ?? 'OVI'}, ${isFiniteNum(k.components) ? k.components : 1} comp, [${isFiniteNum(k.v_min_kms) ? Math.round(k.v_min_kms) : -300}, ${isFiniteNum(k.v_max_kms) ? Math.round(k.v_max_kms) : 300}] km/s`;
    case 'compute_radial_profiles':
      return `${isFiniteNum(k.n_bins) ? k.n_bins : 24} shells${isFiniteNum(k.r_max_kpc) && k.r_max_kpc > 0 ? ` (r <= ${Math.round(k.r_max_kpc)} kpc)` : ''}`;
    case 'compute_galaxy_props':
      return `H2=${k.h2_model ?? 'BR06'}${k.compute_ks ? ' + KS' : ''}`;
    case 'run_bayesian_absorber':
      return `${k.ion ?? 'OVI'}, ${isFiniteNum(k.n_walkers) ? k.n_walkers : 0} walkers x ${isFiniteNum(k.n_steps) ? k.n_steps : 0} steps`;
    case 'run_outflow_analysis':
      return `r=${isFiniteNum(k.r_shell_kpc) ? k.r_shell_kpc.toFixed(1) : '0.0'} kpc, v>${isFiniteNum(k.v_cut_kms) ? Math.round(k.v_cut_kms) : 0} km/s`;
    case 'run_dm_halo_fit':
      return `${k.profile_model ?? 'NFW'} (r <= ${isFiniteNum(k.r_max_kpc) ? Math.round(k.r_max_kpc) : 0} kpc)`;
    case 'run_igm_p1d':
      return `z=${isFiniteNum(k.redshift) ? k.redshift.toFixed(2) : '0.00'}, ${isFiniteNum(k.n_skewers) ? k.n_skewers : 0} skewers`;
    case 'run_mhd_topology':
      return `${k.field}, ${isFiniteNum(k.grid_size) ? k.grid_size : 0}^3${k.compute_rm ? ' + RM' : ''}`;
    case 'export_fits':
      return `${k.kind} -> ${k.output_path}`;
    case 'export_votable':
      return `${k.kind} -> ${k.output_path}${k.broadcast_samp ? ' (+SAMP)' : ''}`;
    case 'generate_bibtex':
      return `${k.suite}, ${k.cloudy_model}`;
    default:
      return 'Unsupported macro step';
  }
}

export function stepKindBadge(kind?: MacroStepKind['type'] | string | null): string {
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
    default:
      return 'STEP';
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
      paramOverrides: emptyParamOverrides(),
      replayingStepId: null,
      lastSha256: null,
    };
    this.restoreFromSession();
  }

  get(): MacroStoreState {
    return this.state;
  }

  subscribe(listener: MacroListener): () => void {
    if (typeof listener !== 'function') {
      return () => {};
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    this.listeners.clear();
  }

  private emit(persist = true): void {
    if (persist) {
      this.persistToSession();
    }
    for (const listener of Array.from(this.listeners)) {
      if (this.listeners.has(listener)) {
        try {
          listener(this.state);
        } catch (err) {
          if (typeof console !== 'undefined' && typeof console.warn === 'function') {
            console.warn('[MacroStore] Subscriber threw:', err);
          }
        }
      }
    }
  }

  private removeCorruptSession(): void {
    try {
      if (typeof sessionStorage !== 'undefined' && typeof sessionStorage.removeItem === 'function') {
        sessionStorage.removeItem(SESSION_STORAGE_KEY);
      }
    } catch {
      // ignore storage cleanup errors in restricted environments
    }
  }

  private persistToSession(): boolean {
    try {
      if (typeof sessionStorage === 'undefined' || sessionStorage === null) return true;
      const serialized = JSON.stringify({
        title: this.state.title,
        description: this.state.description,
        activeObjectSummary: this.state.activeObjectSummary,
        steps: this.state.steps,
        paramOverrides: this.state.paramOverrides,
      });
      if (
        serialized.length > MAX_MACRO_BUNDLE_BYTES ||
        utf8ByteLength(serialized) > MAX_MACRO_BUNDLE_BYTES
      ) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn(
            `[MacroStore] Macro session exceeds maximum allowed (${MAX_MACRO_BUNDLE_BYTES} bytes); skipping persistence`,
          );
        }
        return false;
      }
      sessionStorage.setItem(SESSION_STORAGE_KEY, serialized);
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
      if (typeof sessionStorage === 'undefined' || sessionStorage === null) return;
      const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (raw === null) return;
      if (
        !raw.trim() ||
        raw.length > MAX_MACRO_BUNDLE_BYTES ||
        utf8ByteLength(raw) > MAX_MACRO_BUNDLE_BYTES
      ) {
        this.removeCorruptSession();
        return;
      }
      const parsed = JSON.parse(raw) as Partial<MacroStoreState> | null;
      if (!isPlainObject(parsed)) {
        this.removeCorruptSession();
        return;
      }
      let didRepair = Object.keys(parsed).some((key) => FORBIDDEN_KEYS.has(key));
      if (typeof parsed.title === 'string' && parsed.title.trim()) {
        const cleanTitle = parsed.title.trim().slice(0, MAX_TITLE_CHARS);
        if (cleanTitle !== parsed.title) didRepair = true;
        this.state.title = cleanTitle;
      } else if (parsed.title !== undefined) {
        didRepair = true;
      }
      if (typeof parsed.description === 'string') {
        const cleanDesc = parsed.description.slice(0, MAX_DESCRIPTION_CHARS);
        if (cleanDesc !== parsed.description) didRepair = true;
        this.state.description = cleanDesc;
      } else if (parsed.description !== undefined) {
        didRepair = true;
      }
      if (typeof parsed.activeObjectSummary === 'string' && parsed.activeObjectSummary.trim()) {
        const cleanSummary = parsed.activeObjectSummary.trim().slice(0, MAX_TITLE_CHARS);
        if (cleanSummary !== parsed.activeObjectSummary) didRepair = true;
        this.state.activeObjectSummary = cleanSummary;
      } else if (parsed.activeObjectSummary !== undefined) {
        didRepair = true;
      }
      if (Array.isArray(parsed.steps)) {
        const drafts: Array<{ step: MacroStep; hasExplicitId: boolean }> = [];
        const usedIds = new Set<string>();
        const scanLimit = Math.min(parsed.steps.length, MAX_STEPS * 2);
        if (parsed.steps.length > MAX_STEPS) {
          didRepair = true;
        }
        let idx = 0;
        for (; idx < scanLimit && drafts.length < MAX_STEPS; idx++) {
          const validated = validateMacroStep(parsed.steps[idx], idx);
          if (!validated.ok) {
            didRepair = true;
            continue;
          }
          let hasExplicitId = validated.hasExplicitId;
          if (hasExplicitId) {
            if (usedIds.has(validated.value.id)) {
              hasExplicitId = false;
              didRepair = true;
            } else {
              usedIds.add(validated.value.id);
            }
          }
          drafts.push({ step: validated.value, hasExplicitId });
        }
        if (idx < parsed.steps.length) {
          didRepair = true;
        }
        this.state.steps = finalizeValidatedSteps(drafts, usedIds);
        this.seq = nextSeqFromSteps(this.state.steps);
      } else if (parsed.steps !== undefined) {
        didRepair = true;
      }
      if (parsed.paramOverrides !== undefined && parsed.paramOverrides !== null) {
        const sanitized = sanitizeParamOverridesWithStatus(parsed.paramOverrides);
        this.state.paramOverrides = sanitized.value;
        if (sanitized.didRepair) didRepair = true;
      }
      if (didRepair) {
        this.persistToSession();
      }
    } catch {
      this.removeCorruptSession();
    }
  }

  start(activeObjectSummary?: string): void {
    if (typeof activeObjectSummary === 'string' && activeObjectSummary.trim()) {
      this.state = {
        ...this.state,
        isRecording: true,
        activeObjectSummary: activeObjectSummary.trim().slice(0, MAX_TITLE_CHARS),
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
    if (typeof title !== 'string') return;
    const clamped = title.slice(0, MAX_TITLE_CHARS);
    if (clamped === this.state.title) return;
    this.state = { ...this.state, title: clamped };
    this.emit();
  }

  setActiveObjectSummary(summary: string): void {
    if (typeof summary !== 'string') return;
    const cleaned = summary.trim().slice(0, MAX_TITLE_CHARS);
    if (!cleaned || cleaned === this.state.activeObjectSummary) return;
    this.state = { ...this.state, activeObjectSummary: cleaned };
    this.emit();
  }

  setLastSha256(sha: string | null): void {
    if (sha !== null && (typeof sha !== 'string' || sha.length > 256)) return;
    if (this.state.lastSha256 === sha) return;
    this.state = { ...this.state, lastSha256: sha };
  }

  setReplayingStepId(stepId: string | null): void {
    if (stepId !== null) {
      if (typeof stepId !== 'string' || !this.state.steps.some((s) => s.id === stepId)) {
        return;
      }
    }
    if (this.state.replayingStepId === stepId) return;
    this.state = { ...this.state, replayingStepId: stepId };
    this.emit(false);
  }

  recordStep(label: string, kind: MacroStepKind, opts?: { force?: boolean }): MacroStep | null {
    if (!this.state.isRecording && !opts?.force) {
      return null;
    }
    const kindRes = validateMacroStepKind(kind);
    if (!kindRes.ok) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn(`[MacroStore] Refusing invalid macro step: ${kindRes.error}`);
      }
      return null;
    }
    const safeKind = kindRes.value;
    const safeLabel =
      typeof label === 'string' && label.trim()
        ? label.trim().slice(0, MAX_TITLE_CHARS)
        : safeKind.type;
    const now = Date.now();
    const ts = nowIso();
    const steps = [...this.state.steps];
    const last = steps[steps.length - 1];

    // Coalesce rapid camera/rendering/sightline slider drags within 1.4s
    const coalesceable =
      safeKind.type === 'set_camera' ||
      safeKind.type === 'set_rendering' ||
      safeKind.type === 'cast_sightline';
    if (
      coalesceable &&
      last &&
      last.kind.type === safeKind.type &&
      this.lastRecordAt > 0 &&
      now >= this.lastRecordAt &&
      now - this.lastRecordAt <= COALESCE_WINDOW_MS
    ) {
      const updated: MacroStep = { ...last, label: safeLabel, kind: safeKind, timestamp_iso: ts };
      steps[steps.length - 1] = updated;
      this.lastRecordAt = now;
      this.state = { ...this.state, steps };
      this.emit();
      return updated;
    }

    if (steps.length >= MAX_STEPS) {
      return null;
    }

    const usedIds = new Set(steps.map((s) => s.id));
    let id = `step-${this.seq++}-${Math.abs(now).toString(36).slice(-4)}`;
    while (usedIds.has(id) || FORBIDDEN_KEYS.has(id)) {
      id = `step-${this.seq++}-${Math.abs(now).toString(36).slice(-4)}`;
    }
    const step: MacroStep = {
      id,
      label: safeLabel,
      enabled: true,
      timestamp_iso: ts,
      kind: safeKind,
    };
    steps.push(step);
    this.lastRecordAt = now;
    this.state = { ...this.state, steps };
    this.emit();
    return step;
  }

  toggleStep(stepId: string): void {
    if (typeof stepId !== 'string' || !stepId) return;
    if (!this.state.steps.some((s) => s.id === stepId)) return;
    const steps = this.state.steps.map((s) =>
      s.id === stepId ? { ...s, enabled: !s.enabled } : s,
    );
    this.state = { ...this.state, steps };
    this.emit();
  }

  removeStep(stepId: string): void {
    if (typeof stepId !== 'string' || !stepId) return;
    const idx = this.state.steps.findIndex((s) => s.id === stepId);
    if (idx < 0) return;
    if (idx === this.state.steps.length - 1) {
      this.lastRecordAt = 0;
    }
    const steps = this.state.steps.filter((s) => s.id !== stepId);
    this.state = {
      ...this.state,
      steps,
      replayingStepId:
        this.state.replayingStepId === stepId ? null : this.state.replayingStepId,
    };
    this.emit();
  }

  moveStep(stepId: string, direction: 'up' | 'down'): void {
    if (typeof stepId !== 'string' || !stepId) return;
    if (direction !== 'up' && direction !== 'down') return;
    const idx = this.state.steps.findIndex((s) => s.id === stepId);
    if (idx < 0) return;
    const nextIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (nextIdx < 0 || nextIdx >= this.state.steps.length) return;
    const lastIdx = this.state.steps.length - 1;
    if (idx === lastIdx || nextIdx === lastIdx) {
      this.lastRecordAt = 0;
    }
    const steps = [...this.state.steps];
    const [moved] = steps.splice(idx, 1);
    steps.splice(nextIdx, 0, moved);
    this.state = { ...this.state, steps };
    this.emit();
  }

  setParamOverride(param: MacroParam): void {
    const clean = sanitizeMacroParam(param);
    if (!clean) return;
    const nextOverrides = emptyParamOverrides();
    if (isPlainObject(this.state.paramOverrides)) {
      for (const [key, value] of Object.entries(this.state.paramOverrides)) {
        if (!FORBIDDEN_KEYS.has(key)) {
          nextOverrides[key] = value;
        }
      }
    }
    const alreadyExists = Object.prototype.hasOwnProperty.call(nextOverrides, clean.name);
    if (!alreadyExists && Object.keys(nextOverrides).length >= MAX_MACRO_PARAMS) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn(
          `[MacroStore] Cannot add param override "${clean.name}": maximum allowed (${MAX_MACRO_PARAMS}) reached`,
        );
      }
      return;
    }
    nextOverrides[clean.name] = clean;
    this.state = {
      ...this.state,
      paramOverrides: nextOverrides,
    };
    this.emit();
  }

  clear(): void {
    this.createdAtIso = nowIso();
    this.lastRecordAt = 0;
    this.state = {
      ...this.state,
      steps: [],
      paramOverrides: emptyParamOverrides(),
      replayingStepId: null,
      lastSha256: null,
    };
    this.seq = 1;
    this.emit();
  }

  loadDemoPipeline(): void {
    const demoSteps = buildDemoCgmSteps();
    this.seq = nextSeqFromSteps(demoSteps);
    this.createdAtIso = nowIso();
    this.lastRecordAt = 0;
    this.state = {
      ...this.state,
      title: 'TNG50-1 CGM O VI Sightline & Radial Profile Pipeline',
      description:
        'End-to-end reproducible circumgalactic absorption spectroscopy and thermodynamic shell analysis.',
      activeObjectSummary: 'TNG50-1 Subhalo #472 (CGM, z = 0.20)',
      steps: demoSteps,
      paramOverrides: emptyParamOverrides(),
      replayingStepId: null,
    };
    this.emit();
  }

  buildPipelinePayload(): MacroPipeline {
    return {
      schema_version: '1.0',
      title: this.state.title.trim().slice(0, MAX_TITLE_CHARS) || 'HaloSight Pipeline',
      description: this.state.description,
      cgs_version: APP_VERSION,
      created_at_iso: this.createdAtIso,
      server_url: defaultServerUrl(),
      active_object_summary: this.state.activeObjectSummary,
      params: Object.values(this.state.paramOverrides),
      steps: [...this.state.steps],
      sha256_fingerprint: this.state.lastSha256,
    };
  }

  exportBundle(): string {
    return JSON.stringify(this.buildPipelinePayload(), null, 2);
  }

  importBundle(rawJson: string): { ok: boolean; error?: string; stepCount?: number } {
    if (typeof rawJson !== 'string' || !rawJson.trim()) {
      return { ok: false, error: 'Macro bundle is empty or not valid text' };
    }
    if (rawJson.length > MAX_MACRO_BUNDLE_BYTES) {
      return {
        ok: false,
        error: `Macro bundle size (>= ${rawJson.length} bytes) exceeds maximum allowed (${MAX_MACRO_BUNDLE_BYTES} bytes)`,
      };
    }
    const byteLength = utf8ByteLength(rawJson);
    if (byteLength > MAX_MACRO_BUNDLE_BYTES) {
      return {
        ok: false,
        error: `Macro bundle size (${byteLength} bytes) exceeds maximum allowed (${MAX_MACRO_BUNDLE_BYTES} bytes)`,
      };
    }
    try {
      const parsed = JSON.parse(rawJson) as Partial<MacroPipeline> | null;
      if (!isPlainObject(parsed)) {
        return { ok: false, error: 'JSON root must be an object' };
      }
      if (parsed.schema_version !== '1.0') {
        return {
          ok: false,
          error: `Unsupported or missing schema_version "${String(parsed.schema_version ?? '')}" (expected "1.0")`,
        };
      }
      if (parsed.title !== undefined) {
        if (!isNonEmptyString(parsed.title)) {
          return { ok: false, error: 'Invalid or empty "title" field in .cgs-macro.json bundle' };
        }
        if (parsed.title.trim().length > MAX_TITLE_CHARS) {
          return { ok: false, error: `Pipeline "title" exceeds ${MAX_TITLE_CHARS} characters` };
        }
      }
      if (parsed.description !== undefined && parsed.description !== null) {
        if (typeof parsed.description !== 'string') {
          return { ok: false, error: 'Invalid "description" field: expected a string' };
        }
        if (parsed.description.length > MAX_DESCRIPTION_CHARS) {
          return { ok: false, error: `Pipeline "description" exceeds ${MAX_DESCRIPTION_CHARS} characters` };
        }
      }
      if (parsed.active_object_summary !== undefined && parsed.active_object_summary !== null) {
        if (typeof parsed.active_object_summary !== 'string') {
          return { ok: false, error: 'Invalid "active_object_summary" field: expected a string' };
        }
        if (parsed.active_object_summary.length > MAX_TITLE_CHARS) {
          return { ok: false, error: `Pipeline "active_object_summary" exceeds ${MAX_TITLE_CHARS} characters` };
        }
      }
      if (parsed.sha256_fingerprint !== undefined && parsed.sha256_fingerprint !== null) {
        if (typeof parsed.sha256_fingerprint !== 'string' || parsed.sha256_fingerprint.length > 256) {
          return { ok: false, error: 'Invalid "sha256_fingerprint" field: expected a valid digest string' };
        }
      }
      if (!Array.isArray(parsed.steps)) {
        return { ok: false, error: 'Missing "steps" array in .cgs-macro.json bundle' };
      }
      if (parsed.steps.length > MAX_STEPS) {
        return {
          ok: false,
          error: `Pipeline has ${parsed.steps.length} steps, exceeding maximum allowed (${MAX_STEPS})`,
        };
      }
      const drafts: Array<{ step: MacroStep; hasExplicitId: boolean }> = [];
      const usedIds = new Set<string>();
      for (let idx = 0; idx < parsed.steps.length; idx++) {
        const validated = validateMacroStep(parsed.steps[idx], idx);
        if (!validated.ok) {
          return { ok: false, error: validated.error };
        }
        if (validated.hasExplicitId) {
          if (usedIds.has(validated.value.id)) {
            return {
              ok: false,
              error: `Malformed step at index ${idx}: duplicate step id "${validated.value.id}"`,
            };
          }
          usedIds.add(validated.value.id);
        }
        drafts.push({ step: validated.value, hasExplicitId: validated.hasExplicitId });
      }
      const cleanSteps = finalizeValidatedSteps(drafts, usedIds);
      const paramsCheck = validateParamOverrides(parsed.params);
      if (!paramsCheck.ok) {
        return { ok: false, error: paramsCheck.error };
      }
      this.seq = nextSeqFromSteps(cleanSteps);
      this.lastRecordAt = 0;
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
        paramOverrides: paramsCheck.value,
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
