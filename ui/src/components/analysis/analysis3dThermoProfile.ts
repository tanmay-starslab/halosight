import { castLineFor } from '../../lib/customRays';
import { DEFAULT_B_TURB_KMS } from '../../data/catalog';
import { defaultRayLengthKpc, getPhysicalRayBounds, type HostedCatalog } from '../../api/client';
import type { PhaseParcelPoint } from '../../types';
import { normalizeLosProfileSamples } from './analysisStats';
import type {
  AnalysisPalette,
  AnalysisViewUpdate,
  CloudyModelId,
  LosProfileSample,
  RawRayCellSample,
} from './analysisTypes';

export interface RayCastGeometry {
  originKpc: [number, number, number];
  rayDir: [number, number, number];
  rayLengthKpc: number;
  halfLenKpc: number;
}

export interface RayCastGeometryInput {
  update: AnalysisViewUpdate;
  optimisticSid: string | null;
  localSurveyCatalog: HostedCatalog | null;
  localSurveyObjectId: string | null;
}

export interface RayCastRequestPayload {
  ray: {
    origin_kpc: [number, number, number];
    direction: [number, number, number];
    length_kpc: number;
    num_samples: number;
  };
  model: CloudyModelId;
  synthesis: {
    v_min_kms: number;
    v_max_kms: number;
    num_pixels: number;
    b_turb_kms: number;
    resolving_power: number;
    snr: number;
    noise_seed: number;
    run_voigt_fit: boolean;
  };
  include_samples: true;
  include_flux_true: false;
  include_flux_lsf: false;
}

export interface ParsedRustRayThermodynamics {
  phaseParcels: PhaseParcelPoint[];
  losSamples: LosProfileSample[];
}

export interface LosTemperatureReferenceBand {
  lo: number;
  hi: number;
  mid: number;
  label: string;
  fill: string;
  stroke: string;
  text: string;
}

export interface LosStateHeaderLayoutInput {
  losFromSalsa: boolean;
  plotX: number;
  rightEdge: number;
  legendW: number;
  measureTitleWidth: (title: string) => number;
}

export interface LosStateHeaderLayout {
  chosenTitle: string;
  showLegend: boolean;
}

/**
 * Build a deterministic cache signature for a 3D ray thermodynamic sample request.
 */
export function buildRaySampleSignature(u: AnalysisViewUpdate): string {
  const r = u.state.ray;
  return [
    u.state.engineMode,
    u.state.activeObject.id,
    u.activeHosted?.sid ?? '',
    r.impactB.toFixed(4),
    Math.round(r.azimuthDeg),
    Math.round(r.inclinationDeg),
  ].join('|');
}

/**
 * Compute 3D ray origin, unit direction, and path length in kpc from studio ray angles
 * and impact parameter, honoring exact p0 -> p1 endpoints when a local survey sightline matches.
 */
