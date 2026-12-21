/**
 * Pure logarithmic Cosmic Scale Ladder unit conversions, light-travel formatting,
 * and rung-snapping utilities spanning 18 orders of magnitude (`10^-9 pc` to `10^9 pc`).
 *
 * Shared by `ScaleLadderModal.ts` and deterministic frontend unit tests so there is
 * zero duplicated astrophysical unit conversion math.
 */

export const SCALE_LOG_MIN = -9.0;
export const SCALE_LOG_MAX = 9.0;

/** Exact IAU parsec conversions. */
export const PC_TO_KM = 3.0856775814913673e13;
export const PC_TO_AU = 206264.80624709636;
export const PC_TO_LY = 3.261563777167433;
export const SEC_PER_YR = 31557600;
export const C_KM_S = 299792.458;

export type DominantScaleUnit = 'km' | 'au' | 'pc' | 'kpc' | 'mpc' | 'gpc';

export interface CosmicRungAnchor {
  id: string;
  index: number;
  log10Pc: number;
  log10PcMin: number;
  log10PcMax: number;
}

/**
 * Canonical 8 Cosmic Scale Ladder rung anchors ordered from exoplanet atmospheres
 * (`10^-9 pc`) to the 1 Gpc cosmic web (`10^9 pc`).
 */
export const COSMIC_RUNG_ANCHORS: readonly CosmicRungAnchor[] = [
  { id: 'exoplanets', index: 1, log10Pc: -9.0, log10PcMin: -9.5, log10PcMax: -7.5 },
  { id: 'protodisks', index: 2, log10Pc: -3.5, log10PcMin: -4.4, log10PcMax: -2.6 },
  { id: 'gmcs', index: 3, log10Pc: 0.0, log10PcMin: -2.0, log10PcMax: 1.4 },
  { id: 'ism', index: 4, log10Pc: 2.7, log10PcMin: 1.8, log10PcMax: 3.5 },
  { id: 'smbh', index: 5, log10Pc: 3.9, log10PcMin: 3.3, log10PcMax: 4.4 },
  { id: 'cgm', index: 6, log10Pc: 5.2, log10PcMin: 4.5, log10PcMax: 5.8 },
  { id: 'icm', index: 7, log10Pc: 6.5, log10PcMin: 5.9, log10PcMax: 7.3 },
  { id: 'cosmicweb', index: 8, log10Pc: 8.6, log10PcMin: 7.4, log10PcMax: 9.0 },
];

export interface ScaleUnitConversion {
  log10Pc: number;
  pc: number;
  km: number;
  au: number;
  kpc: number;
  mpc: number;
  gpc: number;
  ly: number;
  lightTravelSec: number;
  dominantUnit: DominantScaleUnit;
  dominantSpanLabel: string;
  lightTravelLabel: string;
}

const SUPERSCRIPT_MAP: Readonly<Record<string, string>> = {
  '-': '⁻',
  '+': '⁺',
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  e: 'ᵉ',
};

/** Format an integer exponent as Unicode superscript digits (e.g. `-9 -> ⁻⁹`). */
export function toUnicodeSupInt(exp: number): string {
  if (!Number.isFinite(exp)) return '⁰';
  const rounded = Math.round(exp) || 0;
  const s = String(rounded);
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    out += SUPERSCRIPT_MAP[ch] ?? ch;
  }
  return out;
}

/** Format a positive physical quantity cleanly without middle dots or NaN leaks. */
export function formatSciValue(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '0';
  if (val >= 0.1 && val < 999.5) {
    if (val >= 99.95) return val.toFixed(0);
    if (val >= 9.995) return val.toFixed(1);
    return val.toFixed(2);
  }
  const [mantStr, expStr] = val.toExponential(1).split('e');
  const exp = Number.parseInt(expStr, 10);
  if (!Number.isFinite(exp)) return '0';
  return `${mantStr} × 10${toUnicodeSupInt(exp)}`;
}

/** Select the natural physical display unit for a length scale in parsecs. */
export function getDominantUnit(pc: number): DominantScaleUnit {
  if (!Number.isFinite(pc) || pc <= 0) return 'km';
  if (pc < 1e-6) return 'km';
  if (pc < 0.05) return 'au';
  if (pc < 1e3) return 'pc';
  if (pc < 1e6) return 'kpc';
  if (pc < 1e9) return 'mpc';
  return 'gpc';
}

