/**
 * Observational Absorption-Line Spectroscopy Kinematics & LaTeX Table Exporter
 *
 * Implements exact observational CGM/IGM/ICM/ISM absorption kinematics:
 *   - Rest-frame equivalent width W_r [mÅ] with photon-noise error propagation
 *   - Prochaska & Wolfe (1997) Δv_90 (5%–95% cumulative apparent optical depth)
 *   - Optical-depth-weighted velocity centroid v̄ [km/s]
 *   - Savage & Sembach (1991) Apparent Optical Depth column density log10 N_AOD
 *   - Publication-ready LaTeX tabular formatting
 */

import { escapeCsvCell, escapeLatex } from './exportUtils';
import { findCatalogLine } from './lineCatalog';

export { escapeLatex };

/** Exact SI speed of light in km/s. */
export const C_KMS = 299792.458;

/**
 * Per-pixel S/N for pixels of width dvKms, given S/N per resolution element (FWHM = c/R):
 * S/N_pix = S/N_res * sqrt(dv / FWHM). Pixels wider than the FWHM, or no LSF, keep S/N_res.
 * Mirrors `snr_per_pixel` in crates/cgs-core/src/voigt.rs.
 */
export function snrPerPixel(snrRes: number, dvKms: number, R: number): number {
  if (!Number.isFinite(snrRes) || !(snrRes > 0)) return 0;
  if (!(R > 10) || !(dvKms > 0)) return snrRes;
  return snrRes * Math.sqrt(Math.min(1, (dvKms * R) / C_KMS));
}

/**
 * Savage & Sembach (1991, ApJ 379, 245) Apparent Optical Depth constant (CODATA 2018 exact):
 *   m_e c / (pi e^2) * 1e13 = 3.767885e14 cm^-2 / ((km/s) * Angstrom)
 * so that:
 *   N_a(v) [cm^-2 / (km/s)] = (AOD_CONST / (f_osc * lambda0_A)) * tau_a(v)
 *   N_AOD  [cm^-2]          = integral N_a(v) dv
 */
export const AOD_CONST = 3.767885e14;

export interface IonAtomicLine {
  id: string;
  ion: string;
  label: string;
  lambda0A: number;
  fOsc: number;
  gammaS: number;
}

/**
 * Exact rest wavelengths (vacuum, Å) and oscillator strengths f_osc for all
 * 16 studio ions plus standard EUV/X-ray doublet/resonance transitions
 * (Morton 2003; Verner et al. 1996; AtomDB).
 */
export const ION_ATOMIC_TABLE: ReadonlyArray<IonAtomicLine> = [
  { id: 'HI_1216', ion: 'HI', label: 'HI 1216', lambda0A: 1215.6701, fOsc: 0.4164, gammaS: 6.265e8 },
  { id: 'OI_1302', ion: 'OI', label: 'OI 1302', lambda0A: 1302.1685, fOsc: 0.0480, gammaS: 5.65e8 },
  { id: 'MgII_2796', ion: 'MgII', label: 'MgII 2796', lambda0A: 2796.3543, fOsc: 0.6155, gammaS: 2.625e8 },
  { id: 'FeII_2600', ion: 'FeII', label: 'FeII 2600', lambda0A: 2600.1729, fOsc: 0.2394, gammaS: 2.70e8 },
  { id: 'SiII_1260', ion: 'SiII', label: 'SiII 1260', lambda0A: 1260.4221, fOsc: 1.18, gammaS: 2.95e9 },
  { id: 'CII_1335', ion: 'CII', label: 'CII 1335', lambda0A: 1334.5323, fOsc: 0.1278, gammaS: 2.88e8 },
  { id: 'SiIII_1206', ion: 'SiIII', label: 'SiIII 1206', lambda0A: 1206.500, fOsc: 1.63, gammaS: 2.48e9 },
  { id: 'CIII_977', ion: 'CIII', label: 'CIII 977', lambda0A: 977.0201, fOsc: 0.757, gammaS: 1.76e9 },
  { id: 'SiIV_1394', ion: 'SiIV', label: 'SiIV 1394', lambda0A: 1393.7602, fOsc: 0.513, gammaS: 8.80e8 },
  // lambda0 and f: Morton (2003) as in lineListOverlay.ts; gamma: portal DATA gamma_s for Si IV 1403.
  { id: 'SiIV_1403', ion: 'SiIV', label: 'SiIV 1403', lambda0A: 1402.7729, fOsc: 0.254, gammaS: 8.63e8 },
  { id: 'CIV_1548', ion: 'CIV', label: 'CIV 1548', lambda0A: 1548.2040, fOsc: 0.1899, gammaS: 2.643e8 },
  { id: 'NV_1239', ion: 'NV', label: 'NV 1239', lambda0A: 1238.821, fOsc: 0.156, gammaS: 3.40e8 },
  { id: 'OVI_1032', ion: 'OVI', label: 'OVI 1032', lambda0A: 1031.9261, fOsc: 0.1325, gammaS: 4.149e8 },
  { id: 'NeVIII_770', ion: 'NeVIII', label: 'NeVIII 770', lambda0A: 770.409, fOsc: 0.103, gammaS: 5.79e8 },
  { id: 'MgX_610', ion: 'MgX', label: 'MgX 610', lambda0A: 609.79, fOsc: 0.084, gammaS: 7.56e8 },
  { id: 'MgX_625', ion: 'MgX', label: 'MgX 625', lambda0A: 624.94, fOsc: 0.041, gammaS: 7.03e8 },
  { id: 'OVII_21.6', ion: 'OVII', label: 'OVII 21.6', lambda0A: 21.6019, fOsc: 0.696, gammaS: 3.31e12 },
  { id: 'OVIII_18.97', ion: 'OVIII', label: 'OVIII 18.97', lambda0A: 18.9689, fOsc: 0.416, gammaS: 2.57e12 },
  { id: 'NeIX_13.45', ion: 'NeIX', label: 'NeIX 13.45', lambda0A: 13.447, fOsc: 0.724, gammaS: 8.87e12 },
  { id: 'FeXVII_15.01', ion: 'FeXVII', label: 'FeXVII 15.01', lambda0A: 15.014, fOsc: 2.31, gammaS: 2.28e13 },
  { id: 'FeXXV_1.85', ion: 'FeXXV', label: 'FeXXV 1.85', lambda0A: 1.8504, fOsc: 0.798, gammaS: 4.57e14 },
];

export const ION_ATOMIC_MAP: Readonly<Record<string, IonAtomicLine>> = Object.fromEntries(
  ION_ATOMIC_TABLE.map((entry) => [entry.id, entry]),
);

const ION_ATOMIC_BY_NORM = new Map<string, IonAtomicLine>();
const ION_ATOMIC_BY_SPECIES = new Map<string, IonAtomicLine>();