export function computeRayCastGeometry(input: RayCastGeometryInput): RayCastGeometry {
  const { update, optimisticSid, localSurveyCatalog, localSurveyObjectId } = input;
  const { activeObject: obj, ray } = update.state;
  const phi = (ray.azimuthDeg * Math.PI) / 180;
  const theta = (ray.inclinationDeg * Math.PI) / 180;
  const dx = Math.sin(theta) * Math.cos(phi);
  const dy = Math.cos(theta);
  const dz = Math.sin(theta) * Math.sin(phi);
  const rx = Math.abs(dy) > 0.9 ? 1 : 0;
  const ry = Math.abs(dy) > 0.9 ? 0 : 1;
  let px = -dz * ry;
  let py = dz * rx;
  let pz = dx * ry - dy * rx;
  const plen = Math.hypot(px, py, pz) || 1;
  px /= plen;
  py /= plen;
  pz /= plen;

  const bounds = getPhysicalRayBounds(obj);
  const halfBoxKpc = bounds.halfBox * bounds.toKpc;
  const bKpc = Math.max(0, Math.min(0.95, ray.impactB)) * halfBoxKpc;
  const halfLenKpc = 0.5 * defaultRayLengthKpc(obj);
  let originKpc: [number, number, number] = [
    px * bKpc - dx * halfLenKpc,
    py * bKpc - dy * halfLenKpc,
    pz * bKpc - dz * halfLenKpc,
  ];
  let rayDir: [number, number, number] = [dx, dy, dz];
  let rayLengthKpc = halfLenKpc * 2;

  const activeSid = optimisticSid ?? update.activeHosted?.sid ?? null;
  if (activeSid && localSurveyCatalog && localSurveyObjectId === obj.id) {
    const surveyMatch = localSurveyCatalog.entries.find((e) => e.id === activeSid);
    if (
      surveyMatch &&
      Array.isArray(surveyMatch.p0) &&
      Array.isArray(surveyMatch.p1) &&
      surveyMatch.p0.length === 3 &&
      surveyMatch.p1.length === 3
    ) {
      const vx = surveyMatch.p1[0] - surveyMatch.p0[0];
      const vy = surveyMatch.p1[1] - surveyMatch.p0[1];
      const vz = surveyMatch.p1[2] - surveyMatch.p0[2];
      const vlen = Math.hypot(vx, vy, vz);
      if (Number.isFinite(vlen) && vlen > 1e-6) {
        originKpc = [surveyMatch.p0[0], surveyMatch.p0[1], surveyMatch.p0[2]];
        rayDir = [vx / vlen, vy / vlen, vz / vlen];
        rayLengthKpc = vlen;
      }
    }
  }

  const line = activeSid ? null : castLineFor(obj.id, ray);
  if (line) {
    const v = line.p1.map((x, i) => x - line.p0[i]);
    const len = Math.hypot(...v);
    if (len > 1e-6) {
      originKpc = [...line.p0];
      rayDir = [v[0] / len, v[1] / len, v[2] / len];
      rayLengthKpc = len;
    }
  }

  return { originKpc, rayDir, rayLengthKpc, halfLenKpc };
}

/**
 * Construct the JSON request payload for POST /api/ray/cast.
 */
export function buildRayCastRequestPayload(
  geometry: RayCastGeometry,
  cloudyModel: CloudyModelId,
  spectraControls: AnalysisViewUpdate['state']['spectraControls'],
): RayCastRequestPayload {
  return {
    ray: {
      origin_kpc: geometry.originKpc,
      direction: geometry.rayDir,
      length_kpc: geometry.rayLengthKpc,
      num_samples: 256,
    },
    model: cloudyModel,
    ...(spectraControls.estimator ? { estimator: spectraControls.estimator } : {}),
    synthesis: {
      v_min_kms: -spectraControls.velWindow,
      v_max_kms: spectraControls.velWindow,
      num_pixels: 61,
      b_turb_kms: spectraControls.bTurbKms ?? DEFAULT_B_TURB_KMS,
      resolving_power: spectraControls.rUV,
      snr: spectraControls.snr,
      noise_seed: 42,
      run_voigt_fit: false,
    },
    include_samples: true,
    include_flux_true: false,
    include_flux_lsf: false,
  };
}

/**
 * Parse raw Rust 3D ray cell samples and optional explicit LOS profile into
 * thermodynamic phase parcels and path-ordered 1D LOS profile samples.
 */