/** Format a parsec scale in its natural human-readable physical unit (`km` .. `Gpc`). */
export function formatDominantPhysicalSpan(pc: number): string {
  const unit = getDominantUnit(pc);
  switch (unit) {
    case 'km':
      return `${formatSciValue(pc * PC_TO_KM)} km`;
    case 'au':
      return `${formatSciValue(pc * PC_TO_AU)} AU`;
    case 'pc':
      return `${formatSciValue(pc)} pc`;
    case 'kpc':
      return `${formatSciValue(pc / 1e3)} kpc`;
    case 'mpc':
      return `${formatSciValue(pc / 1e6)} Mpc`;
    case 'gpc':
      return `${formatSciValue(pc / 1e9)} Gpc`;
    default:
      return `${formatSciValue(pc * PC_TO_KM)} km`;
  }
}

/**
 * Format light-travel time `t = L / c` for a length scale `pc` across
 * `ms -> s -> min -> hr -> days -> yr -> kyr -> Myr -> Gyr`.
 */
export function formatLightTravelTime(pc: number): string {
  if (!Number.isFinite(pc) || pc <= 0) return '0 ms';
  const ly = pc * PC_TO_LY;
  if (!Number.isFinite(ly)) {
    return `${formatSciValue((pc / 1e9) * PC_TO_LY)} Gyr`;
  }
  const sec = ly * SEC_PER_YR;
  if (sec < 1) {
    const ms = sec * 1000;
    if (ms >= 999.5) return '1.0 s';
    if (ms < 0.05) return '< 0.1 ms';
    return `${ms >= 9.95 ? ms.toFixed(0) : ms.toFixed(1)} ms`;
  }
  if (sec < 60) {
    return sec >= 59.95 ? '1.0 min' : `${sec.toFixed(1)} s`;
  }
  if (sec < 3600) {
    const min = sec / 60;
    return min >= 59.95 ? '1.0 hr' : `${min.toFixed(1)} min`;
  }
  if (sec < 86400) {
    const hr = sec / 3600;
    return hr >= 23.95 ? '1.0 days' : `${hr.toFixed(1)} hr`;
  }
  if (ly < 1) return `${(sec / 86400).toFixed(1)} days`;
  if (ly < 1e3) {
    if (ly >= 999.5) return '1.00 kyr';
    return `${ly < 9.995 ? ly.toFixed(2) : ly.toFixed(0)} yr`;
  }
  if (ly < 1e6) {
    const kyr = ly / 1e3;
    if (kyr >= 999.95) return '1.00 Myr';
    return `${kyr.toFixed(kyr < 9.995 ? 2 : 1)} kyr`;
  }
  if (ly < 1e9) {
    const myr = ly / 1e6;
    if (myr >= 999.95) return '1.00 Gyr';
    return `${myr.toFixed(myr < 9.995 ? 2 : 1)} Myr`;
  }
  const gyr = ly / 1e9;
  return gyr >= 999.995 ? `${formatSciValue(gyr)} Gyr` : `${gyr.toFixed(2)} Gyr`;
}

/**
 * Convert a logarithmic parsec coordinate `log10(L / pc)` (clamped to finite bounds)
 * into all physical length scales (`km`, `AU`, `pc`, `kpc`, `Mpc`, `Gpc`, `ly`) and
 * exact light-travel time.
 */
export function logPcToUnits(log10Pc: number): ScaleUnitConversion {
  const safeLog = Number.isFinite(log10Pc)
    ? Math.max(-15, Math.min(15, log10Pc)) || 0
    : 0;
  const pc = Math.pow(10, safeLog);
  const km = pc * PC_TO_KM;
  const au = pc * PC_TO_AU;
  const kpc = pc / 1e3;
  const mpc = pc / 1e6;
  const gpc = pc / 1e9;
  const ly = pc * PC_TO_LY;
  const lightTravelSec = ly * SEC_PER_YR;
  const dominantUnit = getDominantUnit(pc);
  return {
    log10Pc: safeLog,
    pc,
    km,
    au,
    kpc,
    mpc,
    gpc,
    ly,
    lightTravelSec,
    dominantUnit,
    dominantSpanLabel: formatDominantPhysicalSpan(pc),
    lightTravelLabel: formatLightTravelTime(pc),
  };
}

/**
 * Return the 0-based index (`0..rungs.length - 1`) of the Cosmic Scale Ladder rung
 * whose anchor `log10Pc` is nearest to `log10Pc`.
 */
export function findNearestRungIndex(
  log10Pc: number,
  rungs: readonly { log10Pc: number }[] = COSMIC_RUNG_ANCHORS,
): number {
  if (rungs.length === 0) return 0;
  const safeLog = Number.isFinite(log10Pc) ? log10Pc : 0;
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  let foundFinite = false;
  for (let i = 0; i < rungs.length; i += 1) {
    const anchor = rungs[i]?.log10Pc;
    if (!Number.isFinite(anchor)) continue;
    const d = Math.abs(safeLog - anchor);
    if (!foundFinite || d < bestDist) {
      foundFinite = true;
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}
