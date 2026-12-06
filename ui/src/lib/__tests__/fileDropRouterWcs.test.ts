import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseSimpleFits2D, parseSpectrumTableText } from '../fileDropRouter';
import { pixelToSky } from '../fitsObservatoryMath';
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