export function parseRustRayThermodynamicSamples(
  rawSamples: RawRayCellSample[] | undefined,
  halfLenKpc: number,
  explicitLosProfile:
    | Array<{
        s_kpc: number;
        log_nh: number;
        log_t: number;
        log_z: number;
        v_los_kms: number;
      }>
    | undefined,
): ParsedRustRayThermodynamics {
  const parsedPhase: PhaseParcelPoint[] = [];
  const parsedLosFromSamples: LosProfileSample[] = [];

  if (Array.isArray(rawSamples) && rawSamples.length > 0) {
    const totalN = rawSamples.length;
    for (let idx = 0; idx < totalN; idx++) {
      const s = rawSamples[idx];
      const nh = Number(s.nh_cm3);
      const temp = Number(s.temp_k);
      const hasLinear = nh > 0 && temp > 0 && Number.isFinite(nh) && Number.isFinite(temp);
      const logNh = hasLinear
        ? Math.log10(nh)
        : Number.isFinite(Number(s.log_nh))
          ? Number(s.log_nh)
          : NaN;
      const logT = hasLinear
        ? Math.log10(temp)
        : Number.isFinite(Number(s.log_t))
          ? Number(s.log_t)
          : NaN;
      if (!Number.isFinite(logNh) || !Number.isFinite(logT)) continue;

      const zRaw = Number(s.z_zsun);
      const logZ =
        Number.isFinite(Number(s.log_z))
          ? Math.max(-3.0, Math.min(0.8, Number(s.log_z)))
          : Number.isFinite(zRaw) && zRaw > 0
            ? Math.max(-3.0, Math.min(0.8, Math.log10(zRaw)))
            : -1.0;
      const dlKpc = Number.isFinite(Number(s.dl_kpc)) ? Math.max(1e-4, Number(s.dl_kpc)) : 0.5;
      const vLosKms = Number.isFinite(Number(s.v_los_kms)) ? Number(s.v_los_kms) : 0;
      const rawS = Number(s.s_kpc);
      const sCentered = Number.isFinite(rawS)
        ? rawS - halfLenKpc
        : -halfLenKpc + (idx / Math.max(1, totalN - 1)) * (halfLenKpc * 2);

      parsedPhase.push({
        logNh,
        logT,
        logZ,
        dlKpc,
        vLosKms,
        weight: Math.min(1, Math.max(0.15, Math.log10(dlKpc + 1) * 0.7)),
      });
      parsedLosFromSamples.push({
        s_kpc: sCentered,
        log_nh: logNh,
        log_t: logT,
        log_z: logZ,
        v_los_kms: vLosKms,
        dl_kpc: dlKpc,
      });
    }
  }

  const explicitLos = normalizeLosProfileSamples(explicitLosProfile);
  const losSamples =
    explicitLos.length > 0
      ? explicitLos
      : parsedLosFromSamples.sort((a, b) => a.s_kpc - b.s_kpc);

  return { phaseParcels: parsedPhase, losSamples };
}

/**
 * Return the Cool (10^4 K) and Warm-Hot (10^5.5 K) horizontal thermodynamic reference bands
 * drawn on the 1D Gas State sightline profile plot.
 */
export function getLosTemperatureReferenceBands(
  pal: Pick<
    AnalysisPalette,
    | 'losCoolBandFill'
    | 'losCoolBandStroke'
    | 'losCoolBandText'
    | 'losWarmBandFill'
    | 'losWarmBandStroke'
    | 'losWarmBandText'
  >,
): LosTemperatureReferenceBand[] {
  return [
    {
      lo: 3.85,
      hi: 4.22,
      mid: 4.0,
      label: '10⁴ K Cool',
      fill: pal.losCoolBandFill,
      stroke: pal.losCoolBandStroke,
      text: pal.losCoolBandText,
    },
    {
      lo: 5.32,
      hi: 5.68,
      mid: 5.5,
      label: '10⁵.⁵ K Warm–Hot',
      fill: pal.losWarmBandFill,
      stroke: pal.losWarmBandStroke,
      text: pal.losWarmBandText,
    },
  ];
}

/**
 * Choose the longest non-overlapping title and legend visibility for the 1D Gas State card header.
 */
export function resolveLosStateHeaderLayout(
  input: LosStateHeaderLayoutInput,
): LosStateHeaderLayout {
  const { losFromSalsa, plotX, rightEdge, legendW, measureTitleWidth } = input;
  const srcLabel = losFromSalsa ? 'Simulation LOS Trace' : 'Multiphase Sightline Profile';
  const fullTitle = `1D Gas State — ${srcLabel}`;
  const midTitle = `1D Gas State — ${losFromSalsa ? 'Simulation Trace' : 'Multiphase Profile'}`;
  const shortTitle = '1D Sightline Gas State';

  for (const cand of [fullTitle, midTitle, shortTitle]) {
    const tw = measureTitleWidth(cand);
    if (plotX + tw + 14 + legendW <= rightEdge) {
      return { chosenTitle: cand, showLegend: true };
    }
  }

  const chosenTitle =
    plotX + measureTitleWidth(midTitle) + 8 <= rightEdge ? midTitle : shortTitle;
  return { chosenTitle, showLegend: false };
}
