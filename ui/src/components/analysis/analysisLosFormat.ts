/**
 * Pure LOS (line-of-sight) & 3D-profile formatting, range computation,
 * Doppler ray profile downsampling, toolbar metadata formatting, and
 * velocity-highlight payload helpers extracted from AnalysisView.
 */

import { formatPhysicalLength, getPhysicalRayBounds } from '../../api/client';
import type { AnalysisIonKey, CosmicObject, PhaseParcelPoint } from '../../types';
import { safeFixed } from '../../utils/safeFormat';
import type {
  AnalysisSubMode,
  AnalysisViewUpdate,
  LosProfileSample,
  LosVelocityHighlightDetail,
} from './analysisTypes';

export interface DopplerRayParcel {
  s_frac: number;
  v_los_kms: number;
  log_nh: number;
  log_t?: number;
  weight: number;
}

export interface DopplerRayProfilePayload {
  parcels: DopplerRayParcel[];
  sightlineId: string | null;
  source: 'salsa-los' | 'hosted-los';
  vMaxKms: number;
}

export interface LosPathBounds {
  sMin: number;
  sMax: number;
}

export interface LosStateAxisRanges {
  nhMin: number;
  nhMax: number;
  tMin: number;
  tMax: number;
}

export interface LosVelocityBounds {
  vMin: number;
  vMax: number;
  vLim: number;
}

export interface LosToolbarMetaView {
  isSalsa: boolean;
  sourceText: string;
  rayMetaText: string;
  rayMetaTipTitle: string | null;
  rayMetaTip: string | null;
  countPillText: string | null;
}

export interface LosVelocityHighlightResult {
  sig: string;
  detail: LosVelocityHighlightDetail;
  eventDetail: LosVelocityHighlightDetail & { s: number | undefined; velWindow: number };
}

export interface PhaseVelocityHighlightResult {
  sig: string;
  eventDetail: {
    vLosKms: number;
    v_kms: number;
    active: true;
    ion: AnalysisIonKey;
    source: 'phase-diagram';
    logT: number;
    logNh: number;
    logZ: number;
  };
}

function safeRoundedNum(v: unknown, digits: number, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(digits)) : fallback;
}

/** Compute path-length [sMin, sMax] bounds in kpc from LOS samples or fallback object ray bounds. */
export function computeLosPathBounds(
  samples: readonly LosProfileSample[],
  obj?: CosmicObject | null,
): LosPathBounds {
  if (samples.length >= 2) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of samples) {
      if (s.s_kpc < lo) lo = s.s_kpc;
      if (s.s_kpc > hi) hi = s.s_kpc;
    }
    if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo + 1e-6) {
      return { sMin: lo, sMax: hi };
    }
  }
  if (obj) {
    const bounds = getPhysicalRayBounds(obj);
    const halfKpc = Math.max(0.05, bounds.halfBox * bounds.toKpc * 1.05);
    return { sMin: -halfKpc, sMax: halfKpc };
  }
  return { sMin: -200, sMax: 200 };
}

/** Auto-scale log10(n_H) and log10(T) axis ranges for the 1D LOS gas state panel. */
export function computeLosStateAxisRanges(
  samples: readonly LosProfileSample[],
): LosStateAxisRanges {
  let dataNhMin = Infinity;
  let dataNhMax = -Infinity;
  let dataTMin = Infinity;
  let dataTMax = -Infinity;
  for (const pt of samples) {
    if (pt.log_nh < dataNhMin) dataNhMin = pt.log_nh;
    if (pt.log_nh > dataNhMax) dataNhMax = pt.log_nh;
    if (pt.log_t < dataTMin) dataTMin = pt.log_t;
    if (pt.log_t > dataTMax) dataTMax = pt.log_t;
  }
  if (!Number.isFinite(dataNhMin) || !Number.isFinite(dataNhMax)) {
    dataNhMin = -5.5;
    dataNhMax = -1.5;
  }
  if (!Number.isFinite(dataTMin) || !Number.isFinite(dataTMax)) {
    dataTMin = 3.8;
    dataTMax = 6.8;
  }

  let nhMin = Math.floor((dataNhMin - 0.35) * 2) / 2;
  let nhMax = Math.ceil((dataNhMax + 0.45) * 2) / 2;
  if (nhMax - nhMin < 2.2) {
    const mid = (nhMin + nhMax) * 0.5;
    nhMin = Math.floor((mid - 1.2) * 2) / 2;
    nhMax = Math.ceil((mid + 1.2) * 2) / 2;
  }

  // Keep 10^4 K and 10^5.5 K reference bands visible when physically relevant
  let tMin = Math.min(3.75, Math.floor((dataTMin - 0.25) * 2) / 2);
  let tMax = Math.max(6.2, Math.ceil((dataTMax + 0.35) * 2) / 2);
  if (tMax - tMin < 2.4) {
    const mid = (tMin + tMax) * 0.5;
    tMin = Math.floor((mid - 1.3) * 2) / 2;
    tMax = Math.ceil((mid + 1.3) * 2) / 2;
  }

  return { nhMin, nhMax, tMin, tMax };
}

