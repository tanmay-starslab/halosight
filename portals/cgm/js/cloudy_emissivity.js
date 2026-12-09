// CLOUDY c17.03 (FG11 UVB, GASS10 solar abundances) Line Emissivity Surface Brightness engine.
// Lazy-loads the 245,952-byte quantized 4D table data/cloudy_emissivity_z0.bin ONLY when Emission mode is activated
// (0 bytes added to initial first-frame load). Synthesizes a Uint8Array(N^3) 3D volume emissivity cube
// log10(epsilon [erg s^-1 cm^-3]) over [-48.0, -12.0] via exact trilinear interpolation in (log10 nH, log10 Z/Zsun, log10 T).

export const CLOUDY_LUT_URL = new URL("../data/cloudy_emissivity_z0.bin?v=20261124c", import.meta.url).href;
export const CLOUDY_EPS_MIN = -48.0;
export const CLOUDY_EPS_MAX = -12.0;
export const CLOUDY_EPS_NEGLIGIBLE = -60.0;
// Float32 shift reference: encoding log10(eps) - (-25.0) maps [-48, -12] -> [-23, +13] so 10^(eps - ref)
// stays strictly inside normal IEEE-754 float32 range [1e-23, 1e+13] with zero underflow or overflow.
export const CLOUDY_EPS_REF = -25.0;
export const LOG10_4PI_ARCSEC2_PER_SR = 11.7280614585;
export const LOG10_CM_PER_KPC = 21.4893505383;
export const CLOUDY_DEFAULT_LINE = "Ha_6563";
export const CLOUDY_FALLBACK_LOGZ = -0.5;

export const CLOUDY_GRID = {
  nHMin: -7.0, nHMax: 4.0, nHLen: 56,
  ZMin: -3.0, ZMax: 1.0, ZLen: 6,
  TMin: 3.0, TMax: 9.0, TLen: 61,
};

export const CLOUDY_LINES = [
  {id: "Ha_6563", label: "Hα 6563 Å", short: "Hα", wave_A: 6562.81, band: "Optical", sb_range: [-21.5, -14.5], cmap: "magma"},
  {id: "Lya_1216", label: "Lyα 1216 Å", short: "Lyα", wave_A: 1215.67, band: "FUV", sb_range: [-21.0, -14.0], cmap: "magma"},
  {id: "OII_3727", label: "[O II] 3727/29 Å", short: "[O II]", wave_A: 3727.42, band: "Optical", sb_range: [-22.0, -15.0], cmap: "inferno"},
  {id: "OIII_5007", label: "[O III] 5007 Å", short: "[O III]", wave_A: 5006.84, band: "Optical", sb_range: [-22.0, -15.0], cmap: "viridis"},
  {id: "NII_6583", label: "[N II] 6583 Å", short: "[N II]", wave_A: 6583.45, band: "Optical", sb_range: [-22.5, -15.5], cmap: "magma"},
  {id: "MgII_2798", label: "Mg II 2796/03 Å", short: "Mg II", wave_A: 2798.0, band: "NUV", sb_range: [-22.5, -15.5], cmap: "inferno"},
  {id: "CIII_977", label: "C III 977 Å", short: "C III", wave_A: 977.02, band: "FUV", sb_range: [-22.5, -16.0], cmap: "viridis"},
  {id: "CIV_1548", label: "C IV 1548/51 Å", short: "C IV", wave_A: 1549.06, band: "FUV", sb_range: [-23.0, -16.5], cmap: "inferno"},
  {id: "OVI_1032", label: "O VI 1032/38 Å", short: "O VI", wave_A: 1033.82, band: "FUV", sb_range: [-23.0, -16.5], cmap: "inferno"},
  {id: "OVII_21.6", label: "O VII 21.6 Å", short: "O VII", wave_A: 21.602, band: "X-ray", sb_range: [-24.0, -17.5], cmap: "magma"},
  {id: "OVIII_18.97", label: "O VIII 18.97 Å", short: "O VIII", wave_A: 18.971, band: "X-ray", sb_range: [-24.0, -17.0], cmap: "magma"},
  {id: "FeXXV_1.85", label: "Fe XXV 1.85 Å", short: "Fe XXV", wave_A: 1.8504, band: "X-ray", sb_range: [-24.5, -16.5], cmap: "magma"},
];

export const CLOUDY_LINE_IDS = CLOUDY_LINES.map(l => l.id);
export const isCloudyLine = id => CLOUDY_LINE_IDS.includes(id);
export function cloudyLineMeta(id) {
  return CLOUDY_LINES.find(l => l.id === id) || CLOUDY_LINES[0];
}
export function cloudyLineIndex(id) {
  const idx = CLOUDY_LINES.findIndex(l => l.id === id);
  return idx >= 0 ? idx : 0;
}

