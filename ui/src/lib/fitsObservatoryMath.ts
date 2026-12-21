/**
 * Pure observational 2D FITS & imaging math primitives for DS9 / CARTA parity:
 *
 * 1. FITS WCS spherical projections (`TAN` gnomonic, `SIN` orthographic, `CAR` plate carree):
 *    - Bidirectional pixel `(x, y)` <-> equatorial `(raDeg, decDeg)` using `CRPIX`, `CRVAL`,
 *      and either `CD` matrix or `CDELT` + `PC` (or `CROTA2`).
 *    - Sexagesimal formatting (`HH:MM:SS.ss`, `±DD:MM:SS.s`) and parsing.
 *    - Sky-coordinate grid line generation (iso-RA and iso-Dec curves in pixel space).
 * 2. Authentic IRAF `zscale` auto-stretch (iterative sigma-clipped linear fit to sorted samples).
 * 3. SAOImage DS9 v4.1 `.reg` region parser & exporter (`circle`, `annulus`, `box`, `ellipse`,
 *    `polygon`, `line`) in `image`, `fk5`, or `icrs` coordinates.
 * 4. Circular & annular aperture photometry with exact enclosed flux sum, annulus median/MAD
 *    sky background subtraction, net flux, uncertainty, and S/N estimate.
 *
 * Pixel coordinate convention:
 * - All `(x, y)` coordinates in this module are 0-based pixel-center coordinates where
 *   `(0, 0)` corresponds to FITS 1-based pixel `(1.0, 1.0)`.
 */

export type WcsProjection = 'TAN' | 'SIN' | 'CAR';

export interface WcsParams {
  projection: WcsProjection;
  /** FITS 1-based reference pixel X (`CRPIX1`). */
  crpix1: number;
  /** FITS 1-based reference pixel Y (`CRPIX2`). */
  crpix2: number;
  /** Reference Right Ascension in degrees (`CRVAL1`). */
  crval1: number;
  /** Reference Declination in degrees (`CRVAL2`). */
  crval2: number;
  /** Optional full FITS `CD` matrix in deg/pixel. Takes precedence over `cdelt`/`pc`. */
  cd1_1?: number;
  cd1_2?: number;
  cd2_1?: number;
  cd2_2?: number;
  /** Pixel scale in deg/pixel (`CDELT1`, typically negative for East-left). */
  cdelt1?: number;
  /** Pixel scale in deg/pixel (`CDELT2`, typically positive for North-up). */
  cdelt2?: number;
  /** Optional linear transformation matrix (`PCi_j`). Defaults to identity. */
  pc1_1?: number;
  pc1_2?: number;
  pc2_1?: number;
  pc2_2?: number;
  /** Optional legacy rotation angle in degrees (`CROTA2`) used only if `CD` and `PC` are omitted. */
  crota2?: number;
}

export interface SkyCoord {
  raDeg: number;
  decDeg: number;
}

export interface PixelCoord {
  x: number;
  y: number;
}

export interface WcsGridLine {
  axis: 'ra' | 'dec';
  valueDeg: number;
  label: string;
  points: Array<[number, number]>;
}

export interface ZScaleOptions {
  contrast?: number;
  nSamples?: number;
  maxReject?: number;
  minNPixels?: number;
  kSigma?: number;
  maxIterations?: number;
}

export interface ZScaleResult {
  z1: number;
  z2: number;
  zmin: number;
  zmax: number;
  median: number;
  slope: number;
  nSamples: number;
  converged: boolean;
}

export type Ds9CoordFrame = 'image' | 'fk5' | 'icrs';

export type Ds9Region =
  | { kind: 'circle'; cx: number; cy: number; r: number; label?: string; color?: string; exclude?: boolean }
  | {
      kind: 'annulus';
      cx: number;
      cy: number;
      r_inner: number;
      r_outer: number;
      label?: string;
      color?: string;
      exclude?: boolean;
    }
  | {
      kind: 'box';
      cx: number;
      cy: number;
      width: number;
      height: number;
      angle_deg: number;
      label?: string;
      color?: string;
      exclude?: boolean;
    }
  | {
      kind: 'ellipse';
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      angle_deg: number;
      label?: string;
      color?: string;
      exclude?: boolean;
    }
  | {
      kind: 'polygon';
      vertices: Array<[number, number]>;
      label?: string;
      color?: string;
      exclude?: boolean;
    }
  | {
      kind: 'slit';
      x0: number;
      y0: number;
      x1: number;
      y1: number;
      width_px: number;
      label?: string;
      color?: string;
      exclude?: boolean;
    };

export interface Ds9ParseResult {
  frame: Ds9CoordFrame;
  regions: Ds9Region[];
  warnings: string[];
}

export interface Ds9ExportOptions {
  frame?: Ds9CoordFrame;
  wcs?: WcsParams;
  color?: string;
}

export interface CircularAperture {
  cx: number;
  cy: number;
  r: number;
}

export interface SkyAnnulus {
  rInner: number;
  rOuter: number;
}