/** Compute symmetric velocity bounds around v = 0 km/s for the 1D LOS kinematics panel. */
export function computeLosVelocityBounds(
  samples: readonly LosProfileSample[],
  velWindow: number,
): LosVelocityBounds {
  let maxAbsV = 0;
  for (const pt of samples) {
    const av = Math.abs(pt.v_los_kms);
    if (av > maxAbsV) maxAbsV = av;
  }
  const minWindow = Math.min(220, Math.max(80, velWindow * 0.45));
  const rawVLim = Math.max(minWindow, maxAbsV * 1.18);
  const vStep = rawVLim > 400 ? 100 : rawVLim > 180 ? 50 : 25;
  const vLim = Math.ceil(rawVLim / vStep) * vStep;
  return { vMin: -vLim, vMax: vLim, vLim };
}

/**
 * Downsample a 1D LOS profile into normalized 3D Doppler-ray parcels,
 * preserving cloud peaks and high-density cells.
 */
export function buildDopplerRayProfilePayload(
  samples: readonly LosProfileSample[],
  sightlineId: string | null,
  losFromSalsa: boolean,
  maxPoints = 128,
): DopplerRayProfilePayload | null {
  if (!samples || samples.length < 2) return null;
  const sMin = samples[0].s_kpc;
  const sMax = samples[samples.length - 1].s_kpc;
  const sSpan = Math.max(1e-6, sMax - sMin);

  let maxLogNh = -99;
  for (let i = 0; i < samples.length; i++) {
    if (Number.isFinite(samples[i].log_nh) && samples[i].log_nh > maxLogNh) {
      maxLogNh = samples[i].log_nh;
    }
  }
  const floorLogNh = Math.max(-7.0, maxLogNh - 3.2);
  const denom = Math.max(0.45, maxLogNh - floorLogNh);

  const step = samples.length > maxPoints ? Math.ceil(samples.length / maxPoints) : 1;
  const parcels: DopplerRayParcel[] = [];

  for (let i = 0; i < samples.length; i += step) {
    let pick = samples[i];
    if (step > 1) {
      const end = Math.min(samples.length, i + step);
      for (let j = i + 1; j < end; j++) {
        if (samples[j].isCloudPeak || samples[j].log_nh > pick.log_nh) {
          pick = samples[j];
        }
      }
    }
    const rawSFrac = Number.isFinite(pick.s_kpc) ? (pick.s_kpc - sMin) / sSpan : 0;
    const sFrac = Number.isFinite(rawSFrac) ? Math.max(0, Math.min(1, rawSFrac)) : 0;
    const rawRelNh = Number.isFinite(pick.log_nh) ? (pick.log_nh - floorLogNh) / denom : 0;
    const relNh = Number.isFinite(rawRelNh) ? Math.max(0, Math.min(1, rawRelNh)) : 0;
    const weight = Math.max(0, Math.min(1, Math.pow(relNh, 1.35) + (pick.isCloudPeak ? 0.14 : 0)));
    parcels.push({
      s_frac: safeRoundedNum(sFrac, 4),
      v_los_kms: safeRoundedNum(pick.v_los_kms, 2),
      log_nh: safeRoundedNum(pick.log_nh, 3),
      ...(Number.isFinite(pick.log_t) ? { log_t: Number(pick.log_t.toFixed(3)) } : {}),
      weight: safeRoundedNum(weight, 4),
    });
  }

  const last = samples[samples.length - 1];
  if (parcels.length > 0 && parcels[parcels.length - 1].s_frac < 0.995) {
    const rawRelNh = Number.isFinite(last.log_nh) ? (last.log_nh - floorLogNh) / denom : 0;
    const relNh = Number.isFinite(rawRelNh) ? Math.max(0, Math.min(1, rawRelNh)) : 0;
    const weight = Math.max(0, Math.min(1, Math.pow(relNh, 1.35) + (last.isCloudPeak ? 0.14 : 0)));
    parcels.push({
      s_frac: 1,
      v_los_kms: safeRoundedNum(last.v_los_kms, 2),
      log_nh: safeRoundedNum(last.log_nh, 3),
      ...(Number.isFinite(last.log_t) ? { log_t: Number(last.log_t.toFixed(3)) } : {}),
      weight: safeRoundedNum(weight, 4),
    });
  }

  return {
    parcels,
    sightlineId,
    source: losFromSalsa ? 'salsa-los' : 'hosted-los',
    vMaxKms: 250,
  };
}

