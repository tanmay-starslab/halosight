/**
 * Pure series builders for AnalysisView. Every point comes from the catalogue or from the ray on screen.
 *
 * All functions are deterministic, DOM-free, and side-effect free.
 */
import {
  getPhysicalRayBounds,
  unitToKpcFactor,
  type HostedCatalog,
  type HostedSightlineEntry,
} from '../../api/client';
import type { PinnedComparisonRef } from '../../state/comparison';
import type {
  AnalysisIonKey,
  CosmicObject,
  IonSpectrum,
  RadialSightlinePoint,
} from '../../types';

export interface AnalysisLosSample {
  s_kpc: number;
  log_nh: number;
  log_t: number;
  log_z: number;
  v_los_kms: number;
  dl_kpc?: number;
  ionTag?: string;
  isCloudPeak?: boolean;
}

export interface AnalysisIonIonPoint {
  pt: RadialSightlinePoint;
  logNX: number;
  logNY: number;
  logRatio: number;
}

export interface DopplerRayProfile {
  parcels: Array<{ s_frac: number; v_los_kms: number; log_nh: number; log_t?: number; weight: number }>;
  sightlineId: string | null;
  source: string;
  vMaxKms: number;
}

export interface RayGeometryInput {
  impactB: number;
  azimuthDeg: number;
  inclinationDeg: number;
}

export function getActiveSpectrumLogN(
  spectra: ReadonlyArray<IonSpectrum>,
  ionKey: AnalysisIonKey,
  ionId?: string,
): number | null {
  const match = spectra.find(
    (s) =>
      (ionId !== undefined && s.ionId === ionId) ||
      s.ionId.startsWith(`${ionKey}_`) ||
      s.label.split(' ')[0] === ionKey,
  );
  if (match && Number.isFinite(match.logNTotal) && match.logNTotal > 0) {
    return match.logNTotal;
  }
  return null;
}

/** Downsample and normalize 1D line-of-sight samples into a Doppler ray profile payload. */
export function buildDopplerRayProfile(
  samples: ReadonlyArray<AnalysisLosSample>,
  sightlineId: string | null,
  fromSalsa: boolean,
): DopplerRayProfile | null {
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

  const maxPoints = 128;
  const step = samples.length > maxPoints ? Math.ceil(samples.length / maxPoints) : 1;
  const parcels: DopplerRayProfile['parcels'] = [];

  const safeNum = (v: unknown, digits: number, fallback = 0): number =>
    typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(digits)) : fallback;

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
      s_frac: safeNum(sFrac, 4),
      v_los_kms: safeNum(pick.v_los_kms, 2),
      log_nh: safeNum(pick.log_nh, 3),
      ...(Number.isFinite(pick.log_t) ? { log_t: Number(pick.log_t.toFixed(3)) } : {}),
      weight: safeNum(weight, 4),
    });
  }

  const last = samples[samples.length - 1];
  if (parcels.length > 0 && parcels[parcels.length - 1].s_frac < 0.995) {
    const rawRelNh = Number.isFinite(last.log_nh) ? (last.log_nh - floorLogNh) / denom : 0;
    const relNh = Number.isFinite(rawRelNh) ? Math.max(0, Math.min(1, rawRelNh)) : 0;
    const weight = Math.max(0, Math.min(1, Math.pow(relNh, 1.35) + (last.isCloudPeak ? 0.14 : 0)));
    parcels.push({
      s_frac: 1,
      v_los_kms: safeNum(last.v_los_kms, 2),
      log_nh: safeNum(last.log_nh, 3),
      ...(Number.isFinite(last.log_t) ? { log_t: Number(last.log_t.toFixed(3)) } : {}),
      weight: safeNum(weight, 4),
    });
  }

  return {
    parcels,
    sightlineId,
    source: fromSalsa ? 'salsa-los' : 'hosted-los',
    vMaxKms: 250,
  };
}