export interface AperturePhotometryResult {
  aperturePixels: number;
  rawFlux: number;
  meanFlux: number;
  peakFlux: number;
  skyPixels: number;
  skyMedian: number;
  skyMad: number;
  skySigma: number;
  backgroundTotal: number;
  netFlux: number;
  fluxError: number;
  snr: number;
  apertureRadiusPx: number;
  skyInnerRadiusPx: number;
  skyOuterRadiusPx: number;
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const MAD_TO_SIGMA = 1.482602218505602;
const STRICT_FINITE_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const UNSIGNED_DECIMAL_RE = /^\d+(?:\.\d+)?$/;
const SAFE_COLOR_RE = /^[a-zA-Z0-9#_-]{1,32}$/;
const MAX_DS9_INPUT_CHARS = 1_000_000;
const HARD_MAX_DS9_LINES = 20_000;
const HARD_MAX_DS9_REGIONS = 10_000;

function parseStrictFiniteNumber(raw: string): number | null {
  const s = raw.trim();
  if (!STRICT_FINITE_NUMBER_RE.test(s)) return null;
  const v = Number(s);
  if (!Number.isFinite(v)) return null;
  return v === 0 ? 0 : v;
}

function isValidWcsCore(wcs: WcsParams | null | undefined): wcs is WcsParams {
  return Boolean(
    wcs &&
      Number.isFinite(wcs.crpix1) &&
      Number.isFinite(wcs.crpix2) &&
      Number.isFinite(wcs.crval1) &&
      Number.isFinite(wcs.crval2) &&
      wcs.crval2 >= -90 &&
      wcs.crval2 <= 90,
  );
}

/** Normalize Right Ascension in degrees into `[0, 360)`. */
export function wrapRaDeg(raDeg: number): number {
  if (!Number.isFinite(raDeg)) return Number.NaN;
  const m = raDeg % 360;
  const wrapped = m < 0 ? m + 360 : m;
  return wrapped >= 360 || wrapped === 0 ? 0 : wrapped;
}

/** Wrap an angular difference in degrees into `[-180, 180)`. */
function wrapDeltaDeg(deltaDeg: number): number {
  if (!Number.isFinite(deltaDeg)) return deltaDeg;
  let d = ((deltaDeg + 180) % 360 + 360) % 360 - 180;
  if (d === -180 && deltaDeg > 0) d = 180;
  return d;
}

/** Resolve the effective 2x2 CD matrix `[cd11, cd12, cd21, cd22]` in deg/pixel. */
export function resolveWcsCdMatrix(wcs: WcsParams): [number, number, number, number] {
  if (!wcs) return [Number.NaN, Number.NaN, Number.NaN, Number.NaN];
  if (
    wcs.cd1_1 != null ||
    wcs.cd1_2 != null ||
    wcs.cd2_1 != null ||
    wcs.cd2_2 != null
  ) {
    return [
      wcs.cd1_1 ?? 0,
      wcs.cd1_2 ?? 0,
      wcs.cd2_1 ?? 0,
      wcs.cd2_2 ?? 0,
    ];
  }
  const cdelt1 = wcs.cdelt1 ?? -1 / 3600;
  const cdelt2 = wcs.cdelt2 ?? 1 / 3600;
  const hasPc =
    wcs.pc1_1 != null ||
    wcs.pc1_2 != null ||
    wcs.pc2_1 != null ||
    wcs.pc2_2 != null;
  if (hasPc) {
    const pc11 = wcs.pc1_1 ?? 1;
    const pc12 = wcs.pc1_2 ?? 0;
    const pc21 = wcs.pc2_1 ?? 0;
    const pc22 = wcs.pc2_2 ?? 1;
    return [cdelt1 * pc11, cdelt1 * pc12, cdelt2 * pc21, cdelt2 * pc22];
  }
  if (wcs.crota2 != null && Number.isFinite(wcs.crota2) && wcs.crota2 !== 0) {
    const rho = wcs.crota2 * DEG2RAD;
    const c = Math.cos(rho);
    const s = Math.sin(rho);
    return [cdelt1 * c, -cdelt2 * s, cdelt1 * s, cdelt2 * c];
  }
  return [cdelt1, 0, 0, cdelt2];
}

/** Mean pixel scale in arcseconds per pixel from the determinant of the CD matrix. */
export function wcsPixelScaleArcsec(wcs: WcsParams): number {
  if (!wcs) return 0;
  const [cd11, cd12, cd21, cd22] = resolveWcsCdMatrix(wcs);
  if (
    !Number.isFinite(cd11) ||
    !Number.isFinite(cd12) ||
    !Number.isFinite(cd21) ||
    !Number.isFinite(cd22)
  ) {
    return 0;
  }
  const det = Math.abs(cd11 * cd22 - cd12 * cd21);
  if (!Number.isFinite(det)) return 0;
  const scale = Math.sqrt(det) * 3600;
  return Number.isFinite(scale) ? scale : 0;
}

/**
 * Construct a tangent-plane (`TAN`) WCS from a 2D map's center RA/Dec, pixel dimensions,
 * and angular half-extent in arcseconds (East left, North up).
 */
export function buildTangentWcs(opts: {
  width: number;
  height: number;
  raDeg: number;
  decDeg: number;
  halfExtentArcsec: number;
  projection?: WcsProjection;
}): WcsParams {
  const w = Number.isFinite(opts.width) ? Math.max(1, opts.width) : 1;
  const h = Number.isFinite(opts.height) ? Math.max(1, opts.height) : 1;
  const halfExtent = Number.isFinite(opts.halfExtentArcsec)
    ? Math.max(1e-4, opts.halfExtentArcsec)
    : 1e-4;
  const degPerPx = (2 * halfExtent) / (3600 * w);
  const projection: WcsProjection =
    opts.projection === 'SIN' || opts.projection === 'CAR' ? opts.projection : 'TAN';
  const crval1 = Number.isFinite(opts.raDeg) ? wrapRaDeg(opts.raDeg) : 0;
  const crval2 = Number.isFinite(opts.decDeg) ? Math.max(-90, Math.min(90, opts.decDeg)) : 0;
  return {
    projection,
    crpix1: (w + 1) * 0.5,
    crpix2: (h + 1) * 0.5,
    crval1,
    crval2,
    cdelt1: -degPerPx,
    cdelt2: degPerPx,
  };
}

/**
 * Convert 0-based pixel-center coordinate `(x, y)` to equatorial `(raDeg, decDeg)`.
 * Returns `null` if the pixel lies outside the projection domain (e.g. beyond the SIN horizon).
 */
export function pixelToSky(wcs: WcsParams, x: number, y: number): SkyCoord | null {
  if (!isValidWcsCore(wcs) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const [cd11, cd12, cd21, cd22] = resolveWcsCdMatrix(wcs);
  if (
    !Number.isFinite(cd11) ||
    !Number.isFinite(cd12) ||
    !Number.isFinite(cd21) ||
    !Number.isFinite(cd22)
  ) {
    return null;
  }
  const dx = x + 1 - wcs.crpix1;
  const dy = y + 1 - wcs.crpix2;
  const xiDeg = cd11 * dx + cd12 * dy;
  const etaDeg = cd21 * dx + cd22 * dy;
  if (!Number.isFinite(xiDeg) || !Number.isFinite(etaDeg)) return null;

  const a0 = wcs.crval1 * DEG2RAD;
  const d0 = wcs.crval2 * DEG2RAD;
  const xi = xiDeg * DEG2RAD;
  const eta = etaDeg * DEG2RAD;
  const sinD0 = Math.sin(d0);
  const cosD0 = Math.cos(d0);

  if (wcs.projection === 'CAR') {
    if (etaDeg < -90 - 1e-9 || etaDeg > 90 + 1e-9) return null;
    if (xiDeg < -180 - 1e-9 || xiDeg > 180 + 1e-9) return null;
    // Spherical Euler rotation from native cylindrical (phi=xi, theta=eta) centered at (0, 0)
    // to equatorial (ra0, dec0) per Calabretta & Greisen (2002) Sec. 5.2.3.
    const sinTheta = Math.sin(eta);
    const cosTheta = Math.cos(eta);
    const sinPhi = Math.sin(xi);
    const cosPhi = Math.cos(xi);
    const sinDec = Math.max(-1, Math.min(1, sinTheta * cosD0 + cosTheta * sinD0 * cosPhi));
    const dec = Math.asin(sinDec);
    const ra = a0 + Math.atan2(cosTheta * sinPhi, cosTheta * cosD0 * cosPhi - sinTheta * sinD0);
    const raDeg = wrapRaDeg(ra * RAD2DEG);
    const decDeg = dec * RAD2DEG;
    return Number.isFinite(raDeg) && Number.isFinite(decDeg) ? { raDeg, decDeg } : null;
  }

  if (wcs.projection === 'TAN') {
    const denom = cosD0 - eta * sinD0;
    const ra = a0 + Math.atan2(xi, denom);
    const dec = Math.atan2(sinD0 + eta * cosD0, Math.hypot(denom, xi));
    const raDeg = wrapRaDeg(ra * RAD2DEG);
    const decDeg = dec * RAD2DEG;
    return Number.isFinite(raDeg) && Number.isFinite(decDeg) ? { raDeg, decDeg } : null;
  }

  if (wcs.projection === 'SIN') {
    const r2 = xi * xi + eta * eta;
    if (!Number.isFinite(r2) || r2 > 1 + 1e-12) return null;
    const cosc = Math.sqrt(Math.max(0, 1 - r2));
    const sinDec = Math.max(-1, Math.min(1, cosc * sinD0 + eta * cosD0));
    const dec = Math.asin(sinDec);
    const ra = a0 + Math.atan2(xi, cosc * cosD0 - eta * sinD0);
    const raDeg = wrapRaDeg(ra * RAD2DEG);
    const decDeg = dec * RAD2DEG;
    return Number.isFinite(raDeg) && Number.isFinite(decDeg) ? { raDeg, decDeg } : null;
  }

  return null;
}

/**
 * Convert equatorial `(raDeg, decDeg)` to 0-based pixel-center coordinate `(x, y)`.
 * Returns `null` if the sky coordinate lies on the opposite hemisphere or CD is singular.
 */
export function skyToPixel(wcs: WcsParams, raDeg: number, decDeg: number): PixelCoord | null {
  if (!isValidWcsCore(wcs) || !Number.isFinite(raDeg) || !Number.isFinite(decDeg)) return null;
  if (decDeg < -90 || decDeg > 90) return null;

  const [cd11, cd12, cd21, cd22] = resolveWcsCdMatrix(wcs);
  if (
    !Number.isFinite(cd11) ||
    !Number.isFinite(cd12) ||
    !Number.isFinite(cd21) ||
    !Number.isFinite(cd22)
  ) {
    return null;
  }
  const det = cd11 * cd22 - cd12 * cd21;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-24) return null;

  let xiDeg: number;
  let etaDeg: number;

  const a0 = wcs.crval1 * DEG2RAD;
  const d0 = wcs.crval2 * DEG2RAD;
  const a = raDeg * DEG2RAD;
  const d = decDeg * DEG2RAD;
  const da = a - a0;
  const sinD = Math.sin(d);
  const cosD = Math.cos(d);
  const sinD0 = Math.sin(d0);
  const cosD0 = Math.cos(d0);
  const cosDa = Math.cos(da);
  const sinDa = Math.sin(da);
  const cosc = sinD * sinD0 + cosD * cosD0 * cosDa;

  if (wcs.projection === 'CAR') {
    const sinTheta = Math.max(-1, Math.min(1, sinD * cosD0 - cosD * sinD0 * cosDa));
    const theta = Math.asin(sinTheta);
    const phi = Math.atan2(cosD * sinDa, cosc);
    xiDeg = phi * RAD2DEG;
    etaDeg = theta * RAD2DEG;
  } else if (wcs.projection === 'TAN') {
    if (cosc <= 1e-12) return null;
    xiDeg = ((cosD * sinDa) / cosc) * RAD2DEG;
    etaDeg = ((sinD * cosD0 - cosD * sinD0 * cosDa) / cosc) * RAD2DEG;
  } else if (wcs.projection === 'SIN') {
    if (cosc < -1e-12) return null;
    xiDeg = cosD * sinDa * RAD2DEG;
    etaDeg = (sinD * cosD0 - cosD * sinD0 * cosDa) * RAD2DEG;
  } else {
    return null;
  }

  const dx = (cd22 * xiDeg - cd12 * etaDeg) / det;
  const dy = (-cd21 * xiDeg + cd11 * etaDeg) / det;
  const x = dx + wcs.crpix1 - 1;
  const y = dy + wcs.crpix2 - 1;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

/** Format Right Ascension in degrees as `HH:MM:SS.ss` with exact carry rounding. */
export function formatRaSexagesimal(raDeg: number, fracDigits = 2): string {
  if (!Number.isFinite(raDeg)) return '--:--:--';
  const digits = Number.isFinite(fracDigits) ? Math.max(0, Math.min(8, Math.floor(fracDigits))) : 2;
  const wrapped = wrapRaDeg(raDeg);
  const totalHours = wrapped / 15;
  const scale = Math.pow(10, digits);
  const totalSecRounded = Math.round(totalHours * 3600 * scale) % (86400 * scale);
  const wholeSec = Math.floor(totalSecRounded / scale);
  const fracSec = totalSecRounded % scale;
  const hh = Math.floor(wholeSec / 3600);
  const mm = Math.floor((wholeSec % 3600) / 60);
  const ss = wholeSec % 60;
  const hStr = String(hh).padStart(2, '0');
  const mStr = String(mm).padStart(2, '0');
  const sStr = String(ss).padStart(2, '0');
  if (digits <= 0) return `${hStr}:${mStr}:${sStr}`;
  return `${hStr}:${mStr}:${sStr}.${String(fracSec).padStart(digits, '0')}`;
}

/** Format Declination in degrees as `±DD:MM:SS.s` with exact carry rounding. */
export function formatDecSexagesimal(decDeg: number, fracDigits = 1): string {
  if (!Number.isFinite(decDeg)) return '--:--:--';
  const digits = Number.isFinite(fracDigits) ? Math.max(0, Math.min(8, Math.floor(fracDigits))) : 1;
  const clamped = Math.max(-90, Math.min(90, decDeg));
  const sign = clamped < 0 ? '-' : '+';
  const absDeg = Math.abs(clamped);
  const scale = Math.pow(10, digits);
  const totalArcsecRounded = Math.min(90 * 3600 * scale, Math.round(absDeg * 3600 * scale));
  const wholeArcsec = Math.floor(totalArcsecRounded / scale);
  const fracArcsec = totalArcsecRounded % scale;
  const dd = Math.floor(wholeArcsec / 3600);
  const mm = Math.floor((wholeArcsec % 3600) / 60);
  const ss = wholeArcsec % 60;
  const dStr = String(dd).padStart(2, '0');
  const mStr = String(mm).padStart(2, '0');
  const sStr = String(ss).padStart(2, '0');
  if (digits <= 0) return `${sign}${dStr}:${mStr}:${sStr}`;
  return `${sign}${dStr}:${mStr}:${sStr}.${String(fracArcsec).padStart(digits, '0')}`;
}

/** Parse RA in decimal degrees or sexagesimal (`HH:MM:SS.ss` or `HHhMMmSS.ss`). */
export function parseRaString(raw: string): number | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  if (s.includes(':') || /[hH]/.test(s)) {
    const cleaned = s.replace(/[hHmMsS]/g, ':').replace(/:+$/, '');
    const rawParts = cleaned.split(':').map((p) => p.trim());
    if (
      rawParts.length < 2 ||
      rawParts.length > 3 ||
      rawParts.some((p) => !UNSIGNED_DECIMAL_RE.test(p))
    ) {
      return null;
    }
    const parts = rawParts.map((p) => Number(p));
    if (parts.some((p) => !Number.isFinite(p))) return null;
    const h = parts[0];
    const m = parts[1];
    const sec = parts[2] ?? 0;
    if (h < 0 || h >= 24 || m < 0 || m >= 60 || sec < 0 || sec >= 60) return null;
    return wrapRaDeg((h + m / 60 + sec / 3600) * 15);
  }
  const num = parseStrictFiniteNumber(s.replace(/[dD]$/, ''));
  return num !== null ? wrapRaDeg(num) : null;
}

/** Parse Declination in decimal degrees or sexagesimal (`±DD:MM:SS.s` or `±DDdMMmSS.s`). */
export function parseDecString(raw: string): number | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[dD]?$/.test(s)) {
    const num = Number(s.replace(/[dD]$/, ''));
    if (!Number.isFinite(num) || num < -90 || num > 90) return null;
    return num === 0 ? 0 : num;
  }
  if (s.includes(':') || /[mMsS'"]/.test(s) || /[dD]\s*\d/.test(s)) {
    const sign = s.startsWith('-') ? -1 : 1;
    const unsigned = s.replace(/^[+-]/, '');
    const cleaned = unsigned.replace(/[dDmMsS'"]/g, ':').replace(/:+$/, '');
    const rawParts = cleaned.split(':').map((p) => p.trim());
    if (
      rawParts.length < 2 ||
      rawParts.length > 3 ||
      rawParts.some((p) => !UNSIGNED_DECIMAL_RE.test(p))
    ) {
      return null;
    }
    const parts = rawParts.map((p) => Number(p));
    if (parts.some((p) => !Number.isFinite(p))) return null;
    const d = parts[0];
    const m = parts[1];
    const sec = parts[2] ?? 0;
    if (d < 0 || m < 0 || m >= 60 || sec < 0 || sec >= 60) return null;
    const val = sign * (d + m / 60 + sec / 3600);
    if (!Number.isFinite(val) || val < -90 || val > 90) return null;
    return val === 0 ? 0 : val;
  }
  return null;
}

/** Pick a clean astronomical tick step in degrees for a given angular span. */
function chooseNiceSkyStepDeg(spanDeg: number, targetLines = 4): number {
  const safeSpan = Number.isFinite(spanDeg) ? spanDeg : 1;
  const safeTarget = Number.isFinite(targetLines) ? Math.max(2, targetLines) : 4;
  const raw = Math.max(1e-6, safeSpan / safeTarget);
  // Nice intervals in arcseconds: 0.5", 1", 2", 5", 10", 15", 30", 1', 2', 5', 10', 15', 30', 1°, 2°, 5°, 10°, 15°, 30°
  const niceArcsec = [
    0.5, 1, 2, 5, 10, 15, 30,
    60, 120, 300, 600, 900, 1800,
    3600, 7200, 18000, 36000, 54000, 108000,
  ];
  const rawArcsec = raw * 3600;
  for (const cand of niceArcsec) {
    if (cand >= rawArcsec * 0.75) return cand / 3600;
  }
  return Math.ceil(raw / 30) * 30;
}

/**
 * Compute smooth iso-RA and iso-Dec sky-coordinate grid curves in 0-based pixel space
 * for rendering an authentic WCS sky grid overlay on a 2D image canvas.
 */
export function computeWcsGridLines(
  wcs: WcsParams,
  width: number,
  height: number,
  targetLines = 4,
): WcsGridLine[] {
  if (
    !isValidWcsCore(wcs) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 2 ||
    height < 2
  ) {
    return [];
  }
  const safeTargetLines = Number.isFinite(targetLines) ? Math.max(1, targetLines) : 4;
  const sampleCoords: SkyCoord[] = [];
  const edgeSamples = 8;
  for (let i = 0; i <= edgeSamples; i++) {
    const fx = (i / edgeSamples) * (width - 1);
    const fy = (i / edgeSamples) * (height - 1);
    const pts: Array<[number, number]> = [
      [fx, 0],
      [fx, height - 1],
      [0, fy],
      [width - 1, fy],
    ];
    for (const [px, py] of pts) {
      const sky = pixelToSky(wcs, px, py);
      if (sky) sampleCoords.push(sky);
    }
  }
  const centerSky = pixelToSky(wcs, (width - 1) * 0.5, (height - 1) * 0.5);
  if (centerSky) sampleCoords.push(centerSky);
  if (sampleCoords.length < 4) return [];

  const refRa = centerSky ? centerSky.raDeg : sampleCoords[0].raDeg;
  let minD = Infinity;
  let maxD = -Infinity;
  let minDRa = Infinity;
  let maxDRa = -Infinity;
  for (const c of sampleCoords) {
    if (c.decDeg < minD) minD = c.decDeg;
    if (c.decDeg > maxD) maxD = c.decDeg;
    const dRa = wrapDeltaDeg(c.raDeg - refRa);
    if (dRa < minDRa) minDRa = dRa;
    if (dRa > maxDRa) maxDRa = dRa;
  }

  const decSpan = Math.max(1e-5, maxD - minD);
  const raSpan = Math.max(1e-5, maxDRa - minDRa);
  if (!Number.isFinite(decSpan) || !Number.isFinite(raSpan)) return [];
  const decStep = chooseNiceSkyStepDeg(decSpan, safeTargetLines);
  // Adjust RA step to account for cos(dec) foreshortening so grid cells stay roughly square
  const cosDec = Math.max(0.15, Math.cos(((minD + maxD) * 0.5) * DEG2RAD));
  const raStep = chooseNiceSkyStepDeg(raSpan * cosDec, safeTargetLines) / cosDec;
  // Snap RA step to nice time-second / arcminute intervals
  const raNiceStep = chooseNiceSkyStepDeg(raStep * 1.0, 1);

  const lines: WcsGridLine[] = [];
  const curveSteps = 24;

  // Iso-RA meridians
  const raStart = Math.floor((refRa + minDRa) / raNiceStep) * raNiceStep;
  const raEnd = Math.ceil((refRa + maxDRa) / raNiceStep) * raNiceStep;
  const maxIter = 12;
  let count = 0;
  if (
    Number.isFinite(raStart) &&
    Number.isFinite(raEnd) &&
    Number.isFinite(raNiceStep) &&
    raNiceStep > 0
  ) {
    for (let ra = raStart; ra <= raEnd + 1e-9 && count < maxIter; ra += raNiceStep, count++) {
      const pts: Array<[number, number]> = [];
      for (let s = 0; s <= curveSteps; s++) {
        const dec = Math.max(-89.999, Math.min(89.999, minD + ((maxD - minD) * s) / curveSteps));
        const p = skyToPixel(wcs, wrapRaDeg(ra), dec);
        if (p) pts.push([p.x, p.y]);
      }
      if (pts.length >= 2) {
        lines.push({
          axis: 'ra',
          valueDeg: wrapRaDeg(ra),
          label: formatRaSexagesimal(ra, raSpan < 0.05 ? 2 : raSpan < 0.5 ? 1 : 0),
          points: pts,
        });
      }
    }
  }

  // Iso-Dec parallels
  const decStart = Math.floor(minD / decStep) * decStep;
  const decEnd = Math.ceil(maxD / decStep) * decStep;
  count = 0;
  if (
    Number.isFinite(decStart) &&
    Number.isFinite(decEnd) &&
    Number.isFinite(decStep) &&
    decStep > 0
  ) {
    for (let dec = decStart; dec <= decEnd + 1e-9 && count < maxIter; dec += decStep, count++) {
      if (dec < -89.999 || dec > 89.999) continue;
      const pts: Array<[number, number]> = [];
      for (let s = 0; s <= curveSteps; s++) {
        const ra = wrapRaDeg(refRa + minDRa + ((maxDRa - minDRa) * s) / curveSteps);
        const p = skyToPixel(wcs, ra, dec);
        if (p) pts.push([p.x, p.y]);
      }
      if (pts.length >= 2) {
        lines.push({
          axis: 'dec',
          valueDeg: dec,
          label: formatDecSexagesimal(dec, decSpan < 0.05 ? 1 : 0),
          points: pts,
        });
      }
    }
  }

  return lines;
}

/**
 * Authentic IRAF `zscale` auto-stretch interval estimator (`zsc_zlimits`).
 *
 * Subsamples up to `nSamples` (default 1000) finite pixels, sorts them ascending,
 * and fits a straight line with iterative k-sigma outlier rejection (`kSigma = 2.5`).
 * The slope is scaled by `1 / contrast` (default `contrast = 0.25`) around the median
 * so faint diffuse emission and bright cores display with immediate observational contrast.
 */
export function computeZScale(
  values: ArrayLike<number | null>,
  opts: ZScaleOptions = {},
): ZScaleResult {
  const contrast =
    typeof opts.contrast === 'number' && Number.isFinite(opts.contrast) ? opts.contrast : 0.25;
  const maxSamples =
    typeof opts.nSamples === 'number' && Number.isFinite(opts.nSamples)
      ? Math.max(16, Math.floor(opts.nSamples))
      : 1000;
  const maxReject =
    typeof opts.maxReject === 'number' && Number.isFinite(opts.maxReject)
      ? Math.max(0, Math.min(0.99, opts.maxReject))
      : 0.5;
  const minNPixels =
    typeof opts.minNPixels === 'number' && Number.isFinite(opts.minNPixels)
      ? Math.max(5, Math.floor(opts.minNPixels))
      : 5;
  const kSigma =
    typeof opts.kSigma === 'number' && Number.isFinite(opts.kSigma) && opts.kSigma > 0
      ? opts.kSigma
      : 2.5;
  const maxIterations =
    typeof opts.maxIterations === 'number' && Number.isFinite(opts.maxIterations)
      ? Math.max(1, Math.min(50, Math.floor(opts.maxIterations)))
      : 5;

  const n = values && Number.isFinite(values.length) ? Math.max(0, Math.floor(values.length)) : 0;
  if (n === 0) {
    return { z1: 0, z2: 1, zmin: 0, zmax: 1, median: 0.5, slope: 0, nSamples: 0, converged: false };
  }

  // Collect finite pixels before striding so sparse/masked 2D maps are not starved of samples
  const finite: number[] = [];
  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (v !== null && v !== undefined && Number.isFinite(v)) {
      finite.push(v);
    }
  }

  if (finite.length === 0) {
    return { z1: 0, z2: 1, zmin: 0, zmax: 1, median: 0.5, slope: 0, nSamples: 0, converged: false };
  }

  let samples: number[];
  if (finite.length <= maxSamples) {
    samples = finite;
  } else {
    samples = [];
    const step = finite.length / maxSamples;
    for (let k = 0; k < maxSamples; k++) {
      samples.push(finite[Math.min(finite.length - 1, Math.floor(k * step))]);
    }
  }

  samples.sort((a, b) => a - b);
  const npix = samples.length;
  const zmin = samples[0];
  const zmax = samples[npix - 1];
  const center = Math.floor(npix / 2);
  const median =
    npix % 2 === 1 ? samples[center] : 0.5 * (samples[center - 1] + samples[center]);

  if (npix < minNPixels || Math.abs(zmax - zmin) <= 1e-30) {
    return {
      z1: zmin,
      z2: zmax > zmin ? zmax : zmin + 1,
      zmin,
      zmax,
      median,
      slope: 0,
      nSamples: npix,
      converged: false,
    };
  }

  const minAllowed = Math.max(minNPixels, Math.floor(npix * (1 - maxReject)));
  const mask = new Uint8Array(npix);
  mask.fill(1);

  let slope = 0;
  let converged = false;

  for (let iter = 0; iter < maxIterations; iter++) {
    let count = 0;
    let sumX = 0;
    let sumY = 0;
    for (let i = 0; i < npix; i++) {
      if (!mask[i]) continue;
      const xi = i - center;
      sumX += xi;
      sumY += samples[i];
      count++;
    }
    if (count < minAllowed) {
      converged = false;
      break;
    }

    const meanX = sumX / count;
    const meanY = sumY / count;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < npix; i++) {
      if (!mask[i]) continue;
      const dx = i - center - meanX;
      const dy = samples[i] - meanY;
      sxx += dx * dx;
      sxy += dx * dy;
    }
    if (sxx <= 1e-12) {
      converged = false;
      break;
    }

    slope = sxy / sxx;
    const intercept = meanY - slope * meanX;
    converged = true;

    let rss = 0;
    for (let i = 0; i < npix; i++) {
      if (!mask[i]) continue;
      const resid = samples[i] - (intercept + slope * (i - center));
      rss += resid * resid;
    }
    const sigma = Math.sqrt(rss / count);
    if (!Number.isFinite(sigma) || sigma <= 1e-30) {
      break;
    }

    const threshold = kSigma * sigma;
    let rejected = 0;
    for (let i = 0; i < npix; i++) {
      if (!mask[i]) continue;
      const resid = Math.abs(samples[i] - (intercept + slope * (i - center)));
      if (resid > threshold) {
        mask[i] = 0;
        rejected++;
      }
    }
    if (rejected === 0) break;
  }

  if (!converged || !Number.isFinite(slope) || slope <= 0 || contrast <= 0) {
    return { z1: zmin, z2: zmax, zmin, zmax, median, slope: 0, nSamples: npix, converged: false };
  }

  const adjSlope = slope / contrast;
  const z1 = Math.max(zmin, median - adjSlope * center);
  const z2 = Math.min(zmax, median + adjSlope * (npix - 1 - center));
  if (!(z2 > z1 + 1e-30)) {
    return { z1: zmin, z2: zmax, zmin, zmax, median, slope, nSamples: npix, converged };
  }
  return { z1, z2, zmin, zmax, median, slope, nSamples: npix, converged };
}

/** Parse a DS9 length (`12.5"`, `2'`, `0.01d`, `15p`, or plain numeric) with explicit unit. */
function parseDs9Length(
  raw: string,
  isSky: boolean,
): { value: number; unit: 'px' | 'arcsec' } | null {
  const s = raw.trim();
  if (!s) return null;
  if (!isSky) {
    const numStr = /[piPI]$/.test(s) ? s.slice(0, -1) : s;
    const v = parseStrictFiniteNumber(numStr);
    return v !== null ? { value: v, unit: 'px' } : null;
  }
  if (s.endsWith('"')) {
    const v = parseStrictFiniteNumber(s.slice(0, -1));
    return v !== null ? { value: v, unit: 'arcsec' } : null;
  }
  if (s.endsWith("'")) {
    const v = parseStrictFiniteNumber(s.slice(0, -1));
    if (v === null) return null;
    const arcsec = v * 60;
    return Number.isFinite(arcsec) ? { value: arcsec, unit: 'arcsec' } : null;
  }
  if (s.endsWith('d') || s.endsWith('D')) {
    const v = parseStrictFiniteNumber(s.slice(0, -1));
    if (v === null) return null;
    const arcsec = v * 3600;
    return Number.isFinite(arcsec) ? { value: arcsec, unit: 'arcsec' } : null;
  }
  if (s.endsWith('p') || s.endsWith('P') || s.endsWith('i') || s.endsWith('I')) {
    const v = parseStrictFiniteNumber(s.slice(0, -1));
    return v !== null ? { value: v, unit: 'px' } : null;
  }
  // Plain numeric in sky frame defaults to degrees in DS9
  const v = parseStrictFiniteNumber(s);
  if (v === null) return null;
  const arcsec = v * 3600;
  return Number.isFinite(arcsec) ? { value: arcsec, unit: 'arcsec' } : null;
}

/**
 * Local 2x2 Jacobian `[a11, a12, a21, a22]` mapping pixel offsets `(dx, dy)` to DS9 sky
 * tangent-plane offsets `(dWestArcsec, dNorthArcsec)` where West = -East and North = +Dec.
 * For standard North-up East-left WCS (`CD = [[-s, 0], [0, s]]`), this equals `[[s, 0], [0, s]]`.
 */
export function computeLocalSkyJacobian(
  wcs: WcsParams,
  px: number,
  py: number,
): [number, number, number, number] | null {
  if (!isValidWcsCore(wcs) || !Number.isFinite(px) || !Number.isFinite(py)) return null;
  const h = 1e-3;
  const p0 = pixelToSky(wcs, px, py);
  const pX = pixelToSky(wcs, px + h, py);
  const pY = pixelToSky(wcs, px, py + h);
  if (p0 && pX && pY) {
    const cosDec = Math.cos(p0.decDeg * DEG2RAD);
    if (Math.abs(cosDec) > 1e-6) {
      const a11 = (-wrapDeltaDeg(pX.raDeg - p0.raDeg) * cosDec * 3600) / h;
      const a21 = ((pX.decDeg - p0.decDeg) * 3600) / h;
      const a12 = (-wrapDeltaDeg(pY.raDeg - p0.raDeg) * cosDec * 3600) / h;
      const a22 = ((pY.decDeg - p0.decDeg) * 3600) / h;
      const det = a11 * a22 - a12 * a21;
      if (
        Number.isFinite(a11) &&
        Number.isFinite(a12) &&
        Number.isFinite(a21) &&
        Number.isFinite(a22) &&
        Number.isFinite(det) &&
        Math.abs(det) > 1e-18
      ) {
        return [a11, a12, a21, a22];
      }
    }
  }
  const [cd11, cd12, cd21, cd22] = resolveWcsCdMatrix(wcs);
  const a11 = -cd11 * 3600;
  const a12 = -cd12 * 3600;
  const a21 = cd21 * 3600;
  const a22 = cd22 * 3600;
  const det = a11 * a22 - a12 * a21;
  if (
    !Number.isFinite(a11) ||
    !Number.isFinite(a12) ||
    !Number.isFinite(a21) ||
    !Number.isFinite(a22) ||
    !Number.isFinite(det) ||
    Math.abs(det) <= 1e-18
  ) {
    return null;
  }
  return [a11, a12, a21, a22];
}

export function invert2x2(
  m: [number, number, number, number],
): [number, number, number, number] | null {
  const [a, b, c, d] = m;
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d)) {
    return null;
  }
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-18) return null;
  const out: [number, number, number, number] = [d / det, -b / det, -c / det, a / det];
  return out.every(Number.isFinite) ? out : null;
}

