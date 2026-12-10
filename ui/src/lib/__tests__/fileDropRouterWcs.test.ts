import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseSimpleFits2D, parseSpectrumTableText } from '../fileDropRouter';
import { computeWcsCompassVectors, pixelToSky } from '../fitsObservatoryMath';
import {
  buildIfuSpatialWcs,
  observedLineWavelengthA,
  resolveIfuCubeRedshift,
} from '../../components/IfuViewerModal';

function makeTestFits2D(cards: string[], width = 8, height = 8): ArrayBuffer {
  const allCards = [
    'SIMPLE  =                    T',
    'BITPIX  =                  -32',
    'NAXIS   =                    2',
    `NAXIS1  = ${String(width).padStart(20, ' ')}`,
    `NAXIS2  = ${String(height).padStart(20, ' ')}`,
    ...cards,
    'END',
  ];
  const headerLen = Math.ceil((allCards.length * 80) / 2880) * 2880;
  const dataBytes = width * height * 4;
  const totalLen = headerLen + Math.ceil(dataBytes / 2880) * 2880;
  const buf = new ArrayBuffer(totalLen);
  const bytes = new Uint8Array(buf);
  bytes.fill(32, 0, headerLen);
  for (let i = 0; i < allCards.length; i++) {
    const padded = allCards[i].padEnd(80, ' ').slice(0, 80);
    for (let j = 0; j < 80; j++) {
      bytes[i * 80 + j] = padded.charCodeAt(j);
    }
  }
  const view = new DataView(buf, headerLen, dataBytes);
  for (let i = 0; i < width * height; i++) {
    view.setFloat32(i * 4, i + 1, false);
  }
  return buf;
}

describe('parseSimpleFits2D WCS fidelity', () => {
  it('preserves full rotated CD matrix (including PA=90 where CD1_1=0) and CRPIX', () => {
    const scaleDeg = 0.05 / 3600; // 0.05 arcsec/px (JWST/HST-like)
    const buf = makeTestFits2D([
      "OBJECT  = 'JWST-PA90'",
      "BUNIT   = 'MJy/sr  '",
      "CTYPE1  = 'RA---TAN'",
      "CTYPE2  = 'DEC--TAN'",
      'CRPIX1  =                 12.5',
      'CRPIX2  =                 20.5',
      'CRVAL1  =              53.1625',
      'CRVAL2  =             -27.7914',
      'CD1_1   =                  0.0',
      `CD1_2   = ${scaleDeg.toExponential(8)}`,
      `CD2_1   = ${(-scaleDeg).toExponential(8)}`,
      'CD2_2   =                  0.0',
    ]);
    const parsed = parseSimpleFits2D(buf, 'jwst.fits');
    assert.ok(parsed !== null);
    assert.ok(parsed.pixScaleArcsec !== undefined);
    assert.ok(
      Math.abs(parsed.pixScaleArcsec - 0.05) < 1e-6,
      `expected 0.05 arcsec/px at PA=90, got ${parsed.pixScaleArcsec}`,
    );
    assert.ok(parsed.wcs !== undefined);
    assert.equal(parsed.wcs.crpix1, 12.5);
    assert.equal(parsed.wcs.crpix2, 20.5);
    assert.equal(parsed.wcs.cd1_1, 0);
    assert.ok(Math.abs((parsed.wcs.cd1_2 ?? 0) - scaleDeg) < 1e-12);
    assert.ok(Math.abs((parsed.wcs.cd2_1 ?? 0) + scaleDeg) < 1e-12);

    // Reference pixel (crpix1 - 1, crpix2 - 1) must map exactly to (CRVAL1, CRVAL2)
    const skyRef = pixelToSky(parsed.wcs, 11.5, 19.5);
    assert.ok(skyRef !== null);
    assert.ok(Math.abs(skyRef.raDeg - 53.1625) < 1e-9);
    assert.ok(Math.abs(skyRef.decDeg - -27.7914) < 1e-9);
  });

  it('keeps HaloSight Cartesian kpc FITS exports in kpc without fabricating RA/Dec or arcsec', () => {
    const buf = makeTestFits2D([
      "OBJECT  = 'TNG50-Subhalo'",
      "BUNIT   = 'Jy beam^-1'",
      "CTYPE1  = 'OFFSET-X'",
      "CTYPE2  = 'OFFSET-Y'",
      "CUNIT1  = 'kpc     '",
      "CUNIT2  = 'kpc     '",
      'CRPIX1  =                  4.5',
      'CRPIX2  =                  4.5',
      'CRVAL1  =                  0.0',
      'CRVAL2  =                  0.0',
      'CDELT1  =                 0.75',
      'CDELT2  =                 0.75',
      'REDSHIFT=                 0.25',
    ]);
    const parsed = parseSimpleFits2D(buf, 'radio.fits');
    assert.ok(parsed !== null);
    assert.equal(parsed.raDeg, undefined);
    assert.equal(parsed.decDeg, undefined);
    assert.equal(parsed.pixScaleArcsec, undefined);
    assert.equal(parsed.wcs, undefined);
    assert.ok(parsed.pixScaleKpc !== undefined && Math.abs(parsed.pixScaleKpc - 0.75) < 1e-9);
    assert.equal(parsed.redshift, 0.25);
  });

  it('does not fabricate RA/Dec for X-KPC/Z-KPC Cartesian FITS even without CUNIT keywords', () => {
    const buf = makeTestFits2D([
      "OBJECT  = 'Halo-0-XZ'",
      "BUNIT   = 'log10(cm^-2)'",
      "CTYPE1  = 'X-KPC   '",
      "CTYPE2  = 'Z-KPC   '",
      'CRPIX1  =                  4.5',
      'CRPIX2  =                  4.5',
      'CRVAL1  =                  0.0',
      'CRVAL2  =                  0.0',
      'CDELT1  =                  2.5',
      'CDELT2  =                  2.5',
    ]);
    const parsed = parseSimpleFits2D(buf, 'halo-xz.fits');
    assert.ok(parsed !== null);
    assert.equal(parsed.raDeg, undefined);
    assert.equal(parsed.decDeg, undefined);
    assert.equal(parsed.wcs, undefined);
    assert.ok(parsed.pixScaleKpc !== undefined && Math.abs(parsed.pixScaleKpc - 2.5) < 1e-9);
  });
});

