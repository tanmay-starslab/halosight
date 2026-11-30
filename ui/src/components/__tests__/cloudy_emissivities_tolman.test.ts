import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildCloudyEmissivitiesUrl,
  getEmissionConditionsCacheKey,
  normalizeEmissionRedshift,
  parseCloudyEmissivitiesPayload,
  resolveEmissionRedshift,
  tolmanDimmingDex,
  type EmissionScaleConditions,
} from '../SpectraPane';

describe('CLOUDY emissivities (1+z)^-4 Tolman dimming client wiring (Issue #385)', () => {
  const baseCond: EmissionScaleConditions = {
    scale: 'CGM',
    logNh: -2.5,
    logT: 5.2,
    logZ: -0.5,
    pathKpc: 20,
  };

  it('computes exact (1+z)^-4 Tolman dimming in dex (Tolman 1930, PNAS 16, 511)', () => {
    assert.equal(tolmanDimmingDex(0), 0);
    assert.ok(Math.abs(tolmanDimmingDex(1) - 4 * Math.log10(2)) < 1e-12);
    assert.ok(Math.abs(tolmanDimmingDex(1) - 1.2041199826559248) < 1e-6);
    assert.ok(Math.abs(tolmanDimmingDex(3) - 4 * Math.log10(4)) < 1e-12);
    assert.ok(Math.abs(tolmanDimmingDex(3) - 2.4082399653118496) < 1e-6);
    assert.equal(tolmanDimmingDex(-1), 0);
    assert.equal(tolmanDimmingDex(Number.NaN), 0);
  });

  it('includes normalized redshift in cache keys and query URLs (defaulting to z=0)', () => {
    const keyDefault = getEmissionConditionsCacheKey(baseCond);
    const keyZ0 = getEmissionConditionsCacheKey({ ...baseCond, redshift: 0 });
    const keyZ1 = getEmissionConditionsCacheKey({ ...baseCond, redshift: 1 });
    const keyZ3 = getEmissionConditionsCacheKey({ ...baseCond, redshift: 3 });

    assert.equal(keyDefault, keyZ0);
    assert.notEqual(keyZ0, keyZ1);
    assert.notEqual(keyZ1, keyZ3);

    const urlDefault = new URL(buildCloudyEmissivitiesUrl(baseCond), 'http://localhost');
    assert.equal(urlDefault.searchParams.get('z'), '0');

    const urlZ1 = new URL(buildCloudyEmissivitiesUrl({ ...baseCond, redshift: 1 }), 'http://localhost');
    assert.equal(urlZ1.searchParams.get('z'), '1');

    const urlZ3 = new URL(buildCloudyEmissivitiesUrl({ ...baseCond, redshift: 3 }), 'http://localhost');
    assert.equal(urlZ3.searchParams.get('z'), '3');
  });

  it('resolves active object redshift vs observatory z_obs slider cleanly', () => {
    assert.equal(normalizeEmissionRedshift(undefined), 0);
    assert.equal(normalizeEmissionRedshift(-0.5), 0);
    assert.equal(normalizeEmissionRedshift(Number.NaN), 0);

    // Falls back to active object snapshot redshift when z_obs slider is at 0
    assert.equal(resolveEmissionRedshift(2.0, 0), 2);
    // Uses observatory z_obs slider when explicitly > 0
    assert.equal(resolveEmissionRedshift(0.2, 1.5), 1.5);
    // Defaults to 0 when neither is positive
    assert.equal(resolveEmissionRedshift(0, 0), 0);
  });

  it('parses Tolman-dimmed payloads at z=0, z=1, z=3 and preserves detectability flips', () => {
    const logSbZ0 = -18.5; // 0.5 dex above MUSE/KCWI -19.0 limit at z = 0
    const limitLogSb = -19.0;

    const makePayload = (z: number) => {
      const logSb = logSbZ0 - tolmanDimmingDex(z);
      return {
        log_nh: baseCond.logNh,
        log_t: baseCond.logT,
        log_z_sun: baseCond.logZ,
        path_kpc: baseCond.pathKpc,
        redshift: z,
        lines: [
          {
            id: 'Ha_6563',
            label: 'Hα 6563 Å',
            band: 'Optical',
            log_emissivity: -27.0,
            log_sb: logSb,
            reference_facility: 'MUSE / KCWI',
            facility_limit_log_sb: limitLogSb,
            detectable: logSb >= limitLogSb,
          },
        ],
      };
    };

    const r0 = parseCloudyEmissivitiesPayload(makePayload(0), { ...baseCond, redshift: 0 });
    const r1 = parseCloudyEmissivitiesPayload(makePayload(1), { ...baseCond, redshift: 1 });
    const r3 = parseCloudyEmissivitiesPayload(makePayload(3), { ...baseCond, redshift: 3 });

    assert.ok(r0 && r1 && r3);
    assert.equal(r0.redshift, 0);
    assert.equal(r1.redshift, 1);
    assert.equal(r3.redshift, 3);

    const ha0 = r0.linesById.get('ha_6563')!;
    const ha1 = r1.linesById.get('ha_6563')!;
    const ha3 = r3.linesById.get('ha_6563')!;

    assert.ok(Math.abs(ha0.logSb - ha1.logSb - 4 * Math.log10(2)) < 1e-6);
    assert.ok(Math.abs(ha0.logSb - ha3.logSb - 4 * Math.log10(4)) < 1e-6);
    assert.equal(ha0.detectable, true);
    assert.equal(ha1.detectable, false);
    assert.equal(ha3.detectable, false);
  });
});
