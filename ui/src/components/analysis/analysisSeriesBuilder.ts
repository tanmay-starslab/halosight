/**
 * Pure series builders and multiphase sightline synthesizers extracted from
 * AnalysisView (Wave-74C Part 2).
 *
 * All functions are deterministic, DOM-free, and side-effect free.
 */
import {
  getPhysicalRayBounds,
  unitToKpcFactor,
  type HostedCatalog,
  type HostedSightlineEntry,
  type HostedSightlineMeta,
} from '../../api/client';
import type { PinnedComparisonRef } from '../../state/comparison';
import type {
  AnalysisIonKey,
  CosmicObject,
  IonSpectrum,
  PhaseParcelPoint,
  RadialSightlinePoint,
  ScaleId,
} from '../../types';
import { hashSeed } from '../../utils/sharedHelpers';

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
  isEstimatedX: boolean;
  isEstimatedY: boolean;
}

export interface DopplerRayProfile {
  parcels: Array<{ s_frac: number; v_los_kms: number; log_nh: number; log_t?: number; weight: number }>;
  sightlineId: string | null;
  source: string;
  vMaxKms: number;
}

export interface FallbackIonParams {
  baseLogN0: number;
  scaleOffset: number;
  slope: number;
  sigma: number;
}

export interface RayGeometryInput {
  impactB: number;
  azimuthDeg: number;
  inclinationDeg: number;
}

export interface IonOptionMeta {
  key: AnalysisIonKey;
  ionId: string;
  logTpeak: number;
}

function seriesMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seriesBoxMuller(rng: () => number): number {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** Return the physically calibrated fallback radial-decline parameters for an ion & scale. */
export function getFallbackIonParams(
  ionKey: AnalysisIonKey,
  scale: ScaleId,
  logTpeak: number,
): FallbackIonParams {
  const baseLogN0 =
    ionKey === 'HI'
      ? 18.8
      : ionKey === 'MgII' || ionKey === 'SiII'
        ? 14.9
        : ionKey === 'SiIII'
          ? 14.5
          : ionKey === 'CIV'
            ? 14.6
            : ionKey === 'OVI'
              ? 14.9
              : ionKey === 'NeVIII'
                ? 14.2
                : ionKey === 'OVII'
                  ? 16.0
                  : ionKey === 'OVIII'
                    ? 15.7
                    : 15.1;
  const scaleOffset =
    scale === 'ISM'
      ? 0.65
      : scale === 'ICM'
        ? logTpeak >= 6.0
          ? 0.95
          : -0.75
        : scale === 'IGM'
          ? -0.85
          : 0;
  const slope =
    ionKey === 'HI' ? 3.8 : logTpeak < 4.7 ? 2.6 : logTpeak < 5.7 ? 1.55 : 1.05;
  const sigma = ionKey === 'HI' ? 0.72 : logTpeak < 4.7 ? 0.52 : 0.34;
  return { baseLogN0, scaleOffset, slope, sigma };
}

/** Resolve the total log10 column density for `ionKey` from the active sightline's spectra. */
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

/** Synthesize a deterministic 220-point multiphase 1D line-of-sight profile anchored to Voigt components. */
export function buildSynthesizedLosProfile(params: {
  activeObject: CosmicObject;
  ray: RayGeometryInput;
  activeHosted: HostedSightlineMeta | null | undefined;
  spectra: ReadonlyArray<IonSpectrum>;
  catalogR200Kpc: number | null | undefined;
  ionMetaById: ReadonlyMap<string, { logTpeak?: number }>;
}): AnalysisLosSample[] {
  const { activeObject: obj, ray, activeHosted, spectra, catalogR200Kpc, ionMetaById } = params;
  const bounds = getPhysicalRayBounds(obj);
  const toKpc = unitToKpcFactor(bounds.unit);
  const halfBoxKpc = Math.max(0.01, bounds.halfBox * toKpc);
  const bKpc =
    activeHosted && Number.isFinite(activeHosted.bKpc)
      ? Math.max(0, activeHosted.bKpc)
      : Math.max(0, ray.impactB * halfBoxKpc);
  const r200Kpc =
    (catalogR200Kpc && catalogR200Kpc > 0 ? catalogR200Kpc : null) ??
    (obj.r200c && obj.r200c > 0 ? obj.r200c : halfBoxKpc);
  const rRayKpc = Math.max(halfBoxKpc * 1.05, bKpc * 1.35, 0.02);
  const bNorm = Math.max(0.02, Math.min(2.0, bKpc / Math.max(1e-4, r200Kpc)));

  const seedStr = `${obj.id}|${activeHosted?.sid ?? 'custom'}|${bKpc.toFixed(2)}|${Math.round(ray.azimuthDeg)}|${Math.round(ray.inclinationDeg)}|los-v1`;
  const rng = seriesMulberry32(hashSeed(seedStr));

  const baseLogP =
    obj.scale === 'ISM'
      ? 3.85 - 0.65 * bNorm
      : obj.scale === 'ICM'
        ? 4.45 - 1.35 * Math.min(1.4, bNorm)
        : obj.scale === 'IGM'
          ? 0.45 - 0.45 * Math.min(1.4, bNorm)
          : 2.35 - 1.25 * Math.min(1.4, bNorm);

  const baseLogTvir =
    obj.scale === 'ISM'
      ? 5.35
      : obj.scale === 'ICM'
        ? 7.55
        : obj.scale === 'IGM'
          ? 5.65
          : obj.m200c && obj.m200c > 0
            ? Math.max(5.55, Math.min(7.25, 6.08 + 0.64 * (Math.log10(obj.m200c) - 12.0)))
            : 6.12;

  const vScale =
    obj.scale === 'ICM' ? 420 : obj.scale === 'ISM' ? 28 : obj.scale === 'IGM' ? 120 : 145;
  const radVelAmp = (rng() > 0.45 ? -1 : 1) * (0.28 + rng() * 0.34) * vScale;
  const rotShearAmp = (rng() - 0.5) * 0.45 * vScale;
  const turbPhase1 = rng() * Math.PI * 2;
  const turbPhase2 = rng() * Math.PI * 2;
  const turbPhase3 = rng() * Math.PI * 2;

  interface CloudStruct {
    sCenter: number;
    sigmaS: number;
    targetLogNh: number;
    targetLogT: number;
    targetLogZ: number;
    vCenter: number;
    weight: number;
    ionTag: string;
  }

  const rawClouds: Array<{
    vCenter: number;
    logN: number;
    bDoppler: number;
    logTpeak: number;
    ionShort: string;
    priority: number;
  }> = [];

  for (const spec of spectra) {
    if (!(spec.logNTotal > 10.8) && spec.components.length === 0) continue;
    const meta = ionMetaById.get(spec.ionId);
    const logTpeak = meta?.logTpeak ?? 5.0;
    const ionShort = spec.label.split(' ')[0];
    const comps =
      spec.components.length > 0
        ? spec.components.slice(0, 5)
        : [{ vCenter: 0, logN: spec.logNTotal, bDoppler: 24 }];
    for (const comp of comps) {
      if (!(comp.logN > 10.6)) continue;
      const priority = comp.logN + (logTpeak <= 4.5 ? 1.5 : logTpeak <= 5.6 ? 0.9 : 0.2);
      rawClouds.push({
        vCenter: comp.vCenter,
        logN: comp.logN,
        bDoppler: comp.bDoppler,
        logTpeak,
        ionShort,
        priority,
      });
    }
  }

  rawClouds.sort((a, b) => b.priority - a.priority);

  const clouds: CloudStruct[] = [];
  for (const rc of rawClouds) {
    if (clouds.length >= 9) break;
    const isDup = clouds.some(
      (existing) =>
        Math.abs(existing.vCenter - rc.vCenter) < 18 &&
        Math.abs(existing.targetLogT - rc.logTpeak) < 0.45,
    );
    if (isDup) continue;

    const cRng = seriesMulberry32(
      hashSeed(`${seedStr}|${rc.ionShort}|${rc.vCenter.toFixed(1)}|${rc.logN.toFixed(2)}`),
    );
    const vFrac = Math.max(-0.78, Math.min(0.78, rc.vCenter / Math.max(80, vScale * 1.45)));
    const radialSpread = 0.22 + cRng() * 0.52;
    const sFrac = Math.max(
      -0.84,
      Math.min(0.84, vFrac * 0.55 + (cRng() * 2 - 1) * radialSpread * 0.65),
    );
    const sCenter = sFrac * rRayKpc;

    const isCool = rc.logTpeak <= 4.55;
    const isWarm = rc.logTpeak > 4.55 && rc.logTpeak <= 5.65;
    const sigmaFrac = isCool
      ? 0.026 + cRng() * 0.022
      : isWarm
        ? 0.048 + cRng() * 0.036
        : 0.085 + cRng() * 0.055;
    const sigmaS = sigmaFrac * rRayKpc;

    const bFactor = Math.max(
      -0.22,
      Math.min(0.28, Math.log10(Math.max(8, rc.bDoppler) / 26) * 0.4),
    );
    const targetLogT = Math.max(3.75, Math.min(7.8, rc.logTpeak + bFactor));
    const r3dCloud = Math.hypot(bKpc, sCenter);
    const xCloud = Math.max(0.08, r3dCloud / Math.max(1e-4, r200Kpc));
    const localLogP = baseLogP - 0.85 * Math.log10(Math.max(0.18, xCloud / Math.max(0.12, bNorm)));
    const colBoost = Math.max(-0.25, Math.min(0.85, (rc.logN - 13.8) * 0.16));
    const targetLogNh = Math.max(
      -6.2,
      Math.min(1.8, localLogP - targetLogT + colBoost + (isCool ? 0.35 : 0.1)),
    );
    const metalBoost = rc.ionShort === 'HI' ? -0.15 : 0.32;
    const targetLogZ = Math.max(
      -2.4,
      Math.min(0.32, -0.35 - 0.5 * Math.min(1.5, xCloud) + metalBoost + (cRng() - 0.5) * 0.25),
    );

    clouds.push({
      sCenter,
      sigmaS,
      targetLogNh,
      targetLogT,
      targetLogZ,
      vCenter: rc.vCenter,
      weight: Math.max(0.55, Math.min(0.98, 0.62 + (rc.logN - 12.0) * 0.07)),
      ionTag: `${rc.ionShort} (logN ${rc.logN.toFixed(1)})`,
    });
  }

  const nPts = 220;
  const samples: AnalysisLosSample[] = [];
  for (let i = 0; i < nPts; i++) {
    const uFrac = i / (nPts - 1);
    const sNorm = uFrac * 2 - 1;
    const sKpc = sNorm * rRayKpc;
    const r3d = Math.hypot(bKpc, sKpc);
    const xR = Math.max(0.05, r3d / Math.max(1e-4, r200Kpc));

    const coreTerm = Math.log10(1 + (xR / 0.22) * (xR / 0.22));
    const nhScaleZero =
      obj.scale === 'ISM'
        ? -0.85
        : obj.scale === 'ICM'
          ? -2.35
          : obj.scale === 'IGM'
            ? -4.85
            : -3.15;
    const nhSlope = obj.scale === 'ICM' ? 1.15 : obj.scale === 'ISM' ? 0.95 : 1.35;
    const turb =
      0.11 * Math.sin(sNorm * 7.5 + turbPhase1) +
      0.065 * Math.sin(sNorm * 16.3 + turbPhase2) +
      0.035 * Math.cos(sNorm * 29.1 + turbPhase3);

    let logNh = nhScaleZero - nhSlope * coreTerm + turb * 1.15;
    let logT = baseLogTvir - 0.28 * Math.log10(Math.max(0.18, xR)) - turb * 0.55;
    let logZ = -0.42 - 0.78 * Math.min(1.65, xR) + turb * 0.65;

    const radProj = sKpc / Math.max(1e-4, r3d);
    let vLos =
      radVelAmp * radProj * Math.min(1.0, 0.35 + 0.65 * Math.exp(-xR * 0.35)) +
      rotShearAmp * Math.exp(-xR * 0.9) +
      0.16 * vScale * Math.sin(sNorm * 5.2 + turbPhase2) +
      0.08 * vScale * Math.cos(sNorm * 12.8 + turbPhase3);

    let bestCloudW = 0;
    let bestCloudTag: string | undefined;
    for (const cl of clouds) {
      const ds = (sKpc - cl.sCenter) / Math.max(1e-4, cl.sigmaS);
      if (Math.abs(ds) > 4.2) continue;
      const g = Math.exp(-0.5 * ds * ds);
      const blend = Math.max(0, Math.min(0.96, g * cl.weight));
      logNh = logNh + (cl.targetLogNh - logNh) * blend;
      logT = logT + (cl.targetLogT - logT) * blend;
      logZ = logZ + (cl.targetLogZ - logZ) * (blend * 0.88);
      vLos = vLos + (cl.vCenter - vLos) * Math.min(0.95, g * 0.92);
      if (g > 0.88 && blend > bestCloudW) {
        bestCloudW = blend;
        bestCloudTag = cl.ionTag;
      }
    }

    samples.push({
      s_kpc: sKpc,
      log_nh: Math.max(-7.4, Math.min(2.6, logNh)),
      log_t: Math.max(3.4, Math.min(8.4, logT)),
      log_z: Math.max(-2.6, Math.min(0.35, logZ)),
      v_los_kms: vLos,
      dl_kpc: (rRayKpc * 2) / nPts,
      ionTag: bestCloudTag,
      isCloudPeak: bestCloudW > 0.55,
    });
  }

  return samples;
}

/** Synthesize deterministic multiphase T-nH phase-space parcels anchored to Voigt components. */
export function buildSynthesizedPhaseParcels(params: {
  activeObject: CosmicObject;
  ray: RayGeometryInput;
  activeHosted: HostedSightlineMeta | null | undefined;
  spectra: ReadonlyArray<IonSpectrum>;
  catalogR200Kpc: number | null | undefined;
  ionMetaById: ReadonlyMap<string, { logTpeak?: number }>;
}): PhaseParcelPoint[] {
  const { activeObject: obj, ray, activeHosted, spectra, catalogR200Kpc, ionMetaById } = params;
  const bounds = getPhysicalRayBounds(obj);
  const toKpc = unitToKpcFactor(bounds.unit);
  const bKpc =
    activeHosted && Number.isFinite(activeHosted.bKpc)
      ? activeHosted.bKpc
      : ray.impactB * bounds.halfBox * toKpc;
  const r200Kpc =
    (catalogR200Kpc && catalogR200Kpc > 0 ? catalogR200Kpc : null) ??
    (obj.r200c && obj.r200c > 0 ? obj.r200c : bounds.halfBox * toKpc);
  const bNorm = Math.max(0.02, Math.min(2.0, bKpc / Math.max(1e-4, r200Kpc)));

  const rng = seriesMulberry32(
    hashSeed(`${obj.id}|${activeHosted?.sid ?? 'custom'}|${bNorm.toFixed(3)}|${Math.round(ray.azimuthDeg)}`),
  );

  const parcels: PhaseParcelPoint[] = [];

  const baseLogP =
    obj.scale === 'ISM'
      ? 3.85 - 0.65 * bNorm
      : obj.scale === 'ICM'
        ? 4.45 - 1.35 * Math.min(1.4, bNorm)
        : obj.scale === 'IGM'
          ? 0.45 - 0.45 * Math.min(1.4, bNorm)
          : 2.35 - 1.25 * Math.min(1.4, bNorm);

  const baseLogTvir =
    obj.scale === 'ISM'
      ? 5.6
      : obj.scale === 'ICM'
        ? 7.55
        : obj.scale === 'IGM'
          ? 5.75
          : obj.m200c && obj.m200c > 0
            ? Math.max(5.5, Math.min(7.3, 6.05 + 0.66 * (Math.log10(obj.m200c) - 12.0)))
            : 6.15;

  for (const spec of spectra) {
    if (!(spec.logNTotal > 10.6) && spec.components.length === 0) continue;
    const meta = ionMetaById.get(spec.ionId);
    const logTpeak = meta?.logTpeak ?? 5.0;
    const ionShort = spec.label.split(' ')[0];
    const comps =
      spec.components.length > 0
        ? spec.components.slice(0, 6)
        : [{ vCenter: 0, logN: spec.logNTotal, bDoppler: 25 }];

    for (const comp of comps) {
      if (!(comp.logN > 10.5)) continue;
      const bFactor = Math.max(-0.25, Math.min(0.32, Math.log10(Math.max(8, comp.bDoppler) / 26) * 0.45));
      const compLogT = Math.max(3.6, Math.min(8.2, logTpeak + bFactor + seriesBoxMuller(rng) * 0.1));
      const colBoost = Math.max(-0.35, Math.min(0.85, (comp.logN - 14.0) * 0.16));
      const compLogNh = Math.max(
        -6.8,
        Math.min(2.2, baseLogP - compLogT + colBoost + seriesBoxMuller(rng) * 0.18),
      );
      const compLogZ = Math.max(
        -2.5,
        Math.min(0.35, -0.35 - 0.55 * Math.min(1.5, bNorm) + (compLogNh + 3.5) * 0.18 + seriesBoxMuller(rng) * 0.22),
      );

      parcels.push({
        logNh: compLogNh,
        logT: compLogT,
        logZ: compLogZ,
        dlKpc: Math.max(0.2, Math.min(18, Math.pow(10, (comp.logN - 13.5) * 0.25))),
        vLosKms: comp.vCenter,
        weight: Math.min(1, Math.max(0.35, (comp.logN - 11.0) / 7.5)),
        ionTag: `${ionShort} (logN ${comp.logN.toFixed(1)})`,
        isComponent: true,
      });

      const cloudCells = Math.min(10, Math.max(3, Math.round((comp.logN - 11.2) * 1.1)));
      for (let k = 0; k < cloudCells; k++) {
        const dT = seriesBoxMuller(rng) * 0.18;
        const dNh = -dT * 0.65 + seriesBoxMuller(rng) * 0.26;
        parcels.push({
          logNh: Math.max(-7.0, Math.min(2.5, compLogNh + dNh)),
          logT: Math.max(3.4, Math.min(8.3, compLogT + dT)),
          logZ: Math.max(-2.6, Math.min(0.4, compLogZ + seriesBoxMuller(rng) * 0.2)),
          dlKpc: 0.4 + rng() * 2.8,
          vLosKms: comp.vCenter + seriesBoxMuller(rng) * Math.max(8, comp.bDoppler * 0.6),
          weight: 0.25 + rng() * 0.4,
          ionTag: ionShort,
        });
      }
    }
  }

  const nAmbient = 90;
  for (let i = 0; i < nAmbient; i++) {
    const sFrac = rng() * 2 - 1;
    const r3d = Math.hypot(bNorm, sFrac * 1.15);
    const localLogP = baseLogP - 0.85 * Math.log10(Math.max(0.15, r3d / Math.max(0.12, bNorm)));

    let logT: number;
    let logNh: number;
    if (obj.scale === 'ISM' && r3d < 0.65 && rng() < 0.45) {
      logNh = -0.6 + rng() * 3.2;
      logT = logNh > -0.2 ? 3.8 + 0.34 * (logNh + 0.2) + seriesBoxMuller(rng) * 0.16 : 3.7 + seriesBoxMuller(rng) * 0.35;
    } else if (obj.scale === 'CGM' && bNorm < 0.18 && rng() < 0.22) {
      logNh = -0.85 + rng() * 1.75;
      logT = 4.0 + 0.36 * (logNh + 0.85) + seriesBoxMuller(rng) * 0.14;
    } else if (rng() < 0.32 && obj.scale !== 'ICM') {
      logT = 4.15 + seriesBoxMuller(rng) * 0.24;
      logNh = localLogP - logT + seriesBoxMuller(rng) * 0.42;
    } else {
      logT = baseLogTvir - 0.32 * Math.log10(Math.max(0.25, r3d)) + seriesBoxMuller(rng) * 0.34;
      logNh = localLogP - logT + seriesBoxMuller(rng) * 0.36;
    }

    const logZ = Math.max(
      -2.6,
      Math.min(0.35, -0.65 - 0.65 * Math.min(1.6, r3d) + (logNh + 4.0) * 0.14 + seriesBoxMuller(rng) * 0.28),
    );
    parcels.push({
      logNh: Math.max(-7.2, Math.min(3.8, logNh)),
      logT: Math.max(2.2, Math.min(8.5, logT)),
      logZ,
      dlKpc: 1.0 + rng() * 9.0,
      vLosKms: sFrac * (obj.scale === 'ICM' ? 520 : obj.scale === 'ISM' ? 35 : 165) + seriesBoxMuller(rng) * 30,
      weight: 0.22 + rng() * 0.35,
    });
  }

  return parcels;
}

/** Build radial sightline points from either a hosted catalog or calibrated multi-ray fallback. */
export function buildRadialPointsSeries(params: {
  activeObject: CosmicObject;
  ray: RayGeometryInput;
  ionKey: AnalysisIonKey;
  ionOpt: IonOptionMeta;
  activeSid: string | null;
  activeCatalog: HostedCatalog | null;
  activeSpectrumLogN: number | null;
  estimateMissingIon: (entry: HostedSightlineEntry, ionKey: AnalysisIonKey, obj: CosmicObject) => number | null;
  deriveAzimuthDeg: (entry: HostedSightlineEntry) => number;
  orientationToIncDeg: (orientation: string | undefined) => number;
}): { points: RadialSightlinePoint[]; isEstimated: boolean; fromCatalog: boolean } {
  const {
    activeObject: obj,
    ray,
    ionKey,
    ionOpt,
    activeSid,
    activeCatalog,
    activeSpectrumLogN,
    estimateMissingIon,
    deriveAzimuthDeg,
    orientationToIncDeg,
  } = params;
  const bounds = getPhysicalRayBounds(obj);
  const toKpc = unitToKpcFactor(bounds.unit);

  if (activeCatalog && activeCatalog.entries.length > 0) {
    const pts: RadialSightlinePoint[] = [];
    let estimatedCount = 0;

    for (let i = 0; i < activeCatalog.entries.length; i++) {
      const entry = activeCatalog.entries[i];
      const bKpc = Number.isFinite(entry.b_kpc) ? Math.max(0, entry.b_kpc) : 0;
      const bPhys = toKpc > 0 ? bKpc / toKpc : bKpc;
      const directLogN = entry.logN?.[ionKey] ?? entry.logN_aod?.[ionKey];
      let logN: number | null =
        typeof directLogN === 'number' && Number.isFinite(directLogN) && directLogN > 0
          ? directLogN
          : null;
      let isEstimated = false;
      if (logN === null) {
        logN = estimateMissingIon(entry, ionKey, obj);
        isEstimated = logN !== null;
      }
      if (logN === null || !Number.isFinite(logN)) continue;
      if (isEstimated) estimatedCount++;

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
        isEstimated,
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
        isEstimated: false,
        nComp: 0,
      });
    }

    return {
      points: pts,
      isEstimated: estimatedCount > pts.length * 0.5,
      fromCatalog: true,
    };
  }

  const rng = seriesMulberry32(hashSeed(`${obj.id}|${ionKey}|radial-v1`));
  const activePhysB = Math.max(0, Math.min(bounds.maxImpact, ray.impactB * bounds.halfBox));
  const { baseLogN0, scaleOffset, slope, sigma } = getFallbackIonParams(ionKey, obj.scale, ionOpt.logTpeak);

  const activeFrac = Math.max(0.02, Math.min(0.92, activePhysB / Math.max(1e-6, bounds.halfBox)));
  const rawAtActive = baseLogN0 + scaleOffset - slope * Math.pow(activeFrac, 0.85);
  const anchorShift = activeSpectrumLogN !== null ? (activeSpectrumLogN - rawAtActive) * 0.65 : 0;

  const nSample = 64;
  const pts: RadialSightlinePoint[] = [];
  for (let i = 0; i < nSample; i++) {
    const frac = 0.03 + (i / (nSample - 1)) * 0.87 + (rng() - 0.5) * 0.014;
    const clampedFrac = Math.max(0.02, Math.min(0.92, frac));
    const bPhys = clampedFrac * bounds.halfBox;
    const scatter = seriesBoxMuller(rng) * sigma;
    const logN = Math.max(
      10.4,
      baseLogN0 + scaleOffset + anchorShift - slope * Math.pow(clampedFrac, 0.85) + scatter,
    );
    const az = Math.round(rng() * 360);
    const inc = Math.round(12 + rng() * 156);
    pts.push({
      id: `sample_${String(i + 1).padStart(2, '0')}`,
      index: i,
      bPhys,
      bKpc: bPhys * toKpc,
      logN,
      azimuthDeg: az,
      inclinationDeg: inc,
      orientation: 'multi-ray',
      isActive: false,
      isStarred: false,
      isEstimated: false,
      nComp: Math.max(1, Math.round(1 + (1 - clampedFrac) * 4)),
    });
  }

  const activeLogN =
    activeSpectrumLogN ??
    Math.max(10.5, baseLogN0 + scaleOffset + anchorShift - slope * Math.pow(activeFrac, 0.85));
  pts.push({
    id: 'active-ray',
    index: nSample,
    bPhys: activePhysB,
    bKpc: activePhysB * toKpc,
    logN: activeLogN,
    azimuthDeg: ray.azimuthDeg,
    inclinationDeg: ray.inclinationDeg,
    orientation: 'active',
    isActive: true,
    isStarred: true,
    isEstimated: false,
    nComp: 0,
  });

  return {
    points: pts,
    isEstimated: false,
    fromCatalog: false,
  };
}

