import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { formatTickValue } from '../AnalysisView';
import { SedFitterModal } from '../SedFitterModal';
import { mounted, waitFor } from '../../test/toolkitModalProUx';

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

  it('SedFitterModal renders null posterior and photometry values as dashes or empty inputs, never "null", "NaN" or "undefined"', async () => {
    const nums = { p16: null, p50: null, p84: null, mean: null, std: null, map_value: null, r_hat: null };
    const result = {
      redshift: 1.2, cosmic_age_gyr: 5, luminosity_distance_mpc: 8000, dust_law: 'calzetti', include_agn: false, apply_igm: true,
      n_walkers: 8, n_steps: 10, burn_steps: 3, n_posterior_draws: 4, acceptance_fraction: 0.3,
      chi2_best: 3, dof: 2, reduced_chi2: 1.5, log_likelihood_best: -1, best_fit_log_sfr: 1, best_fit_mass_weighted_age_gyr: 1,
      posteriors: ['log_mstar', 'a_v'].map((name) => ({ name, label: name, unit: '', ...nums })),
      band_residuals: [{ band: 'F150W', survey: 'JWST', lambda_eff_um: 1.5, width_um: 0.3, flux_obs_ujy: null, flux_err_ujy: null, flux_model_ujy: null, ab_mag_obs: null, ab_mag_model: null, residual_sigma: null }],
      sed_curve: [], samples: [], csv_export: '', latex_export: '',
    };
    await mounted(
      { name: 'sed-fitter', create: () => new SedFitterModal(), runPath: '/api/sed-fitter/run', success: () => result, skeletonLabels: [], canvases: 0, tabs: 0, pointerSelectors: [] },
      'success',
      async (body) => {
        await waitFor(() => body.querySelectorAll('.sed-kpi').length > 0, 'KPI strip');
        await waitFor(() => body.querySelectorAll('input[data-phot-field]').length > 0, 'photometry rows');
        const text = body.textContent ?? '';
        assert.doesNotMatch(text, /\b(null|undefined|NaN)\b/, 'no raw non-finite text in the rendered fit');
        const kpi = body.querySelector('.sed-kpi .sed-kpi-val')!.textContent;
        assert.equal(kpi, '\u2014', 'a null posterior median shows an em dash');
        const rows = Array.from(body.querySelectorAll('tbody tr')).map((r) => r.textContent ?? '');
        assert.ok(rows.some((r) => r.includes('\u2014')), 'r_hat and model flux cells show an em dash');
        for (const inp of Array.from(body.querySelectorAll<HTMLInputElement>('input[data-phot-field]'))) {
          assert.equal(inp.value, '', 'null observed flux or error leaves the input empty');
        }
      },
    );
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