function normalizeAngle180(deg: number): number {
  const a = ((deg % 180) + 180) % 180;
  return Math.abs(a - 180) < 1e-9 || Math.abs(a) < 1e-9 ? 0 : a;
}

function normalizeAngle360(deg: number): number {
  const a = ((deg % 360) + 360) % 360;
  return Math.abs(a - 360) < 1e-9 || Math.abs(a) < 1e-9 ? 0 : a;
}

/**
 * Transform an ellipse `(rx, ry, angleDeg)` through an arbitrary invertible 2x2 matrix `m`
 * using the exact singular value decomposition of `m * E`.
 */
export function transformEllipse2x2(
  m: [number, number, number, number],
  rx: number,
  ry: number,
  angleDeg: number,
): { rx: number; ry: number; angleDeg: number; isCircular: boolean } {
  const theta = angleDeg * DEG2RAD;
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const u0 = rx * c;
  const u1 = rx * s;
  const v0 = -ry * s;
  const v1 = ry * c;

  const g11 = m[0] * u0 + m[1] * u1;
  const g21 = m[2] * u0 + m[3] * u1;
  const g12 = m[0] * v0 + m[1] * v1;
  const g22 = m[2] * v0 + m[3] * v1;

  const s11 = g11 * g11 + g12 * g12;
  const s22 = g21 * g21 + g22 * g22;
  const s12 = g11 * g21 + g12 * g22;

  const tr = s11 + s22;
  const diff = s11 - s22;
  const rad = Math.hypot(diff, 2 * s12);
  const r1 = Math.sqrt(Math.max(0, 0.5 * (tr + rad)));
  const r2 = Math.sqrt(Math.max(0, 0.5 * (tr - rad)));
  const isCircular = Math.abs(r1 - r2) <= 1e-4 * Math.max(r1, r2, 1e-12);
  const rawAngle = isCircular ? 0 : 0.5 * Math.atan2(2 * s12, diff) * RAD2DEG;
  return {
    rx: r1,
    ry: r2,
    angleDeg: normalizeAngle180(rawAngle),
    isCircular,
  };
}

