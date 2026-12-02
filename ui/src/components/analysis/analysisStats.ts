import { hashSeed } from '../../utils/sharedHelpers';
import { lut } from '../../engine/colormaps';
import type { HostedSightlineEntry } from '../../api/client';
import type {
  AnalysisIonKey,
  CosmicObject,
  RadialSightlinePoint,
  ScaleId,
} from '../../types';
import {
  ION_OPTION_MAP,
  normalizeCloudyIonKey,
  type AnalysisPalette,
  type CloudyContourPolyline,
  type CloudyIonLocusResponse,
  type CloudyIonLocusSlice,
  type CloudyIonRatioBand,
  type CloudyIonRatioResponse,
  type CloudyModelId,
  type CoveringFractionBin,
  type LosProfileSample,
} from './analysisTypes';

export function lruPut<K, V>(map: Map<K, V>, key: K, val: V, limit: number): void {
  map.delete(key);
  map.set(key, val);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function findAxisBracket(axis: number[], val: number): { idx: number; frac: number } | null {
  const n = axis.length;
  if (n < 2) return null;
  const ascending = axis[n - 1] >= axis[0];
  if (ascending) {
    if (val < axis[0] || val > axis[n - 1]) return null;
    let lo = 0;
    let hi = n - 2;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (axis[mid + 1] < val) lo = mid + 1;
      else hi = mid;
    }
    const span = axis[lo + 1] - axis[lo];
    const frac = span > 1e-12 ? Math.max(0, Math.min(1, (val - axis[lo]) / span)) : 0;
    return { idx: lo, frac };
  }
  // Defensive descending axis support
  if (val > axis[0] || val < axis[n - 1]) return null;
  let lo = 0;
  let hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (axis[mid + 1] > val) lo = mid + 1;
    else hi = mid;
  }
  const span = axis[lo] - axis[lo + 1];
  const frac = span > 1e-12 ? Math.max(0, Math.min(1, (axis[lo] - val) / span)) : 0;
  return { idx: lo, frac };
}

export function sampleCloudyGrid(slice: CloudyIonLocusSlice, logNh: number, logT: number): number {
  const bx = findAxisBracket(slice.logNhAxis, logNh);
  const by = findAxisBracket(slice.logTAxis, logT);
  if (!bx || !by) return 0;
  const { idx: iNh, frac: fx } = bx;
  const { idx: iT, frac: fy } = by;
  const row0 = iT * slice.nNh;
  const row1 = (iT + 1) * slice.nNh;
  const v00 = slice.values[row0 + iNh];
  const v10 = slice.values[row0 + iNh + 1];
  const v01 = slice.values[row1 + iNh];
  const v11 = slice.values[row1 + iNh + 1];
  return (1 - fy) * ((1 - fx) * v00 + fx * v10) + fy * ((1 - fx) * v01 + fx * v11);
}

/**
 * Fast exact bilinear interpolation of CLOUDY c17.03 ionization fraction f_ion(log n_H, log T)
 * over the cached /api/cloudy/ion-locus 2D grid. Clamps queries smoothly to grid bounds and
 * returns null when no locus is loaded or coordinates are non-finite.
 */
export function sampleCloudyFion(
  locus: CloudyIonLocusSlice | null | undefined,
  logNh: number,
  logT: number,
): number | null {
  if (!locus || locus.nNh < 2 || locus.nT < 2) return null;
  if (!Number.isFinite(logNh) || !Number.isFinite(logT)) return null;

  const clampAxis = (axis: number[], val: number): number => {
    const first = axis[0];
    const last = axis[axis.length - 1];
    return first <= last
      ? Math.max(first, Math.min(last, val))
      : Math.max(last, Math.min(first, val));
  };

  const bx = findAxisBracket(locus.logNhAxis, clampAxis(locus.logNhAxis, logNh));
  const by = findAxisBracket(locus.logTAxis, clampAxis(locus.logTAxis, logT));
  if (!bx || !by) return null;

  const { idx: iNh, frac: fx } = bx;
  const { idx: iT, frac: fy } = by;
  const row0 = iT * locus.nNh;
  const row1 = (iT + 1) * locus.nNh;
  const v00 = locus.values[row0 + iNh];
  const v10 = locus.values[row0 + iNh + 1];
  const v01 = locus.values[row1 + iNh];
  const v11 = locus.values[row1 + iNh + 1];
  const f = (1 - fy) * ((1 - fx) * v00 + fx * v10) + fy * ((1 - fx) * v01 + fx * v11);
  return Number.isFinite(f) ? Math.max(0, Math.min(1, f)) : null;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (!(span > 0)) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / span));
  return t * t * (3 - 2 * t);
}