/** Build radial sightline points from either a hosted catalog or calibrated multi-ray fallback. */
export function buildRadialPointsSeries(params: {
  activeObject: CosmicObject;
  ray: RayGeometryInput;
  ionKey: AnalysisIonKey;
  activeSid: string | null;
  activeCatalog: HostedCatalog | null;
  activeSpectrumLogN: number | null;
  deriveAzimuthDeg: (entry: HostedSightlineEntry) => number;
  orientationToIncDeg: (orientation: string | undefined) => number;
}): { points: RadialSightlinePoint[]; fromCatalog: boolean } {
  const {
    activeObject: obj,
    ray,
    ionKey,
    activeSid,
    activeCatalog,
    activeSpectrumLogN,
    deriveAzimuthDeg,
    orientationToIncDeg,
  } = params;
  const bounds = getPhysicalRayBounds(obj);
  const toKpc = unitToKpcFactor(bounds.unit);

  if (activeCatalog && activeCatalog.entries.length > 0) {
    const pts: RadialSightlinePoint[] = [];

    for (let i = 0; i < activeCatalog.entries.length; i++) {
      const entry = activeCatalog.entries[i];
      const bKpc = Number.isFinite(entry.b_kpc) ? Math.max(0, entry.b_kpc) : 0;
      const bPhys = toKpc > 0 ? bKpc / toKpc : bKpc;
      const directLogN = entry.logN?.[ionKey] ?? entry.logN_aod?.[ionKey];
      const logN: number | null =
        typeof directLogN === 'number' && Number.isFinite(directLogN) && directLogN > 0
          ? directLogN
          : null;
      if (logN === null || !Number.isFinite(logN)) continue;

      const az = deriveAzimuthDeg(entry);
      const inc =
        typeof entry.inclination_deg === 'number' && Number.isFinite(entry.inclination_deg)
          ? entry.inclination_deg
          : orientationToIncDeg(entry.orientation);
      const nComp = entry.ions?.[ionKey]?.n_comp ?? entry.n_fit?.[ionKey] ?? 0;

      pts.push({
        id: entry.id,
        index: i,
        bPhys,
        bKpc,
        logN,
        azimuthDeg: az,
        inclinationDeg: inc,
        orientation: entry.orientation || 'random',
        isActive: activeSid !== null && entry.id === activeSid,
        isStarred: Boolean(entry.star || entry.showcase),
        nComp: Number.isFinite(nComp) ? nComp : 0,
      });
    }

    if (!pts.some((p) => p.isActive) && activeSpectrumLogN !== null) {
      const bPhys = Math.max(0, Math.min(bounds.maxImpact, ray.impactB * bounds.halfBox));
      pts.push({
        id: 'custom-ray',
        index: -1,
        bPhys,
        bKpc: bPhys * toKpc,
        logN: activeSpectrumLogN,
        azimuthDeg: ray.azimuthDeg,
        inclinationDeg: ray.inclinationDeg,
        orientation: 'custom',
        isActive: true,
        isStarred: false,
        nComp: 0,
      });
    }

    return {
      points: pts,
      fromCatalog: true,
    };
  }

  // Without a catalogue the one real point is the ray on screen.
  if (activeSpectrumLogN === null) return { points: [], fromCatalog: false };
  const bPhys = Math.max(0, Math.min(bounds.maxImpact, ray.impactB * bounds.halfBox));
  return {
    points: [
      {
        id: 'active-ray',
        index: 0,
        bPhys,
        bKpc: bPhys * toKpc,
        logN: activeSpectrumLogN,
        azimuthDeg: ray.azimuthDeg,
        inclinationDeg: ray.inclinationDeg,
        orientation: 'active',
        isActive: true,
        isStarred: true,
        nComp: 0,
      },
    ],
    fromCatalog: false,
  };
}

