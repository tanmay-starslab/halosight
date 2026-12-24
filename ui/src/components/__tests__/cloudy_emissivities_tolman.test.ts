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
import { renderEmissionSbStripDom } from '../spectra/detectabilityRenderer';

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

  it('forwards cloudyModel in cache keys and URLs and parses uvb_warning / model_label', () => {
    const key17 = getEmissionConditionsCacheKey({ ...baseCond, redshift: 0.5, model: 'c17-fg11' });
    const key23 = getEmissionConditionsCacheKey({ ...baseCond, redshift: 0.5, model: 'c23-fg20' });
    assert.notEqual(key17, key23);

    const url23 = new URL(
      buildCloudyEmissivitiesUrl({ ...baseCond, redshift: 0.5, model: 'c23-fg20' }),
      'http://localhost',
    );
    assert.equal(url23.searchParams.get('model'), 'c23-fg20');
    assert.equal(url23.searchParams.get('z'), '0.5');

    const parsed = parseCloudyEmissivitiesPayload(
      {
        log_nh: -2.5,
        log_t: 5.2,
        log_z_sun: -0.5,
        path_kpc: 20,
        redshift: 0.5,
        model: 'c17-fg11',
        model_label: 'CLOUDY c17.03 / FG11',
        uvb_redshift_clamped_to_z0: true,
        uvb_warning: 'Embedded CLOUDY c17.03 emissivity table uses the z = 0 FG11 UVB',
        lines: [
          {
            id: 'OVI_1032',
            short: 'O VI',
            label: 'O VI 1032/38 Å',
            band: 'FUV',
            log_emissivity: -28.0,
            log_sb: -18.2,
            reference_facility: 'Aspera / HWO',
            facility_limit_log_sb: -18.5,
            detectable: true,
          },
        ],
      },
      { ...baseCond, redshift: 0.5, model: 'c17-fg11' },
    );
    assert.ok(parsed);
    assert.equal(parsed.model, 'c17-fg11');
    assert.equal(parsed.modelLabel, 'CLOUDY c17.03 / FG11');
    assert.equal(parsed.uvbRedshiftClampedToZ0, true);
    assert.match(parsed.uvbWarning ?? '', /z = 0 FG11 UVB/);

    // Verify renderEmissionSbStripDom renders keyboard-focusable chips, dynamic model label, and z>0 warning
    const fakeEl = { dataset: {} as Record<string, string>, innerHTML: '' } as unknown as HTMLElement;
    renderEmissionSbStripDom(
      fakeEl,
      [{ id: 'OVI_1032', short: 'O VI', facility: 'Aspera', limitLogSb: -19.0 }],
      { ...baseCond, redshift: 0.5 },
      parsed,
      normalizeEmissionRedshift,
    );
    assert.equal(fakeEl.dataset.emissionModel, 'c17-fg11');
    assert.match(fakeEl.innerHTML, /tabindex="0"/);
    assert.match(fakeEl.innerHTML, /data-uvb-warning="true"/);
    assert.match(fakeEl.innerHTML, /CLOUDY c17\.03 \/ FG11/);
    assert.match(fakeEl.innerHTML, /data-emission-chip="OVI_1032"/);
    assert.match(fakeEl.innerHTML, />Uniform model slab, not this object</, 'these numbers stand under a galaxy, whose gas they do not use');
  });
});