/** Build a stable deduplication signature for a Doppler ray profile emission. */
export function buildDopplerProfileSignature(profile: DopplerRayProfilePayload): string {
  const p = profile.parcels;
  const mid = p[p.length >> 1];
  return `${profile.sightlineId ?? 'custom'}|${profile.source}|${p.length}|${p[0].v_los_kms}|${mid.v_los_kms}|${p[p.length - 1].v_los_kms}`;
}

/** Format the 2-line LOS hover tooltip with non-finite guards. */
export function formatLosHoverTooltip(sample: LosProfileSample): string {
  const sOk = typeof sample.s_kpc === 'number' && Number.isFinite(sample.s_kpc);
  const sSign = sOk && sample.s_kpc >= 0 ? '+' : '';
  const sFmt = !sOk
    ? '\u2014'
    : Math.abs(sample.s_kpc) < 1 && Math.abs(sample.s_kpc) > 0
      ? sample.s_kpc.toFixed(2)
      : sample.s_kpc.toFixed(1);
  const zOk = typeof sample.log_z === 'number' && Number.isFinite(sample.log_z);
  const zSign = zOk && sample.log_z >= 0 ? '+' : '';
  const vOk = typeof sample.v_los_kms === 'number' && Number.isFinite(sample.v_los_kms);
  const vSign = vOk && sample.v_los_kms > 0 ? '+' : '';
  const vFmt = vOk ? `${vSign}${Math.round(sample.v_los_kms)}` : '\u2014';
  const cloudTag = sample.ionTag ? ` [${sample.ionTag}]` : '';
  return `s=${sSign}${sFmt} kpc  v=${vFmt} km/s${cloudTag}\nlog nH=${safeFixed(sample.log_nh, 2)}  log T=${safeFixed(sample.log_t, 2)}  log Z=${zSign}${safeFixed(sample.log_z, 2)}`;
}

/** Build the closest-approach `s = 0 (b = ...)` annotation label for LOS gas-state plots. */
export function formatLosClosestApproachTag(
  obj: CosmicObject,
  impactBFrac: number,
  hostedBKpc?: number | null,
): string {
  const bounds = getPhysicalRayBounds(obj);
  const bPhys =
    typeof hostedBKpc === 'number' && Number.isFinite(hostedBKpc) && bounds.toKpc > 0
      ? hostedBKpc / bounds.toKpc
      : Math.max(0, Math.min(bounds.maxImpact, impactBFrac * bounds.halfBox));
  return `s = 0 (b = ${formatPhysicalLength(bPhys, bounds.unit, true)})`;
}