/** Build ion-ion diagnostic point pairs from either a hosted catalog or correlated multi-ray fallback. */
export function buildIonIonPointsSeries(params: {
  activeObject: CosmicObject;
  ray: RayGeometryInput;
  ionX: AnalysisIonKey;
  ionY: AnalysisIonKey;
  activeSid: string | null;
  activeCatalog: HostedCatalog | null;
  radialPoints: ReadonlyArray<RadialSightlinePoint>;
  activeSpectrumLogNX: number | null;
  activeSpectrumLogNY: number | null;
  deriveAzimuthDeg: (entry: HostedSightlineEntry) => number;
  orientationToIncDeg: (orientation: string | undefined) => number;
}): AnalysisIonIonPoint[] {
  const {
    activeObject: obj,
    ray,
    ionX,
    ionY,
    activeSid,
    activeCatalog,
    radialPoints,
    activeSpectrumLogNX,
    activeSpectrumLogNY,
    deriveAzimuthDeg,
    orientationToIncDeg,
  } = params;
  const bounds = getPhysicalRayBounds(obj);
  const toKpc = unitToKpcFactor(bounds.unit);

  if (activeCatalog && activeCatalog.entries.length > 0) {
    const out: AnalysisIonIonPoint[] = [];
    for (let i = 0; i < activeCatalog.entries.length; i++) {
      const entry = activeCatalog.entries[i];
      const bKpc = Number.isFinite(entry.b_kpc) ? Math.max(0, entry.b_kpc) : 0;
      const bPhys = toKpc > 0 ? bKpc / toKpc : bKpc;

      const directY = entry.logN?.[ionY] ?? entry.logN_aod?.[ionY];
      const logNY: number | null =
        typeof directY === 'number' && Number.isFinite(directY) && directY > 0 ? directY : null;

      const directX = entry.logN?.[ionX] ?? entry.logN_aod?.[ionX];
      const logNX: number | null =
        typeof directX === 'number' && Number.isFinite(directX) && directX > 0 ? directX : null;

      if (logNX === null || logNY === null || !Number.isFinite(logNX) || !Number.isFinite(logNY)) continue;

      const az = deriveAzimuthDeg(entry);
      const inc =
        typeof entry.inclination_deg === 'number' && Number.isFinite(entry.inclination_deg)
          ? entry.inclination_deg
          : orientationToIncDeg(entry.orientation);
      const nComp = entry.ions?.[ionY]?.n_comp ?? entry.n_fit?.[ionY] ?? 0;

      const pt: RadialSightlinePoint = {
        id: entry.id,
        index: i,
        bPhys,
        bKpc,
        logN: logNY,
        azimuthDeg: az,
        inclinationDeg: inc,
        orientation: entry.orientation || 'random',
        isActive: activeSid !== null && entry.id === activeSid,
        isStarred: Boolean(entry.star || entry.showcase),
        nComp: Number.isFinite(nComp) ? nComp : 0,
      };

      out.push({
        pt,
        logNX,
        logNY,
        logRatio: logNY - logNX,
      });
    }

    if (!out.some((item) => item.pt.isActive) && activeSpectrumLogNY !== null && activeSpectrumLogNX !== null) {
      const bPhys = Math.max(0, Math.min(bounds.maxImpact, ray.impactB * bounds.halfBox));
      const pt: RadialSightlinePoint = {
        id: 'custom-ray',
        index: -1,
        bPhys,
        bKpc: bPhys * toKpc,
        logN: activeSpectrumLogNY,
        azimuthDeg: ray.azimuthDeg,
        inclinationDeg: ray.inclinationDeg,
        orientation: 'custom',
        isActive: true,
        isStarred: false,
        nComp: 0,
      };
      out.push({
        pt,
        logNX: activeSpectrumLogNX,
        logNY: activeSpectrumLogNY,
        logRatio: activeSpectrumLogNY - activeSpectrumLogNX,
      });
    }

    return out;
  }

  const pt = radialPoints.find((p) => p.isActive);
  if (!pt || activeSpectrumLogNX === null || activeSpectrumLogNY === null) return [];
  return [{ pt, logNX: activeSpectrumLogNX, logNY: activeSpectrumLogNY, logRatio: activeSpectrumLogNY - activeSpectrumLogNX }];
}

/** Build radial sightline points for a pinned comparison reference in the target object's length units. */
export function buildRefRadialPoints(
  ref: PinnedComparisonRef,
  ionKey: AnalysisIonKey,
  targetUnit: CosmicObject['unit'],
  orientationToIncDeg: (orientation: string | undefined) => number,
): RadialSightlinePoint[] {
  const toKpc = unitToKpcFactor(targetUnit);
  if (ref.catalog.length > 0) {
    const pts: RadialSightlinePoint[] = [];
    for (let i = 0; i < ref.catalog.length; i++) {
      const entry = ref.catalog[i];
      const bKpc = Number.isFinite(entry.b_kpc) ? Math.max(0, entry.b_kpc) : 0;
      const bPhys = toKpc > 0 ? bKpc / toKpc : bKpc;
      const directLogN = entry.logN?.[ionKey] ?? entry.logN_aod?.[ionKey];
      const logN: number | null =
        typeof directLogN === 'number' && Number.isFinite(directLogN) && directLogN > 0
          ? directLogN
          : null;
      if (logN === null || !Number.isFinite(logN)) continue;

      pts.push({
        id: entry.id,
        index: i,
        bPhys,
        bKpc,
        logN,
        azimuthDeg: Number.isFinite(entry.azimuth_deg) ? Number(entry.azimuth_deg) : 0,
        inclinationDeg:
          typeof entry.inclination_deg === 'number' && Number.isFinite(entry.inclination_deg)
            ? entry.inclination_deg
            : orientationToIncDeg(entry.orientation),
        orientation: entry.orientation || 'random',
        isActive: false,
        isStarred: Boolean(entry.star || entry.showcase),
        nComp: entry.ions?.[ionKey]?.n_comp ?? entry.n_fit?.[ionKey] ?? 0,
      });
    }
    return pts;
  }

  if (ref.fallbackRadial && ref.fallbackRadial.ion === ionKey && ref.fallbackRadial.points.length > 0) {
    return ref.fallbackRadial.points
      .filter((p) => p.id !== 'custom-ray' && p.id !== 'active-ray')
      .map((p) => ({
        ...p,
        bPhys: toKpc > 0 ? p.bKpc / toKpc : p.bKpc,
        isActive: false,
      }));
  }

  return [];
}
