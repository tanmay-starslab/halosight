import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatTickValue } from '../AnalysisView';
import { SedFitterModal } from '../SedFitterModal';
import { LssBaoModal } from '../LssBaoModal';
import { MapPanel } from '../MapPanel';
import { LensingPhaseSpaceModal } from '../LensingPhaseSpaceModal';
import { MockSpsModal } from '../MockSpsModal';
import { ProspectorToolkitModal, PROSPECTOR_PRESETS } from '../ProspectorToolkitModal';
import { SpectraPane } from '../SpectraPane';
import { buildLosVelocityHighlight, formatLosHoverTooltip } from '../analysis/analysisLosFormat';
import { withDom } from '../../test/domHarness';
import { mounted, waitFor } from '../../test/toolkitModalProUx';

const flat = (names: string, v: number | null = 1) => Object.fromEntries(names.split(' ').map((n) => [n, v]));
const NO_RAW = /\b(null|undefined|NaN)\b|\+\s*undefined|\u00b1\s*(undefined|NaN)/;
const modalCase = (name: string, create: () => never, runPath: string, success: () => unknown, extra: object = {}) => ({
  name, create, runPath, success, skeletonLabels: [], canvases: 0, tabs: 0, pointerSelectors: [], ...extra,
});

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

  it('LssBaoModal renders DESI BAO rows with null values and errors as dashes or bare values, never "± undefined"', async () => {
    const growth = [0.3, 0.8].map((z) => ({ ...flat('z d_z f_z fsigma8 dm_over_rd dh_over_rd dv_over_rd h_z_kms_mpc'), z }));
    const hmf = flat('log10_m_hmsun m_hmsun r_lagrangian_hmpc sigma_m_z nu_z dn_dlog10m_z dn_dlog10m_z0 n_gt_m_z n_survey_10gpc3 bias_tinker10_z bias_tinker10_z0');
    const result = {
      ...flat('h omega_m omega_b omega_k omega_de sigma8 s8_param n_s w0 wa bias_b1 sigma_v_kms sigma_p_hmpc sigma_nl_bao_hmpc r_d_mpc r_d_hmpc z_eq z_drag k_eq_hmpc k_silk_hmpc h_z_kms_mpc e_z d_c_mpc d_m_mpc d_h_mpc d_a_mpc d_l_mpc d_v_mpc dm_over_rd dh_over_rd dv_over_rd growth_d_z growth_f_z growth_gamma_eff sigma8_z fsigma8_z sigma8_check alpha_perp alpha_parallel alpha_iso f_ap r_bao_peak_hmpc xi_bao_peak_r2 xi_nw_at_peak_r2 s_bary_k1 s_bary_min k_s_bary_min_hmpc k_nl_hmpc chi2_desi_bao ndof_desi_bao chi2_fsigma8 ndof_fsigma8 rsd_grid_size rsd_k_max_hmpc elapsed_ms'),
      z: 0.5, preset_id: 'x', preset_name: 'x', survey: 'x', baryon_model_id: 'dmo', baryon_model_label: 'x',
      pk_spectrum: [], rsd_k_axes_hmpc: [], rsd_2d_pk: [], rsd_2d_log10_pk: [], xi_profile: [], growth_curve: growth, hmf_curve: [hmf],
    };
    const pt = (tracer: string, z_eff: number, o: object) => ({ tracer, z_eff, citation: 'c', dm_over_rd: null, dm_over_rd_err: null, dh_over_rd: null, dh_over_rd_err: null, dv_over_rd: null, dv_over_rd_err: null, ...o });
    const bench = {
      presets: [], baryon_models: [], fsigma8_points: [], planck18_rd_mpc: 147, planck18_rd_err_mpc: 0.3,
      desi_bao_points: [pt('LRG1', 0.51, { dm_over_rd: 13.6, dv_over_rd: 12.1 }), pt('ELG', 1.32, { dm_over_rd: 21.1, dm_over_rd_err: 0.4, dh_over_rd: null, dh_over_rd_err: 0.2 })],
    };
    await mounted(
      modalCase('lss', () => new LssBaoModal() as never, '/api/lss/analyze', () => result, { routes: { '/api/lss/benchmarks': () => bench } }),
      'success',
      async (body) => {
        await waitFor(() => body.querySelectorAll('tr[data-desi-z]').length === 2, 'DESI rows');
        const rows = Array.from(body.querySelectorAll('tr[data-desi-z]')).map((r) => Array.from(r.querySelectorAll('td')).map((c) => (c.textContent ?? '').trim()));
        assert.equal(rows[0][2], '13.60', 'value without error prints bare');
        assert.equal(rows[0][4], '\u2014', 'null value prints a dash even with no error');
        assert.equal(rows[1][2], '21.10 \u00b1 0.40', 'value with error prints value plus or minus error');
        assert.equal(rows[1][4], '\u2014', 'null value with an error still prints a dash');
        assert.doesNotMatch(body.querySelector('[data-slot="desi-table-body"]')!.textContent ?? '', NO_RAW);
      },
    );
  });

  it('MapPanel falls back to finite colour limits and a dash when p5/p99 are null', async () => {
    await withDom(async ({ document }) => {
      const panel = new MapPanel();
      document.body.appendChild(panel.el);
      const p = panel as unknown as {
        data: unknown; image: HTMLCanvasElement; range: (m: unknown) => [number, number];
        drawToContext: (ctx: unknown, w: number, h: number, theme: string, fill: boolean) => void;
      };
      const texts: string[] = [];
      const ctx = new Proxy({}, { get: (_t, k) => (k === 'fillText' ? (s: string) => texts.push(s) : () => undefined), set: () => true });
      try {
        p.data = { p5: null, p99: null, half_extent_kpc: 50, snapshot_name: 'snap', unit: 'K', width: 4, height: 4 };
        p.image = document.createElement('canvas');
        assert.deepEqual(p.range(p.data), [0, 1], 'no finite percentile falls back to [0, 1]');
        p.drawToContext(ctx, 300, 300, 'dark', false);
        assert.ok(texts.includes('1.0') && texts.includes('0.0'), `colorbar labels finite: ${texts}`);
        assert.deepEqual(p.range({ p5: 0.5, p99: null }), [0.5, 1.5], 'one finite percentile keeps it and widens by one');
        assert.deepEqual(p.range({ p5: null, p99: 3 }), [2, 3]);
        texts.length = 0;
        p.drawToContext(ctx, 300, 300, 'dark', false);
        assert.ok(!texts.some((t) => NO_RAW.test(t)));
        // colorbar fmt() dash branch: a non-finite range end prints a dash.
        p.range = () => [NaN, Infinity];
        texts.length = 0;
        p.drawToContext(ctx, 300, 300, 'dark', false);
        assert.equal(texts.filter((t) => t === '\u2014').length, 2, 'both colorbar ends print a dash');
      } finally {
        panel.destroy?.();
      }
    });
  });

  it('LensingPhaseSpaceModal shows dashes for null KPIs and an empty zone table', async () => {
    const cosmo = { ...flat('z_l z_s d_l_mpc d_s_mpc d_ls_mpc kpc_per_arcsec sigma_crit_msun_kpc2'), sigma_crit_msun_pc2: null };
    const lens = {
      cache_key: 'k', preset: 'p', source_label: 's', cosmology: cosmo,
      ...flat('grid_n half_extent_kpc half_extent_arcsec pixel_scale_kpc pixel_scale_arcsec m200c_msun c200c r200c_kpc theta_e_arcsec r_e_kpc theta_e_area_arcsec kappa_max gamma_max elapsed_ms'),
      abs_mu_max: null, is_supercritical: false,
      sigma_msun_pc2: [], kappa_map: [], gamma_map: [], mu_map: [], alpha_x_arcsec: [], alpha_y_arcsec: [],
      tangential_critical_arcsec: [], radial_critical_arcsec: [], tangential_caustic_arcsec: [], radial_caustic_arcsec: [], delta_sigma_profile: [],
      mock_arcs: { ...flat('grid_n half_extent_arcsec beta_x_arcsec beta_y_arcsec source_re_arcsec source_ellip peak_flux elapsed_ms'), total_magnification: null, source_color: '#fff', lensed_flux: [], lensed_core_flux: [] },
      csv: '', latex: '',
    };
    const phase = {
      preset: 'p', source_label: 's', from_catalog: false,
      ...flat('m200c_msun r200c_kpc c200c sigma_v_kms redshift n_satellites global_f_quenched global_f_hi_poor quench_log_ssfr hi_poor_threshold elapsed_ms'),
      satellites: [], zone_stats: [], zone_polygons: [], caustic_curve: [], csv: '', latex: '',
    };
    for (const [tab, path, data] of [['lensing', '/api/lensing/analyze', lens], ['phase-space', '/api/phase-space/analyze', phase]] as const) {
      await mounted(
        modalCase('lp', () => new LensingPhaseSpaceModal() as never, path, () => data, { start: (m: { open?: (t: string) => void }) => m.open?.(tab) }),
        'success',
        async (body) => {
          await waitFor(() => /Quenched Fraction|Einstein Radius/.test(body.textContent ?? ''), `${tab} KPIs`);
          const text = (body.textContent ?? '').replace(/\s+/g, ' ');
          assert.doesNotMatch(text, NO_RAW, `${tab}: no raw non-finite text`);
          if (tab === 'lensing') {
            assert.match(text, /Σcrit\(zl, zs\) \u2014 /, 'null sigma_crit prints a dash');
            assert.match(text, /\u2014x/, 'null max magnification prints a dash');
            assert.match(text, /μtot = \u2014/, 'null total magnification prints a dash');
          } else {
            assert.match(text, /Zone A \u2014% to Zone E \u2014%/, 'empty zone_stats prints dashes, not a crash');
          }
        },
      );
    }
  });

  it('MockSpsModal renders null photometry as dashes and survives missing band arrays', async () => {
    const idx = { ...flat('dn4000 hdelta_a hbeta mg_b fe5270 fe5335 fe_mean mg_fe_prime'), spectral_class: 'x' };
    const photBase = flat('color_bg_obs color_gr_obs re_kpc re_arcsec mu_e_mag_arcsec2 peak_snr psf_fwhm_arcsec psf_fwhm_px fov_kpc fov_arcsec pixel_scale_arcsec');
    const make = (photometry: object) => ({
      ...flat('redshift luminosity_distance_mpc kpc_per_arcsec tau_v_ism tau_v_bc cf00_power_n exposure_s mu_lim image_size total_mstar_msun log10_mstar_msun sfr_100myr_msun_yr mass_weighted_age_gyr light_weighted_age_gyr mean_fe_h t50_gyr t90_gyr grad_log_age_per_re grad_feh_per_re grad_dn4000_per_re elapsed_ms'),
      preset_id: 'active', preset_label: 'x', used_active_snapshot: false, apply_psf: true, apply_noise: false,
      telescope: { id: 'jwst_nircam', name: 'JWST', ...flat('aperture_m psf_fwhm_arcsec pixel_scale_arcsec sky_sb_mag_arcsec2 default_mu_lim default_exposure_s'), bands: [], citation: 'c' },
      rgb_observed: [], rgb_intrinsic: [], photometry, indices_attenuated: idx, indices_intrinsic: idx,
      spectrum: [], radial_bins: [], spaxels: [], sfh_bins: [],
    });
    const bench = { telescopes: [], presets: [], kauffmann03_continuous: [], kauffmann03_burst: [], manga_califa_gradients: [] };
    const cases = [
      { phot: { ...photBase, band_names: ['g', 'r', 'i'], lambda_eff_um: [0.4, 0.6, 0.8], ab_mag_observed: [null, null, null], ab_mag_intrinsic: [null, 20, 21], dust_attenuation_mag: [null, 0.1, 0.2] }, color: 'g-i = \u2014' },
      { phot: { ...photBase }, color: null },
    ];
    for (const c of cases) {
      await mounted(
        modalCase('sps', () => new MockSpsModal() as never, '/api/sps/mock-image', () => make(c.phot), { routes: { '/api/sps/benchmarks': () => bench } }),
        'success',
        async (body) => {
          await waitFor(() => (body.textContent ?? '').includes('Integrated AB'), 'KPI strip');
          const text = (body.textContent ?? '').replace(/\s+/g, ' ');
          assert.doesNotMatch(text, NO_RAW);
          if (c.color) assert.ok(text.includes(c.color), `colour sub-label ${c.color}`);
        },
      );
    }
  });

  it('SpectraPane shows dashes for null multi-messenger integrals, cross-correlation and archive provenance', async () => {
    await withDom(async ({ document }) => {
      const pane = new SpectraPane({ deferInitialCast: true });
      document.body.appendChild(pane.el);
      const p = pane as unknown as Record<string, any>;
      try {
        p.lastMultiMessenger = { dm_pc_cm3: null, rm_rad_m2: null, has_bfield: true, compton_y: null, ksz_dt_uk: null, ksz_b: null, path_length_kpc: null };
        p.syncMultiMessengerStrip();
        const strip = p.multiMessengerStripEl as HTMLElement;
        assert.equal(strip.hidden, false);
        assert.doesNotMatch(strip.textContent ?? '', NO_RAW);
        assert.doesNotMatch(strip.getAttribute('data-tip') ?? '', NO_RAW);
        assert.match(strip.textContent ?? '', /DM\u2014RM\u2014/);

        p.applyXcorrReadout({ dv_peak_kms: null, r_max: null, fwhm_kms: null, lags_kms: [], xi: [], aligned: false });
        assert.equal(p.xcorrDvEl.textContent, 'Δv \u2014 km/s');
        assert.equal(p.xcorrREl.textContent, 'r \u2014');
        assert.doesNotMatch(p.xcorrTriggerBtn.getAttribute('data-tip') ?? '', NO_RAW);
        assert.doesNotMatch(p.xcorrPopoverMetaEl.textContent ?? '', NO_RAW);

        pane.loadObservedArchiveSpectrum({
          target_id: 't', name: 'QSO', instrument: 'COS', resolution_r: null, z_abs: null, source_mode: 'demo',
          spectrum: { velocity_kms: [0, 1], flux: [1, 1], ion_id: 'x', label: 'x', band: 'UV', wavelength_a: 1215.67, ew_milli_a: 1 },
        } as never);
        assert.equal(p.lastProvenance, 'QSO   COS R=\u2014   z=\u2014   Made-up demo spectrum');
        // Let the pane's deferred draw and cast timers fire while the DOM still exists.
        await new Promise((r) => setTimeout(r, 150));
      } finally {
        pane.destroy();
      }
    });
  });

  it('ProspectorToolkitModal prints dashes for null KPIs and a plain zero for zero SFR and flux', async () => {
    const band = (name: string, o: object) => ({ filter_id: name, survey: 's', band_name: name, ...flat('lambda_eff_um width_um model_ab_mag obs_flux_ujy obs_err_ujy residual_sigma'), model_flux_ujy: 1, ...o });
    const result = {
      toolkit_id: 'prospector', engine_mode: 'native', sfh_model: 'continuity_leja19', config: { preset: 'star_forming_disk', ...PROSPECTOR_PRESETS.star_forming_disk },
      derived: { ...flat('redshift age_universe_gyr luminosity_distance_mpc av_mag l_bol_lsun l_ir_lsun l_agn_lsun halpha_flux_cgs oiii5007_flux_cgs chi2 n_bands'), log_mass_msun: null, sfr_100myr_msun_yr: 0, log_ssfr_yr_inv: null, mass_weighted_age_gyr: null, reduced_chi2: null },
      sed: [], sfh_bins: [], posterior: [], run_prospector_py: '', bibtex: '',
      photometry: [band('F150W', { model_flux_ujy: 0, is_observed: true }), band('F200W', { model_flux_ujy: null, model_ab_mag: null, obs_flux_ujy: null, obs_err_ujy: null, residual_sigma: null })],
    };
    await mounted(
      modalCase('prospector', () => new ProspectorToolkitModal() as never, '/api/toolkits/prospector/run', () => result),
      'success',
      async (body) => {
        await waitFor(() => (body.textContent ?? '').includes('F200W'), 'photometry table');
        const text = (body.textContent ?? '').replace(/\s+/g, ' ');
        assert.doesNotMatch(text, NO_RAW);
        assert.match(text, /log10\(M\* \/ M☉\) \u2014/, 'null log mass prints a dash');
        assert.match(text, /SFR100 \(M☉ yr−1\) 0\.00/, 'zero SFR prints 0.00, not 0.0e+0');
        assert.doesNotMatch(text, /e\+0/, 'no zero printed in scientific notation');
        const rows = Array.from(body.querySelectorAll('tbody tr')).map((r) => r.textContent ?? '');
        assert.ok(rows.some((r) => r.includes('F150W') && r.includes('0.00')), 'zero model flux prints 0.00');
        assert.ok(rows.some((r) => r.includes('F200W') && r.includes('\u2014')), 'null model flux prints a dash');
      },
    );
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

  it('AnalysisView LOS tooltip and highlight format non-finite samples as dashes and zeros', () => {
    const bad = { s_kpc: NaN, log_nh: NaN, log_t: Infinity, log_z: -Infinity, v_los_kms: NaN };
    const tip = formatLosHoverTooltip(bad);
    assert.doesNotMatch(tip, /NaN|Infinity|undefined|null/);
    assert.match(tip, /log nH=\u2014 +log T=\u2014 +log Z=\u2014/);
    const hl = buildLosVelocityHighlight(bad, { sMin: 0, sMax: 10 }, 100);
    assert.doesNotMatch(JSON.stringify(hl.detail) + hl.sig, /NaN|Infinity|undefined|null/);
    assert.equal(hl.detail.t, 0);
    const good = formatLosHoverTooltip({ s_kpc: 2.5, log_nh: -3.456, log_t: 5, log_z: -0.5, v_los_kms: 12.4 });
    assert.match(good, /log nH=-3\.46 +log T=5\.00 +log Z=-0\.50/);
  });
});