/** Build ion-ion diagnostic point pairs from either a hosted catalog or correlated multi-ray fallback. */
export function buildIonIonPointsSeries(params: {
  activeObject: CosmicObject;
  ray: RayGeometryInput;
  ionX: AnalysisIonKey;
  ionY: AnalysisIonKey;
  ionOptX: IonOptionMeta;
  ionOptY: IonOptionMeta;
  activeSid: string | null;
  activeCatalog: HostedCatalog | null;
  radialPoints: ReadonlyArray<RadialSightlinePoint>;
  activeSpectrumLogNX: number | null;
  activeSpectrumLogNY: number | null;
  estimateMissingIon: (entry: HostedSightlineEntry, ionKey: AnalysisIonKey, obj: CosmicObject) => number | null;
  deriveAzimuthDeg: (entry: HostedSightlineEntry) => number;
  orientationToIncDeg: (orientation: string | undefined) => number;
}): AnalysisIonIonPoint[] {
  const {
    activeObject: obj,
    ray,
    ionX,
    ionY,
    ionOptX,
    ionOptY,
    activeSid,
    activeCatalog,
    radialPoints,
    activeSpectrumLogNX,
    activeSpectrumLogNY,
    estimateMissingIon,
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
      let logNY: number | null =
        typeof directY === 'number' && Number.isFinite(directY) && directY > 0 ? directY : null;
      let isEstimatedY = false;
      if (logNY === null) {
        logNY = estimateMissingIon(entry, ionY, obj);
        isEstimatedY = logNY !== null;
      }

      const directX = entry.logN?.[ionX] ?? entry.logN_aod?.[ionX];
      let logNX: number | null =
        typeof directX === 'number' && Number.isFinite(directX) && directX > 0 ? directX : null;
      let isEstimatedX = false;
      if (logNX === null) {
        logNX = estimateMissingIon(entry, ionX, obj);
        isEstimatedX = logNX !== null;
      }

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
        isEstimated: isEstimatedY,
        nComp: Number.isFinite(nComp) ? nComp : 0,
      };

      out.push({
        pt,
        logNX,
        logNY,
        logRatio: logNY - logNX,
        isEstimatedX,
        isEstimatedY,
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
        isEstimated: false,
        nComp: 0,
      };
      out.push({
        pt,
        logNX: activeSpectrumLogNX,
        logNY: activeSpectrumLogNY,
        logRatio: activeSpectrumLogNY - activeSpectrumLogNX,
        isEstimatedX: false,
        isEstimatedY: false,
      });
    }

    return out;
  }

  const px = getFallbackIonParams(ionX, obj.scale, ionOptX.logTpeak);
  const py = getFallbackIonParams(ionY, obj.scale, ionOptY.logTpeak);
  const activePhysB = Math.max(0, Math.min(bounds.maxImpact, ray.impactB * bounds.halfBox));
  const activeFrac = Math.max(0.02, Math.min(0.92, activePhysB / Math.max(1e-6, bounds.halfBox)));
  const rawXAtActive = px.baseLogN0 + px.scaleOffset - px.slope * Math.pow(activeFrac, 0.85);
  const anchorShiftX = activeSpectrumLogNX !== null ? (activeSpectrumLogNX - rawXAtActive) * 0.65 : 0;

  const out: AnalysisIonIonPoint[] = [];
  for (const pt of radialPoints) {
    let logNX: number;
    if (ionX === ionY) {
      logNX = pt.logN;
    } else if (pt.isActive && activeSpectrumLogNX !== null) {
      logNX = activeSpectrumLogNX;
    } else {
      const clampedFrac = Math.max(0.02, Math.min(0.92, pt.bPhys / Math.max(1e-6, bounds.halfBox)));
      const trendY = py.baseLogN0 + py.scaleOffset - py.slope * Math.pow(clampedFrac, 0.85);
      const trendX = px.baseLogN0 + px.scaleOffset + anchorShiftX - px.slope * Math.pow(clampedFrac, 0.85);
      const residY = (pt.logN - trendY) / Math.max(0.15, py.sigma);
      const rng = seriesMulberry32(hashSeed(`${obj.id}|${pt.id}|${ionX}|ion-pair-v1`));
      const indep = seriesBoxMuller(rng);
      const rho = Math.max(0.18, 0.78 - Math.abs(ionOptX.logTpeak - ionOptY.logTpeak) * 0.25);
      const zX = rho * Math.max(-2.5, Math.min(2.5, residY)) + Math.sqrt(1 - rho * rho) * indep;
      logNX = Math.max(10.4, trendX + zX * px.sigma);
    }

    out.push({
      pt,
      logNX,
      logNY: pt.logN,
      logRatio: pt.logN - logNX,
      isEstimatedX: false,
      isEstimatedY: pt.isEstimated,
    });
  }
  return out;
}