describe('IfuViewerModal spatial WCS and redshifted line markers', () => {
  it('uses cube CRVAL/CDELT/CRPIX instead of hardcoded M87 fallback', () => {
    const info = buildIfuSpatialWcs(
      {
        nx: 64,
        ny: 64,
        ctype: ['RA---SIN', 'DEC--SIN', 'VRAD'],
        cunit: ['deg', 'deg', 'km/s'],
        crval: [210.8023, 54.3489, 0.0],
        cdelt: [-0.05 / 3600, 0.05 / 3600, 10.0],
        crpix: [33.0, 31.0, 1.0],
      },
      0.1,
    );
    assert.ok(info.wcs !== undefined);
    assert.equal(info.wcs.projection, 'SIN');
    assert.equal(info.wcs.crval1, 210.8023);
    assert.equal(info.wcs.crval2, 54.3489);
    assert.equal(info.wcs.crpix1, 33.0);
    assert.equal(info.wcs.crpix2, 31.0);
    assert.ok(Math.abs((info.wcs.cdelt1 ?? 0) + 0.05 / 3600) < 1e-12);
    assert.equal(info.raDeg, 210.8023);
    assert.equal(info.decDeg, 54.3489);
  });

  it('uses explicit cube redshift or fallback without inventing z from asymmetric wavelength midpoint', () => {
    // Explicit cube metadata redshift takes precedence over fallback
    const zExplicit = resolveIfuCubeRedshift({ redshift: 0.5 }, 0.0);
    assert.equal(zExplicit, 0.5);
    const obsHa = observedLineWavelengthA(6562.801, zExplicit);
    assert.ok(Math.abs(obsHa - 6562.801 * 1.5) < 1e-6);

    // Explicit z = 0 is preserved even when fallback is non-zero
    assert.equal(resolveIfuCubeRedshift({ redshift: 0.0 }, 0.25), 0.0);

    // Without explicit cube redshift, uses supplied fallback (does not invent z from asymmetric MUSE channels)
    assert.equal(resolveIfuCubeRedshift({ redshift: undefined }, 0.0), 0.0);
    assert.equal(resolveIfuCubeRedshift({ redshift: null }, 0.35), 0.35);
  });
});

describe('parseSpectrumTableText empty-cell handling', () => {
  it('skips rows with blank X or Y tokens instead of coercing empty strings to 0', () => {
    const parsed = parseSpectrumTableText(
      '4000, 1.0\n, 0.5\n4001, \n4002, 0.9\n4003, 1.0\n4004, 1.0',
      'gap.csv',
    );
    assert.ok(parsed !== null);
    assert.equal(parsed.rowCount, 4);
    assert.deepEqual(Array.from(parsed.x), [4000, 4002, 4003, 4004]);
    assert.ok(Array.from(parsed.x).every((v) => v !== 0));
    assert.ok(Array.from(parsed.y).every((v) => v !== 0));
  });
});

