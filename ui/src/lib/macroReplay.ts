import { DEFAULT_B_TURB_KMS } from '../data/catalog';
import { normalizeCloudyModelId } from '../components/analysis/analysisTypes';
import type { CloudyModelId } from '../components/analysis/analysisTypes';
import type { CameraPreset, CameraStepCommand, ProjectionMode } from '../components/Viewport3D';
import type { MacroStepKind } from '../state/macroStore';
import type {
  ColormapId,
  CosmicObject,
  EmissionLineId,
  FieldId,
  RenderMode,
  SpectraControls,
  StudioState,
  TransferState,
} from '../types';
import {
  VALID_COLORMAPS,
  VALID_FIELD_IDS,
  VALID_RENDER_MODES,
  VALID_UV_LSFS,
} from './mainLifecycleGuards';

export interface MacroReplayStepResult {
  applied: boolean;
  detail?: string;
}

export interface MacroReplayDeps {
  getState: () => StudioState;
  patchStore: (patch: Partial<StudioState>) => void;
  updateRay: (patch: Partial<StudioState['ray']>) => void;
  updateTransfer: (patch: Partial<TransferState>) => void;
  updateSpectraControls: (patch: Partial<SpectraControls>) => void;
  unitToKpcFactor: (unit: CosmicObject['unit']) => number;
  setCameraPreset: (preset: CameraPreset) => void;
  setProjection: (mode: ProjectionMode, fov?: number) => void;
  setFov: (fov: number) => void;
  stepCamera: (step: CameraStepCommand) => void;
  setCloudyModel: (model: CloudyModelId) => void;
  setSelectedIon?: (ionId: string) => void;
  castRay: () => Promise<void>;
  findReplayObject: (
    objectId?: string | null,
    scale?: string | null,
    path?: string | null,
  ) => CosmicObject | undefined;
  selectAndAwaitObject: (
    obj: CosmicObject | undefined,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  getAllObjects: () => CosmicObject[];
  setAnalysisTab: () => void;
  openArchiveCollector: () => void;
  openVoigtLabWithParams: (params: {
    ion: string;
    components: number;
    vMinKms: number;
    vMaxKms: number;
    resolvingPower: number;
    tiedKinematics: boolean;
  }) => Promise<void> | void;
  openDiskIsmWithParams: (params: {
    h2Model?: string | null;
    computeKs?: boolean;
  }) => Promise<void> | void;
  openBayesianWithParams: (params: {
    ion: string;
    logNPrior: [number, number];
    logTPrior: [number, number];
    nWalkers: number;
    nSteps: number;
    cloudyModel?: string | null;
  }) => Promise<void> | void;
  openOutflowsWithParams: (params: {
    rShellKpc: number;
    vCutKms: number;
    phases: string[];
  }) => Promise<void> | void;
  openDmHaloWithParams: (params: {
    profileModel: string;
    rMaxKpc: number;
  }) => Promise<void> | void;
  openIgmP1dWithParams: (params: {
    redshift: number;
    nSkewers: number;
    kMinSKm: number;
    kMaxSKm: number;
  }) => Promise<void> | void;
  openMhdWithParams: (params: {
    field: string;
    gridSize: number;
    computeRm: boolean;
  }) => Promise<void> | void;
  openFitsExportWithParams: (params: {
    kind: string;
    outputPath: string;
    field?: string | null;
  }) => Promise<void> | void;
  openVoInteropWithParams: (params: {
    kind: string;
    outputPath: string;
    broadcastSamp: boolean;
  }) => Promise<void> | void;
  openProjectBibtexWithParams: (params: {
    suite: string;
    scale: string;
    cloudyModel: string;
    activeOverlays: string[];
  }) => Promise<void> | void;
}

const VALID_CAMERA_PRESETS: ReadonlySet<string> = new Set<CameraPreset>([
  'face-on',
  'edge-on',
  'iso',
  'reset',
  'zoom-core',
  'virial-r200c',
  'wide-halo',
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

const MAX_MACRO_ARRAY_ITEMS = 256;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

function ownFiniteNum(obj: Record<string, unknown>, key: string): number | undefined {
  const val = ownProp(obj, key);
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function ownNonEmptyString(obj: Record<string, unknown>, key: string): string | undefined {
  const val = ownProp(obj, key);
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function ownOptionalString(
  obj: Record<string, unknown>,
  key: string,
): { ok: true; value: string | null | undefined } | { ok: false } {
  const val = ownProp(obj, key);
  if (val === undefined || val === null) return { ok: true, value: val };
  if (typeof val === 'string') return { ok: true, value: val };
  return { ok: false };
}

function ownBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const val = ownProp(obj, key);
  return typeof val === 'boolean' ? val : undefined;
}

function ownFinitePair(obj: Record<string, unknown>, key: string): [number, number] | undefined {
  const val = ownProp(obj, key);
  if (
    Array.isArray(val) &&
    val.length === 2 &&
    typeof val[0] === 'number' &&
    Number.isFinite(val[0]) &&
    typeof val[1] === 'number' &&
    Number.isFinite(val[1])
  ) {
    return [val[0], val[1]];
  }
  return undefined;
}

function ownStringArray(
  obj: Record<string, unknown>,
  key: string,
  allowNullish: boolean,
): { ok: true; value: string[] } | { ok: false } {
  const val = ownProp(obj, key);
  if (allowNullish && (val === undefined || val === null)) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(val) || val.length > MAX_MACRO_ARRAY_ITEMS) {
    return { ok: false };
  }
  const out: string[] = [];
  for (const item of val) {
    if (typeof item !== 'string') return { ok: false };
    out.push(item);
  }
  return { ok: true, value: out };
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function formatStepTypeLabel(rawType: unknown): string {
  return typeof rawType === 'string' ? rawType.slice(0, 64) : typeof rawType;
}

export function applyMacroSetCamera(
  k: Extract<MacroStepKind, { type: 'set_camera' }>,
  deps: MacroReplayDeps,
): MacroReplayStepResult {
  if (!isPlainRecord(k)) {
    return { applied: false, detail: 'Invalid set_camera step payload' };
  }
  const rawPreset = ownProp(k, 'preset');
  const preset =
    typeof rawPreset === 'string' && VALID_CAMERA_PRESETS.has(rawPreset)
      ? (rawPreset as CameraPreset)
      : undefined;
  if (preset) {
    deps.setCameraPreset(preset);
  }

  const rawProj = ownProp(k, 'projection');
  const projRaw = typeof rawProj === 'string' ? rawProj.trim().toLowerCase() : '';
  const projMode: ProjectionMode | undefined =
    projRaw === 'ortho' || projRaw === 'orthographic'
      ? 'ortho'
      : projRaw === 'persp' || projRaw === 'perspective'
        ? 'persp'
        : undefined;
  const rawFov = ownFiniteNum(k, 'fov_deg');
  const fov = rawFov !== undefined && rawFov > 0 ? rawFov : undefined;

  if (projMode) {
    deps.setProjection(projMode, fov);
  } else if (fov !== undefined) {
    deps.setFov(fov);
  }

  const azimuth = ownFiniteNum(k, 'azimuth_deg');
  const elevation = ownFiniteNum(k, 'elevation_deg');
  if (azimuth !== undefined || elevation !== undefined) {
    deps.updateRay({
      ...(azimuth !== undefined ? { azimuthDeg: azimuth } : {}),
      ...(elevation !== undefined ? { inclinationDeg: 90 - elevation } : {}),
    });
  }

  const rawDistance = ownFiniteNum(k, 'distance_kpc');
  let appliedDistance: number | undefined;
  if (rawDistance !== undefined && rawDistance > 0) {
    const st = deps.getState();
    const rawToKpc = st?.activeObject ? deps.unitToKpcFactor(st.activeObject.unit) : Number.NaN;
    const toKpc = Number.isFinite(rawToKpc) && rawToKpc > 1e-6 ? rawToKpc : 1e-6;
    const rawHalf = st?.zoomHalfExtent;
    const currentDistKpc =
      typeof rawHalf === 'number' && Number.isFinite(rawHalf) && rawHalf > 0
        ? Math.max(1e-3, rawHalf * 2 * toKpc)
        : 1e-3;
    const zoomFactor = Math.max(0.14, Math.min(9.0, rawDistance / currentDistKpc));
    if (Math.abs(zoomFactor - 1.0) > 1e-3) {
      deps.stepCamera({ kind: 'zoom', factor: zoomFactor });
    }
    deps.patchStore({
      zoomHalfExtent: Math.max(1e-3, (rawDistance * 0.5) / toKpc),
    });
    appliedDistance = rawDistance;
  }

  if (
    !preset &&
    !projMode &&
    fov === undefined &&
    azimuth === undefined &&
    elevation === undefined &&
    appliedDistance === undefined
  ) {
    return { applied: false, detail: 'No valid camera parameters' };
  }

  const details: string[] = [];
  if (preset) details.push(preset);
  if (projMode) details.push(projMode);
  if (fov !== undefined) details.push(`fov=${fov.toFixed(0)} deg`);
  if (appliedDistance !== undefined) {
    details.push(`d=${appliedDistance.toFixed(0)} kpc`);
  }
  return { applied: true, ...(details.length > 0 ? { detail: details.join(', ') } : {}) };
}

export function applyMacroSetRendering(
  k: Extract<MacroStepKind, { type: 'set_rendering' }>,
  deps: MacroReplayDeps,
): MacroReplayStepResult {
  if (!isPlainRecord(k)) {
    return { applied: false, detail: 'Invalid set_rendering step payload' };
  }
  const field = ownNonEmptyString(k, 'field');
  if (!field || FORBIDDEN_KEYS.has(field) || !VALID_FIELD_IDS.has(field)) {
    return { applied: false, detail: 'Invalid field in set_rendering step' };
  }
  const st = deps.getState();
  const rawMode = ownProp(k, 'render_mode');
  const renderMode: RenderMode =
    typeof rawMode === 'string' && VALID_RENDER_MODES.has(rawMode)
      ? (rawMode as RenderMode)
      : st.renderMode;
  const rawEmission = ownNonEmptyString(k, 'emission_line');
  const emissionLine =
    rawEmission && !FORBIDDEN_KEYS.has(rawEmission) ? (rawEmission as EmissionLineId) : undefined;

  deps.patchStore({
    renderMode,
    activeField: field as FieldId,
    ...(emissionLine ? { activeEmissionLine: emissionLine } : {}),
  });

  const transferPatch: Partial<TransferState> = {};
  const rawColormap = ownProp(k, 'colormap');
  if (typeof rawColormap === 'string' && VALID_COLORMAPS.has(rawColormap)) {
    transferPatch.colormap = rawColormap as ColormapId;
  }
  const densityGain = ownFiniteNum(k, 'density_gain');
  if (densityGain !== undefined) {
    transferPatch.densityGain = densityGain;
  }
  const gamma = ownFiniteNum(k, 'gamma');
  if (gamma !== undefined) {
    transferPatch.gamma = gamma;
  }
  if (Object.keys(transferPatch).length > 0) {
    deps.updateTransfer(transferPatch);
  }

  const cloudyModel = ownNonEmptyString(k, 'cloudy_model');
  if (cloudyModel) {
    deps.setCloudyModel(normalizeCloudyModelId(cloudyModel));
  }

  return {
    applied: true,
    detail: cloudyModel ? `${field} (${cloudyModel})` : field,
  };
}

export async function applyMacroCastSightline(
  k: Extract<MacroStepKind, { type: 'cast_sightline' }>,
  deps: MacroReplayDeps,
  signal?: AbortSignal,
): Promise<MacroReplayStepResult> {
  if (!isPlainRecord(k)) {
    return { applied: false, detail: 'Invalid cast_sightline step payload' };
  }
  if (signal?.aborted) {
    return { applied: false, detail: 'Cancelled' };
  }

  const objectId = ownNonEmptyString(k, 'object_id');
  if (objectId) {
    const targetObj = deps.findReplayObject(objectId);
    if (!targetObj) {
      return { applied: false, detail: `Object "${objectId}" not found` };
    }
    const ok = await deps.selectAndAwaitObject(targetObj, signal);
    if (!ok || signal?.aborted) {
      return {
        applied: false,
        detail: signal?.aborted ? 'Cancelled' : `Object "${objectId}" failed to load`,
      };
    }
  }

  const st = deps.getState();
  const obj = st?.activeObject;
  const rawToKpc = obj ? deps.unitToKpcFactor(obj.unit) : Number.NaN;
  const rawHalfBox =
    obj &&
    typeof obj.boxSize === 'number' &&
    Number.isFinite(obj.boxSize) &&
    obj.boxSize > 0 &&
    Number.isFinite(rawToKpc) &&
    rawToKpc > 0
      ? obj.boxSize * 0.5 * rawToKpc
      : Number.NaN;
  const halfBoxKpc = Number.isFinite(rawHalfBox) && rawHalfBox > 1e-3 ? rawHalfBox : 1e-3;

  const impactKpc = ownFiniteNum(k, 'impact_kpc');
  const azimuthDeg = ownFiniteNum(k, 'azimuth_deg');
  const inclinationDeg = ownFiniteNum(k, 'inclination_deg');
  const rayPatch: Partial<StudioState['ray']> = {};
  if (impactKpc !== undefined) {
    rayPatch.impactB = Math.max(0, Math.min(0.95, impactKpc / halfBoxKpc));
  }
  if (azimuthDeg !== undefined) {
    rayPatch.azimuthDeg = azimuthDeg;
  }
  if (inclinationDeg !== undefined) {
    rayPatch.inclinationDeg = inclinationDeg;
  }
  if (Object.keys(rayPatch).length > 0) {
    deps.updateRay(rayPatch);
  }

  const spectraPatch: Partial<SpectraControls> = {};
  const resolvingPower = ownFiniteNum(k, 'resolving_power');
  if (resolvingPower !== undefined && resolvingPower > 0) {
    spectraPatch.rUV = resolvingPower;
  }
  spectraPatch.estimator = ownProp(k, 'estimator') === 'nearest_cell' ? 'nearest_cell' : undefined;
  const rawLsf = ownProp(k, 'lsf');
  if (rawLsf === undefined || rawLsf === null) {
    spectraPatch.uvLsf = undefined;
  } else if (typeof rawLsf === 'string' && VALID_UV_LSFS.has(rawLsf)) {
    spectraPatch.uvLsf = rawLsf as NonNullable<SpectraControls['uvLsf']>;
  }
  const snr = ownFiniteNum(k, 'snr');
  if (snr !== undefined && snr > 0) {
    spectraPatch.snr = snr;
  }
  // A step recorded without a value replays with the default.
  spectraPatch.bTurbKms = ownFiniteNum(k, 'b_turb_kms') ?? DEFAULT_B_TURB_KMS;
  deps.updateSpectraControls(spectraPatch);

  const cloudyModel = ownNonEmptyString(k, 'cloudy_model');
  if (cloudyModel) {
    deps.setCloudyModel(normalizeCloudyModelId(cloudyModel));
  }
  const ion = ownNonEmptyString(k, 'ion');
  if (ion && !FORBIDDEN_KEYS.has(ion)) {
    deps.setSelectedIon?.(ion);
  }
  if (signal?.aborted) {
    return { applied: false, detail: 'Cancelled' };
  }
  await deps.castRay();
  return signal?.aborted ? { applied: false, detail: 'Cancelled' } : { applied: true };
}

export async function applyMacroLabOrExportStep(
  k: MacroStepKind,
  deps: MacroReplayDeps,
  signal?: AbortSignal,
): Promise<MacroReplayStepResult> {
  if (!isPlainRecord(k)) {
    return { applied: false, detail: 'Invalid macro step payload' };
  }
  if (signal?.aborted) return { applied: false, detail: 'Cancelled' };

  const stepType = ownProp(k, 'type');
  if (typeof stepType !== 'string' || FORBIDDEN_KEYS.has(stepType)) {
    return { applied: false, detail: `Unsupported lab/export step: ${formatStepTypeLabel(stepType)}` };
  }

  const ensureObject = async (objectId?: string | null): Promise<MacroReplayStepResult | null> => {
    if (!objectId) return null;
    const ok = await deps.selectAndAwaitObject(deps.findReplayObject(objectId), signal);
    if (!ok || signal?.aborted) {
      return {
        applied: false,
        detail: signal?.aborted ? 'Cancelled' : `Object "${objectId}" unavailable`,
      };
    }
    return null;
  };

  switch (stepType) {
    case 'fit_voigt_multiplet': {
      const ion = ownNonEmptyString(k, 'ion');
      const components = ownFiniteNum(k, 'components');
      const vMinKms = ownFiniteNum(k, 'v_min_kms');
      const vMaxKms = ownFiniteNum(k, 'v_max_kms');
      const resolvingPower = ownFiniteNum(k, 'resolving_power');
      const snr = ownFiniteNum(k, 'snr');
      const tiedKinematics = ownBoolean(k, 'tied_kinematics');
      if (
        !ion ||
        FORBIDDEN_KEYS.has(ion) ||
        components === undefined ||
        components < 1 ||
        vMinKms === undefined ||
        vMaxKms === undefined ||
        resolvingPower === undefined ||
        resolvingPower <= 0 ||
        snr === undefined ||
        snr <= 0 ||
        tiedKinematics === undefined
      ) {
        return { applied: false, detail: 'Invalid fit_voigt_multiplet parameters' };
      }
      const velWin = Math.max(Math.abs(vMinKms), Math.abs(vMaxKms));
      deps.updateSpectraControls({
        rUV: resolvingPower,
        snr,
        ...(Number.isFinite(velWin) && velWin > 0 ? { velWindow: velWin } : {}),
      });
      deps.setSelectedIon?.(ion);
      await deps.openVoigtLabWithParams({
        ion,
        components,
        vMinKms,
        vMaxKms,
        resolvingPower,
        tiedKinematics,
      });
      return signal?.aborted
        ? { applied: false, detail: 'Cancelled' }
        : { applied: true, detail: `${ion} (${components} comp)` };
    }
    case 'compute_galaxy_props': {
      const objectId = ownOptionalString(k, 'object_id');
      const h2Model = ownOptionalString(k, 'h2_model');
      const computeKs = ownBoolean(k, 'compute_ks');
      if (!objectId.ok || !h2Model.ok || computeKs === undefined) {
        return { applied: false, detail: 'Invalid compute_galaxy_props parameters' };
      }
      const err = await ensureObject(objectId.value?.trim() || null);
      if (err) return err;
      await deps.openDiskIsmWithParams({
        h2Model: h2Model.value,
        computeKs,
      });
      return signal?.aborted
        ? { applied: false, detail: 'Cancelled' }
        : { applied: true, detail: `H2=${h2Model.value ?? 'BR06'}` };
    }
    case 'run_bayesian_absorber': {
      const ion = ownNonEmptyString(k, 'ion');
      const logNPrior = ownFinitePair(k, 'log_n_prior');
      const logTPrior = ownFinitePair(k, 'log_t_prior');
      const nWalkers = ownFiniteNum(k, 'n_walkers');
      const nSteps = ownFiniteNum(k, 'n_steps');
      const cloudyModel = ownOptionalString(k, 'cloudy_model');
      if (
        !ion ||
        FORBIDDEN_KEYS.has(ion) ||
        !logNPrior ||
        !logTPrior ||
        nWalkers === undefined ||
        nWalkers < 1 ||
        nSteps === undefined ||
        nSteps < 1 ||
        !cloudyModel.ok
      ) {
        return { applied: false, detail: 'Invalid run_bayesian_absorber parameters' };
      }
      await deps.openBayesianWithParams({
        ion,
        logNPrior,
        logTPrior,
        nWalkers,
        nSteps,
        cloudyModel: cloudyModel.value,
      });
      return signal?.aborted
        ? { applied: false, detail: 'Cancelled' }
        : { applied: true, detail: `${ion} (${nWalkers}x${nSteps})` };
    }
    case 'run_outflow_analysis': {
      const objectId = ownOptionalString(k, 'object_id');
      const rShellKpc = ownFiniteNum(k, 'r_shell_kpc');
      const vCutKms = ownFiniteNum(k, 'v_cut_kms');
      const phases = ownStringArray(k, 'phases', true);
      if (
        !objectId.ok ||
        rShellKpc === undefined ||
        rShellKpc <= 0 ||
        vCutKms === undefined ||
        !phases.ok
      ) {
        return { applied: false, detail: 'Invalid run_outflow_analysis parameters' };
      }
      const err = await ensureObject(objectId.value?.trim() || null);
      if (err) return err;
      await deps.openOutflowsWithParams({
        rShellKpc,
        vCutKms,
        phases: phases.value,
      });
      return signal?.aborted
        ? { applied: false, detail: 'Cancelled' }
        : { applied: true, detail: `r=${rShellKpc} kpc, v>${vCutKms}` };
    }
    case 'run_dm_halo_fit': {
      const objectId = ownOptionalString(k, 'object_id');
      const profileModel = ownNonEmptyString(k, 'profile_model');
      const rMaxKpc = ownFiniteNum(k, 'r_max_kpc');
      if (
        !objectId.ok ||
        !profileModel ||
        FORBIDDEN_KEYS.has(profileModel) ||
        rMaxKpc === undefined ||
        rMaxKpc <= 0
      ) {
        return { applied: false, detail: 'Invalid run_dm_halo_fit parameters' };
      }
      const err = await ensureObject(objectId.value?.trim() || null);
      if (err) return err;
      await deps.openDmHaloWithParams({
        profileModel,
        rMaxKpc,
      });
      return signal?.aborted
        ? { applied: false, detail: 'Cancelled' }
        : { applied: true, detail: `${profileModel} (r<=${rMaxKpc} kpc)` };
    }
    case 'run_igm_p1d': {
      const redshift = ownFiniteNum(k, 'redshift');
      const nSkewers = ownFiniteNum(k, 'n_skewers');
      const kMinSKm = ownFiniteNum(k, 'k_min_s_km');
      const kMaxSKm = ownFiniteNum(k, 'k_max_s_km');
      if (
        redshift === undefined ||
        nSkewers === undefined ||
        nSkewers < 1 ||
        kMinSKm === undefined ||
        kMaxSKm === undefined
      ) {
        return { applied: false, detail: 'Invalid run_igm_p1d parameters' };
      }
      await deps.openIgmP1dWithParams({
        redshift,
        nSkewers,
        kMinSKm,
        kMaxSKm,
      });
      return signal?.aborted
        ? { applied: false, detail: 'Cancelled' }
        : { applied: true, detail: `z=${redshift.toFixed(2)}, ${nSkewers} skewers` };
    }
    case 'run_mhd_topology': {
      const objectId = ownOptionalString(k, 'object_id');
      const field = ownNonEmptyString(k, 'field');
      const gridSize = ownFiniteNum(k, 'grid_size');
      const computeRm = ownBoolean(k, 'compute_rm');
      if (
        !objectId.ok ||
        !field ||
        FORBIDDEN_KEYS.has(field) ||
        gridSize === undefined ||
        gridSize < 1 ||
        computeRm === undefined
      ) {
        return { applied: false, detail: 'Invalid run_mhd_topology parameters' };
      }
      const err = await ensureObject(objectId.value?.trim() || null);
      if (err) return err;
      await deps.openMhdWithParams({
        field,
        gridSize,
        computeRm,
      });
      return signal?.aborted
        ? { applied: false, detail: 'Cancelled' }
        : { applied: true, detail: `${field} (${gridSize}^3)` };
    }
    case 'export_fits': {
      const kind = ownNonEmptyString(k, 'kind');
      const outputPath = ownNonEmptyString(k, 'output_path');
      const field = ownOptionalString(k, 'field');
      if (!kind || !outputPath || hasControlChars(outputPath) || !field.ok) {
        return { applied: false, detail: 'Invalid export_fits parameters' };
      }
      await deps.openFitsExportWithParams({
        kind,
        outputPath,
        field: field.value,
      });
      return signal?.aborted
        ? { applied: false, detail: 'Cancelled' }
        : { applied: true, detail: outputPath };
    }
    case 'export_votable': {
      const kind = ownNonEmptyString(k, 'kind');
      const outputPath = ownNonEmptyString(k, 'output_path');
      const broadcastSamp = ownBoolean(k, 'broadcast_samp');
      if (!kind || !outputPath || hasControlChars(outputPath) || broadcastSamp === undefined) {
        return { applied: false, detail: 'Invalid export_votable parameters' };
      }
      await deps.openVoInteropWithParams({
        kind,
        outputPath,
        broadcastSamp,
      });
      return signal?.aborted
        ? { applied: false, detail: 'Cancelled' }
        : { applied: true, detail: outputPath };
    }
    case 'generate_bibtex': {
      const suite = ownNonEmptyString(k, 'suite');
      const scale = ownNonEmptyString(k, 'scale');
      const cloudyModel = ownNonEmptyString(k, 'cloudy_model');
      const activeOverlays = ownStringArray(k, 'active_overlays', true);
      if (!suite || !scale || !cloudyModel || !activeOverlays.ok) {
        return { applied: false, detail: 'Invalid generate_bibtex parameters' };
      }
      await deps.openProjectBibtexWithParams({
        suite,
        scale,
        cloudyModel,
        activeOverlays: activeOverlays.value,
      });
      return signal?.aborted
        ? { applied: false, detail: 'Cancelled' }
        : { applied: true, detail: `${suite}, ${cloudyModel}` };
    }
    default:
      return { applied: false, detail: `Unsupported lab/export step: ${formatStepTypeLabel(stepType)}` };
  }
}