/**
 * Transform a box `(width, height, angleDeg)` through a 2x2 matrix `m`.
 * Returns `isBox: true` when transformed edge vectors remain orthogonal; otherwise returns
 * the exact transformed half-edge vectors `u`, `v` for parallelogram / polygon representation.
 */
export function transformBox2x2(
  m: [number, number, number, number],
  width: number,
  height: number,
  angleDeg: number,
): {
  isBox: boolean;
  width: number;
  height: number;
  angleDeg: number;
  u: [number, number];
  v: [number, number];
} {
  const theta = angleDeg * DEG2RAD;
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const u0 = 0.5 * width * c;
  const u1 = 0.5 * width * s;
  const v0 = -0.5 * height * s;
  const v1 = 0.5 * height * c;

  const ux = m[0] * u0 + m[1] * u1;
  const uy = m[2] * u0 + m[3] * u1;
  const vx = m[0] * v0 + m[1] * v1;
  const vy = m[2] * v0 + m[3] * v1;

  const lenU = Math.hypot(ux, uy);
  const lenV = Math.hypot(vx, vy);
  const denom = Math.max(1e-18, lenU * lenV);
  const cosOrth = Math.abs(ux * vx + uy * vy) / denom;
  const isBox = Number.isFinite(cosOrth) && cosOrth <= 1e-3;
  return {
    isBox,
    width: 2 * lenU,
    height: 2 * lenV,
    angleDeg: isBox ? normalizeAngle360(Math.atan2(uy, ux) * RAD2DEG) : 0,
    u: [ux, uy],
    v: [vx, vy],
  };
}