export function extractMarchingSquaresPolylines(
  logNhAxis: number[],
  logTAxis: number[],
  values: Float32Array,
  nT: number,
  nNh: number,
  level: number,
): CloudyContourPolyline[] {
  type Pt = [number, number];
  const segments: Array<[Pt, Pt]> = [];

  const interp = (a: number, b: number, va: number, vb: number): number => {
    const denom = vb - va;
    if (Math.abs(denom) < 1e-12) return (a + b) * 0.5;
    const t = Math.max(0, Math.min(1, (level - va) / denom));
    return a + (b - a) * t;
  };

  for (let iT = 0; iT < nT - 1; iT++) {
    const y0 = logTAxis[iT];
    const y1 = logTAxis[iT + 1];
    const row0 = iT * nNh;
    const row1 = (iT + 1) * nNh;
    for (let iNh = 0; iNh < nNh - 1; iNh++) {
      const v0 = values[row0 + iNh];
      const v1 = values[row0 + iNh + 1];
      const v2 = values[row1 + iNh + 1];
      const v3 = values[row1 + iNh];

      const mask =
        (v0 >= level ? 1 : 0) |
        (v1 >= level ? 2 : 0) |
        (v2 >= level ? 4 : 0) |
        (v3 >= level ? 8 : 0);
      if (mask === 0 || mask === 15) continue;

      const x0 = logNhAxis[iNh];
      const x1 = logNhAxis[iNh + 1];

      const edgePt = (e: number): Pt => {
        if (e === 0) return [interp(x0, x1, v0, v1), y0];
        if (e === 1) return [x1, interp(y0, y1, v1, v2)];
        if (e === 2) return [interp(x0, x1, v3, v2), y1];
        return [x0, interp(y0, y1, v0, v3)];
      };

      const pushPair = (eA: number, eB: number): void => {
        const pA = edgePt(eA);
        const pB = edgePt(eB);
        if (Math.hypot(pA[0] - pB[0], pA[1] - pB[1]) > 1e-7) {
          segments.push([pA, pB]);
        }
      };

      switch (mask) {
        case 1:
          pushPair(3, 0);
          break;
        case 2:
          pushPair(0, 1);
          break;
        case 3:
          pushPair(3, 1);
          break;
        case 4:
          pushPair(1, 2);
          break;
        case 5: {
          const center = 0.25 * (v0 + v1 + v2 + v3);
          if (center >= level) {
            pushPair(3, 2);
            pushPair(0, 1);
          } else {
            pushPair(3, 0);
            pushPair(1, 2);
          }
          break;
        }
        case 6:
          pushPair(0, 2);
          break;
        case 7:
          pushPair(3, 2);
          break;
        case 8:
          pushPair(2, 3);
          break;
        case 9:
          pushPair(2, 0);
          break;
        case 10: {
          const center = 0.25 * (v0 + v1 + v2 + v3);
          if (center >= level) {
            pushPair(0, 3);
            pushPair(2, 1);
          } else {
            pushPair(0, 1);
            pushPair(2, 3);
          }
          break;
        }
        case 11:
          pushPair(2, 1);
          break;
        case 12:
          pushPair(1, 3);
          break;
        case 13:
          pushPair(1, 0);
          break;
        case 14:
          pushPair(0, 3);
          break;
        default:
          break;
      }
    }
  }

  if (segments.length === 0) return [];

  // Chain adjacent segments into continuous polylines so dashed strokes flow smoothly
  const keyOf = (pt: Pt): string => `${Math.round(pt[0] * 1e4)},${Math.round(pt[1] * 1e4)}`;
  const adj = new Map<string, number[]>();
  const addAdj = (k: string, idx: number): void => {
    const list = adj.get(k);
    if (list) list.push(idx);
    else adj.set(k, [idx]);
  };
  for (let i = 0; i < segments.length; i++) {
    addAdj(keyOf(segments[i][0]), i);
    addAdj(keyOf(segments[i][1]), i);
  }

  const used = new Uint8Array(segments.length);
  const polylines: CloudyContourPolyline[] = [];

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const line: Pt[] = [segments[i][0], segments[i][1]];

    // Extend forward from tail
    let guard = 0;
    while (guard++ < segments.length) {
      const tailKey = keyOf(line[line.length - 1]);
      const candidates = adj.get(tailKey);
      if (!candidates) break;
      let matched = -1;
      let nextPt: Pt | null = null;
      for (const ci of candidates) {
        if (used[ci]) continue;
        const [a, b] = segments[ci];
        if (keyOf(a) === tailKey) {
          matched = ci;
          nextPt = b;
          break;
        }
        if (keyOf(b) === tailKey) {
          matched = ci;
          nextPt = a;
          break;
        }
      }
      if (matched < 0 || !nextPt) break;
      used[matched] = 1;
      line.push(nextPt);
    }

    // Extend backward from head
    guard = 0;
    while (guard++ < segments.length) {
      const headKey = keyOf(line[0]);
      const candidates = adj.get(headKey);
      if (!candidates) break;
      let matched = -1;
      let prevPt: Pt | null = null;
      for (const ci of candidates) {
        if (used[ci]) continue;
        const [a, b] = segments[ci];
        if (keyOf(a) === headKey) {
          matched = ci;
          prevPt = b;
          break;
        }
        if (keyOf(b) === headKey) {
          matched = ci;
          prevPt = a;
          break;
        }
      }
      if (matched < 0 || !prevPt) break;
      used[matched] = 1;
      line.unshift(prevPt);
    }

    polylines.push(line);
  }

  return polylines;
}

function defaultNormalizeCloudyModelId(raw: string | null | undefined): CloudyModelId {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'c23-fg20' || v === 'c23' || v === 'fg20' || v.includes('c23')) {
    return 'c23-fg20';
  }
  return 'c17-fg11';
}

