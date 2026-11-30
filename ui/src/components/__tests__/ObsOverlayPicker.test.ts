import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ObsPoint, ObsSurvey } from '../../api/client';
import { formatObsPointTooltip, resolveObsXAltUnit, type ObsScreenHit } from '../ObsOverlayPicker';

function makeSurvey(overrides: Partial<ObsSurvey>): ObsSurvey {
  return {
    id: 'test_survey',
    name: 'Test Survey',
    short_label: 'Test Survey',
    citation: 'Test et al. 2026',
    bibcode: '2026ApJ...999....1T',
    bibtex: '@ARTICLE{test}',
    redshift_range: '0.0 - 0.5',
    domain: 'cgm_radial',
    x_label: 'b / R_vir',
    y_label: 'log10 N',
    x_unit: 'R_vir',
    y_unit: 'dex',
    ions: ['OVI'],
    sub_samples: ['SF'],
    is_custom: false,
    points: [],
    bands: [],
    ...overrides,
  };
}

function makeHit(survey: ObsSurvey, ptOverrides: Partial<ObsPoint>): ObsScreenHit {
  const pt: ObsPoint = {
    x: 0.1,
    x_alt: 0.065,
    y: 108.0,
    y_err_lo: 34.0,
    y_err_hi: 50.0,
    limit_flag: 'detection',
    ion: 'K',
    sub_sample: 'SCC',
    label: 'Cluster-A',
    ...ptOverrides,
  };
  return { sx: 100, sy: 100, pt, survey };
}

describe('ObsOverlayPicker x_alt unit formatting', () => {
  it('formats ICM profile x_alt in R_200c instead of hardcoded kpc', () => {
    const acceptExplicit = makeSurvey({
      id: 'accept',
      short_label: 'ACCEPT CC/NCC (Cavagnolo+09)',
      domain: 'icm_profile',
      x_unit: 'R_500c',
      x_alt_unit: 'R_200c',
    });
    const tip = formatObsPointTooltip(makeHit(acceptExplicit, { x: 0.1, x_alt: 0.065 }));
    assert.ok(tip.includes('x = 0.10 R_500c (0.07 R_200c)'), `Unexpected tooltip: ${tip}`);
    assert.ok(!tip.includes('kpc'), `ICM tooltip must not hardcode kpc: ${tip}`);

    // Domain fallback when x_alt_unit is omitted
    const acceptFallback = makeSurvey({
      id: 'tng_cluster_lehle24',
      domain: 'icm_profile',
      x_unit: 'R_500c',
      x_alt_unit: undefined,
    });
    assert.equal(resolveObsXAltUnit(acceptFallback), 'R_200c');
    const tipFallback = formatObsPointTooltip(makeHit(acceptFallback, { x: 0.2, x_alt: 0.13 }));
    assert.ok(tipFallback.includes('(0.13 R_200c)'), `Unexpected fallback tooltip: ${tipFallback}`);
    assert.ok(!tipFallback.includes('kpc'));
  });

  it('formats SZ scaling x_alt in log10 M_200c instead of hardcoded kpc', () => {
    const planck = makeSurvey({
      id: 'planck13_sz',
      short_label: 'Planck+13 Y500-M500',
      domain: 'sz_scaling',
      x_unit: 'log10 M_sun',
      x_alt_unit: 'log10 M_200c',
    });
    const tip = formatObsPointTooltip(
      makeHit(planck, { x: 14.48, x_alt: 14.62, y: -4.77, y_err_lo: 0.08, y_err_hi: 0.08, ion: 'Y500', sub_sample: 'SZ' }),
    );
    assert.ok(tip.includes('x = 14.48 log10 M_sun (14.62 log10 M_200c)'), `Unexpected SZ tooltip: ${tip}`);
    assert.ok(!tip.includes('kpc'), `SZ tooltip must not hardcode kpc: ${tip}`);

    // Domain fallback when x_alt_unit is omitted
    const szFallback = makeSurvey({ domain: 'sz_scaling', x_unit: 'log10 M_sun' });
    assert.equal(resolveObsXAltUnit(szFallback), 'log10 M_200c');
  });

  it('respects custom x_alt_unit overrides and preserves kpc for CGM surveys', () => {
    const customMpc = makeSurvey({
      domain: 'cgm_radial',
      x_unit: 'R_vir',
      x_alt_unit: 'Mpc',
    });
    const tipCustom = formatObsPointTooltip(makeHit(customMpc, { x: 0.5, x_alt: 0.25 }));
    assert.ok(tipCustom.includes('(0.25 Mpc)'), `Expected custom Mpc unit: ${tipCustom}`);
    assert.ok(!tipCustom.includes('kpc'));

    const cgm = makeSurvey({
      id: 'cos_halos',
      domain: 'cgm_radial',
      x_unit: 'R_vir',
      x_alt_unit: 'kpc',
    });
    const tipCgm = formatObsPointTooltip(makeHit(cgm, { x: 0.25, x_alt: 62.5 }));
    assert.ok(tipCgm.includes('x = 0.25 R_vir (62.5 kpc)'), `Unexpected CGM tooltip: ${tipCgm}`);

    const noAlt = formatObsPointTooltip(makeHit(cgm, { x: 0.25, x_alt: null }));
    assert.ok(!noAlt.includes('kpc'), `Expected no x_alt parenthetical when x_alt is null: ${noAlt}`);
  });
});