// Constant additive offset in dex converting log10(integral(10^(logEps - REF) * ds_kpc))
// into log10(SB [erg s^-1 cm^-2 arcsec^-2]) at redshift z.
export function cloudySbOffset(z = 0) {
  const zp1 = Math.max(1.0, 1.0 + (Number.isFinite(+z) ? +z : 0));
  return CLOUDY_EPS_REF + LOG10_CM_PER_KPC - LOG10_4PI_ARCSEC2_PER_SR - 4.0 * Math.log10(zp1);
}

const EXPECTED_BYTES = CLOUDY_LINES.length * CLOUDY_GRID.nHLen * CLOUDY_GRID.ZLen * CLOUDY_GRID.TLen;
let _lutCache = null;
let _lutPromise = null;

export function setCloudyLut(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== EXPECTED_BYTES) {
    throw new Error(`Invalid CLOUDY LUT size: expected ${EXPECTED_BYTES}, got ${bytes?.length}`);
  }
  _lutCache = bytes;
  return _lutCache;
}

export async function loadCloudyLut(url = CLOUDY_LUT_URL) {
  if (_lutCache) return _lutCache;
  if (!_lutPromise) {
    _lutPromise = (async () => {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`CLOUDY LUT HTTP ${resp.status}`);
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (buf.length !== EXPECTED_BYTES) throw new Error(`CLOUDY LUT truncated: ${buf.length} != ${EXPECTED_BYTES}`);
      _lutCache = buf;
      return _lutCache;
    })().catch(err => { _lutPromise = null; throw err; });
  }
  return _lutPromise;
}

function axisInterp(val, min, max, len) {
  const u = (val - min) / (max - min) * (len - 1);
  if (u <= 0) return [0, 0, 0];
  if (u >= len - 1) return [len - 1, len - 1, 0];
  const i0 = u | 0;
  return [i0, i0 + 1, u - i0];
}

function decodeCloudyU8(q) {
  return q === 0 ? CLOUDY_EPS_NEGLIGIBLE : CLOUDY_EPS_MIN + (q / 255.0) * (CLOUDY_EPS_MAX - CLOUDY_EPS_MIN);
}

function trilinearCloudyCell(lut, base, i0, j0, k0, fn, fz, ft, sN, sZ) {
  const b0 = base + i0 * sN + j0 * sZ + k0;
  const b1 = b0 + sN;
  const q000 = lut[b0], q001 = lut[b0 + 1];
  const q010 = lut[b0 + sZ], q011 = lut[b0 + sZ + 1];
  const q100 = lut[b1], q101 = lut[b1 + 1];
  const q110 = lut[b1 + sZ], q111 = lut[b1 + sZ + 1];

  const c000 = decodeCloudyU8(q000), c001 = decodeCloudyU8(q001);
  const c010 = decodeCloudyU8(q010), c011 = decodeCloudyU8(q011);
  const c100 = decodeCloudyU8(q100), c101 = decodeCloudyU8(q101);
  const c110 = decodeCloudyU8(q110), c111 = decodeCloudyU8(q111);

  const c00 = c000 + (c001 - c000) * ft;
  const c01 = c010 + (c011 - c010) * ft;
  const c10 = c100 + (c101 - c100) * ft;
  const c11 = c110 + (c111 - c110) * ft;
  const c0 = c00 + (c01 - c00) * fz;
  const c1 = c10 + (c11 - c10) * fz;
  const val = c0 + (c1 - c0) * fn;

  let dyNum = 0.0, dyW = 0.0;
  const pairs = [
    [q000, q010, c000, c010, (1 - fn) * (1 - ft)],
    [q001, q011, c001, c011, (1 - fn) * ft],
    [q100, q110, c100, c110, fn * (1 - ft)],
    [q101, q111, c101, c111, fn * ft],
  ];
  for (let p = 0; p < 4; p++) {
    const [qLo, qHi, cLo, cHi, w] = pairs[p];
    if (qLo !== 0 && qHi !== 0) {
      const ew = w > 1e-6 ? w : 1e-6;
      dyNum += (cHi - cLo) * ew;
      dyW += ew;
    }
  }
  return [val, dyW > 0 ? dyNum / dyW : null];
}

