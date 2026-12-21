import assert from 'node:assert/strict';
import { test } from 'node:test';
import { directFitsSkyFields } from '../fitsWorkspaceSync';

const sky = { raDeg: 150, decDeg: 2, halfExtentKpc: 50 };

test('a loaded image sends its own CDELT, or the CD diagonal, plus CRPIX', () => {
  const f = directFitsSkyFields({
    ...sky,
    redshift: 0,
    wcs: { crpix1: 12.5, crpix2: 7.25, cdelt1: -2.5e-4, cdelt2: 2.5e-4 },
  });
  assert.deepEqual(f, {
    ra_deg: 150,
    dec_deg: 2,
    crpix: [12.5, 7.25],
    cdelt_deg: [-2.5e-4, 2.5e-4],
    ra_increases_with_x: false,
  });
  const cd = directFitsSkyFields({ ...sky, wcs: { cd1_1: 3e-4, cd2_2: 3e-4 } });
  assert.deepEqual(cd.cdelt_deg, [3e-4, 3e-4]);
  assert.equal(cd.ra_increases_with_x, true);
});

test('without a stated scale no RA/Dec is sent, so the export keeps the kpc WCS', () => {
  assert.deepEqual(directFitsSkyFields({ ...sky, redshift: 0 }), { ra_increases_with_x: true });
  assert.deepEqual(directFitsSkyFields({ raDeg: 150, decDeg: 2, redshift: 0.1 }), { ra_increases_with_x: true });
  assert.deepEqual(
    directFitsSkyFields({ ...sky, redshift: 0.1, projectionAxis: 'xy' }),
    { ra_increases_with_x: true },
  );
});

test('an extent plus z > 1e-4 or a distance is a stated scale and defaults to +los parity', () => {
  const z = directFitsSkyFields({ ...sky, redshift: 0.1 });
  assert.equal(z.ra_deg, 150);
  assert.equal(z.cdelt_deg, undefined);
  assert.equal(z.cd_deg, undefined);
  assert.equal(z.ra_increases_with_x, true);
  const d = directFitsSkyFields({ ...sky, redshift: 0, distanceMpc: 16.5 });
  assert.equal(d.dec_deg, 2);
  assert.equal(d.ra_increases_with_x, true);
});

test('rotated CD, PC+CDELT, and CROTA2+CDELT matrices are carried as cd_deg', () => {
  const s = 2.5e-4;
  const [c, n] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
  const wcs = { crpix1: 4.5, crpix2: 9.5, cd1_1: -s * c, cd1_2: s * n, cd2_1: s * n, cd2_2: s * c };
  const r = directFitsSkyFields({ ...sky, redshift: 0, wcs });
  assert.deepEqual(r.cd_deg, [-s * c, s * n, s * n, s * c]);
  assert.deepEqual(r.crpix, [4.5, 9.5]);
  assert.equal(r.cdelt_deg, undefined);
  assert.equal(r.ra_deg, 150);
  assert.equal(r.ra_increases_with_x, false);

  const pc = directFitsSkyFields({
    ...sky,
    redshift: 0,
    wcs: { cdelt1: -s, cdelt2: s, pc1_1: c, pc1_2: -n, pc2_1: n, pc2_2: c },
  });
  assert.ok(pc.cd_deg);
  assert.ok(Math.abs(pc.cd_deg[0] - -s * c) < 1e-15);
  assert.ok(Math.abs(pc.cd_deg[1] - s * n) < 1e-15);
  assert.ok(Math.abs(pc.cd_deg[2] - s * n) < 1e-15);
  assert.ok(Math.abs(pc.cd_deg[3] - s * c) < 1e-15);

  const crota = directFitsSkyFields({
    ...sky,
    redshift: 0,
    wcs: { cdelt1: -s, cdelt2: s, crota2: 30 },
  });
  assert.ok(crota.cd_deg);
  assert.ok(Math.abs(crota.cd_deg[0] - -s * c) < 1e-15);
  assert.ok(Math.abs(crota.cd_deg[1] - -s * n) < 1e-15);
  assert.ok(Math.abs(crota.cd_deg[2] - -s * n) < 1e-15);
  assert.ok(Math.abs(crota.cd_deg[3] - s * c) < 1e-15);
});

test('preserves source WCS projection (SIN / CAR) in directFitsSkyFields', () => {
  const sin = directFitsSkyFields({
    ...sky,
    redshift: 0,
    wcs: { projection: 'SIN', crpix1: 10, crpix2: 10, cdelt1: -1e-4, cdelt2: 1e-4 },
  });
  assert.equal(sin.wcs_projection, 'SIN');
  const car = directFitsSkyFields({
    ...sky,
    redshift: 0,
    wcs: { projection: 'CAR', crpix1: 10, crpix2: 10, cdelt1: -1e-4, cdelt2: 1e-4 },
  });
  assert.equal(car.wcs_projection, 'CAR');
});

test('rejects malformed, null, non-finite, and singular WCS inputs safely', () => {
  assert.deepEqual(directFitsSkyFields(null as unknown as Parameters<typeof directFitsSkyFields>[0]), {
    ra_increases_with_x: true,
  });
  assert.deepEqual(
    directFitsSkyFields(undefined as unknown as Parameters<typeof directFitsSkyFields>[0]),
    { ra_increases_with_x: true },
  );

  // Explicit NaN off-diagonal CD must reject the CD matrix rather than silently zeroing it
  assert.deepEqual(
    directFitsSkyFields({
      ...sky,
      redshift: 0,
      wcs: { cd1_1: 1e-4, cd1_2: Number.NaN, cd2_1: 0, cd2_2: 1e-4 },
    }),
    { ra_increases_with_x: true },
  );

  // Explicit NaN/null PC or CROTA2 must reject instead of falling back to unrotated cdelt
  assert.deepEqual(
    directFitsSkyFields({
      ...sky,
      redshift: 0,
      wcs: { cdelt1: -1e-4, cdelt2: 1e-4, pc1_1: 1, pc1_2: Number.NaN },
    }),
    { ra_increases_with_x: true },
  );
  assert.deepEqual(
    directFitsSkyFields({
      ...sky,
      redshift: 0,
      wcs: { cdelt1: -1e-4, cdelt2: 1e-4, crota2: Number.POSITIVE_INFINITY },
    }),
    { ra_increases_with_x: true },
  );

  // Singular determinant rejected
  assert.deepEqual(
    directFitsSkyFields({
      ...sky,
      redshift: 0,
      wcs: { cd1_1: 1e-4, cd1_2: 1e-4, cd2_1: 1e-4, cd2_2: 1e-4 },
    }),
    { ra_increases_with_x: true },
  );

  // Non-string projection ignored, whitespace projectionAxis treated as unset
  const res = directFitsSkyFields({
    ...sky,
    redshift: 0,
    projectionAxis: '   ',
    wcs: {
      projection: 123 as unknown as string,
      crpix1: 5,
      crpix2: 5,
      cdelt1: 1e-4,
      cdelt2: 1e-4,
    },
  });
  assert.equal(res.ra_deg, 150);
  assert.equal(res.wcs_projection, undefined);
  assert.deepEqual(res.cdelt_deg, [1e-4, 1e-4]);
});
