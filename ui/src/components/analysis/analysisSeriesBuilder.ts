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

export interface AnalysisIonIonPoint {
  pt: RadialSightlinePoint;
  logNX: number;
  logNY: number;
  logRatio: number;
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