// Exact trilinear interpolation in (log10 nH, log10 Z/Zsun, log10 T) matching emissivity.rs
// (q/255 decoding, q==0 -> -60 negligible floor, and continuous nH/Z boundary extrapolation).
export function sampleCloudyLogEps(lut, lineIdOrIdx, logNH, logZ, logT) {
  const li = typeof lineIdOrIdx === "number" ? lineIdOrIdx : cloudyLineIndex(lineIdOrIdx);
  const {nHMin, nHMax, nHLen, ZMin, ZMax, ZLen, TMin, TMax, TLen} = CLOUDY_GRID;
  const safeNH = Number.isFinite(logNH) ? logNH : nHMin;
  const safeZ = Number.isFinite(logZ) ? logZ : ZMin;
  const safeT = Number.isFinite(logT) ? logT : TMin;

  const nhEdge = Math.max(nHMin, Math.min(nHMax, safeNH));
  const zEdge = Math.max(ZMin, Math.min(ZMax, safeZ));
  const tEdge = Math.max(TMin, Math.min(TMax, safeT));

  const xNH = ((nhEdge - nHMin) / (nHMax - nHMin)) * (nHLen - 1);
  const xZ = ((zEdge - ZMin) / (ZMax - ZMin)) * (ZLen - 1);
  const xT = ((tEdge - TMin) / (TMax - TMin)) * (TLen - 1);
  const i0 = Math.min(nHLen - 2, Math.floor(xNH)), fn = Math.max(0, Math.min(1, xNH - i0));
  const j0 = Math.min(ZLen - 2, Math.floor(xZ)), fz = Math.max(0, Math.min(1, xZ - j0));
  const k0 = Math.min(TLen - 2, Math.floor(xT)), ft = Math.max(0, Math.min(1, xT - k0));

  const sZ = TLen, sN = ZLen * TLen, base = li * nHLen * sN;
  let [logEps, dyValid] = trilinearCloudyCell(lut, base, i0, j0, k0, fn, fz, ft, sN, sZ);
  if (logEps <= CLOUDY_EPS_NEGLIGIBLE + 0.5) return -Infinity;

  const dNH = safeNH - nhEdge;
  if (dNH !== 0) {
    const nhIn = Math.max(nHMin, Math.min(nHMax, nhEdge - Math.sign(dNH)));
    const xIn = ((nhIn - nHMin) / (nHMax - nHMin)) * (nHLen - 1);
    const iIn = Math.min(nHLen - 2, Math.floor(xIn)), fnIn = Math.max(0, Math.min(1, xIn - iIn));
    const [inner] = trilinearCloudyCell(lut, base, iIn, j0, k0, fnIn, fz, ft, sN, sZ);
    if (inner > CLOUDY_EPS_NEGLIGIBLE + 0.5) {
      const slope = (logEps - inner) / (nhEdge - nhIn);
      const clamped = dNH < 0 ? Math.max(0, Math.min(2, slope)) : Math.max(-4, Math.min(2, slope));
      logEps += clamped * dNH;
    }
  }
  const dZ = safeZ - zEdge;
  if (dZ !== 0) {
    if (dyValid !== null) {
      const slope = dyValid * ((ZLen - 1) / (ZMax - ZMin));
      logEps += Math.max(0, Math.min(1, slope)) * dZ;
    } else if (dZ < 0 && li >= 2) {
      logEps += dZ;
    }
  }
  return logEps <= CLOUDY_EPS_NEGLIGIBLE + 0.5 ? -Infinity : logEps;
}

