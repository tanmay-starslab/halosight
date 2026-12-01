import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildTangentWcs,
  computeAperturePhotometry,
  computeWcsGridLines,
  computeZScale,
  exportDs9Regions,
  formatDecSexagesimal,
  formatRaSexagesimal,
  parseDecString,
  parseDs9Regions,
  parseRaString,
  pixelToSky,
  skyToPixel,
  type Ds9Region,
  type WcsParams,
} from '../fitsObservatoryMath';

describe('fitsObservatoryMath: WCS Projections (TAN / SIN / CAR)', () => {
  const testCases: Array<{ name: string; wcs: WcsParams; pixels: Array<[number, number]> }> = [
    {
      name: 'TAN gnomonic with CDELT + rotated PC matrix',
      wcs: {
        projection: 'TAN',
        crpix1: 256.5,
        crpix2: 256.5,
        crval1: 187.70593, // M87
        crval2: 12.39112,
        cdelt1: -0.25 / 3600,
        cdelt2: 0.25 / 3600,
        pc1_1: Math.cos((28 * Math.PI) / 180),
        pc1_2: -Math.sin((28 * Math.PI) / 180),
        pc2_1: Math.sin((28 * Math.PI) / 180),
        pc2_2: Math.cos((28 * Math.PI) / 180),
      },
      pixels: [
        [255.5, 255.5],
        [0, 0],
        [511, 511],
        [120.25, 390.75],
      ],
    },
    {
      name: 'TAN gnomonic across RA=0/360 wraparound and high Dec (+72 deg)',
      wcs: {
        projection: 'TAN',
        crpix1: 100.5,
        crpix2: 100.5,
        crval1: 0.02,
        crval2: 72.5,
        cd1_1: -0.005,
        cd1_2: 0.001,
        cd2_1: 0.001,
        cd2_2: 0.005,
      },
      pixels: [
        [99.5, 99.5],
        [10, 190],
        [185, 20],
        [150, 150],
      ],
    },
    {
      name: 'SIN orthographic with explicit CD matrix (ALMA/VLA synthesis)',
      wcs: {
        projection: 'SIN',
        crpix1: 128.5,
        crpix2: 128.5,
        crval1: 53.1625, // GOODS-S
        crval2: -27.7914,
        cd1_1: -0.0005,
        cd1_2: 0.00008,
        cd2_1: 0.00008,
        cd2_2: 0.0005,
      },
      pixels: [
        [127.5, 127.5],
        [12, 240],
        [230, 18],
        [64, 192],
      ],
    },
    {
      name: 'CAR plate carree wide-field survey',
      wcs: {
        projection: 'CAR',
        crpix1: 500.5,
        crpix2: 500.5,
        crval1: 359.8,
        crval2: -15.25,
        cdelt1: -0.01,
        cdelt2: 0.01,
      },
      pixels: [
        [499.5, 499.5],
        [50, 900],
        [950, 100],
      ],
    },
  ];

  for (const tc of testCases) {
    it(`roundtrips pixel <-> sky within < 1e-6 deg for ${tc.name}`, () => {
      for (const [px, py] of tc.pixels) {
        const sky = pixelToSky(tc.wcs, px, py);
        assert.ok(sky !== null, `pixelToSky returned null for (${px}, ${py})`);
        const back = skyToPixel(tc.wcs, sky.raDeg, sky.decDeg);
        assert.ok(back !== null, `skyToPixel returned null for (${sky.raDeg}, ${sky.decDeg})`);
        assert.ok(Math.abs(back.x - px) < 1e-6, `x mismatch: ${back.x} vs ${px}`);
        assert.ok(Math.abs(back.y - py) < 1e-6, `y mismatch: ${back.y} vs ${py}`);

        const sky2 = pixelToSky(tc.wcs, back.x, back.y);
        assert.ok(sky2 !== null);
        const dRa = Math.min(
          Math.abs(sky2.raDeg - sky.raDeg),
          360 - Math.abs(sky2.raDeg - sky.raDeg),
        );
        const dDec = Math.abs(sky2.decDeg - sky.decDeg);
        assert.ok(dRa < 1e-6, `RA roundtrip error ${dRa} >= 1e-6 deg`);
        assert.ok(dDec < 1e-6, `Dec roundtrip error ${dDec} >= 1e-6 deg`);
      }
    });
  }

  it('formats and parses sexagesimal RA/Dec accurately including carry boundaries', () => {
    assert.equal(formatRaSexagesimal(187.70593, 2), '12:30:49.42');
    assert.equal(formatDecSexagesimal(12.39112, 1), '+12:23:28.0');
    assert.equal(formatDecSexagesimal(-27.7914, 1), '-27:47:29.0');
    // Carry-over near 24h00m00s
    assert.equal(formatRaSexagesimal(359.999999, 2), '00:00:00.00');
    assert.equal(formatDecSexagesimal(-0.00028, 1), '-00:00:01.0');

    const raParsed = parseRaString('12:30:49.42');
    const decParsed = parseDecString('-27:47:29.0');
    assert.ok(raParsed !== null && Math.abs(raParsed - 187.7059167) < 1e-4);
    assert.ok(decParsed !== null && Math.abs(decParsed - -27.7913889) < 1e-4);
  });

  it('generates iso-RA and iso-Dec sky grid curves inside the image', () => {
    const wcs = buildTangentWcs({
      width: 128,
      height: 128,
      raDeg: 187.70593,
      decDeg: 12.39112,
      halfExtentArcsec: 120,
    });
    const grid = computeWcsGridLines(wcs, 128, 128, 4);
    const raLines = grid.filter((g) => g.axis === 'ra');
    const decLines = grid.filter((g) => g.axis === 'dec');
    assert.ok(raLines.length >= 2, `expected >= 2 RA grid lines, got ${raLines.length}`);
    assert.ok(decLines.length >= 2, `expected >= 2 Dec grid lines, got ${decLines.length}`);
    assert.ok(raLines[0].label.includes(':'));
    assert.ok(decLines[0].label.startsWith('+') || decLines[0].label.startsWith('-'));
  });
});