/**
 * Compute normalized canvas-space North and East compass unit vectors from the local WCS Jacobian.
 * When `yUp` is true (FITS convention: pixel y=0 at bottom), pixel +dy maps to canvas -dy.
 */
export function computeWcsCompassVectors(
  wcs: WcsParams,
  px: number,
  py: number,
  yUp = true,
): { north: [number, number]; east: [number, number] } {
  const jac = computeLocalSkyJacobian(wcs, px, py);
  const inv = jac ? invert2x2(jac) : null;
  if (!inv) {
    return { north: [0, -1], east: [-1, 0] };
  }
  const ySign = yUp ? -1 : 1;
  // inv maps (dWest, dNorth) -> (dx_px, dy_px)
  // North = (0, +1) -> (inv[1], inv[3]); East = (-1, 0) -> (-inv[0], -inv[2])
  const nx = inv[1];
  const ny = inv[3] * ySign;
  const nLen = Math.hypot(nx, ny);
  const ex = -inv[0];
  const ey = -inv[2] * ySign;
  const eLen = Math.hypot(ex, ey);
  if (!Number.isFinite(nLen) || nLen <= 0 || !Number.isFinite(eLen) || eLen <= 0) {
    return { north: [0, -1], east: [-1, 0] };
  }
  return {
    north: [nx / nLen, ny / nLen],
    east: [ex / eLen, ey / eLen],
  };
}

function parseDs9Point(
  xRaw: string,
  yRaw: string,
  frame: Ds9CoordFrame,
  wcs?: WcsParams,
): PixelCoord | null {
  if (frame === 'image') {
    const x = parseStrictFiniteNumber(xRaw);
    const y = parseStrictFiniteNumber(yRaw);
    if (x === null || y === null) return null;
    // DS9 image coordinates are 1-based FITS pixel centers -> 0-based pixel centers
    return { x: x - 1, y: y - 1 };
  }
  if (!wcs) return null;
  const ra = parseRaString(xRaw);
  const dec = parseDecString(yRaw);
  if (ra === null || dec === null) return null;
  return skyToPixel(wcs, ra, dec);
}

/**
 * Parse a standard SAOImage DS9 v4.1 `.reg` file into 0-based pixel-center `Ds9Region[]`.
 * Supports `image`, `fk5`, and `icrs` frames and `circle`, `annulus`, `box`, `ellipse`,
 * `polygon`, and `line` shapes.
 */