for (const entry of ION_ATOMIC_TABLE) {
  ION_ATOMIC_BY_NORM.set(entry.id.toLowerCase().replace(/[\s_-]+/g, ''), entry);
  ION_ATOMIC_BY_NORM.set(entry.label.toLowerCase().replace(/[\s_-]+/g, ''), entry);
  const spKey = entry.ion.toLowerCase();
  if (!ION_ATOMIC_BY_SPECIES.has(spKey)) {
    ION_ATOMIC_BY_SPECIES.set(spKey, entry);
  }
}

/**
 * Look up atomic rest wavelength and oscillator strength by ion ID, display label,
 * or species prefix (e.g. `"OVI_1032"`, `"OVI 1032"`, `"OVI"`).
 */
export function getIonAtomicLine(
  ionIdOrLabel: string,
  overrideLambda0A?: number,
): IonAtomicLine {
  const raw = typeof ionIdOrLabel === 'string' ? ionIdOrLabel.trim() : '';
  const exact = ION_ATOMIC_MAP[raw];
  const norm = raw.toLowerCase().replace(/[\s_-]+/g, '');
  const byNorm = exact ?? ION_ATOMIC_BY_NORM.get(norm);
  const species = (raw.split(/[\s_]+/)[0] ?? '').toLowerCase();

  const hasOverride =
    typeof overrideLambda0A === 'number' &&
    Number.isFinite(overrideLambda0A) &&
    overrideLambda0A > 0;

  // A line of the server's list the table lacks, before the species fallback gives it a sibling's f.
  const listed =
    byNorm && !(hasOverride && Math.abs(overrideLambda0A - byNorm.lambda0A) > 0.5)
      ? null
      : findCatalogLine(raw, hasOverride ? overrideLambda0A : undefined);
  if (listed) {
    return {
      id: listed.id,
      ion: listed.ion,
      label: listed.label,
      lambda0A: hasOverride ? overrideLambda0A : listed.wavelengthA,
      fOsc: listed.fOsc,
      gammaS: listed.gamma,
    };
  }
  const found = byNorm ?? ION_ATOMIC_BY_SPECIES.get(species);

  if (found) {
    // An override far from the found line means another multiplet member (hosted Si IV is 1403, not 1394).
    if (hasOverride && Math.abs(overrideLambda0A - found.lambda0A) > 0.5) {
      const sibling = ION_ATOMIC_TABLE.find(
        (e) => e.ion === found.ion && Math.abs(e.lambda0A - overrideLambda0A) <= 0.5,
      );
      if (sibling) return { ...sibling, lambda0A: overrideLambda0A };
    }
    return {
      ...found,
      lambda0A: hasOverride ? overrideLambda0A : found.lambda0A,
    };
  }

  return {
    id: raw || 'UNKNOWN',
    ion: raw.split(/[\s_]+/)[0] || 'UNKNOWN',
    label: raw || 'Unknown',
    lambda0A: hasOverride ? overrideLambda0A : 1215.67,
    fOsc: 0.25,
    gammaS: 3e8,
  };
}

export interface KinematicsResult {
  /** Rest-frame equivalent width W_r [mÅ]. */
  ewMa: number;
  /** 1σ photon-noise uncertainty on W_r [mÅ]. */
  ewErrMa: number;
  /** Prochaska & Wolfe (1997) 5%–95% apparent optical depth velocity width Δv_90 [km/s]. */
  dv90Kms: number;
  /** 5th percentile cumulative apparent optical depth velocity [km/s]. */
  v05Kms: number;
  /** 95th percentile cumulative apparent optical depth velocity [km/s]. */
  v95Kms: number;
  /** Optical-depth-weighted velocity centroid v̄ [km/s]. */
  vCentroidKms: number;
  /** Apparent Optical Depth column density log10(N_AOD / cm^-2). */
  logNAod: number;
  /** True when minimum normalized flux dips below 0.05 (saturated lower limit). */
  saturated: boolean;
}

export interface LatexTableMeta {
  haloLabel: string;
  suite: string;
  bKpc: number;
}

export interface LatexKinematicsRow {
  ion: string;
  lambda0A: number;
  logN: number;
  /** `logN` is a lower limit. */
  logNIsLimit?: boolean;
  ewMa: number;
  ewErrMa: number;
  dv90Kms: number;
  vCentroidKms: number;
  logNAod: number;
  saturated: boolean;
}

/** Convert velocity offset v [km/s] to rest-frame wavelength λ_rest [Å]. */
export function velocityToRestWavelength(vKms: number, lambda0A: number): number {
  if (!Number.isFinite(lambda0A) || !(lambda0A > 0) || !Number.isFinite(vKms)) return 0;
  return lambda0A * (1 + vKms / C_KMS);
}

/** Convert rest-frame wavelength λ_rest [Å] to velocity offset v [km/s]. */
export function restWavelengthToVelocity(lambdaA: number, lambda0A: number): number {
  if (!Number.isFinite(lambda0A) || !(lambda0A > 0) || !Number.isFinite(lambdaA)) return 0;
  return ((lambdaA / lambda0A) - 1) * C_KMS;
}

/**
 * Compute non-parametric observational absorption-line kinematics from a
 * normalized spectrum F(v).
 */