describe('fitsObservatoryMath: IRAF zscale Auto-Stretch', () => {
  it('brackets sky background + faint halo on synthetic galaxy image with bright core and cosmic rays', () => {
    const w = 128;
    const h = 128;
    const img = new Float64Array(w * h);
    // Deterministic PRNG (LCG) for reproducible Gaussian sky noise (Box-Muller)
    let seed = 4219;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed + 1) / 4294967297;
    };
    const skyLevel = 100.0;
    const skySigma = 2.0;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u1 = rand();
        const u2 = rand();
        const gauss = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
        const r2 = (x - 64) * (x - 64) + (y - 64) * (y - 64);
        // Bright galaxy core (peak 50,000) + faint halo (peak 15)
        const core = 50_000 * Math.exp(-r2 / (2 * 3.5 * 3.5));
        const halo = 15 * Math.exp(-r2 / (2 * 22 * 22));
        img[y * w + x] = skyLevel + skySigma * gauss + core + halo;
      }
    }
    // Inject extreme cosmic-ray spikes
    img[10 * w + 10] = 250_000;
    img[25 * w + 90] = 180_000;
    img[105 * w + 40] = 300_000;

    const zs = computeZScale(img, { contrast: 0.25 });
    assert.equal(zs.converged, true);
    assert.ok(zs.z1 < skyLevel, `expected z1 (${zs.z1}) < skyLevel (${skyLevel})`);
    assert.ok(zs.z1 > skyLevel - 30, `z1 (${zs.z1}) dropped too low`);
    assert.ok(zs.z2 > skyLevel + 10, `expected z2 (${zs.z2}) > skyLevel + 10`);
    // z2 must NOT be blown out by the 50,000 core or 300,000 cosmic rays
    assert.ok(zs.z2 < 500, `expected z2 (${zs.z2}) << core peak (50000)`);
  });
});