export function parseDs9Regions(text: string, wcs?: WcsParams): Ds9ParseResult {
  let frame: Ds9CoordFrame = 'image';
  const regions: Ds9Region[] = [];
  const warnings: string[] = [];

  if (typeof text !== 'string' || text.length === 0) {
    return { frame, regions, warnings };
  }

  let boundedText = text;
  if (boundedText.length > MAX_DS9_INPUT_CHARS) {
    boundedText = boundedText.slice(0, MAX_DS9_INPUT_CHARS);
    warnings.push(`Input exceeded ${MAX_DS9_INPUT_CHARS} characters and was truncated.`);
  }

  const lines = boundedText.split(/\r?\n/);
  const limit = Math.min(lines.length, HARD_MAX_DS9_LINES);
  if (lines.length > HARD_MAX_DS9_LINES) {
    warnings.push(`Region file exceeded ${HARD_MAX_DS9_LINES} lines and was truncated.`);
  }
  for (let lineIdx = 0; lineIdx < limit; lineIdx++) {
    const rawLine = lines[lineIdx].trim();
    if (!rawLine || rawLine.startsWith('#')) continue;

    // Split inline metadata comment `# color=... text={...}`
    const hashIdx = rawLine.indexOf('#');
    const body = (hashIdx >= 0 ? rawLine.slice(0, hashIdx) : rawLine).trim();
    const meta = hashIdx >= 0 ? rawLine.slice(hashIdx + 1) : '';
    if (!body) continue;

    // Support semicolon-separated frame prefixes and shapes on a single line (e.g. `fk5;circle(...)`)
    const statements = body
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);

    const colorMatch = meta.match(/\bcolor\s*=\s*([^\s]+)/i);
    const labelMatch = meta.match(/\btext\s*=\s*(?:\{([^}]*)\}|"([^"]*)"|([^\s]+))/i);
    const color = colorMatch && SAFE_COLOR_RE.test(colorMatch[1]) ? colorMatch[1] : undefined;
    const label = labelMatch ? labelMatch[1] ?? labelMatch[2] ?? labelMatch[3] : undefined;

    for (const stmt of statements) {
      const stmtLower = stmt.toLowerCase();
      if (stmtLower === 'global' || stmtLower.startsWith('global ')) continue;
      if (stmtLower === 'image' || stmtLower === 'physical') {
        frame = 'image';
        continue;
      }
      if (stmtLower === 'fk5' || stmtLower === 'j2000') {
        frame = 'fk5';
        continue;
      }
      if (stmtLower === 'icrs') {
        frame = 'icrs';
        continue;
      }

      if (regions.length >= HARD_MAX_DS9_REGIONS) {
        warnings.push(`Region count exceeded ${HARD_MAX_DS9_REGIONS} and remaining regions were skipped.`);
        return { frame, regions, warnings };
      }

      const m = stmt.match(/^([+-])?\s*([a-zA-Z]+)\s*\(([^)]+)\)$/);
      if (!m) {
        warnings.push(`Line ${lineIdx + 1}: unrecognized syntax "${stmt.slice(0, 64)}"`);
        continue;
      }
      const exclude = m[1] === '-';
      const shape = m[2].toLowerCase();
      const args = m[3].split(',').map((a) => a.trim());
      if (args.some((a) => a.length === 0)) {
        warnings.push(`Line ${lineIdx + 1}: empty argument in "${shape}"`);
        continue;
      }
      const isSky = frame === 'fk5' || frame === 'icrs';
      const metaFields = {
        ...(label !== undefined ? { label } : {}),
        ...(color !== undefined ? { color } : {}),
        ...(exclude ? { exclude: true } : {}),
      };

      if (isSky && !wcs) {
        warnings.push(`Line ${lineIdx + 1}: WCS required to convert ${frame} region "${shape}"`);
        continue;
      }

      if (shape === 'circle' && args.length >= 3) {
        const pt = parseDs9Point(args[0], args[1], frame, wcs);
        const rLen = parseDs9Length(args[2], isSky);
        if (!pt || !rLen || rLen.value <= 0) {
          warnings.push(`Line ${lineIdx + 1}: invalid circle arguments`);
          continue;
        }
        if (!isSky || rLen.unit === 'px') {
          regions.push({ kind: 'circle', cx: pt.x, cy: pt.y, r: rLen.value, ...metaFields });
        } else {
          const jac = computeLocalSkyJacobian(wcs!, pt.x, pt.y);
          const inv = jac ? invert2x2(jac) : null;
          if (!inv) {
            warnings.push(`Line ${lineIdx + 1}: singular WCS for circle`);
            continue;
          }
          const t = transformEllipse2x2(inv, rLen.value, rLen.value, 0);
          if (!Number.isFinite(t.rx) || !Number.isFinite(t.ry) || t.rx <= 0 || t.ry <= 0) {
            warnings.push(`Line ${lineIdx + 1}: invalid transformed circle radius`);
            continue;
          }
          if (t.isCircular) {
            regions.push({ kind: 'circle', cx: pt.x, cy: pt.y, r: 0.5 * (t.rx + t.ry), ...metaFields });
          } else {
            regions.push({
              kind: 'ellipse',
              cx: pt.x,
              cy: pt.y,
              rx: t.rx,
              ry: t.ry,
              angle_deg: t.angleDeg,
              ...metaFields,
            });
          }
        }
      } else if (shape === 'annulus' && args.length >= 4) {
        const pt = parseDs9Point(args[0], args[1], frame, wcs);
        const r1Len = parseDs9Length(args[2], isSky);
        const r2Len = parseDs9Length(args[3], isSky);
        if (!pt || !r1Len || !r2Len) {
          warnings.push(`Line ${lineIdx + 1}: invalid annulus arguments`);
          continue;
        }
        const jac = isSky ? computeLocalSkyJacobian(wcs!, pt.x, pt.y) : null;
        const inv = jac ? invert2x2(jac) : null;
        const localPxPerArcsec = inv ? Math.sqrt(Math.abs(inv[0] * inv[3] - inv[1] * inv[2])) : 1;
        if (isSky && (r1Len.unit === 'arcsec' || r2Len.unit === 'arcsec') && !inv) {
          warnings.push(`Line ${lineIdx + 1}: singular WCS for annulus`);
          continue;
        }
        const r1 = r1Len.unit === 'arcsec' ? r1Len.value * localPxPerArcsec : r1Len.value;
        const r2 = r2Len.unit === 'arcsec' ? r2Len.value * localPxPerArcsec : r2Len.value;
        if (Number.isFinite(r1) && Number.isFinite(r2) && r2 > r1 && r1 >= 0) {
          regions.push({ kind: 'annulus', cx: pt.x, cy: pt.y, r_inner: r1, r_outer: r2, ...metaFields });
        } else {
          warnings.push(`Line ${lineIdx + 1}: invalid annulus arguments`);
        }
      } else if (shape === 'box' && args.length >= 4) {
        const pt = parseDs9Point(args[0], args[1], frame, wcs);
        const wLen = parseDs9Length(args[2], isSky);
        const hLen = parseDs9Length(args[3], isSky);
        const angle = args.length >= 5 ? parseStrictFiniteNumber(args[4]) : 0;
        if (!pt || !wLen || !hLen || wLen.value <= 0 || hLen.value <= 0 || angle === null) {
          warnings.push(`Line ${lineIdx + 1}: invalid box arguments`);
          continue;
        }
        if (!isSky || (wLen.unit === 'px' && hLen.unit === 'px')) {
          regions.push({
            kind: 'box',
            cx: pt.x,
            cy: pt.y,
            width: wLen.value,
            height: hLen.value,
            angle_deg: angle,
            ...metaFields,
          });
        } else {
          const jac = computeLocalSkyJacobian(wcs!, pt.x, pt.y);
          const inv = jac ? invert2x2(jac) : null;
          if (!jac || !inv) {
            warnings.push(`Line ${lineIdx + 1}: singular WCS for box`);
            continue;
          }
          const localArcsecPerPx = Math.sqrt(Math.abs(jac[0] * jac[3] - jac[1] * jac[2]));
          const wArcsec = wLen.unit === 'arcsec' ? wLen.value : wLen.value * localArcsecPerPx;
          const hArcsec = hLen.unit === 'arcsec' ? hLen.value : hLen.value * localArcsecPerPx;
          if (!Number.isFinite(wArcsec) || !Number.isFinite(hArcsec) || wArcsec <= 0 || hArcsec <= 0) {
            warnings.push(`Line ${lineIdx + 1}: invalid box scale`);
            continue;
          }
          const t = transformBox2x2(inv, wArcsec, hArcsec, angle);
          if (t.isBox) {
            if (!Number.isFinite(t.width) || !Number.isFinite(t.height) || t.width <= 0 || t.height <= 0) {
              warnings.push(`Line ${lineIdx + 1}: invalid transformed box size`);
              continue;
            }
            regions.push({
              kind: 'box',
              cx: pt.x,
              cy: pt.y,
              width: t.width,
              height: t.height,
              angle_deg: t.angleDeg,
              ...metaFields,
            });
          } else {
            const [ux, uy] = t.u;
            const [vx, vy] = t.v;
            if (
              !Number.isFinite(ux) ||
              !Number.isFinite(uy) ||
              !Number.isFinite(vx) ||
              !Number.isFinite(vy)
            ) {
              warnings.push(`Line ${lineIdx + 1}: invalid transformed box vertices`);
              continue;
            }
            regions.push({
              kind: 'polygon',
              vertices: [
                [pt.x - ux - vx, pt.y - uy - vy],
                [pt.x + ux - vx, pt.y + uy - vy],
                [pt.x + ux + vx, pt.y + uy + vy],
                [pt.x - ux + vx, pt.y - uy + vy],
              ],
              ...metaFields,
            });
          }
        }
      } else if (shape === 'ellipse' && args.length >= 4) {
        const pt = parseDs9Point(args[0], args[1], frame, wcs);
        const rxLen = parseDs9Length(args[2], isSky);
        const ryLen = parseDs9Length(args[3], isSky);
        const angle = args.length >= 5 ? parseStrictFiniteNumber(args[4]) : 0;
        if (!pt || !rxLen || !ryLen || rxLen.value <= 0 || ryLen.value <= 0 || angle === null) {
          warnings.push(`Line ${lineIdx + 1}: invalid ellipse arguments`);
          continue;
        }
        if (!isSky || (rxLen.unit === 'px' && ryLen.unit === 'px')) {
          regions.push({
            kind: 'ellipse',
            cx: pt.x,
            cy: pt.y,
            rx: rxLen.value,
            ry: ryLen.value,
            angle_deg: angle,
            ...metaFields,
          });
        } else {
          const jac = computeLocalSkyJacobian(wcs!, pt.x, pt.y);
          const inv = jac ? invert2x2(jac) : null;
          if (!jac || !inv) {
            warnings.push(`Line ${lineIdx + 1}: singular WCS for ellipse`);
            continue;
          }
          const localArcsecPerPx = Math.sqrt(Math.abs(jac[0] * jac[3] - jac[1] * jac[2]));
          const rxArcsec = rxLen.unit === 'arcsec' ? rxLen.value : rxLen.value * localArcsecPerPx;
          const ryArcsec = ryLen.unit === 'arcsec' ? ryLen.value : ryLen.value * localArcsecPerPx;
          if (!Number.isFinite(rxArcsec) || !Number.isFinite(ryArcsec) || rxArcsec <= 0 || ryArcsec <= 0) {
            warnings.push(`Line ${lineIdx + 1}: invalid ellipse scale`);
            continue;
          }
          const t = transformEllipse2x2(inv, rxArcsec, ryArcsec, angle);
          if (!Number.isFinite(t.rx) || !Number.isFinite(t.ry) || t.rx <= 0 || t.ry <= 0) {
            warnings.push(`Line ${lineIdx + 1}: invalid transformed ellipse size`);
            continue;
          }
          regions.push({
            kind: 'ellipse',
            cx: pt.x,
            cy: pt.y,
            rx: t.rx,
            ry: t.ry,
            angle_deg: t.angleDeg,
            ...metaFields,
          });
        }
      } else if (shape === 'polygon' && args.length >= 6 && args.length % 2 === 0) {
        const verts: Array<[number, number]> = [];
        let valid = true;
        for (let i = 0; i < args.length; i += 2) {
          const pt = parseDs9Point(args[i], args[i + 1], frame, wcs);
          if (!pt) {
            valid = false;
            break;
          }
          verts.push([pt.x, pt.y]);
        }
        if (valid && verts.length >= 3) {
          regions.push({ kind: 'polygon', vertices: verts, ...metaFields });
        } else {
          warnings.push(`Line ${lineIdx + 1}: invalid polygon arguments`);
        }
      } else if (shape === 'line' && args.length >= 4) {
        const p0 = parseDs9Point(args[0], args[1], frame, wcs);
        const p1 = parseDs9Point(args[2], args[3], frame, wcs);
        const wMatch = meta.match(/\bwidth\s*=\s*([^\s]+)/i);
        const parsedWidth = wMatch ? parseStrictFiniteNumber(wMatch[1]) : null;
        const widthPx = parsedWidth !== null ? Math.max(1, parsedWidth) : 3.0;
        if (p0 && p1) {
          regions.push({ kind: 'slit', x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y, width_px: widthPx, ...metaFields });
        } else {
          warnings.push(`Line ${lineIdx + 1}: invalid line arguments`);
        }
      } else {
        warnings.push(`Line ${lineIdx + 1}: unsupported DS9 shape "${shape}"`);
      }
    }
  }

  return { frame, regions, warnings };
}