export function computeKinematics(
  vKms: ArrayLike<number>,
  flux: ArrayLike<number>,
  lambda0A: number,
  fOsc: number,
  snr = 25,
): KinematicsResult {
  const n = Math.min(vKms.length, flux.length);
  if (n < 2 || !Number.isFinite(lambda0A) || lambda0A <= 0 || !Number.isFinite(fOsc) || fOsc <= 0) {
    return {
      ewMa: 0,
      ewErrMa: 0,
      dv90Kms: 0,
      v05Kms: 0,
      v95Kms: 0,
      vCentroidKms: 0,
      logNAod: 0,
      saturated: false,
    };
  }

  const safeSnr = Number.isFinite(snr) && snr > 0 ? snr : 25;
  const sigmaF = 1 / safeSnr;
  const mAPerKms = (lambda0A / C_KMS) * 1000;

  // Filter out non-finite velocity samples so NaN/Inf pixels never create bogus trapezoidal intervals
  const rawV: number[] = [];
  const rawF: number[] = [];
  for (let i = 0; i < n; i++) {
    const vi = Number(vKms[i]);
    if (!Number.isFinite(vi)) continue;
    const fiRaw = Number(flux[i]);
    rawV.push(vi);
    rawF.push(Number.isFinite(fiRaw) ? fiRaw : 1.0);
  }

  const m = rawV.length;
  if (m < 2) {
    return {
      ewMa: 0,
      ewErrMa: 0,
      dv90Kms: 0,
      v05Kms: 0,
      v95Kms: 0,
      vCentroidKms: 0,
      logNAod: 0,
      saturated: false,
    };
  }

  // Ensure ascending velocity order for cumulative optical depth quantiles (reverse descending
  // monotonic grids; sort non-monotonic interior grids).
  let ascending = true;
  let descending = true;
  for (let i = 1; i < m; i++) {
    if (rawV[i] < rawV[i - 1]) ascending = false;
    if (rawV[i] > rawV[i - 1]) descending = false;
  }

  const vArr = new Float64Array(m);
  const fArr = new Float64Array(m);
  const tauArr = new Float64Array(m);
  let minFlux = Infinity;

  if (ascending) {
    for (let i = 0; i < m; i++) {
      vArr[i] = rawV[i];
      fArr[i] = rawF[i];
    }
  } else if (descending) {
    for (let i = 0; i < m; i++) {
      const srcIdx = m - 1 - i;
      vArr[i] = rawV[srcIdx];
      fArr[i] = rawF[srcIdx];
    }
  } else {
    const order = Array.from({ length: m }, (_, i) => i).sort((a, b) => rawV[a] - rawV[b]);
    for (let i = 0; i < m; i++) {
      vArr[i] = rawV[order[i]];
      fArr[i] = rawF[order[i]];
    }
  }

  for (let i = 0; i < m; i++) {
    const fi = fArr[i];
    if (fi < minFlux) minFlux = fi;
    // Apparent optical depth tau(v) = -ln(max(F, 1e-4)), floored at 0 for F >= 1 continuum excursions
    // (aligned with cgs_core::kinematics::FLUX_TAU_FLOOR = 1e-4).
    tauArr[i] = fi >= 1.0 ? 0 : -Math.log(Math.max(1e-4, fi));
  }

  const saturated = minFlux < 0.05;

  if (!Number.isFinite(vArr[m - 1] - vArr[0])) {
    return {
      ewMa: 0,
      ewErrMa: 0,
      dv90Kms: 0,
      v05Kms: 0,
      v95Kms: 0,
      vCentroidKms: 0,
      logNAod: 0,
      saturated,
    };
  }

  // Trapezoidal nodal pixel widths w_i [km/s] matching cgs_core::kinematics::compute_kinematics
  const weights = new Float64Array(m);
  weights[0] = 0.5 * Math.abs(vArr[1] - vArr[0]);
  weights[m - 1] = 0.5 * Math.abs(vArr[m - 1] - vArr[m - 2]);
  for (let i = 1; i < m - 1; i++) {
    weights[i] = 0.5 * (Math.abs(vArr[i + 1] - vArr[i]) + Math.abs(vArr[i] - vArr[i - 1]));
  }

  let ewDvIntegral = 0;
  let sumW2 = 0;
  let totalTauDv = 0;
  let tauVIntegral = 0;
  for (let i = 0; i < m; i++) {
    const w = weights[i];
    // Rest-frame equivalent width W_r [mÅ] via unclamped trapezoidal rule on (1 - F)
    ewDvIntegral += (1.0 - fArr[i]) * w;
    sumW2 += w * w;
    const tdv = tauArr[i] * w;
    totalTauDv += tdv;
    tauVIntegral += vArr[i] * tdv;
  }

  const cumTau = new Float64Array(m);
  cumTau[0] = 0;
  for (let i = 0; i < m - 1; i++) {
    const dv = Math.abs(vArr[i + 1] - vArr[i]);
    cumTau[i + 1] = cumTau[i] + (dv > 0 ? 0.5 * (tauArr[i] + tauArr[i + 1]) * dv : 0);
  }

  const rawEwMa = ewDvIntegral * mAPerKms;
  const ewMa = Number.isFinite(rawEwMa) ? Math.max(0, rawEwMa) : 0;
  const rawEwErrMa = sigmaF > 0 ? mAPerKms * Math.sqrt(sumW2) * sigmaF : 0;
  const ewErrMa = Number.isFinite(rawEwErrMa) ? rawEwErrMa : 0;

  if (!Number.isFinite(totalTauDv) || !Number.isFinite(cumTau[m - 1]) || !(totalTauDv > 1e-12)) {
    return {
      ewMa,
      ewErrMa,
      dv90Kms: 0,
      v05Kms: 0,
      v95Kms: 0,
      vCentroidKms: 0,
      logNAod: 0,
      saturated,
    };
  }

  const findQuantileVel = (q: number): number => {
    const target = q * totalTauDv;
    for (let i = 0; i < m - 1; i++) {
      if (cumTau[i + 1] >= target) {
        const span = cumTau[i + 1] - cumTau[i];
        const frac = span > 0 ? Math.max(0, Math.min(1, (target - cumTau[i]) / span)) : 0;
        return vArr[i] + frac * (vArr[i + 1] - vArr[i]);
      }
    }
    return vArr[m - 1];
  };

  const v05Kms = findQuantileVel(0.05);
  const v95Kms = findQuantileVel(0.95);
  const dv90Kms = Math.max(0, v95Kms - v05Kms);
  const rawCentroid = tauVIntegral / totalTauDv;
  const vCentroidKms = Number.isFinite(rawCentroid) ? rawCentroid : 0;

  // Savage & Sembach (1991) AOD column density (require N_AOD > 1 cm^-2 so log10 N_AOD > 0)
  const nAod = (AOD_CONST / (fOsc * lambda0A)) * totalTauDv;
  const logNAod = nAod > 1.0 && Number.isFinite(nAod) ? Math.log10(nAod) : 0;

  return {
    ewMa,
    ewErrMa,
    dv90Kms,
    v05Kms,
    v95Kms,
    vCentroidKms,
    logNAod,
    saturated,
  };
}

function fmtWaveLatex(lambda0A: number): string {
  if (!Number.isFinite(lambda0A) || lambda0A <= 0) return '---';
  if (lambda0A >= 100) return lambda0A.toFixed(2);
  if (lambda0A >= 10) return lambda0A.toFixed(3);
  return lambda0A.toFixed(4);
}

function fmtEwLatex(ewMa: number, ewErrMa: number): string {
  if (!Number.isFinite(ewMa)) return '---';
  const safeErr = Number.isFinite(ewErrMa) && ewErrMa >= 0 ? ewErrMa : 0;
  const dec = ewMa >= 10 || safeErr >= 1 ? 1 : 2;
  return `$${ewMa.toFixed(dec)} \\pm ${safeErr.toFixed(dec)}$`;
}

/**
 * Format a publication-ready LaTeX table (`table` + `tabular`) summarizing
 * absorption-line kinematics for one or multiple ions along a sightline.
 */
