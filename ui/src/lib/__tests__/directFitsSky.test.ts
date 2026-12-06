import assert from 'node:assert/strict';
import { test } from 'node:test';
import { directFitsSkyFields } from '../fitsWorkspaceSync';

const sky = { raDeg: 150, decDeg: 2, halfExtentKpc: 50 };

test('a loaded image sends its own CDELT, or the CD diagonal', () => {
  const f = directFitsSkyFields({ ...sky, redshift: 0, wcs: { cdelt1: -2.5e-4, cdelt2: 2.5e-4 } });
  assert.deepEqual(f, { ra_deg: 150, dec_deg: 2, cdelt_deg: [-2.5e-4, 2.5e-4], ra_increases_with_x: false });
  const cd = directFitsSkyFields({ ...sky, wcs: { cd1_1: 3e-4, cd2_2: 3e-4 } });
  assert.deepEqual(cd.cdelt_deg, [3e-4, 3e-4]);
});

test('without a stated scale no RA/Dec is sent, so the export keeps the kpc WCS', () => {
  assert.deepEqual(directFitsSkyFields({ ...sky, redshift: 0 }), { ra_increases_with_x: false });
  assert.deepEqual(directFitsSkyFields({ raDeg: 150, decDeg: 2, redshift: 0.1 }), { ra_increases_with_x: false });
  assert.deepEqual(
    directFitsSkyFields({ ...sky, redshift: 0.1, projectionAxis: 'xy' }),
    { ra_increases_with_x: false },
  );
});

test('an extent plus z > 1e-4 or a distance is a stated scale', () => {
  const z = directFitsSkyFields({ ...sky, redshift: 0.1 });
  assert.equal(z.ra_deg, 150);
  assert.equal(z.cdelt_deg, undefined);
  const d = directFitsSkyFields({ ...sky, redshift: 0, distanceMpc: 16.5 });
  assert.equal(d.dec_deg, 2);
});

test('a rotated CD matrix is not read as a pixel scale', () => {
  const s = 2.5e-4;
  const [c, n] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
  const wcs = { cd1_1: -s * c, cd1_2: s * n, cd2_1: s * n, cd2_2: s * c };
  const z = directFitsSkyFields({ ...sky, redshift: 0.1, wcs });
  assert.equal(z.cdelt_deg, undefined);
  assert.equal(z.ra_deg, 150);
  assert.deepEqual(directFitsSkyFields({ ...sky, redshift: 0, wcs }), { ra_increases_with_x: false });
});