/**
 * Serialize 0-based pixel-center `Ds9Region[]` into a standards-compliant SAOImage DS9 v4.1 `.reg` string.
 * When `frame` is `fk5` or `icrs` and `wcs` is provided, coordinates are emitted in sexagesimal
 * RA/Dec and angular sizes in arcseconds (`"`), transformed through the full local WCS Jacobian.
 */
export function exportDs9Regions(
  regions: ReadonlyArray<Ds9Region>,
  opts: Ds9ExportOptions = {},
): string {
  const frame: Ds9CoordFrame =
    (opts.frame === 'fk5' || opts.frame === 'icrs') && opts.wcs ? opts.frame : 'image';
  const isSky = frame === 'fk5' || frame === 'icrs';
  const wcs = opts.wcs;
  const defaultColor = opts.color && SAFE_COLOR_RE.test(opts.color) ? opts.color : 'green';

  const lines: string[] = [
    '# Region file format: DS9 version 4.1',
    `global color=${defaultColor} dashlist=8 3 width=1 font="helvetica 10 normal roman" select=1 highlite=1 dash=0 fixed=0 edit=1 move=1 delete=1 include=1 source=1`,
    frame,
  ];

  const fmtPoint = (x: number, y: number): string | null => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (!isSky || !wcs) {
      return `${(x + 1).toFixed(4)},${(y + 1).toFixed(4)}`;
    }
    const sky = pixelToSky(wcs, x, y);
    if (!sky) return null;
    return `${formatRaSexagesimal(sky.raDeg, 3)},${formatDecSexagesimal(sky.decDeg, 2)}`;
  };

  const fmtArcsec = (val: number): string | null =>
    Number.isFinite(val) && val >= 0 ? `${val.toFixed(3)}"` : null;

  const fmtMeta = (reg: Ds9Region, extra?: string): string => {
    const parts: string[] = [];
    if (extra) parts.push(extra);
    if (reg.color && SAFE_COLOR_RE.test(reg.color) && reg.color !== defaultColor) {
      parts.push(`color=${reg.color}`);
    }
    if (reg.label) {
      const cleanLabel = reg.label.replace(/[\r\n{}]/g, ' ').trim();
      if (cleanLabel) parts.push(`text={${cleanLabel}}`);
    }
    return parts.length > 0 ? ` # ${parts.join(' ')}` : '';
  };

  for (const reg of regions) {
    const prefix = reg.exclude ? '-' : '';
    if (reg.kind === 'circle') {
      if (!Number.isFinite(reg.r) || reg.r <= 0) continue;
      const pt = fmtPoint(reg.cx, reg.cy);
      if (!pt) continue;
      if (!isSky || !wcs) {
        lines.push(`${prefix}circle(${pt},${reg.r.toFixed(4)})${fmtMeta(reg)}`);
      } else {
        const jac = computeLocalSkyJacobian(wcs, reg.cx, reg.cy);
        if (!jac) continue;
        const t = transformEllipse2x2(jac, reg.r, reg.r, 0);
        if (t.isCircular) {
          const rStr = fmtArcsec(0.5 * (t.rx + t.ry));
          if (rStr) lines.push(`${prefix}circle(${pt},${rStr})${fmtMeta(reg)}`);
        } else {
          const rxStr = fmtArcsec(t.rx);
          const ryStr = fmtArcsec(t.ry);
          if (rxStr && ryStr && Number.isFinite(t.angleDeg)) {
            lines.push(
              `${prefix}ellipse(${pt},${rxStr},${ryStr},${t.angleDeg.toFixed(2)})${fmtMeta(reg)}`,
            );
          }
        }
      }
    } else if (reg.kind === 'annulus') {
      if (
        !Number.isFinite(reg.r_inner) ||
        !Number.isFinite(reg.r_outer) ||
        reg.r_inner < 0 ||
        reg.r_outer <= reg.r_inner
      ) {
        continue;
      }
      const pt = fmtPoint(reg.cx, reg.cy);
      if (!pt) continue;
      if (!isSky || !wcs) {
        lines.push(`${prefix}annulus(${pt},${reg.r_inner.toFixed(4)},${reg.r_outer.toFixed(4)})${fmtMeta(reg)}`);
      } else {
        const jac = computeLocalSkyJacobian(wcs, reg.cx, reg.cy);
        if (!jac) continue;
        const localArcsecPerPx = Math.sqrt(Math.abs(jac[0] * jac[3] - jac[1] * jac[2]));
        const rInStr = fmtArcsec(reg.r_inner * localArcsecPerPx);
        const rOutStr = fmtArcsec(reg.r_outer * localArcsecPerPx);
        if (rInStr && rOutStr) {
          lines.push(`${prefix}annulus(${pt},${rInStr},${rOutStr})${fmtMeta(reg)}`);
        }
      }
    } else if (reg.kind === 'box') {
      if (
        !Number.isFinite(reg.width) ||
        !Number.isFinite(reg.height) ||
        !Number.isFinite(reg.angle_deg) ||
        reg.width <= 0 ||
        reg.height <= 0
      ) {
        continue;
      }
      const pt = fmtPoint(reg.cx, reg.cy);
      if (!pt) continue;
      if (!isSky || !wcs) {
        lines.push(
          `${prefix}box(${pt},${reg.width.toFixed(4)},${reg.height.toFixed(4)},${reg.angle_deg.toFixed(2)})${fmtMeta(reg)}`,
        );
      } else {
        const jac = computeLocalSkyJacobian(wcs, reg.cx, reg.cy);
        if (!jac) continue;
        const t = transformBox2x2(jac, reg.width, reg.height, reg.angle_deg);
        if (t.isBox) {
          const wStr = fmtArcsec(t.width);
          const hStr = fmtArcsec(t.height);
          if (wStr && hStr && Number.isFinite(t.angleDeg)) {
            lines.push(
              `${prefix}box(${pt},${wStr},${hStr},${t.angleDeg.toFixed(2)})${fmtMeta(reg)}`,
            );
          }
        } else {
          const theta = reg.angle_deg * DEG2RAD;
          const c = Math.cos(theta);
          const s = Math.sin(theta);
          const ux = 0.5 * reg.width * c;
          const uy = 0.5 * reg.width * s;
          const vx = -0.5 * reg.height * s;
          const vy = 0.5 * reg.height * c;
          const corners: Array<[number, number]> = [
            [reg.cx - ux - vx, reg.cy - uy - vy],
            [reg.cx + ux - vx, reg.cy + uy - vy],
            [reg.cx + ux + vx, reg.cy + uy + vy],
            [reg.cx - ux + vx, reg.cy - uy + vy],
          ];
          const pts: string[] = [];
          for (const [cx, cy] of corners) {
            const p = fmtPoint(cx, cy);
            if (p) pts.push(p);
          }
          if (pts.length === 4) {
            lines.push(`${prefix}polygon(${pts.join(',')})${fmtMeta(reg)}`);
          }
        }
      }
    } else if (reg.kind === 'ellipse') {
      if (
        !Number.isFinite(reg.rx) ||
        !Number.isFinite(reg.ry) ||
        !Number.isFinite(reg.angle_deg) ||
        reg.rx <= 0 ||
        reg.ry <= 0
      ) {
        continue;
      }
      const pt = fmtPoint(reg.cx, reg.cy);
      if (!pt) continue;
      if (!isSky || !wcs) {
        lines.push(
          `${prefix}ellipse(${pt},${reg.rx.toFixed(4)},${reg.ry.toFixed(4)},${reg.angle_deg.toFixed(2)})${fmtMeta(reg)}`,
        );
      } else {
        const jac = computeLocalSkyJacobian(wcs, reg.cx, reg.cy);
        if (!jac) continue;
        const t = transformEllipse2x2(jac, reg.rx, reg.ry, reg.angle_deg);
        const rxStr = fmtArcsec(t.rx);
        const ryStr = fmtArcsec(t.ry);
        if (rxStr && ryStr && Number.isFinite(t.angleDeg)) {
          lines.push(
            `${prefix}ellipse(${pt},${rxStr},${ryStr},${t.angleDeg.toFixed(2)})${fmtMeta(reg)}`,
          );
        }
      }
    } else if (reg.kind === 'polygon' && reg.vertices.length >= 3) {
      const pts: string[] = [];
      for (const [vx, vy] of reg.vertices) {
        const p = fmtPoint(vx, vy);
        if (p) pts.push(p);
      }
      if (pts.length >= 3) {
        lines.push(`${prefix}polygon(${pts.join(',')})${fmtMeta(reg)}`);
      }
    } else if (reg.kind === 'slit') {
      const p0 = fmtPoint(reg.x0, reg.y0);
      const p1 = fmtPoint(reg.x1, reg.y1);
      const safeWidth = Number.isFinite(reg.width_px) && reg.width_px > 0 ? reg.width_px : 3.0;
      if (p0 && p1) {
        lines.push(
          `${prefix}line(${p0},${p1})${fmtMeta(reg, `line=0 0 width=${safeWidth.toFixed(2)}`)}`,
        );
      }
    }
  }

  return `${lines.join('\n')}\n`;
}