/** Build radial sightline points for a pinned comparison reference in the target object's length units. */
export function buildRefRadialPoints(
  ref: PinnedComparisonRef,
  ionKey: AnalysisIonKey,
  targetUnit: CosmicObject['unit'],
  estimateMissingIon: (entry: HostedSightlineEntry, ionKey: AnalysisIonKey, obj: CosmicObject) => number | null,
  orientationToIncDeg: (orientation: string | undefined) => number,
): RadialSightlinePoint[] {
  const toKpc = unitToKpcFactor(targetUnit);
  if (ref.catalog.length > 0) {
    const refObj: CosmicObject = ref.object ?? {
      id: ref.id,
      name: ref.label,
      scale: ref.scale,
      suite: ref.suite,
      redshift: 0,
      massLabel: '',
      boxSize: 320,
      unit: ref.unit ?? targetUnit,
      cells: 0,
    };
    const pts: RadialSightlinePoint[] = [];
    for (let i = 0; i < ref.catalog.length; i++) {
      const entry = ref.catalog[i];
      const bKpc = Number.isFinite(entry.b_kpc) ? Math.max(0, entry.b_kpc) : 0;
      const bPhys = toKpc > 0 ? bKpc / toKpc : bKpc;
      const directLogN = entry.logN?.[ionKey] ?? entry.logN_aod?.[ionKey];
      let logN: number | null =
        typeof directLogN === 'number' && Number.isFinite(directLogN) && directLogN > 0
          ? directLogN
          : null;
      let isEstimated = false;
      if (logN === null) {
        logN = estimateMissingIon(entry, ionKey, refObj);
        isEstimated = logN !== null;
      }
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
        isEstimated,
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