export function formatLatexTable(
  meta: LatexTableMeta,
  rows: ReadonlyArray<LatexKinematicsRow>,
): string {
  const haloEsc = escapeLatex(meta.haloLabel || 'Sightline');
  const suiteEsc = escapeLatex(meta.suite || 'Simulation');
  const bStr =
    Number.isFinite(meta.bKpc) && meta.bKpc >= 0
      ? meta.bKpc < 1
        ? meta.bKpc.toFixed(2)
        : meta.bKpc < 100
          ? meta.bKpc.toFixed(1)
          : Math.round(meta.bKpc).toString()
      : '0.0';

  const bodyLines = rows.map((row) => {
    const ionEsc = escapeLatex(row.ion);
    const lamStr = fmtWaveLatex(row.lambda0A);
    const logNStr = Number.isFinite(row.logN) && row.logN > 0 ? `$${row.logNIsLimit ? '>' : ''}${row.logN.toFixed(2)}$` : '---';
    const ewStr = fmtEwLatex(row.ewMa, row.ewErrMa);
    const dv90Str = Number.isFinite(row.dv90Kms) && row.dv90Kms > 0 ? `$${row.dv90Kms.toFixed(1)}$` : '---';
    const vCenStr =
      Number.isFinite(row.vCentroidKms) && (row.dv90Kms > 0 || row.ewMa > 0)
        ? `$${row.vCentroidKms >= 0 ? '+' : ''}${row.vCentroidKms.toFixed(1)}$`
        : '---';
    const logNAodStr =
      Number.isFinite(row.logNAod) && row.logNAod > 0
        ? row.saturated
          ? `$>${row.logNAod.toFixed(2)}$`
          : `$${row.logNAod.toFixed(2)}$`
        : '---';

    return `    ${ionEsc} & ${lamStr} & ${logNStr} & ${ewStr} & ${dv90Str} & ${vCenStr} & ${logNAodStr} \\\\`;
  });

  const lines = [
    '% Generated by HaloSight — Observational Spectroscopy Kinematics',
    '\\begin{table}[htbp]',
    '  \\centering',
    `  \\caption{Absorption-line kinematics for ${haloEsc} (${suiteEsc}) at impact parameter $b = ${bStr}\\,\\mathrm{kpc}$.}`,
    '  \\begin{tabular}{lrrrrrr}',
    '    \\hline\\hline',
    '    Ion & $\\lambda_0$ [\\AA] & $\\log N$ [cm$^{-2}$] & $W_r$ [m\\AA] & $\\Delta v_{90}$ [km\\,s$^{-1}$] & $\\bar{v}$ [km\\,s$^{-1}$] & $\\log N_{\\mathrm{AOD}}$ [cm$^{-2}$] \\\\',
    '    \\hline',
    ...bodyLines,
    '    \\hline',
    '  \\end{tabular}',
    '\\end{table}',
  ];

  return lines.join('\n');
}

export interface EnsembleSightlineSample {
  bKpc: number;
  logN: number;
}

export interface RadialEnsembleBin {
  bMinKpc: number;
  bMaxKpc: number;
  nRays: number;
  nDetected: number;
  medianLogN: number | null;
  p25LogN: number | null;
  p75LogN: number | null;
  iqrLogN: number | null;
  coveringFraction: number;
  fcCi68Lo: number;
  fcCi68Hi: number;
}

export interface RadialEnsembleStats {
  haloName: string;
  ion: string;
  logNThreshold: number;
  totalRays: number;
  totalDetected: number;
  overallMedianLogN: number | null;
  overallP25LogN: number | null;
  overallP75LogN: number | null;
  overallCoveringFraction: number;
  overallFcCi68Lo: number;
  overallFcCi68Hi: number;
  bins: RadialEnsembleBin[];
}

/**
 * Exact 68% (1-sigma, z = 1.0) Wilson score confidence interval [lo, hi]
 * for a binomial covering fraction k / n (matching `cgs_core::wilson_ci68`).
 */
export function wilsonCi68(k: number, n: number): [number, number] {
  if (!Number.isFinite(n) || !(n > 0) || !Number.isFinite(k)) return [0, 0];
  const clampedK = Math.max(0, Math.min(n, k));
  const p = clampedK / n;
  const z = 1.0;
  const z2 = z * z;
  const denom = 1.0 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const rad = Math.sqrt(Math.max(0, (p * (1 - p)) / n + z2 / (4 * n * n)));
  const half = (z * rad) / denom;
  return [Math.max(0, Math.min(1, center - half)), Math.max(0, Math.min(1, center + half))];
}

function linearSortedQuantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const qc = Number.isFinite(q) ? Math.max(0, Math.min(1, q)) : 0;
  const pos = qc * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  const frac = pos - lo;
  if (frac === 0) return sorted[lo];
  if (frac === 1) return sorted[hi];
  const diff = sorted[hi] - sorted[lo];
  return Number.isFinite(diff) ? sorted[lo] + frac * diff : (1 - frac) * sorted[lo] + frac * sorted[hi];
}

function censoredSortedQuantile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const pos = Math.max(0, Math.min(1, q)) * (sorted.length - 1);
  const lo = sorted[Math.floor(pos)];
  return Number.isFinite(lo) ? linearSortedQuantile(sorted, q) : null;
}

function cmpNumAsc(a: number, b: number): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

/**
 * Compute radial ensemble summary statistics (median log N, IQR [p25, p75],
 * and covering fraction f_c with 68% Wilson CI) matching `cgs_core::compute_radial_ensemble_stats`.
 */