function computeMedian(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

/**
 * Compute exact circular & annular aperture photometry on a 2D image array (`values[iy * width + ix]`).
 *
 * - Sums all finite pixels whose 0-based pixel centers `(ix, iy)` satisfy `hypot(ix - cx, iy - cy) <= r`.
 * - Estimates the sky background per pixel via the median of finite pixels in the sky annulus
 *   `rInner < dist <= rOuter` and estimates per-pixel sky noise via robust `1.4826 * MAD`.
 * - Computes background-subtracted net flux `rawFlux - skyMedian * aperturePixels`,
 *   standard aperture uncertainty `skySigma * sqrt(N_ap * (1 + N_ap / N_sky))`, and `S/N`.
 */
export function computeAperturePhotometry(
  values: ArrayLike<number | null>,
  width: number,
  height: number,
  aperture: CircularAperture,
  skyAnnulus?: SkyAnnulus,
): AperturePhotometryResult {
  const safeW = Number.isFinite(width) && width > 0 ? Math.floor(width) : 0;
  const safeH = Number.isFinite(height) && height > 0 ? Math.floor(height) : 0;
  const rAp =
    aperture && typeof aperture.r === 'number' && Number.isFinite(aperture.r)
      ? Math.max(0.5, aperture.r)
      : 0.5;
  const rawSkyIn =
    skyAnnulus && typeof skyAnnulus.rInner === 'number' && Number.isFinite(skyAnnulus.rInner)
      ? skyAnnulus.rInner
      : rAp * 1.25;
  const rSkyIn = Math.max(rAp, rawSkyIn);
  const rawSkyOut =
    skyAnnulus && typeof skyAnnulus.rOuter === 'number' && Number.isFinite(skyAnnulus.rOuter)
      ? skyAnnulus.rOuter
      : Math.max(rAp * 1.75, rSkyIn + 3.0);
  const rSkyOut = Math.max(rSkyIn + 1.0, rawSkyOut);

  if (
    !values ||
    !Number.isFinite(values.length) ||
    values.length === 0 ||
    safeW === 0 ||
    safeH === 0 ||
    !aperture ||
    !Number.isFinite(aperture.cx) ||
    !Number.isFinite(aperture.cy)
  ) {
    return {
      aperturePixels: 0,
      rawFlux: 0,
      meanFlux: 0,
      peakFlux: 0,
      skyPixels: 0,
      skyMedian: 0,
      skyMad: 0,
      skySigma: 0,
      backgroundTotal: 0,
      netFlux: 0,
      fluxError: 0,
      snr: 0,
      apertureRadiusPx: rAp,
      skyInnerRadiusPx: rSkyIn,
      skyOuterRadiusPx: rSkyOut,
    };
  }

  const rAp2 = rAp * rAp;
  const rSkyIn2 = rSkyIn * rSkyIn;
  const rSkyOut2 = rSkyOut * rSkyOut;

  const xMin = Math.max(0, Math.floor(aperture.cx - rSkyOut));
  const xMax = Math.min(safeW - 1, Math.ceil(aperture.cx + rSkyOut));
  const yMin = Math.max(0, Math.floor(aperture.cy - rSkyOut));
  const yMax = Math.min(safeH - 1, Math.ceil(aperture.cy + rSkyOut));
  const valLen = Math.floor(values.length);

  let aperturePixels = 0;
  let rawFlux = 0;
  let peakFlux = -Infinity;
  const skySamples: number[] = [];

  for (let iy = yMin; iy <= yMax; iy++) {
    const dy = iy - aperture.cy;
    const dy2 = dy * dy;
    const rowOff = iy * safeW;
    for (let ix = xMin; ix <= xMax; ix++) {
      const idx = rowOff + ix;
      if (idx < 0 || idx >= valLen) continue;
      const dx = ix - aperture.cx;
      const d2 = dx * dx + dy2;
      if (d2 > rSkyOut2) continue;
      const v = values[idx];
      if (v === null || v === undefined || !Number.isFinite(v)) continue;
      if (d2 <= rAp2) {
        aperturePixels++;
        rawFlux += v;
        if (v > peakFlux) peakFlux = v;
      } else if (d2 > rSkyIn2) {
        skySamples.push(v);
      }
    }
  }

  const meanFlux = aperturePixels > 0 ? rawFlux / aperturePixels : 0;
  if (!Number.isFinite(peakFlux)) peakFlux = 0;

  let skyMedian = 0;
  let skyMad = 0;
  let skySigma = 0;
  const skyPixels = skySamples.length;
  if (skyPixels > 0) {
    skySamples.sort((a, b) => a - b);
    skyMedian = computeMedian(skySamples);
    const absDevs = new Array<number>(skyPixels);
    for (let i = 0; i < skyPixels; i++) {
      absDevs[i] = Math.abs(skySamples[i] - skyMedian);
    }
    absDevs.sort((a, b) => a - b);
    skyMad = computeMedian(absDevs);
    skySigma = MAD_TO_SIGMA * skyMad;
    if (skySigma <= 1e-30 && skyPixels > 1) {
      // Fallback to sample RMS if MAD collapses on quantized data
      let varSum = 0;
      for (let i = 0; i < skyPixels; i++) {
        const d = skySamples[i] - skyMedian;
        varSum += d * d;
      }
      skySigma = Math.sqrt(varSum / (skyPixels - 1));
    }
  }

  const backgroundTotal = skyMedian * aperturePixels;
  const netFlux = rawFlux - backgroundTotal;
  const fluxError =
    aperturePixels > 0 && skySigma > 0
      ? skySigma * Math.sqrt(aperturePixels * (1 + (skyPixels > 0 ? aperturePixels / skyPixels : 0)))
      : 0;
  const snr =
    fluxError > 0
      ? netFlux / fluxError
      : netFlux > 0
        ? Number.POSITIVE_INFINITY
        : 0;

  return {
    aperturePixels,
    rawFlux,
    meanFlux,
    peakFlux,
    skyPixels,
    skyMedian,
    skyMad,
    skySigma,
    backgroundTotal,
    netFlux,
    fluxError,
    snr,
    apertureRadiusPx: rAp,
    skyInnerRadiusPx: rSkyIn,
    skyOuterRadiusPx: rSkyOut,
  };
}