/** Format LOS toolbar source badge, ray metadata pill, and count pill text. */
export function formatLosToolbarMeta(opts: {
  update: AnalysisViewUpdate | null;
  losFromSalsa: boolean;
  analysisMode: AnalysisSubMode;
  losSampleCount: number;
  radialPointCount: number;
  hasActiveCatalog: boolean;
  radialIsEstimated: boolean;
  localSurveyMeta: { nRays: number; elapsedMs: number } | null;
  localSurveyObjectId: string | null;
}): LosToolbarMetaView {
  const {
    update: u,
    losFromSalsa: isSalsa,
    analysisMode,
    losSampleCount,
    radialPointCount,
    hasActiveCatalog,
    radialIsEstimated,
    localSurveyMeta,
    localSurveyObjectId,
  } = opts;

  const sourceText = isSalsa ? 'SALSA Voronoi LOS Trace' : 'Multiphase Sightline Profile';

  let rayMetaText = '';
  let rayMetaTipTitle: string | null = null;
  let rayMetaTip: string | null = null;

  if (u) {
    const obj = u.state.activeObject;
    const bounds = getPhysicalRayBounds(obj);
    const bPhys = Math.max(0, Math.min(bounds.maxImpact, u.state.ray.impactB * bounds.halfBox));
    const bKpc =
      u.activeHosted && Number.isFinite(u.activeHosted.bKpc)
        ? u.activeHosted.bKpc
        : bPhys * bounds.toKpc;
    const bLabel =
      bounds.unit === 'kpc'
        ? `b = ${bKpc >= 100 ? Math.round(bKpc) : bKpc.toFixed(1)} kpc`
        : `b = ${formatPhysicalLength(bPhys, bounds.unit, true)}`;
    rayMetaText = bLabel;
    rayMetaTipTitle = u.activeHosted?.sid ? `Sightline ${u.activeHosted.sid}` : 'Active Sightline';
    rayMetaTip = bLabel;
  }

  let countPillText: string | null = null;
  if (analysisMode === 'los') {
    countPillText = isSalsa ? `${losSampleCount} Voronoi cells` : `${losSampleCount} LOS samples`;
  } else if (radialPointCount > 0) {
    if (hasActiveCatalog) {
      if (localSurveyMeta && u && localSurveyObjectId === u.state.activeObject.id) {
        const ms = localSurveyMeta.elapsedMs;
        const timeStr = ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)}s`;
        countPillText = `${localSurveyMeta.nRays} SALSA rays (${timeStr})`;
      } else {
        const suffix = radialIsEstimated ? ' (CLOUDY est.)' : '';
        countPillText = `${radialPointCount} sightlines${suffix}`;
      }
    } else {
      const nMulti = Math.max(0, radialPointCount - 1);
      countPillText = `${nMulti} multi-ray samples`;
    }
  }

  return {
    isSalsa,
    sourceText,
    rayMetaText,
    rayMetaTipTitle,
    rayMetaTip,
    countPillText,
  };
}

/** Build the velocity-highlight payload and dedup signature when hovering a 1D LOS sample. */
export function buildLosVelocityHighlight(
  sample: LosProfileSample,
  bounds: LosPathBounds,
  velWindow: number,
): LosVelocityHighlightResult {
  const sVal = typeof sample.s_kpc === 'number' && Number.isFinite(sample.s_kpc) ? sample.s_kpc : 0;
  const rawT = (sVal - bounds.sMin) / Math.max(1e-9, bounds.sMax - bounds.sMin);
  const tNorm = Number.isFinite(rawT) ? Math.max(0, Math.min(1, rawT)) : 0;
  const vRounded = safeRoundedNum(sample.v_los_kms, 2);
  const sig = `${safeFixed(sample.s_kpc, 2)}|${safeFixed(vRounded, 1)}|${safeFixed(tNorm, 3)}|${velWindow}`;

  const detail: LosVelocityHighlightDetail = {
    active: true,
    v_kms: vRounded,
    s_kpc: safeRoundedNum(sample.s_kpc, 3),
    t: safeRoundedNum(tNorm, 4),
    ion:
      sample.ionTag ??
      `LOS s=${typeof sample.s_kpc === 'number' && Number.isFinite(sample.s_kpc) ? `${sample.s_kpc >= 0 ? '+' : ''}${sample.s_kpc.toFixed(1)}` : '\u2014'} kpc`,
    log_nh: safeRoundedNum(sample.log_nh, 3),
    log_t: safeRoundedNum(sample.log_t, 3),
    log_z: safeRoundedNum(sample.log_z, 3),
  };

  return {
    sig,
    detail,
    eventDetail: {
      ...detail,
      s: detail.t,
      velWindow,
    },
  };
}

/** Build the velocity-highlight payload and dedup signature when hovering a 3D phase parcel. */
export function buildPhaseVelocityHighlight(
  parcel: PhaseParcelPoint,
  selectedIon: AnalysisIonKey,
): PhaseVelocityHighlightResult {
  const vLosKms = Number.isFinite(parcel.vLosKms) ? Number(parcel.vLosKms.toFixed(2)) : 0;
  const sig = `${vLosKms}|${selectedIon}|${parcel.logT.toFixed(2)}|${parcel.logNh.toFixed(2)}`;
  return {
    sig,
    eventDetail: {
      vLosKms,
      v_kms: vLosKms,
      active: true,
      ion: selectedIon,
      source: 'phase-diagram',
      logT: Number(parcel.logT.toFixed(2)),
      logNh: Number(parcel.logNh.toFixed(2)),
      logZ: Number(parcel.logZ.toFixed(2)),
    },
  };
}
