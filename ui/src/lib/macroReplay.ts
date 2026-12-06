import { normalizeCloudyModelId } from '../components/analysis/analysisIonRatioDiagnostic';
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

export function applyMacroSetCamera(
  k: Extract<MacroStepKind, { type: 'set_camera' }>,
  deps: MacroReplayDeps,
): MacroReplayStepResult {
  if (typeof k.preset === 'string' && VALID_CAMERA_PRESETS.has(k.preset)) {
    deps.setCameraPreset(k.preset as CameraPreset);
  }

  const projRaw = typeof k.projection === 'string' ? k.projection.trim().toLowerCase() : '';
  const projMode: ProjectionMode | undefined =
    projRaw === 'ortho' || projRaw === 'orthographic'
      ? 'ortho'
      : projRaw === 'persp' || projRaw === 'perspective'
        ? 'persp'
        : undefined;
  const fov = typeof k.fov_deg === 'number' && Number.isFinite(k.fov_deg) ? k.fov_deg : undefined;

  if (projMode) {
    deps.setProjection(projMode, fov);
  } else if (fov !== undefined) {
    deps.setFov(fov);
  }

  if (typeof k.azimuth_deg === 'number' || typeof k.elevation_deg === 'number') {
    deps.updateRay({
      ...(typeof k.azimuth_deg === 'number' && Number.isFinite(k.azimuth_deg)
        ? { azimuthDeg: k.azimuth_deg }
        : {}),
      ...(typeof k.elevation_deg === 'number' && Number.isFinite(k.elevation_deg)
        ? { inclinationDeg: 90 - k.elevation_deg }
        : {}),
    });
  }

  if (typeof k.distance_kpc === 'number' && Number.isFinite(k.distance_kpc) && k.distance_kpc > 0) {
    const st = deps.getState();
    const toKpc = Math.max(1e-6, deps.unitToKpcFactor(st.activeObject.unit));
    const currentDistKpc = Math.max(1e-3, st.zoomHalfExtent * 2 * toKpc);
    const zoomFactor = Math.max(0.14, Math.min(9.0, k.distance_kpc / currentDistKpc));
    if (Math.abs(zoomFactor - 1.0) > 1e-3) {
      deps.stepCamera({ kind: 'zoom', factor: zoomFactor });
    }
    deps.patchStore({
      zoomHalfExtent: Math.max(1e-3, (k.distance_kpc * 0.5) / toKpc),
    });
  }

  const details: string[] = [];
  if (k.preset) details.push(k.preset);
  if (projMode) details.push(projMode);
  if (fov !== undefined) details.push(`fov=${fov.toFixed(0)} deg`);
  if (typeof k.distance_kpc === 'number' && Number.isFinite(k.distance_kpc)) {
    details.push(`d=${k.distance_kpc.toFixed(0)} kpc`);
  }
  return { applied: true, ...(details.length > 0 ? { detail: details.join(' | ') } : {}) };
}

export function applyMacroSetRendering(
  k: Extract<MacroStepKind, { type: 'set_rendering' }>,
  deps: MacroReplayDeps,
): MacroReplayStepResult {
  const st = deps.getState();
  const renderMode: RenderMode =
    k.render_mode === 'absorption' ||
    k.render_mode === 'emission' ||
    k.render_mode === 'volume' ||
    k.render_mode === 'slice'
      ? k.render_mode
      : st.renderMode;

  deps.patchStore({
    renderMode,
    activeField: k.field as FieldId,
    ...(k.emission_line ? { activeEmissionLine: k.emission_line as EmissionLineId } : {}),
  });

  if (k.colormap || typeof k.density_gain === 'number' || typeof k.gamma === 'number') {
    deps.updateTransfer({
      ...(k.colormap ? { colormap: k.colormap as ColormapId } : {}),
      ...(typeof k.density_gain === 'number' && Number.isFinite(k.density_gain)
        ? { densityGain: k.density_gain }
        : {}),
      ...(typeof k.gamma === 'number' && Number.isFinite(k.gamma) ? { gamma: k.gamma } : {}),
    });
  }

  if (typeof k.cloudy_model === 'string' && k.cloudy_model.trim()) {
    deps.setCloudyModel(normalizeCloudyModelId(k.cloudy_model));
  }

  return {
    applied: true,
    detail: k.cloudy_model ? `${k.field} (${k.cloudy_model})` : k.field,
  };
}

export async function applyMacroCastSightline(
  k: Extract<MacroStepKind, { type: 'cast_sightline' }>,
  deps: MacroReplayDeps,
  signal?: AbortSignal,
): Promise<MacroReplayStepResult> {
  if (k.object_id) {
    const targetObj = deps.findReplayObject(k.object_id);
    if (!targetObj) {
      return { applied: false, detail: `Object "${k.object_id}" not found` };
    }
    const ok = await deps.selectAndAwaitObject(targetObj, signal);
    if (!ok) {
      return {
        applied: false,
        detail: signal?.aborted ? 'Cancelled' : `Object "${k.object_id}" failed to load`,
      };
    }
  }
  const obj = deps.getState().activeObject;
  const halfBoxKpc = Math.max(1e-3, obj.boxSize * 0.5 * deps.unitToKpcFactor(obj.unit));
  const impactB = Number.isFinite(k.impact_kpc)
    ? Math.max(0, Math.min(0.95, k.impact_kpc / halfBoxKpc))
    : deps.getState().ray.impactB;
  deps.updateRay({
    impactB,
    azimuthDeg: k.azimuth_deg,
    inclinationDeg: k.inclination_deg,
  });
  deps.updateSpectraControls({
    rUV: k.resolving_power,
    uvLsf: k.lsf ?? undefined,
    snr: k.snr,
  });
  if (typeof k.cloudy_model === 'string' && k.cloudy_model.trim()) {
    deps.setCloudyModel(normalizeCloudyModelId(k.cloudy_model));
  }
  if (k.ion) {
    deps.setSelectedIon?.(k.ion);
  }
  await deps.castRay();
  return { applied: !signal?.aborted };
}