// Synthesize a Uint8Array(N^3) 3D volume emissivity cube quantized over [CLOUDY_EPS_MIN, CLOUDY_EPS_MAX].
// Separates 3D trilinear interpolation into a precomputed 6 x 256 x 256 bilinear (nH, T) table per Z grid node,
// followed by a single linear Z interpolation per voxel (exact to trilinear, ~30-50 ms for 256^3).
export function computeCloudyEmissivityCube(lineId, rawCubes, ranges, lut = _lutCache) {
  if (!lut) throw new Error("CLOUDY LUT not loaded; call loadCloudyLut() first");
  const t0 = performance.now();
  const li = cloudyLineIndex(lineId);
  const {nHMin, nHMax, nHLen, ZMin, ZMax, ZLen, TMin, TMax, TLen} = CLOUDY_GRID;
  const sZ = TLen, sN = ZLen * TLen, base = li * nHLen * sN;

  const qN = rawCubes.nH, qT = rawCubes.T, qZ = rawCubes.Z || null;
  const N = qN.length, out = new Uint8Array(N);

  const nI0 = new Uint16Array(256), nI1 = new Uint16Array(256), nF = new Float32Array(256);
  const tI0 = new Uint16Array(256), tI1 = new Uint16Array(256), tF = new Float32Array(256);
  const [nLo, nHi] = ranges.nH, [tLo, tHi] = ranges.T;
  const nStep = (nHi - nLo) / 254.0, tStep = (tHi - tLo) / 254.0;
  for (let i = 1; i < 256; i++) {
    const [a0, a1, fa] = axisInterp(nLo + (i - 1) * nStep, nHMin, nHMax, nHLen);
    nI0[i] = a0; nI1[i] = a1; nF[i] = fa;
    const [b0, b1, fb] = axisInterp(tLo + (i - 1) * tStep, TMin, TMax, TLen);
    tI0[i] = b0; tI1[i] = b1; tF[i] = fb;
  }

  // Fallback solar-relative metallicity log10(Z/Zsun) = -0.5 when Z cube is absent or voxel has qZ == 0
  const [fbZ0, fbZ1, fbFz] = axisInterp(CLOUDY_FALLBACK_LOGZ, ZMin, ZMax, ZLen);

  if (!qZ || !ranges.Z) {
    const tbl = new Uint8Array(65536);
    for (let iq = 1; iq < 256; iq++) {
      const a0 = nI0[iq] * sN, a1 = nI1[iq] * sN, fa = nF[iq], fa1 = 1 - fa;
      for (let jq = 1; jq < 256; jq++) {
        const b0 = tI0[jq], b1 = tI1[jq], fb = tF[jq], fb1 = 1 - fb;
        const c000 = lut[base + a0 + fbZ0 * sZ + b0], c001 = lut[base + a0 + fbZ0 * sZ + b1];
        const c010 = lut[base + a0 + fbZ1 * sZ + b0], c011 = lut[base + a0 + fbZ1 * sZ + b1];
        const c100 = lut[base + a1 + fbZ0 * sZ + b0], c101 = lut[base + a1 + fbZ0 * sZ + b1];
        const c110 = lut[base + a1 + fbZ1 * sZ + b0], c111 = lut[base + a1 + fbZ1 * sZ + b1];
        if ((c000 | c001 | c010 | c011 | c100 | c101 | c110 | c111) === 0) continue;
        const v0 = fa1 * (fb1 * c000 + fb * c001) + fa * (fb1 * c100 + fb * c101);
        const v1 = fa1 * (fb1 * c010 + fb * c011) + fa * (fb1 * c110 + fb * c111);
        const q = v0 + fbFz * (v1 - v0);
        tbl[(iq << 8) | jq] = q < 0.5 ? 0 : q > 255 ? 255 : Math.round(q);
      }
    }
    for (let i = 0; i < N; i++) out[i] = tbl[(qN[i] << 8) | qT[i]];
    return {data: out, vmin: CLOUDY_EPS_MIN, vmax: CLOUDY_EPS_MAX, ms: performance.now() - t0};
  }

  // Z cube present: precompute 6 bilinear (nH, T) slices in decoded log10(eps), one per Z grid point
  const sliceZ = new Float32Array(ZLen * 65536);
  const encScale = 254.0 / (CLOUDY_EPS_MAX - CLOUDY_EPS_MIN);
  for (let iz = 0; iz < ZLen; iz++) {
    const zOff = base + iz * sZ, sOff = iz * 65536;
    for (let iq = 1; iq < 256; iq++) {
      const a0 = zOff + nI0[iq] * sN, a1 = zOff + nI1[iq] * sN, fa = nF[iq], fa1 = 1 - fa;
      const row = sOff + (iq << 8);
      for (let jq = 1; jq < 256; jq++) {
        const b0 = tI0[jq], b1 = tI1[jq], fb = tF[jq], fb1 = 1 - fb;
        const c00 = decodeCloudyU8(lut[a0 + b0]), c01 = decodeCloudyU8(lut[a0 + b1]);
        const c10 = decodeCloudyU8(lut[a1 + b0]), c11 = decodeCloudyU8(lut[a1 + b1]);
        sliceZ[row | jq] = fa1 * (fb1 * c00 + fb * c01) + fa * (fb1 * c10 + fb * c11);
      }
    }
  }

  const zJ0 = new Int32Array(256), zJ1 = new Int32Array(256), zF = new Float32Array(256);
  zJ0[0] = fbZ0 * 65536; zJ1[0] = fbZ1 * 65536; zF[0] = fbFz;
  const [zLo, zHi] = ranges.Z, zStep = (zHi - zLo) / 254.0;
  for (let i = 1; i < 256; i++) {
    const [j0, j1, fz] = axisInterp(zLo + (i - 1) * zStep, ZMin, ZMax, ZLen);
    zJ0[i] = j0 * 65536; zJ1[i] = j1 * 65536; zF[i] = fz;
  }

  for (let i = 0; i < N; i++) {
    const qn = qN[i], qt = qT[i];
    if (!(qn && qt)) continue;
    const idx = (qn << 8) | qt, qz = qZ[i];
    const v0 = sliceZ[zJ0[qz] + idx];
    const v1 = sliceZ[zJ1[qz] + idx];
    const logEps = v0 + zF[qz] * (v1 - v0);
    if (logEps > CLOUDY_EPS_MIN) {
      const q = Math.round((logEps - CLOUDY_EPS_MIN) * encScale) + 1;
      out[i] = q > 255 ? 255 : q < 1 ? 1 : q;
    }
  }
  return {data: out, vmin: CLOUDY_EPS_MIN, vmax: CLOUDY_EPS_MAX, ms: performance.now() - t0};
}