export function computeRadialEnsembleStats(
  haloName: string,
  ion: string,
  samples: ReadonlyArray<EnsembleSightlineSample>,
  binEdgesKpc: ReadonlyArray<number>,
  logNThreshold: number,
): RadialEnsembleStats {
  const valid = samples.filter(
    (s) =>
      Number.isFinite(s.bKpc) &&
      s.bKpc >= 0 &&
      (Number.isFinite(s.logN) || s.logN === -Infinity),
  );

  let edges = binEdgesKpc
    .filter((e) => Number.isFinite(e) && e >= 0)
    .slice()
    .sort((a, b) => a - b)
    .filter((e, idx, arr) => idx === 0 || Math.abs(e - arr[idx - 1]) > 1e-9);

  if (edges.length < 2) {
    const maxB = valid.reduce((acc, s) => Math.max(acc, s.bKpc), 0);
    const roundedTop = Math.ceil(maxB / 10) * 10;
    const top = maxB > 0 ? (Number.isFinite(roundedTop) ? roundedTop : maxB) : 250;
    const nAuto = 5;
    edges = Array.from({ length: nAuto + 1 }, (_, i) => {
      const edge = (i * top) / nAuto;
      return Number.isFinite(edge) ? edge : top * (i / nAuto);
    });
  }

  const nBins = edges.length - 1;
  const bins: RadialEnsembleBin[] = [];
  const allLogN: number[] = [];
  let totalRays = 0;
  let totalDetected = 0;

  for (let i = 0; i < nBins; i++) {
    const bMin = edges[i];
    const bMax = edges[i + 1];
    const isLast = i + 1 === nBins;
    const vals: number[] = [];
    let nDet = 0;

    for (const s of valid) {
      const inBin = isLast ? s.bKpc >= bMin && s.bKpc <= bMax + 1e-9 : s.bKpc >= bMin && s.bKpc < bMax;
      if (!inBin) continue;
      const ln = s.logN;
      vals.push(ln);
      allLogN.push(ln);
      if (ln >= logNThreshold) nDet += 1;
    }

    const nRays = vals.length;
    totalRays += nRays;
    totalDetected += nDet;

    if (nRays > 0) {
      vals.sort(cmpNumAsc);
      const p25 = censoredSortedQuantile(vals, 0.25);
      const med = censoredSortedQuantile(vals, 0.5);
      const p75 = censoredSortedQuantile(vals, 0.75);
      const fc = nDet / nRays;
      const [lo, hi] = wilsonCi68(nDet, nRays);
      bins.push({
        bMinKpc: bMin,
        bMaxKpc: bMax,
        nRays,
        nDetected: nDet,
        medianLogN: med,
        p25LogN: p25,
        p75LogN: p75,
        iqrLogN: p25 !== null && p75 !== null ? p75 - p25 : null,
        coveringFraction: fc,
        fcCi68Lo: lo,
        fcCi68Hi: hi,
      });
    } else {
      bins.push({
        bMinKpc: bMin,
        bMaxKpc: bMax,
        nRays: 0,
        nDetected: 0,
        medianLogN: null,
        p25LogN: null,
        p75LogN: null,
        iqrLogN: null,
        coveringFraction: 0,
        fcCi68Lo: 0,
        fcCi68Hi: 0,
      });
    }
  }

  let overallMed: number | null = null;
  let overallP25: number | null = null;
  let overallP75: number | null = null;
  let overallFc = 0;
  let overallLo = 0;
  let overallHi = 0;

  if (totalRays > 0) {
    allLogN.sort(cmpNumAsc);
    overallP25 = censoredSortedQuantile(allLogN, 0.25);
    overallMed = censoredSortedQuantile(allLogN, 0.5);
    overallP75 = censoredSortedQuantile(allLogN, 0.75);
    overallFc = totalDetected / totalRays;
    [overallLo, overallHi] = wilsonCi68(totalDetected, totalRays);
  }

  return {
    haloName: haloName.trim(),
    ion: ion.trim(),
    logNThreshold,
    totalRays,
    totalDetected,
    overallMedianLogN: overallMed,
    overallP25LogN: overallP25,
    overallP75LogN: overallP75,
    overallCoveringFraction: overallFc,
    overallFcCi68Lo: overallLo,
    overallFcCi68Hi: overallHi,
    bins,
  };
}

function fmtBinEdgeKpc(v: number): string {
  if (!Number.isFinite(v)) return '---';
  return Math.abs(v - Math.round(v)) < 1e-6 ? String(Math.round(v)) : v.toFixed(1);
}

function fmtWilsonLatex(fc: number, lo: number, hi: number): string {
  const safeFc = Number.isFinite(fc) ? fc : 0;
  const safeLo = Number.isFinite(lo) ? lo : safeFc;
  const safeHi = Number.isFinite(hi) ? hi : safeFc;
  const errHi = Math.max(0, safeHi - safeFc);
  const errLo = Math.max(0, safeFc - safeLo);
  return `$${safeFc.toFixed(2)}^{+${errHi.toFixed(2)}}_{-${errLo.toFixed(2)}}$`;
}

/**
 * Format radial ensemble statistics as a ready-to-paste ApJ AASTeX `deluxetable`
 * matching `cgs_core::format_radial_ensemble_latex`.
 */
export function formatRadialEnsembleLatex(stats: RadialEnsembleStats): string {
  const haloEsc = escapeLatex(stats.haloName || 'Halo Ensemble');
  const ionEsc = escapeLatex(stats.ion || 'Ion');
  const labelSlug = (stats.ion || 'ion').replace(/[^a-zA-Z0-9]+/g, '').toLowerCase() || 'ion';
  const threshStr = Number.isFinite(stats.logNThreshold) ? stats.logNThreshold.toFixed(2) : '---';

  const lines: string[] = [
    '% Generated by HaloSight (ApJ deluxetable radial ensemble summary)',
    '\\begin{deluxetable}{crccc}',
    `\\tablecaption{Radial ${ionEsc} Column Density and Covering Fraction Summary for ${haloEsc} \\label{tab:radial_${labelSlug}}}`,
    '\\tablehead{',
    `\\colhead{$b$} & \\colhead{$N_{\\rm rays}$} & \\colhead{Median $\\log N$} & \\colhead{IQR $[p_{25}, p_{75}]$} & \\colhead{$f_c$ ($\\log N \\ge ${threshStr}$)} \\\\`,
    '\\colhead{(kpc)} & \\colhead{} & \\colhead{(cm$^{-2}$)} & \\colhead{(cm$^{-2}$)} & \\colhead{(68\\% Wilson CI)}',
    '}',
    '\\startdata',
  ];

  for (const bin of stats.bins) {
    const bRange = `$${fmtBinEdgeKpc(bin.bMinKpc)}\\text{--}${fmtBinEdgeKpc(bin.bMaxKpc)}$`;
    const nRays = Number.isFinite(bin.nRays) && bin.nRays > 0 ? bin.nRays : 0;
    if (
      nRays === 0 ||
      bin.medianLogN === null ||
      !Number.isFinite(bin.medianLogN) ||
      bin.p25LogN === null ||
      !Number.isFinite(bin.p25LogN) ||
      bin.p75LogN === null ||
      !Number.isFinite(bin.p75LogN)
    ) {
      lines.push(`${bRange} & ${nRays} & \\nodata & \\nodata & \\nodata \\\\`);
    } else {
      const fcStr = fmtWilsonLatex(bin.coveringFraction, bin.fcCi68Lo, bin.fcCi68Hi);
      lines.push(
        `${bRange} & ${nRays} & $${bin.medianLogN.toFixed(2)}$ & $[${bin.p25LogN.toFixed(2)},\\,${bin.p75LogN.toFixed(2)}]$ & ${fcStr} \\\\`,
      );
    }
  }

  lines.push('\\hline');
  const totalRays = Number.isFinite(stats.totalRays) && stats.totalRays > 0 ? stats.totalRays : 0;
  if (
    totalRays === 0 ||
    stats.overallMedianLogN === null ||
    !Number.isFinite(stats.overallMedianLogN) ||
    stats.overallP25LogN === null ||
    !Number.isFinite(stats.overallP25LogN) ||
    stats.overallP75LogN === null ||
    !Number.isFinite(stats.overallP75LogN)
  ) {
    lines.push(`All & ${totalRays} & \\nodata & \\nodata & \\nodata \\\\`);
  } else {
    const fcStr = fmtWilsonLatex(
      stats.overallCoveringFraction,
      stats.overallFcCi68Lo,
      stats.overallFcCi68Hi,
    );
    lines.push(
      `All & ${totalRays} & $${stats.overallMedianLogN.toFixed(2)}$ & $[${stats.overallP25LogN.toFixed(2)},\\,${stats.overallP75LogN.toFixed(2)}]$ & ${fcStr} \\\\`,
    );
  }

  lines.push('\\enddata');
  lines.push(
    `\\tablecomments{Radial ensemble statistics for ${ionEsc} across ${haloEsc}. Covering fraction $f_c$ is evaluated at $\\log_{10}(N / \\mathrm{cm}^{-2}) \\ge ${threshStr}$ with 68\\% ($1\\sigma$) Wilson score confidence intervals.}`,
  );
  lines.push('\\end{deluxetable}');
  return lines.join('\n');
}