export async function applyMacroLabOrExportStep(
  k: MacroStepKind,
  deps: MacroReplayDeps,
  signal?: AbortSignal,
): Promise<MacroReplayStepResult> {
  if (signal?.aborted) return { applied: false, detail: 'Cancelled' };

  const ensureObject = async (objectId?: string | null): Promise<MacroReplayStepResult | null> => {
    if (!objectId) return null;
    const ok = await deps.selectAndAwaitObject(deps.findReplayObject(objectId), signal);
    if (!ok) {
      return {
        applied: false,
        detail: signal?.aborted ? 'Cancelled' : `Object "${objectId}" unavailable`,
      };
    }
    return null;
  };

  switch (k.type) {
    case 'fit_voigt_multiplet': {
      const velWin = Math.max(Math.abs(k.v_min_kms), Math.abs(k.v_max_kms));
      deps.updateSpectraControls({
        rUV: k.resolving_power,
        snr: k.snr,
        ...(Number.isFinite(velWin) && velWin > 0 ? { velWindow: velWin } : {}),
      });
      if (k.ion) deps.setSelectedIon?.(k.ion);
      await deps.openVoigtLabWithParams({
        ion: k.ion,
        components: k.components,
        vMinKms: k.v_min_kms,
        vMaxKms: k.v_max_kms,
        resolvingPower: k.resolving_power,
        tiedKinematics: k.tied_kinematics,
      });
      return { applied: true, detail: `${k.ion} (${k.components} comp)` };
    }
    case 'compute_galaxy_props': {
      const err = await ensureObject(k.object_id);
      if (err) return err;
      await deps.openDiskIsmWithParams({
        h2Model: k.h2_model,
        computeKs: k.compute_ks,
      });
      return { applied: true, detail: `H2=${k.h2_model ?? 'BR06'}` };
    }
    case 'run_bayesian_absorber': {
      await deps.openBayesianWithParams({
        ion: k.ion,
        logNPrior: k.log_n_prior,
        logTPrior: k.log_t_prior,
        nWalkers: k.n_walkers,
        nSteps: k.n_steps,
        cloudyModel: k.cloudy_model,
      });
      return { applied: true, detail: `${k.ion} (${k.n_walkers}x${k.n_steps})` };
    }
    case 'run_outflow_analysis': {
      const err = await ensureObject(k.object_id);
      if (err) return err;
      await deps.openOutflowsWithParams({
        rShellKpc: k.r_shell_kpc,
        vCutKms: k.v_cut_kms,
        phases: k.phases,
      });
      return { applied: true, detail: `r=${k.r_shell_kpc} kpc | v>${k.v_cut_kms}` };
    }
    case 'run_dm_halo_fit': {
      const err = await ensureObject(k.object_id);
      if (err) return err;
      await deps.openDmHaloWithParams({
        profileModel: k.profile_model,
        rMaxKpc: k.r_max_kpc,
      });
      return { applied: true, detail: `${k.profile_model} (r<=${k.r_max_kpc} kpc)` };
    }
    case 'run_igm_p1d': {
      await deps.openIgmP1dWithParams({
        redshift: k.redshift,
        nSkewers: k.n_skewers,
        kMinSKm: k.k_min_s_km,
        kMaxSKm: k.k_max_s_km,
      });
      return { applied: true, detail: `z=${k.redshift.toFixed(2)} | ${k.n_skewers} skewers` };
    }
    case 'run_mhd_topology': {
      const err = await ensureObject(k.object_id);
      if (err) return err;
      await deps.openMhdWithParams({
        field: k.field,
        gridSize: k.grid_size,
        computeRm: k.compute_rm,
      });
      return { applied: true, detail: `${k.field} (${k.grid_size}^3)` };
    }
    case 'export_fits': {
      await deps.openFitsExportWithParams({
        kind: k.kind,
        outputPath: k.output_path,
        field: k.field,
      });
      return { applied: true, detail: k.output_path };
    }
    case 'export_votable': {
      await deps.openVoInteropWithParams({
        kind: k.kind,
        outputPath: k.output_path,
        broadcastSamp: k.broadcast_samp,
      });
      return { applied: true, detail: k.output_path };
    }
    case 'generate_bibtex': {
      await deps.openProjectBibtexWithParams({
        suite: k.suite,
        scale: k.scale,
        cloudyModel: k.cloudy_model,
        activeOverlays: k.active_overlays,
      });
      return { applied: true, detail: `${k.suite} | ${k.cloudy_model}` };
    }
    default:
      return { applied: false, detail: `Unsupported lab/export step: ${k.type}` };
  }
}