export function parseCloudyIonLocus(
  raw: unknown,
  fallbackIon: string,
  fallbackZ: number,
  fallbackModel: CloudyModelId = 'c17-fg11',
  normalizeModelId: (raw: string | null | undefined) => CloudyModelId = defaultNormalizeCloudyModelId,
): CloudyIonLocusSlice | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<CloudyIonLocusResponse>;
  if (!Array.isArray(obj.log_nh_axis) || !Array.isArray(obj.log_t_axis) || !Array.isArray(obj.grid)) {
    return null;
  }
  const logNhAxis = obj.log_nh_axis.map(Number);
  const logTAxis = obj.log_t_axis.map(Number);
  const nNh = logNhAxis.length;
  const nT = logTAxis.length;
  if (nNh < 2 || nT < 2) return null;
  if (!logNhAxis.every(Number.isFinite) || !logTAxis.every(Number.isFinite)) return null;

  const rawGrid = obj.grid;
  const firstRow = rawGrid[0];
  if (!Array.isArray(firstRow) || firstRow.length === 0) return null;

  // Standardize on grid[i_t][i_nh] (row=T, col=nH), with defensive transpose fallback for grid[i_nh][i_t]
  let rowIsT: boolean;
  if (rawGrid.length === nT && firstRow.length === nNh) {
    rowIsT = true;
  } else if (rawGrid.length === nNh && firstRow.length === nT) {
    rowIsT = false;
  } else {
    return null;
  }

  const values = new Float32Array(nT * nNh);
  let computedMax = 0;
  let maxTIdx = 0;
  let maxNhIdx = 0;

  if (rowIsT) {
    for (let iT = 0; iT < nT; iT++) {
      const row = rawGrid[iT];
      if (!Array.isArray(row) || row.length !== nNh) return null;
      for (let iNh = 0; iNh < nNh; iNh++) {
        const rawVal = Number(row[iNh]);
        const v = Number.isFinite(rawVal) ? Math.max(0, Math.min(1, rawVal)) : 0;
        values[iT * nNh + iNh] = v;
        if (v > computedMax) {
          computedMax = v;
          maxTIdx = iT;
          maxNhIdx = iNh;
        }
      }
    }
  } else {
    for (let iNh = 0; iNh < nNh; iNh++) {
      const row = rawGrid[iNh];
      if (!Array.isArray(row) || row.length !== nT) return null;
      for (let iT = 0; iT < nT; iT++) {
        const rawVal = Number(row[iT]);
        const v = Number.isFinite(rawVal) ? Math.max(0, Math.min(1, rawVal)) : 0;
        values[iT * nNh + iNh] = v;
        if (v > computedMax) {
          computedMax = v;
          maxTIdx = iT;
          maxNhIdx = iNh;
        }
      }
    }
  }

  const ion = normalizeCloudyIonKey(typeof obj.ion === 'string' && obj.ion.trim() ? obj.ion : fallbackIon);
  const z = typeof obj.z === 'number' && Number.isFinite(obj.z) ? obj.z : fallbackZ;
  const model = normalizeModelId(typeof obj.model === 'string' && obj.model.trim() ? obj.model : fallbackModel);
  const fMax =
    typeof obj.f_max === 'number' && Number.isFinite(obj.f_max) && obj.f_max > 0
      ? obj.f_max
      : computedMax;
  const ciePeakLogT =
    typeof obj.cie_peak_log_t === 'number' && Number.isFinite(obj.cie_peak_log_t)
      ? obj.cie_peak_log_t
      : logTAxis[maxTIdx];
  const piePeakLogNh =
    typeof obj.pie_peak_log_nh === 'number' && Number.isFinite(obj.pie_peak_log_nh)
      ? obj.pie_peak_log_nh
      : logNhAxis[maxNhIdx];

  return {
    ion,
    z,
    model,
    logNhAxis,
    logTAxis,
    values,
    nT,
    nNh,
    fMax,
    ciePeakLogT,
    piePeakLogNh,
    contours05: fMax >= 0.05 ? extractMarchingSquaresPolylines(logNhAxis, logTAxis, values, nT, nNh, 0.05) : [],
    contours25: fMax >= 0.25 ? extractMarchingSquaresPolylines(logNhAxis, logTAxis, values, nT, nNh, 0.25) : [],
    contours50: fMax >= 0.5 ? extractMarchingSquaresPolylines(logNhAxis, logTAxis, values, nT, nNh, 0.5) : [],
  };
}