describe('parseSimpleFits2D BLANK, BSCALE/BZERO, escaped quotes, swapped axes, and compass', () => {
  it('handles BITPIX=16 + BLANK=-32768, empty BSCALE, Fortran D BZERO, and escaped quotes', () => {
    const cards = [
      'SIMPLE  =                    T',
      'BITPIX  =                   16',
      'NAXIS   =                    2',
      'NAXIS1  =                    2',
      'NAXIS2  =                    2',
      'BLANK   =               -32768',
      'BSCALE  =                     ',
      'BZERO   =              1.0D+03',
      "OBJECT  = 'Barnard''s Galaxy'",
      'END',
    ];
    const headerLen = 2880;
    const totalLen = 2880 * 2;
    const buf = new ArrayBuffer(totalLen);
    const bytes = new Uint8Array(buf);
    bytes.fill(32, 0, headerLen);
    for (let i = 0; i < cards.length; i++) {
      const padded = cards[i].padEnd(80, ' ').slice(0, 80);
      for (let j = 0; j < 80; j++) bytes[i * 80 + j] = padded.charCodeAt(j);
    }
    const view = new DataView(buf, headerLen, 8);
    view.setInt16(0, -32768, false);
    view.setInt16(2, 5, false);
    view.setInt16(4, -10, false);
    view.setInt16(6, 0, false);

    const parsed = parseSimpleFits2D(buf, 'barnard.fits');
    assert.ok(parsed !== null);
    assert.equal(parsed.objectName, "Barnard's Galaxy");
    assert.ok(Number.isNaN(parsed.values[0]), 'BLANK=-32768 must decode to NaN');
    assert.equal(parsed.values[1], 1005);
    assert.equal(parsed.values[2], 990);
    assert.equal(parsed.values[3], 1000);
  });

  it('handles swapped DEC--TAN / RA---TAN axes and rejects unsupported -AIT projection', () => {
    const bufSwapped = makeTestFits2D([
      "CTYPE1  = 'DEC--TAN'",
      "CTYPE2  = 'RA---TAN'",
      'CRPIX1  =                  4.0',
      'CRPIX2  =                  4.0',
      'CRVAL1  =                 30.0',
      'CRVAL2  =                150.0',
      'CDELT1  =                 0.01',
      'CDELT2  =                -0.01',
    ]);
    const parsed = parseSimpleFits2D(bufSwapped, 'swapped.fits');
    assert.ok(parsed !== null);
    assert.equal(parsed.raDeg, 150.0);
    assert.equal(parsed.decDeg, 30.0);
    assert.ok(parsed.wcs !== undefined);
    // Reference pixel (3, 3) -> (RA=150, Dec=30)
    const refSky = pixelToSky(parsed.wcs, 3, 3);
    assert.ok(refSky !== null);
    assert.ok(Math.abs(refSky.raDeg - 150.0) < 1e-9);
    assert.ok(Math.abs(refSky.decDeg - 30.0) < 1e-9);
    // Stepping +1 px along FITS axis 1 (x -> 4) must change Dec by +0.01 deg, leaving RA ~150
    const stepX = pixelToSky(parsed.wcs, 4, 3);
    assert.ok(stepX !== null);
    assert.ok(Math.abs(stepX.decDeg - 30.01) < 1e-4);
    assert.ok(Math.abs(stepX.raDeg - 150.0) < 1e-4);

    // Unsupported -AIT projection must NOT silently route to 'TAN'
    const bufAit = makeTestFits2D([
      "CTYPE1  = 'RA---AIT'",
      "CTYPE2  = 'DEC--AIT'",
      'CRVAL1  =                180.0',
      'CRVAL2  =                  0.0',
      'CDELT1  =                 -0.1',
      'CDELT2  =                  0.1',
    ]);
    const parsedAit = parseSimpleFits2D(bufAit, 'ait.fits');
    assert.ok(parsedAit !== null);
    assert.equal(parsedAit.wcs, undefined);
  });

  it('derives compass North/East vectors from full WCS Jacobian (including CDELT1 > 0 and 90-deg rotation)', () => {
    const std = computeWcsCompassVectors(
      { projection: 'TAN', crpix1: 5, crpix2: 5, crval1: 180, crval2: 0, cdelt1: -0.01, cdelt2: 0.01 },
      4,
      4,
      true,
    );
    assert.ok(Math.abs(std.north[0]) < 1e-6 && Math.abs(std.north[1] - -1) < 1e-6);
    assert.ok(Math.abs(std.east[0] - -1) < 1e-6 && Math.abs(std.east[1]) < 1e-6);

    // Flipped RA parity (CDELT1 > 0): East points right (+1, 0)
    const flipped = computeWcsCompassVectors(
      { projection: 'TAN', crpix1: 5, crpix2: 5, crval1: 180, crval2: 0, cdelt1: 0.01, cdelt2: 0.01 },
      4,
      4,
      true,
    );
    assert.ok(Math.abs(flipped.north[1] - -1) < 1e-6);
    assert.ok(Math.abs(flipped.east[0] - 1) < 1e-6);

    // 90-deg rotated CD matrix (CD1_2 = +s, CD2_1 = +s): North points right (+1, 0), East points up (0, -1)
    const rot90 = computeWcsCompassVectors(
      {
        projection: 'TAN',
        crpix1: 5,
        crpix2: 5,
        crval1: 180,
        crval2: 0,
        cd1_1: 0,
        cd1_2: 0.01,
        cd2_1: 0.01,
        cd2_2: 0,
      },
      4,
      4,
      true,
    );
    assert.ok(Math.abs(rot90.north[0] - 1) < 1e-5 && Math.abs(rot90.north[1]) < 1e-5);
    assert.ok(Math.abs(rot90.east[0]) < 1e-5 && Math.abs(rot90.east[1] - -1) < 1e-5);
  });
});
