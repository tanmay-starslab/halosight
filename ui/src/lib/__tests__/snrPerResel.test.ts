import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { C_KMS, computeKinematics, snrPerPixel } from '../kinematics';

describe('S/N is per resolution element', () => {
  const R = 18_000;
  const fwhm = C_KMS / R;

  it('per-pixel S/N scales as sqrt(dv / FWHM) so S/N per resolution element is fixed', () => {
    for (const dv of [1.3, 5, 10]) {
      assert.ok(Math.abs(snrPerPixel(20, dv, R) * Math.sqrt(fwhm / dv) - 20) < 1e-9);
    }
    assert.equal(snrPerPixel(20, 50, R), 20);
    assert.equal(snrPerPixel(20, 5, 0), 20);
  });

  it('EW error matches the per-resolution-element formula for any velocity window', () => {
    // sigma_W = (lambda0 / c) * sqrt(W * FWHM) / (S/N per resel), independent of pixel width
    const lambda0 = 1031.9261;
    const halfWidth = 300;
    const expected = (1000 * lambda0 / C_KMS) * Math.sqrt(2 * halfWidth * fwhm) / 20;
    for (const nPix of [121, 241, 601]) {
      const dv = (2 * halfWidth) / (nPix - 1);
      const v = Array.from({ length: nPix }, (_, i) => -halfWidth + i * dv);
      const flux = new Array(nPix).fill(1);
      const kin = computeKinematics(v, flux, lambda0, 0.1325, snrPerPixel(20, dv, R));
      // Trapezoidal nodal weights (0.5*dv endpoints, dv interior) have sum(w_i^2) = (nPix - 1.5) * dv^2
      const nodalExpected = expected * Math.sqrt((nPix - 1.5) / (nPix - 1));
      assert.ok(
        Math.abs(kin.ewErrMa / nodalExpected - 1) < 1e-9,
        `nPix=${nPix}: ${kin.ewErrMa} vs ${nodalExpected}`,
      );
      assert.ok(Math.abs(kin.ewErrMa / expected - 1) < 0.005);
    }
  });
});