export function parseFiniteOpt(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function parseCloudyIonRatio(
  raw: unknown,
  fallbackNum: string,
  fallbackDen: string,
  fallbackZ: number,
  fallbackModel: CloudyModelId = 'c17-fg11',
  normalizeModelId: (raw: string | null | undefined) => CloudyModelId = defaultNormalizeCloudyModelId,
): CloudyIonRatioBand | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<CloudyIonRatioResponse>;
  const ionNum = normalizeCloudyIonKey(
    typeof obj.ion_num === 'string' && obj.ion_num.trim() ? obj.ion_num : fallbackNum,
  );
  const ionDen = normalizeCloudyIonKey(
    typeof obj.ion_den === 'string' && obj.ion_den.trim() ? obj.ion_den : fallbackDen,
  );
  if (ionNum === ionDen) return null;

  const z = typeof obj.z === 'number' && Number.isFinite(obj.z) ? obj.z : fallbackZ;
  const model = normalizeModelId(typeof obj.model === 'string' && obj.model.trim() ? obj.model : fallbackModel);
  const rawLogZ = parseFiniteOpt(obj.log_z_sun_assumed);
  const logZSunAssumed =
    rawLogZ !== null ? rawLogZ : ionNum === 'HI' || ionDen === 'HI' ? Math.log10(0.3) : 0;

  let cieMin = parseFiniteOpt(obj.cie_ratio_min ?? obj.cie_log_ratio_min);
  let cieMax = parseFiniteOpt(obj.cie_ratio_max ?? obj.cie_log_ratio_max);
  if (cieMin !== null && cieMax !== null && cieMin > cieMax) {
    const tmp = cieMin;
    cieMin = cieMax;
    cieMax = tmp;
  }
  let ciePeak = parseFiniteOpt(obj.cie_ratio_peak ?? obj.cie_peak_log_ratio);
  if (ciePeak === null && cieMin !== null && cieMax !== null) {
    ciePeak = 0.5 * (cieMin + cieMax);
  }
  const ciePeakLogT = parseFiniteOpt(obj.cie_peak_log_t);

  let pieMin = parseFiniteOpt(obj.pie_ratio_min ?? obj.pie_log_ratio_min);
  let pieMax = parseFiniteOpt(obj.pie_ratio_max ?? obj.pie_log_ratio_max);
  if (pieMin !== null && pieMax !== null && pieMin > pieMax) {
    const tmp = pieMin;
    pieMin = pieMax;
    pieMax = tmp;
  }
  let piePeak = parseFiniteOpt(obj.pie_ratio_peak ?? obj.pie_peak_log_ratio);
  if (piePeak === null && pieMin !== null && pieMax !== null) {
    piePeak = 0.5 * (pieMin + pieMax);
  }
  const piePeakLogNh = parseFiniteOpt(obj.pie_peak_log_nh);

  const hasCie = cieMin !== null || cieMax !== null || ciePeak !== null;
  const hasPie = pieMin !== null || pieMax !== null || piePeak !== null;
  if (!hasCie && !hasPie) return null;

  return {
    ionNum,
    ionDen,
    z,
    model,
    logZSunAssumed,
    cieRatioMin: cieMin,
    cieRatioMax: cieMax,
    cieRatioPeak: ciePeak,
    ciePeakLogT,
    pieRatioMin: pieMin,
    pieRatioMax: pieMax,
    pieRatioPeak: piePeak,
    piePeakLogNh,
  };
}