/**
 * Format radial ensemble statistics as RFC-4180 CSV matching `cgs_core::format_radial_ensemble_csv`.
 */
export function formatRadialEnsembleCsv(stats: RadialEnsembleStats): string {
  const header =
    'halo,ion,log_n_threshold,b_min_kpc,b_max_kpc,n_rays,n_detected,median_log_n,p25_log_n,p75_log_n,iqr_log_n,covering_fraction,fc_ci68_lo,fc_ci68_hi';
  const haloCsv = escapeCsvCell(stats.haloName);
  const ionCsv = escapeCsvCell(stats.ion);
  const fmtOpt = (v: number | null) => (v !== null && Number.isFinite(v) ? v.toFixed(4) : '');
  const fmtNum = (v: number, digits: number) => (Number.isFinite(v) ? v.toFixed(digits) : '');

  const rows = stats.bins.map((bin) =>
    [
      haloCsv,
      ionCsv,
      fmtNum(stats.logNThreshold, 4),
      fmtNum(bin.bMinKpc, 3),
      fmtNum(bin.bMaxKpc, 3),
      String(Number.isFinite(bin.nRays) ? bin.nRays : 0),
      String(Number.isFinite(bin.nDetected) ? bin.nDetected : 0),
      fmtOpt(bin.medianLogN),
      fmtOpt(bin.p25LogN),
      fmtOpt(bin.p75LogN),
      fmtOpt(bin.iqrLogN),
      fmtNum(bin.coveringFraction, 4),
      fmtNum(bin.fcCi68Lo, 4),
      fmtNum(bin.fcCi68Hi, 4),
    ].join(','),
  );

  return `${[header, ...rows].join('\r\n')}\r\n`;
}

export { copyTextToClipboard } from './exportUtils';

// ============================================================================
// Multi-Element Thermal vs. Non-Thermal Line-Width Decomposition (T & b_nt)
// ============================================================================

/** Exact CODATA 2018 thermal broadening constant 2 k_B / u in km^2 s^-2 K^-1 (matching cgs-core). */
export const TWO_KB_OVER_MP_KMS2_PER_K = 0.016628925;

/** Exact atomic masses [amu] for all 16 studio ions and standard UV/EUV/X-ray species. */
export const ION_ATOMIC_MASS_AMU: Readonly<Record<string, number>> = {
  hi: 1.00794,
  h: 1.00794,
  cii: 12.011,
  ciii: 12.011,
  civ: 12.011,
  nv: 14.007,
  oi: 15.999,
  ovi: 15.999,
  ovii: 15.999,
  oviii: 15.999,
  neviii: 20.180,
  neix: 20.180,
  mgii: 24.305,
  mgx: 24.305,
  siii: 28.085,
  siiii: 28.085,
  siiv: 28.085,
  feii: 55.845,
  fexvii: 55.845,
  fexxv: 55.845,
};

/** Look up atomic mass [amu] from an ion ID, display label, or species name (e.g. `"HI 1216"`, `"CIV_1548"`). */
export function getIonAtomicMassAmu(ionIdOrLabel: string): number | null {
  const trimmed = ionIdOrLabel.trim();
  if (!trimmed) return null;
  let key = '';
  for (const token of trimmed.split(/[\s_-]+/)) {
    if (!token) continue;
    if (/^[A-Za-z]+$/.test(token)) {
      key += token.toLowerCase();
    } else {
      break;
    }
  }
  const mass = ION_ATOMIC_MASS_AMU[key];
  return typeof mass === 'number' ? mass : null;
}

export type ThermalRegime =
  | 'thermally_dominated'
  | 'turbulence_dominated'
  | 'mixed'
  | 'upper_limit_thermal'
  | 'multiphase_unresolved';

export interface ThermalDecompResult {
  temperatureK: number | null;
  logTK: number | null;
  errLogT: number | null;
  bThLightKms: number;
  bThHeavyKms: number;
  bNtKms: number | null;
  errBNtKms: number | null;
  fThermal: number;
  regime: ThermalRegime;
  isUpperLimitT: boolean;
  massLightAmu: number;
  massHeavyAmu: number;
}

/**
 * Exact thermal vs. non-thermal line-width decomposition matching
 * `cgs_core::kinematics::decompose_thermal_turbulent`.
 */