describe('fitsObservatoryMath: DS9 .reg Import & Export', () => {
  const sampleRegions: Ds9Region[] = [
    { kind: 'circle', cx: 64.25, cy: 52.5, r: 12.5, label: 'Core' },
    { kind: 'annulus', cx: 64.25, cy: 52.5, r_inner: 16.0, r_outer: 24.0, label: 'Sky' },
    { kind: 'box', cx: 30.0, cy: 90.0, width: 18.0, height: 10.0, angle_deg: 25.0 },
    { kind: 'ellipse', cx: 95.0, cy: 35.0, rx: 14.0, ry: 7.5, angle_deg: 42.0, color: 'cyan' },
  ];

  it('roundtrips circle, annulus, box, and ellipse in image coordinates', () => {
    const regText = exportDs9Regions(sampleRegions, { frame: 'image' });
    assert.ok(regText.includes('# Region file format: DS9 version 4.1'));
    assert.ok(regText.includes('\nimage\n'));

    const parsed = parseDs9Regions(regText);
    assert.equal(parsed.frame, 'image');
    assert.equal(parsed.warnings.length, 0);
    assert.equal(parsed.regions.length, sampleRegions.length);

    const [c, a, b, e] = parsed.regions;
    assert.equal(c.kind, 'circle');
    assert.ok(Math.abs(c.cx - 64.25) < 1e-3 && Math.abs(c.cy - 52.5) < 1e-3 && Math.abs(c.r - 12.5) < 1e-3);
    assert.equal(c.label, 'Core');

    assert.equal(a.kind, 'annulus');
    assert.ok(Math.abs(a.r_inner - 16.0) < 1e-3 && Math.abs(a.r_outer - 24.0) < 1e-3);

    assert.equal(b.kind, 'box');
    assert.ok(Math.abs(b.width - 18.0) < 1e-3 && Math.abs(b.height - 10.0) < 1e-3 && Math.abs(b.angle_deg - 25.0) < 1e-2);

    assert.equal(e.kind, 'ellipse');
    assert.ok(Math.abs(e.rx - 14.0) < 1e-3 && Math.abs(e.ry - 7.5) < 1e-3 && Math.abs(e.angle_deg - 42.0) < 1e-2);
    assert.equal(e.color, 'cyan');
  });

  it('roundtrips circle, annulus, box, and ellipse in fk5/icrs sky coordinates via WCS', () => {
    const wcs = buildTangentWcs({
      width: 128,
      height: 128,
      raDeg: 187.70593,
      decDeg: 12.39112,
      halfExtentArcsec: 64, // 1 arcsec/px
    });
    const regText = exportDs9Regions(sampleRegions, { frame: 'fk5', wcs });
    assert.ok(regText.includes('\nfk5\n'));
    assert.ok(regText.includes('"'), 'expected arcsec radii in fk5 export');

    const parsed = parseDs9Regions(regText, wcs);
    assert.equal(parsed.frame, 'fk5');
    assert.equal(parsed.warnings.length, 0);
    assert.equal(parsed.regions.length, sampleRegions.length);

    const [c, a, b, e] = parsed.regions;
    assert.equal(c.kind, 'circle');
    assert.ok(Math.abs(c.cx - 64.25) < 0.05 && Math.abs(c.cy - 52.5) < 0.05 && Math.abs(c.r - 12.5) < 0.05);
    assert.equal(a.kind, 'annulus');
    assert.ok(Math.abs(a.r_inner - 16.0) < 0.05 && Math.abs(a.r_outer - 24.0) < 0.05);
    assert.equal(b.kind, 'box');
    assert.ok(Math.abs(b.width - 18.0) < 0.05 && Math.abs(b.height - 10.0) < 0.05);
    assert.equal(e.kind, 'ellipse');
    assert.ok(Math.abs(e.rx - 14.0) < 0.05 && Math.abs(e.ry - 7.5) < 0.05);
  });
});

describe('fitsObservatoryMath: Circular & Annular Aperture Photometry', () => {
  it('recovers exact analytical net flux, sky median, MAD sigma, and S/N', () => {
    const w = 64;
    const h = 64;
    const cx = 32;
    const cy = 32;
    const skyBase = 12.5;
    const img = new Float64Array(w * h);

    // Fill with constant sky + antisymmetric ±1.0 noise across x = cx
    // Guarantees exact skyMedian = skyBase, skyMad = 1.0, and zero net noise inside symmetric aperture
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const noise = x > cx ? 1.0 : x < cx ? -1.0 : 0.0;
        img[y * w + x] = skyBase + noise;
      }
    }

    // Add exact known source flux exclusively inside r <= 5
    let injectedSourceFlux = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const d = Math.hypot(x - cx, y - cy);
        if (d <= 5.0) {
          const src = 100.0 * Math.exp(-(d * d) / (2 * 2.0 * 2.0));
          img[y * w + x] += src;
          injectedSourceFlux += src;
        }
      }
    }

    const phot = computeAperturePhotometry(
      img,
      w,
      h,
      { cx, cy, r: 5.0 },
      { rInner: 8.0, rOuter: 14.0 },
    );

    assert.equal(phot.aperturePixels, 81); // Lattice points inside r <= 5
    assert.ok(phot.skyPixels > 200, `expected > 200 sky pixels, got ${phot.skyPixels}`);
    assert.ok(Math.abs(phot.skyMedian - skyBase) < 1e-12, `skyMedian=${phot.skyMedian}`);
    assert.ok(Math.abs(phot.skyMad - 1.0) < 1e-12, `skyMad=${phot.skyMad}`);
    assert.ok(Math.abs(phot.skySigma - 1.482602218505602) < 1e-9);

    // Exact analytical net flux recovery (antisymmetric noise cancels identically inside r <= 5)
    assert.ok(
      Math.abs(phot.netFlux - injectedSourceFlux) < 1e-9,
      `netFlux=${phot.netFlux} vs injected=${injectedSourceFlux}`,
    );
    assert.ok(phot.snr > 100, `expected high S/N > 100, got ${phot.snr}`);

    // Verify exact noiseless recovery
    const cleanImg = new Float64Array(w * h).fill(skyBase);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (Math.hypot(x - cx, y - cy) <= 5.0) {
          cleanImg[y * w + x] += 10.0;
        }
      }
    }
    const cleanPhot = computeAperturePhotometry(
      cleanImg,
      w,
      h,
      { cx, cy, r: 5.0 },
      { rInner: 8.0, rOuter: 14.0 },
    );
    assert.ok(Math.abs(cleanPhot.rawFlux - (81 * skyBase + 810.0)) < 1e-9);
    assert.ok(Math.abs(cleanPhot.netFlux - 810.0) < 1e-9);
    assert.equal(cleanPhot.skySigma, 0);
  });
});