export function clipPolygonHalfPlane(
  poly: Array<[number, number]>,
  evalFn: (x: number, y: number) => number,
): Array<[number, number]> {
  if (poly.length === 0) return [];
  const out: Array<[number, number]> = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const fa = evalFn(a[0], a[1]);
    const fb = evalFn(b[0], b[1]);
    const inA = fa >= -1e-9;
    const inB = fb >= -1e-9;
    if (inA && inB) {
      out.push(b);
    } else if (inA && !inB) {
      const denom = fa - fb;
      if (Math.abs(denom) > 1e-12) {
        const t = Math.max(0, Math.min(1, fa / denom));
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    } else if (!inA && inB) {
      const denom = fa - fb;
      if (Math.abs(denom) > 1e-12) {
        const t = Math.max(0, Math.min(1, fa / denom));
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
      out.push(b);
    }
  }
  return out;
}

export function clipRatioBandToRect(
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  rMin: number,
  rMax: number,
): Array<[number, number]> {
  const rect: Array<[number, number]> = [
    [xMin, yMin],
    [xMax, yMin],
    [xMax, yMax],
    [xMin, yMax],
  ];
  const afterLo = clipPolygonHalfPlane(rect, (x, y) => y - x - rMin);
  return clipPolygonHalfPlane(afterLo, (x, y) => rMax - (y - x));
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function boxMuller(rng: () => number): number {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  const frac = pos - lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

export function orientationToIncDeg(orientation: string | undefined): number {
  const o = (orientation ?? '').toLowerCase();
  if (o.startsWith('face')) return 12;
  if (o.startsWith('edge')) return 86;
  return 58;
}

export function wrapDeg360(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

/**
 * Derive a sightline's sky-plane azimuthal angle theta in [0, 360) deg from:
 * 1) explicit `azimuth_deg` / `az_deg` / `az` metadata,
 * 2) `_aNNN` token embedded in `entry.id` (e.g. `rand_b031_a334_s...`),
 * 3) closest-approach vector computed from 3D endpoints `(p0, p1)`.
 */
export function deriveSightlineAzimuthDeg(entry: HostedSightlineEntry): number {
  const raw = entry as HostedSightlineEntry & { az?: unknown; az_deg?: unknown };
  if (typeof raw.azimuth_deg === 'number' && Number.isFinite(raw.azimuth_deg)) {
    return wrapDeg360(raw.azimuth_deg);
  }
  if (typeof raw.az_deg === 'number' && Number.isFinite(raw.az_deg)) {
    return wrapDeg360(raw.az_deg);
  }
  if (typeof raw.az === 'number' && Number.isFinite(raw.az)) {
    return wrapDeg360(raw.az);
  }

  const idMatch = String(entry.id ?? '').match(/_a(\d+(?:\.\d+)?)(?:_|$)/i);
  if (idMatch) {
    const parsed = Number(idMatch[1]);
    if (Number.isFinite(parsed)) {
      return wrapDeg360(parsed);
    }
  }

  if (
    Array.isArray(entry.p0) &&
    entry.p0.length === 3 &&
    Array.isArray(entry.p1) &&
    entry.p1.length === 3
  ) {
    const [x0, y0, z0] = entry.p0.map(Number);
    const [x1, y1, z1] = entry.p1.map(Number);
    if ([x0, y0, z0, x1, y1, z1].every(Number.isFinite)) {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dz = z1 - z0;
      const d2 = dx * dx + dy * dy + dz * dz;
      const t = d2 > 1e-12 ? -(x0 * dx + y0 * dy + z0 * dz) / d2 : 0;
      const cx = x0 + t * dx;
      const cy = y0 + t * dy;
      const cz = z0 + t * dz;
      const xy2 = cx * cx + cy * cy;
      if (xy2 > 1e-9) {
        return wrapDeg360((Math.atan2(cy, cx) * 180) / Math.PI);
      }
      if (cx * cx + cz * cz > 1e-9) {
        return wrapDeg360((Math.atan2(cz, cx) * 180) / Math.PI);
      }
    }
  }
  return 0;
}

const CIVIDIS_LUT_256 = lut('cividis', 256);
const VIRIDIS_LUT_256 = lut('viridis', 256);

export function sampleAzimuthalLogNColor(
  tNorm: number,
  colorblindSafe: boolean,
  isLight: boolean,
): string {
  const tClamped = Math.max(0, Math.min(1, tNorm));
  const table = colorblindSafe ? CIVIDIS_LUT_256 : VIRIDIS_LUT_256;
  // Keep contrast crisp against both Dark Obsidian (#111216) and Light Alabaster (#fcfcf9)
  const loFrac = colorblindSafe ? (isLight ? 0.04 : 0.12) : isLight ? 0.0 : 0.18;
  const hiFrac = colorblindSafe ? (isLight ? 0.92 : 1.0) : isLight ? 0.88 : 1.0;
  const u = loFrac + tClamped * (hiFrac - loFrac);
  const idx = Math.max(0, Math.min(255, Math.round(u * 255))) * 4;
  return `rgb(${table[idx]},${table[idx + 1]},${table[idx + 2]})`;
}

export function niceTicks(min: number, max: number, targetCount: number): number[] {
  const span = max - min;
  if (!(span > 0) || !Number.isFinite(span)) return [min];
  const rawStep = span / Math.max(2, targetCount);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const step = (norm <= 1.25 ? 1 : norm <= 2.5 ? 2 : norm <= 6 ? 5 : 10) * mag;
  const start = Math.ceil(min / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 1e-6; v += step) {
    const clean = Math.abs(v) < 1e-9 ? 0 : Number(v.toPrecision(6));
    ticks.push(clean);
    if (ticks.length > 24) break;
  }
  return ticks;
}

/** Perceptually uniform metallicity colormap (plasma-inspired, high contrast on both dark & light). */
export function metallicityColor(logZ: number, isLight: boolean): string {
  const t = Math.max(0, Math.min(1, (logZ - -2.5) / 2.8));
  const stops: Array<[number, number, number]> = isLight
    ? [
        [49, 28, 128],
        [106, 27, 154],
        [176, 42, 118],
        [217, 95, 42],
        [194, 132, 8],
      ]
    : [
        [59, 82, 184],
        [126, 62, 196],
        [203, 70, 121],
        [244, 136, 73],
        [248, 217, 79],
      ];
  const scaled = t * (stops.length - 1);
  const lo = Math.floor(scaled);
  const hi = Math.min(stops.length - 1, lo + 1);
  const f = scaled - lo;
  const r = Math.round(stops[lo][0] + (stops[hi][0] - stops[lo][0]) * f);
  const g = Math.round(stops[lo][1] + (stops[hi][1] - stops[lo][1]) * f);
  const b = Math.round(stops[lo][2] + (stops[hi][2] - stops[lo][2]) * f);
  return `rgb(${r},${g},${b})`;
}

/** Perceptually uniform viridis-teal ramp for CLOUDY c17.03 ionization fraction f_ion in [0, fScaleMax]. */
export function fionColor(fVal: number | null, fScaleMax: number, isLight: boolean): string {
  if (fVal === null || !Number.isFinite(fVal)) {
    return isLight ? 'rgb(148,163,184)' : 'rgb(100,116,139)';
  }
  const denom = Math.max(0.25, Number.isFinite(fScaleMax) && fScaleMax > 0 ? fScaleMax : 0.25);
  const t = Math.max(0, Math.min(1, fVal / denom));
  const stops: Array<[number, number, number]> = isLight
    ? [
        [68, 1, 84],     // f_ion ~ 0: deep viridis violet (high contrast on Alabaster)
        [49, 78, 132],   // low-mid: deep slate blue
        [15, 118, 110],  // mid: rich viridis teal
        [36, 138, 74],   // high: deep emerald
        [172, 120, 8],   // peak f_max: crisp warm ochre-gold
      ]
    : [
        [86, 68, 148],   // f_ion ~ 0: luminous indigo-violet (legible on Obsidian)
        [56, 116, 160],  // low-mid: ocean slate-blue
        [35, 158, 148],  // mid: viridis teal
        [98, 205, 104],  // high: vivid emerald
        [250, 228, 56],  // peak f_max: crisp viridis yellow
      ];
  const scaled = t * (stops.length - 1);
  const lo = Math.floor(scaled);
  const hi = Math.min(stops.length - 1, lo + 1);
  const f = scaled - lo;
  const r = Math.round(stops[lo][0] + (stops[hi][0] - stops[lo][0]) * f);
  const g = Math.round(stops[lo][1] + (stops[hi][1] - stops[lo][1]) * f);
  const b = Math.round(stops[lo][2] + (stops[hi][2] - stops[lo][2]) * f);
  return `rgb(${r},${g},${b})`;
}

export function phaseColor(logT: number, pal: Pick<AnalysisPalette, 'phaseCold' | 'phaseWarm' | 'phaseHot'>): string {
  if (logT < 4.5) return pal.phaseCold;
  if (logT <= 5.5) return pal.phaseWarm;
  return pal.phaseHot;
}

export function phaseName(logT: number): string {
  if (logT < 4.5) return 'Cold (<10⁴.⁵ K)';
  if (logT <= 5.5) return 'Cool/Warm (10⁴.⁵–10⁵.⁵ K)';
  return 'Hot (>10⁵.⁵ K)';
}

/**
 * Exact 68% (1σ, z = 1.0) Wilson score binomial confidence interval for covering fraction f_c = k / n.
 * Never collapses to zero-width at k = 0 or k = n and always remains strictly within [0, 1].
 */
export function wilsonScoreInterval(k: number, n: number, z = 1.0): { fc: number; lo: number; hi: number } {
  if (!(n > 0)) return { fc: 0, lo: 0, hi: 0 };
  const clampedK = Math.max(0, Math.min(n, k));
  const p = clampedK / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return {
    fc: p,
    lo: Math.max(0, center - half),
    hi: Math.min(1, center + half),
  };
}

/**
 * Perceptually uniform, gold-free colormap for impact parameter b (teal -> sky -> indigo -> violet)
 * so the glowing gold active sightline marker always has unmistakable visual contrast.
 */
export function impactParamColor(tNorm: number, isLight: boolean): string {
  const t = Math.max(0, Math.min(1, tNorm));
  const stops: Array<[number, number, number]> = isLight
    ? [
        [11, 118, 110], // inner b: deep teal (high contrast on Alabaster)
        [3, 105, 161],  // mid-inner: deep ocean sky
        [67, 56, 202],  // mid-outer: rich indigo
        [126, 34, 206], // outer b: deep violet
      ]
    : [
        [45, 212, 191], // inner b: bright teal
        [56, 189, 248], // mid-inner: sky
        [129, 140, 248],// mid-outer: periwinkle indigo
        [192, 132, 252],// outer b: luminous violet
      ];
  const scaled = t * (stops.length - 1);
  const lo = Math.floor(scaled);
  const hi = Math.min(stops.length - 1, lo + 1);
  const f = scaled - lo;
  const r = Math.round(stops[lo][0] + (stops[hi][0] - stops[lo][0]) * f);
  const g = Math.round(stops[lo][1] + (stops[hi][1] - stops[lo][1]) * f);
  const b = Math.round(stops[lo][2] + (stops[hi][2] - stops[lo][2]) * f);
  return `rgb(${r},${g},${b})`;
}

export function estimateMissingIonLogN(
  entry: HostedSightlineEntry,
  ionKey: AnalysisIonKey,
  object: CosmicObject,
): number | null {
  const map = entry.logN ?? entry.logN_aod;
  if (!map) return null;
  const direct = map[ionKey];
  if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) return direct;

  // Physically calibrated CLOUDY CIE/PIE scaling from nearest available catalogued tracer
  const m200 = object.m200c && object.m200c > 0 ? Math.log10(object.m200c) : object.scale === 'ICM' ? 14.5 : 12.1;
  const hotBoost = Math.max(-0.9, Math.min(1.4, (m200 - 12.0) * 0.55));
  const seed = hashSeed(`${entry.id}|${ionKey}`);
  const jitter = (((seed % 1000) / 1000) - 0.5) * 0.24;

  if (ionKey === 'OVIII') {
    const ovii = map.OVII ?? map.NeVIII ?? map.OVI;
    if (typeof ovii === 'number' && Number.isFinite(ovii) && ovii > 0) {
      const offset = map.OVII ? -0.35 : map.NeVIII ? 0.55 : 0.4;
      return Math.max(10.5, ovii + offset + hotBoost * 0.65 + jitter);
    }
  }
  if (ionKey === 'FeXVII') {
    const ovii = map.OVII ?? map.NeVIII ?? map.OVI;
    if (typeof ovii === 'number' && Number.isFinite(ovii) && ovii > 0) {
      const offset = map.OVII ? -1.05 : -0.45;
      return Math.max(10.2, ovii + offset + hotBoost * 0.85 + jitter);
    }
  }
  const hi = map.HI;
  if (typeof hi === 'number' && Number.isFinite(hi) && hi > 0) {
    const ionOpt = ION_OPTION_MAP.get(ionKey);
    const delta = ionOpt ? -Math.abs(ionOpt.logTpeak - 4.1) * 1.15 - 1.4 : -2.5;
    return Math.max(10.2, hi + delta + jitter);
  }
  return null;
}

export function normalizeLosProfileSamples(
  raw: Array<{
    s_kpc: number;
    log_nh: number;
    log_t: number;
    log_z: number;
    v_los_kms: number;
    dl_kpc?: number;
    ionTag?: string;
    isCloudPeak?: boolean;
  }> | null | undefined,
): LosProfileSample[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const clean: LosProfileSample[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const s = Number(item.s_kpc);
    const logNh = Number(item.log_nh);
    const logT = Number(item.log_t);
    const logZ = Number(item.log_z);
    const vLos = Number(item.v_los_kms);
    if (
      !Number.isFinite(s) ||
      !Number.isFinite(logNh) ||
      !Number.isFinite(logT) ||
      !Number.isFinite(logZ) ||
      !Number.isFinite(vLos)
    ) {
      continue;
    }
    clean.push({
      s_kpc: s,
      log_nh: Math.max(-9.0, Math.min(5.0, logNh)),
      log_t: Math.max(1.5, Math.min(9.0, logT)),
      log_z: Math.max(-3.2, Math.min(0.8, logZ)),
      v_los_kms: vLos,
      dl_kpc: Number.isFinite(Number(item.dl_kpc)) ? Math.max(1e-4, Number(item.dl_kpc)) : undefined,
      ionTag: typeof item.ionTag === 'string' ? item.ionTag : undefined,
      isCloudPeak: Boolean(item.isCloudPeak),
    });
  }
  if (clean.length === 0) return [];
  clean.sort((a, b) => a.s_kpc - b.s_kpc);

  // If raw coordinates are strictly non-negative [0, L], center around closest approach s = 0
  const sFirst = clean[0].s_kpc;
  const sLast = clean[clean.length - 1].s_kpc;
  if (sFirst >= -1e-6 && sLast > 1e-3 && sLast - sFirst > 1e-3) {
    const mid = 0.5 * (sFirst + sLast);
    for (const pt of clean) {
      pt.s_kpc -= mid;
    }
  }
  return clean;
}

export function computeCoveringFractionBins(
  pts: RadialSightlinePoint[],
  thresh: number,
): {
  bins: CoveringFractionBin[];
  overallK: number;
  overallN: number;
  overallFc: number;
  overallLo: number;
  overallHi: number;
} {
  const catalogOnly = pts.filter((p) => p.id !== 'custom-ray');
  const source = catalogOnly.length > 0 ? catalogOnly : pts;
  const overallN = source.length;
  if (overallN === 0) {
    return { bins: [], overallK: 0, overallN: 0, overallFc: 0, overallLo: 0, overallHi: 0 };
  }

  let overallK = 0;
  for (const p of source) {
    if (p.logN > thresh) overallK++;
  }
  const overall = wilsonScoreInterval(overallK, overallN, 1.0);

  const sorted = [...source].sort((a, b) => a.bPhys - b.bPhys);
  const bDataMin = sorted[0].bPhys;
  const bDataMax = sorted[sorted.length - 1].bPhys;
  if (!(bDataMax > bDataMin)) {
    const w = wilsonScoreInterval(overallK, overallN, 1.0);
    return {
      bins: [
        {
          binIndex: 0,
          bLo: Math.max(0, bDataMin * 0.9),
          bHi: bDataMax * 1.1 || 1,
          bMid: bDataMin,
          bMedian: bDataMin,
          k: overallK,
          n: overallN,
          fc: w.fc,
          lo: w.lo,
          hi: w.hi,
        },
      ],
      overallK,
      overallN,
      overallFc: overall.fc,
      overallLo: overall.lo,
      overallHi: overall.hi,
    };
  }

  // 6–8 radial annuli for catalogued sightlines
  const nBins = overallN >= 56 ? 8 : overallN >= 36 ? 7 : Math.max(1, Math.min(6, overallN));
  const bStart = bDataMin < bDataMax * 0.14 ? 0 : bDataMin;
  const span = bDataMax - bStart;

  const buildFromEdges = (edges: number[]): { bins: CoveringFractionBin[]; emptyCount: number } => {
    const out: CoveringFractionBin[] = [];
    let emptyCount = 0;
    for (let i = 0; i < edges.length - 1; i++) {
      const bLo = edges[i];
      const bHi = edges[i + 1];
      const isLast = i === edges.length - 2;
      const slice = sorted.filter((p) =>
        isLast ? p.bPhys >= bLo && p.bPhys <= bHi + 1e-9 : p.bPhys >= bLo && p.bPhys < bHi,
      );
      if (slice.length === 0) {
        emptyCount++;
        continue;
      }
      let k = 0;
      for (const p of slice) {
        if (p.logN > thresh) k++;
      }
      const w = wilsonScoreInterval(k, slice.length, 1.0);
      const bVals = slice.map((p) => p.bPhys);
      out.push({
        binIndex: out.length,
        bLo,
        bHi,
        bMid: (bLo + bHi) * 0.5,
        bMedian: quantileSorted(bVals, 0.5),
        k,
        n: slice.length,
        fc: w.fc,
        lo: w.lo,
        hi: w.hi,
      });
    }
    return { bins: out, emptyCount };
  };

  // Equal-width geometric radial annuli first; fall back to quantile annuli only if heavily sparse
  const equalEdges: number[] = [];
  for (let i = 0; i <= nBins; i++) {
    equalEdges.push(bStart + (span * i) / nBins);
  }
  const equalAttempt = buildFromEdges(equalEdges);
  if (equalAttempt.emptyCount <= 1 && equalAttempt.bins.length >= Math.min(4, nBins)) {
    return {
      bins: equalAttempt.bins,
      overallK,
      overallN,
      overallFc: overall.fc,
      overallLo: overall.lo,
      overallHi: overall.hi,
    };
  }

  const qEdges: number[] = [bStart];
  for (let i = 1; i < nBins; i++) {
    const idx = Math.floor((i * sorted.length) / nBins);
    const edge = sorted[Math.min(sorted.length - 1, idx)].bPhys;
    if (edge > qEdges[qEdges.length - 1] + 1e-6) {
      qEdges.push(edge);
    }
  }
  qEdges.push(bDataMax);
  const quantileAttempt = buildFromEdges(qEdges);
  return {
    bins: quantileAttempt.bins,
    overallK,
    overallN,
    overallFc: overall.fc,
    overallLo: overall.lo,
    overallHi: overall.hi,
  };
}

export function computeRunningIqrProfile(
  pts: RadialSightlinePoint[],
): Array<{ b: number; p25: number; med: number; p75: number }> {
  if (pts.length < 4) return [];
  const sorted = [...pts].sort((a, b) => a.bPhys - b.bPhys);
  const bMin = sorted[0].bPhys;
  const bMax = sorted[sorted.length - 1].bPhys;
  if (!(bMax > bMin)) return [];

  const nBins = Math.max(5, Math.min(10, Math.floor(sorted.length / 7)));
  const out: Array<{ b: number; p25: number; med: number; p75: number }> = [];
  for (let i = 0; i < nBins; i++) {
    const i0 = Math.floor((i * sorted.length) / nBins);
    const i1 = Math.max(i0 + 1, Math.floor(((i + 1) * sorted.length) / nBins));
    const slice = sorted.slice(i0, i1);
    if (slice.length === 0) continue;
    const bVals = slice.map((p) => p.bPhys).sort((a, b) => a - b);
    const nVals = slice.map((p) => p.logN).sort((a, b) => a - b);
    out.push({
      b: quantileSorted(bVals, 0.5),
      p25: quantileSorted(nVals, 0.25),
      med: quantileSorted(nVals, 0.5),
      p75: quantileSorted(nVals, 0.75),
    });
  }
  return out;
}

export function computeRunningProfile(
  pts: RadialSightlinePoint[],
): Array<{ b: number; p16: number; med: number; p84: number }> {
  if (pts.length < 4) return [];
  const sorted = [...pts].sort((a, b) => a.bPhys - b.bPhys);
  const bMin = sorted[0].bPhys;
  const bMax = sorted[sorted.length - 1].bPhys;
  if (!(bMax > bMin)) return [];

  // Adaptive quantile bins (equal-count sliding windows for smooth, statistically robust bands)
  const nBins = Math.max(5, Math.min(10, Math.floor(sorted.length / 7)));
  const out: Array<{ b: number; p16: number; med: number; p84: number }> = [];
  for (let i = 0; i < nBins; i++) {
    const i0 = Math.floor((i * sorted.length) / nBins);
    const i1 = Math.max(i0 + 1, Math.floor(((i + 1) * sorted.length) / nBins));
    const slice = sorted.slice(i0, i1);
    if (slice.length === 0) continue;
    const bVals = slice.map((p) => p.bPhys).sort((a, b) => a - b);
    const nVals = slice.map((p) => p.logN).sort((a, b) => a - b);
    out.push({
      b: quantileSorted(bVals, 0.5),
      p16: quantileSorted(nVals, 0.16),
      med: quantileSorted(nVals, 0.5),
      p84: quantileSorted(nVals, 0.84),
    });
  }
  return out;
}

export function getPhaseBounds(scale: ScaleId): { xMin: number; xMax: number; yMin: number; yMax: number } {
  if (scale === 'ISM') return { xMin: -3.2, xMax: 4.2, yMin: 2.0, yMax: 7.4 };
  if (scale === 'ICM') return { xMin: -6.4, xMax: 0.6, yMin: 3.8, yMax: 8.6 };
  if (scale === 'IGM') return { xMin: -7.2, xMax: -0.6, yMin: 3.2, yMax: 7.8 };
  return { xMin: -6.4, xMax: 1.2, yMin: 3.4, yMax: 7.8 };
}