export function decomposeThermalTurbulent(
  bLightKms: number,
  errBLight: number,
  massLightAmu: number,
  bHeavyKms: number,
  errBHeavy: number,
  massHeavyAmu: number,
): ThermalDecompResult {
  const invalid =
    !Number.isFinite(bLightKms) ||
    !Number.isFinite(bHeavyKms) ||
    !Number.isFinite(massLightAmu) ||
    !Number.isFinite(massHeavyAmu) ||
    bLightKms <= 0 ||
    bHeavyKms <= 0 ||
    massLightAmu <= 0 ||
    massHeavyAmu <= 0 ||
    Math.abs(massLightAmu - massHeavyAmu) <= 1e-9;

  if (invalid) {
    return {
      temperatureK: null,
      logTK: null,
      errLogT: null,
      bThLightKms: 0,
      bThHeavyKms: 0,
      bNtKms: null,
      errBNtKms: null,
      fThermal: 0,
      regime: 'multiphase_unresolved',
      isUpperLimitT: false,
      massLightAmu: Number.isFinite(massLightAmu) && massLightAmu > 0 ? massLightAmu : 0,
      massHeavyAmu: Number.isFinite(massHeavyAmu) && massHeavyAmu > 0 ? massHeavyAmu : 0,
    };
  }

  const eLightRaw = Number.isFinite(errBLight) && errBLight >= 0 ? errBLight : 0;
  const eHeavyRaw = Number.isFinite(errBHeavy) && errBHeavy >= 0 ? errBHeavy : 0;

  let b1 = bLightKms;
  let e1 = eLightRaw;
  let m1 = massLightAmu;
  let b2 = bHeavyKms;
  let e2 = eHeavyRaw;
  let m2 = massHeavyAmu;
  if (massLightAmu > massHeavyAmu) {
    b1 = bHeavyKms;
    e1 = eHeavyRaw;
    m1 = massHeavyAmu;
    b2 = bLightKms;
    e2 = eLightRaw;
    m2 = massLightAmu;
  }

  if (b2 >= b1) {
    return {
      temperatureK: null,
      logTK: null,
      errLogT: null,
      bThLightKms: 0,
      bThHeavyKms: 0,
      bNtKms: null,
      errBNtKms: null,
      fThermal: 0,
      regime: 'multiphase_unresolved',
      isUpperLimitT: false,
      massLightAmu: m1,
      massHeavyAmu: m2,
    };
  }

  const b1Sq = b1 * b1;
  const b2Sq = b2 * b2;
  const ln10 = Math.LN10;
  const bNtSqRaw = (m2 * b2Sq - m1 * b1Sq) / (m2 - m1);
  const fpEps = 1e-12 * b1Sq;
  const unresolvedResult = (): ThermalDecompResult => ({
    temperatureK: null,
    logTK: null,
    errLogT: null,
    bThLightKms: 0,
    bThHeavyKms: 0,
    bNtKms: null,
    errBNtKms: null,
    fThermal: 0,
    regime: 'multiphase_unresolved',
    isUpperLimitT: false,
    massLightAmu: m1,
    massHeavyAmu: m2,
  });

  if (!Number.isFinite(b1Sq) || !Number.isFinite(b2Sq) || !Number.isFinite(bNtSqRaw)) {
    return unresolvedResult();
  }

  if (bNtSqRaw < -fpEps) {
    const tMax = (m1 * b1Sq) / TWO_KB_OVER_MP_KMS2_PER_K;
    if (!Number.isFinite(tMax) || !(tMax > 0)) return unresolvedResult();
    const logTMax = Math.log10(tMax);
    const errLogTRaw = (2 / ln10) * (e1 / b1);
    const errLogT = Number.isFinite(errLogTRaw) ? errLogTRaw : null;
    const bThHeavyRaw = Math.sqrt((TWO_KB_OVER_MP_KMS2_PER_K * tMax) / m2);
    const bThHeavy = Number.isFinite(bThHeavyRaw) ? bThHeavyRaw : 0;
    return {
      temperatureK: tMax,
      logTK: logTMax,
      errLogT,
      bThLightKms: b1,
      bThHeavyKms: bThHeavy,
      bNtKms: 0,
      errBNtKms: 0,
      fThermal: 1,
      regime: 'upper_limit_thermal',
      isUpperLimitT: true,
      massLightAmu: m1,
      massHeavyAmu: m2,
    };
  }

  const invMDiff = 1 / m1 - 1 / m2;
  const tempK = (b1Sq - b2Sq) / (TWO_KB_OVER_MP_KMS2_PER_K * invMDiff);
  if (!Number.isFinite(tempK) || !(tempK > 0)) return unresolvedResult();
  const logTK = Math.log10(tempK);

  const bNtSq = bNtSqRaw <= fpEps ? 0 : bNtSqRaw;
  const bNt = Math.sqrt(bNtSq);

  const bThLightSq = Math.max(0, (TWO_KB_OVER_MP_KMS2_PER_K * tempK) / m1);
  const bThHeavySq = Math.max(0, (TWO_KB_OVER_MP_KMS2_PER_K * tempK) / m2);
  const bThLight = Math.sqrt(bThLightSq);
  const bThHeavy = Math.sqrt(bThHeavySq);
  const fThermal = Math.max(0, Math.min(1, bThLightSq / b1Sq));

  const errBDiffSq = Math.hypot(2 * b1 * e1, 2 * b2 * e2);
  const errLogTRaw = errBDiffSq / ((b1Sq - b2Sq) * ln10);
  const errLogT = Number.isFinite(errLogTRaw) ? errLogTRaw : null;

  const errBNtSq = (2 / (m2 - m1)) * Math.hypot(m2 * b2 * e2, m1 * b1 * e1);
  const errBNtRaw =
    errBNtSq === 0
      ? 0
      : bNt > 1e-6
        ? errBNtSq / (2 * bNt)
        : Math.sqrt(errBNtSq);
  const errBNt = Number.isFinite(errBNtRaw) ? errBNtRaw : null;

  const regime: ThermalRegime =
    fThermal >= 0.65
      ? 'thermally_dominated'
      : fThermal <= 0.35
        ? 'turbulence_dominated'
        : 'mixed';

  return {
    temperatureK: tempK,
    logTK,
    errLogT,
    bThLightKms: bThLight,
    bThHeavyKms: bThHeavy,
    bNtKms: bNt,
    errBNtKms: errBNt,
    fThermal,
    regime,
    isUpperLimitT: false,
    massLightAmu: m1,
    massHeavyAmu: m2,
  };
}

export interface ThermalComponentInput {
  index: number;
  vCenter: number;
  bDoppler: number;
  db: number | null;
}

export interface ThermalMatchedComponent {
  index: number;
  activeCompIndex: number;
  partnerCompIndex: number;
  vCenKms: number;
  dvKms: number;
  bLightKms: number;
  errBLightKms: number;
  bHeavyKms: number;
  errBHeavyKms: number;
  hasErrLight: boolean;
  hasErrHeavy: boolean;
  decomp: ThermalDecompResult;
}

/**
 * Greedy 1-to-1 nearest velocity matching (`|dv| <= maxDvKms`) between the active ion
 * and a partner ion, automatically assigning the lighter species to `light` and heavier
 * species to `heavy`.
 */
export function matchAndDecomposeComponents(
  activeComps: ReadonlyArray<ThermalComponentInput>,
  activeMassAmu: number,
  partnerComps: ReadonlyArray<ThermalComponentInput>,
  partnerMassAmu: number,
  maxDvKms = 20,
): ThermalMatchedComponent[] {
  if (
    activeComps.length === 0 ||
    partnerComps.length === 0 ||
    !Number.isFinite(activeMassAmu) ||
    !Number.isFinite(partnerMassAmu) ||
    !(activeMassAmu > 0) ||
    !(partnerMassAmu > 0) ||
    Math.abs(activeMassAmu - partnerMassAmu) <= 1e-6 ||
    !(maxDvKms >= 0) ||
    !Number.isFinite(maxDvKms)
  ) {
    return [];
  }

  const candidates: Array<{ ai: number; pi: number; absDv: number }> = [];
  for (let ai = 0; ai < activeComps.length; ai++) {
    const av = activeComps[ai].vCenter;
    if (!Number.isFinite(av)) continue;
    for (let pi = 0; pi < partnerComps.length; pi++) {
      const pv = partnerComps[pi].vCenter;
      if (!Number.isFinite(pv)) continue;
      const absDv = Math.abs(av - pv);
      if (Number.isFinite(absDv) && absDv <= maxDvKms) {
        candidates.push({ ai, pi, absDv });
      }
    }
  }
  candidates.sort((a, b) => a.absDv - b.absDv);

  const usedActive = new Set<number>();
  const usedPartner = new Set<number>();
  const matched: Array<{ ai: number; pi: number }> = [];
  for (const c of candidates) {
    if (usedActive.has(c.ai) || usedPartner.has(c.pi)) continue;
    usedActive.add(c.ai);
    usedPartner.add(c.pi);
    matched.push({ ai: c.ai, pi: c.pi });
  }

  matched.sort((a, b) => activeComps[a.ai].vCenter - activeComps[b.ai].vCenter);

  const activeIsLight = activeMassAmu < partnerMassAmu;
  const mLight = activeIsLight ? activeMassAmu : partnerMassAmu;
  const mHeavy = activeIsLight ? partnerMassAmu : activeMassAmu;

  return matched.map((m, idx) => {
    const a = activeComps[m.ai];
    const p = partnerComps[m.pi];
    const lightComp = activeIsLight ? a : p;
    const heavyComp = activeIsLight ? p : a;

    // Use catalog error when present, otherwise a conservative 8% floor only for display? No: preserve exact 0 when unknown for analytic accuracy, and track hasErr flags.
    const hasErrLight = lightComp.db !== null && Number.isFinite(lightComp.db) && lightComp.db > 0;
    const hasErrHeavy = heavyComp.db !== null && Number.isFinite(heavyComp.db) && heavyComp.db > 0;
    const errLight = hasErrLight ? (lightComp.db as number) : 0;
    const errHeavy = hasErrHeavy ? (heavyComp.db as number) : 0;

    const decomp = decomposeThermalTurbulent(
      lightComp.bDoppler,
      errLight,
      mLight,
      heavyComp.bDoppler,
      errHeavy,
      mHeavy,
    );

    return {
      index: idx + 1,
      activeCompIndex: m.ai,
      partnerCompIndex: m.pi,
      vCenKms: 0.5 * (a.vCenter + p.vCenter),
      dvKms: lightComp.vCenter - heavyComp.vCenter,
      bLightKms: lightComp.bDoppler,
      errBLightKms: errLight,
      bHeavyKms: heavyComp.bDoppler,
      errBHeavyKms: errHeavy,
      hasErrLight,
      hasErrHeavy,
      decomp,
    };
  });
}

