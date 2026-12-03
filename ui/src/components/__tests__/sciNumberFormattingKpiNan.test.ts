import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { formatTickValue } from '../AnalysisView';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('Scientific number formatting & KPI NaN/nullish hardening', () => {
  it('AnalysisView.formatTickValue guards NaN, Infinity, and -Infinity without leaking raw strings', () => {
    assert.equal(formatTickValue(Number.NaN), '\u2014');
    assert.equal(formatTickValue(Number.POSITIVE_INFINITY), '\u2014');
    assert.equal(formatTickValue(Number.NEGATIVE_INFINITY), '\u2014');
    assert.equal(formatTickValue(0), '0');
    assert.equal(formatTickValue(1e-12), '0');
    assert.equal(formatTickValue(125.4), '125');
    assert.equal(formatTickValue(12.34), '12.3');
    assert.equal(formatTickValue(1.25), '1.25');
  });

  it('LssBaoModal guards DESI BAO Option<f64> values and errors so "± undefined" cannot occur', () => {
    const code = readSrc('components/LssBaoModal.ts');
    assert.ok(code.includes('const fmtBaoVal ='), 'LssBaoModal should define fmtBaoVal helper');
    assert.ok(
      !code.includes('pt.dm_over_rd_err?.toFixed(2)'),
      'LssBaoModal must not interpolate optional-chained *_err?.toFixed(2) directly',
    );
    assert.ok(
      !code.includes('pt.dh_over_rd_err?.toFixed(2)'),
      'LssBaoModal must not interpolate optional-chained *_err?.toFixed(2) directly',
    );
    assert.ok(
      !code.includes('pt.dv_over_rd_err?.toFixed(2)'),
      'LssBaoModal must not interpolate optional-chained *_err?.toFixed(2) directly',
    );
  });

  it('MapPanel guards p5/p99 in range() and colorbar fmt() against null and non-finite bounds', () => {
    const code = readSrc('components/MapPanel.ts');
    assert.ok(code.includes('const p5Ok = typeof map.p5 === \'number\' && Number.isFinite(map.p5)'));
    assert.ok(code.includes('const p99Ok = typeof map.p99 === \'number\' && Number.isFinite(map.p99)'));
    assert.ok(code.includes('if (typeof v !== \'number\' || !Number.isFinite(v)) return \'—\';'));
  });

  it('LensingPhaseSpaceModal guards empty zone_stats and routes all Lensing & Phase-Space KPIs through safeFormat', () => {
    const code = readSrc('components/LensingPhaseSpaceModal.ts');
    assert.ok(code.includes('const zoneStats = Array.isArray(d.zone_stats) ? d.zone_stats : [];'));
    assert.ok(code.includes('safeScaledFixed(zA?.f_quenched, 100, 0)'));
    assert.ok(code.includes('safeScaledFixed(zE?.f_quenched, 100, 0)'));
    assert.ok(code.includes('safeScaledFixed(zA?.f_hi_poor, 100, 0)'));
    assert.ok(code.includes('safeScaledFixed(zE?.f_hi_poor, 100, 0)'));
    assert.ok(code.includes('safeRoundLocale(d.cosmology?.sigma_crit_msun_pc2)'));
    assert.ok(code.includes('safeFixed(d.abs_mu_max, 1)'));
    assert.ok(code.includes('safeFixed(d.mock_arcs?.total_magnification, 1)'));
    assert.ok(!code.includes('(zA.f_quenched * 100).toFixed(0)'));
    assert.ok(!code.includes('(zE.f_quenched * 100).toFixed(0)'));
  });

  it('MockSpsModal guards ab_mag_observed/band_names length and non-finite KPI/photometry values', () => {
    const code = readSrc('components/MockSpsModal.ts');
    assert.ok(code.includes("import { safeFixed } from '../utils/safeFormat';"));
    assert.ok(code.includes('const bandNames = Array.isArray(d.photometry?.band_names) ? d.photometry.band_names : [];'));
    assert.ok(code.includes('const abObs = Array.isArray(d.photometry?.ab_mag_observed) ? d.photometry.ab_mag_observed : [];'));
    assert.ok(!code.includes('d.photometry.ab_mag_observed[1].toFixed(2)'));
    assert.ok(!code.includes('p.ab_mag_observed[i].toFixed(2)'));
  });

  it('SpectraPane guards multi-messenger strip, xcorr readout, and archive provenance formatting', () => {
    const code = readSrc('components/SpectraPane.ts');
    assert.ok(code.includes("import { safeExp, safeFixed, safePrecision } from '../utils/safeFormat';"));
    assert.ok(!code.includes('mm.dm_pc_cm3.toPrecision(5)'));
    assert.ok(!code.includes('mm.compton_y.toExponential(3)'));
    assert.ok(!code.includes('mm.ksz_b.toExponential(3)'));
    assert.ok(!code.includes('res.r_max.toFixed(2)'));
    assert.ok(!code.includes('payload.z_abs.toFixed(4)'));
  });

  it('ProspectorToolkitModal guards all KPIs/tables and formats zero SFR/flux without 0.0e+0', () => {
    const code = readSrc('components/ProspectorToolkitModal.ts');
    assert.ok(code.includes("import { safeFixed, safeSciThreshold } from '../utils/safeFormat';"));
    assert.ok(code.includes('safeSciThreshold(d?.sfr_100myr_msun_yr, 0.01, 1, 2)'));
    assert.ok(code.includes('safeSciThreshold(b.model_flux_ujy, 0.1, 2, 2)'));
    assert.ok(!code.includes('d.log_mass_msun.toFixed(2)'));
    assert.ok(!code.includes('d.reduced_chi2.toFixed(2)'));
    assert.ok(!code.includes('b.model_flux_ujy.toExponential(2)'));
  });

  it('SedFitterModal guards KPIs, posterior/r_hat table, and photometry input values', () => {
    const code = readSrc('components/SedFitterModal.ts');
    assert.ok(code.includes("import { safeFixed, safePrecision } from '../utils/safeFormat';"));
    assert.ok(code.includes("safePrecision(b.flux_obs_ujy, 4, '')"));
    assert.ok(code.includes("safePrecision(b.flux_err_ujy, 3, '')"));
    assert.ok(code.includes('safeFixed(p.r_hat, 3)'));
    assert.ok(!code.includes('p.r_hat.toFixed(3)'));
    assert.ok(!code.includes('b.flux_obs_ujy.toPrecision(4)'));
  });

  it('AnalysisView guards LOS sample tooltip, highlight, and parcel formatting against non-finite values', () => {
    const viewCode = readSrc('components/AnalysisView.ts');
    const losCode = readSrc('components/analysis/analysisLosFormat.ts');
    assert.ok(losCode.includes("import { safeFixed } from '../../utils/safeFormat';"));
    assert.ok(losCode.includes('safeFixed(sample.log_nh, 2)'));
    assert.ok(losCode.includes('safeFixed(sample.log_t, 2)'));
    assert.ok(losCode.includes('safeFixed(sample.log_z, 2)'));
    assert.ok(!viewCode.includes('sample.log_nh.toFixed(2)'));
    assert.ok(!losCode.includes('sample.log_nh.toFixed(2)'));
  });
});