export function formatThermalRegimeLabel(regime: ThermalRegime): string {
  switch (regime) {
    case 'thermally_dominated':
      return 'Thermal';
    case 'turbulence_dominated':
      return 'Turbulent';
    case 'mixed':
      return 'Mixed';
    case 'upper_limit_thermal':
      return 'T Upper Lim';
    case 'multiphase_unresolved':
      return 'Multiphase';
  }
}

/**
 * Format a publication-ready LaTeX table for matched thermal vs. non-thermal
 * Doppler line-width decomposition components.
 */
export function formatThermalDecompLatex(
  meta: LatexTableMeta,
  lightLabel: string,
  heavyLabel: string,
  rows: ReadonlyArray<ThermalMatchedComponent>,
): string {
  const haloEsc = escapeLatex(meta.haloLabel || 'Sightline');
  const suiteEsc = escapeLatex(meta.suite || 'Simulation');
  const lightEsc = escapeLatex(lightLabel);
  const heavyEsc = escapeLatex(heavyLabel);
  const bStr =
    Number.isFinite(meta.bKpc) && meta.bKpc >= 0
      ? meta.bKpc < 1
        ? meta.bKpc.toFixed(2)
        : meta.bKpc < 100
          ? meta.bKpc.toFixed(1)
          : Math.round(meta.bKpc).toString()
      : '0.0';

  const bodyLines = rows.map((row) => {
    const vStr = Number.isFinite(row.vCenKms)
      ? `$${row.vCenKms >= 0 ? '+' : ''}${row.vCenKms.toFixed(1)}$`
      : '---';
    const dvStr = Number.isFinite(row.dvKms)
      ? `$${row.dvKms >= 0 ? '+' : ''}${row.dvKms.toFixed(1)}$`
      : '---';
    const blStr = !Number.isFinite(row.bLightKms)
      ? '---'
      : row.hasErrLight && Number.isFinite(row.errBLightKms) && row.errBLightKms >= 0
        ? `$${row.bLightKms.toFixed(1)} \\pm ${row.errBLightKms.toFixed(1)}$`
        : `$${row.bLightKms.toFixed(1)}$`;
    const bhStr = !Number.isFinite(row.bHeavyKms)
      ? '---'
      : row.hasErrHeavy && Number.isFinite(row.errBHeavyKms) && row.errBHeavyKms >= 0
        ? `$${row.bHeavyKms.toFixed(1)} \\pm ${row.errBHeavyKms.toFixed(1)}$`
        : `$${row.bHeavyKms.toFixed(1)}$`;

    const d = row.decomp;
    let logTStr = '---';
    if (d.logTK !== null && Number.isFinite(d.logTK)) {
      if (d.isUpperLimitT) {
        logTStr = `$< ${d.logTK.toFixed(2)}$`;
      } else if (d.errLogT !== null && Number.isFinite(d.errLogT) && d.errLogT > 0) {
        logTStr = `$${d.logTK.toFixed(2)} \\pm ${d.errLogT.toFixed(2)}$`;
      } else {
        logTStr = `$${d.logTK.toFixed(2)}$`;
      }
    }

    let bNtStr = '---';
    if (d.bNtKms !== null && Number.isFinite(d.bNtKms)) {
      if (d.isUpperLimitT) {
        bNtStr = '$0.0$';
      } else if (d.errBNtKms !== null && Number.isFinite(d.errBNtKms) && d.errBNtKms > 0) {
        bNtStr = `$${d.bNtKms.toFixed(1)} \\pm ${d.errBNtKms.toFixed(1)}$`;
      } else {
        bNtStr = `$${d.bNtKms.toFixed(1)}$`;
      }
    }

    const regEsc = escapeLatex(formatThermalRegimeLabel(d.regime));
    return `    ${row.index} & ${vStr} & ${dvStr} & ${blStr} & ${bhStr} & ${logTStr} & ${bNtStr} & ${regEsc} \\\\`;
  });

  const lines = [
    '% Generated by HaloSight — Thermal vs. Non-Thermal Cloud Thermometer',
    '\\begin{table}[htbp]',
    '  \\centering',
    `  \\caption{Multi-element thermal vs. non-thermal line-width decomposition (${lightEsc} + ${heavyEsc}) for ${haloEsc} (${suiteEsc}) at impact parameter $b = ${bStr}\\,\\mathrm{kpc}$.}`,
    '  \\begin{tabular}{crrrrrrl}',
    '    \\hline\\hline',
    `    \\# & $v_{\\mathrm{cen}}$ [km\\,s$^{-1}$] & $\\Delta v$ [km\\,s$^{-1}$] & $b_{\\mathrm{light}}$ [km\\,s$^{-1}$] & $b_{\\mathrm{heavy}}$ [km\\,s$^{-1}$] & $\\log_{10}(T/\\mathrm{K})$ & $b_{\\mathrm{nt}}$ [km\\,s$^{-1}$] & Regime \\\\`,
    '    \\hline',
    ...bodyLines,
    '    \\hline',
    '  \\end{tabular}',
    '\\end{table}',
  ];

  return lines.join('\n');
}
