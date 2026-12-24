import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { continuumPixelSnr, photonSigma } from '../../lib/lsf';
import { computeKinematics } from '../../lib/kinematics';
import {
  FIT_FLAGS,
  buildFitRequest,
  fitCacheKey,
  fitQuality,
  fitSigma,
  fitsToCsv,
  formatFitColumn,
  formatFitComponent,
  parseFitResult,
  weakerLinesOf,
  type FitInput,
} from '../spectra/sightlineFit';
import type { IonSpectrum } from '../../types';

function spectrum(over: Partial<IonSpectrum> = {}): IonSpectrum {
  const n = 301;
  const velocity = Float32Array.from({ length: n }, (_, i) => -600 + 4 * i);
  const flat = new Float32Array(n).fill(1);
  return {
    ionId: 'OVI_1032',
    label: 'OVI 1032',
    band: 'UV',
    wavelengthA: 1031.9261,
    velocity,
    intrinsic: flat,
    noisy: flat,
    voigtFit: flat,
    logNTotal: 0,
    ewMilliA: 0,
    components: [],
    ...over,
  };
}

const input = (spec = spectrum(), over: Partial<FitInput> = {}): FitInput => ({
  spec,
  resolvingPower: 18000,
  lsf: null,
  snr: 15,
  ...over,
});

/** A server reply: one component at v with an LSF-free Gaussian dip of the given depth. */
function reply(comps: Array<[number, number, number, number, number, number]>, depth = 0.5, chi2 = 1.02) {
  const vel = Array.from({ length: 301 }, (_, i) => -600 + 4 * i);
  const prof = comps.map(([v, , , , b]) => vel.map((x) => 1 - depth * Math.exp(-(((x - v) / b) ** 2))));
  const model = vel.map((_, i) => prof.reduce((m, p) => m * p[i], 1));
  return {
    optimal_n_comp: comps.length,
    chi2_red: chi2,
    n_pix: 301,
    bic: 300,
    bic_null: 900,
    // components sorted by velocity, component_fluxes in fit order (reversed here)
    components: [...comps]
      .sort((a, b) => a[0] - b[0])
      .map(([v, dv, n, dn, b, db]) => ({
        v_center_kms: v,
        v_err_kms: dv,
        log10_n_cm2: n,
        log_n_err_dex: dn,
        b_kms: b,
        b_err_kms: db,
      })),
    transitions: [{ vel_kms: vel, model_flux: model, component_fluxes: [...prof].reverse() }],
  };
}

describe('sightline fit request', () => {
  it('sends the noisy flux, its error array, own atomic data, R and the null test', () => {
    const spec = spectrum({
      fluxErr: new Float32Array(301).fill(0.05),
      atom: { lam0_A: 1031.9, f: 0.13, gamma_s: 4e8 },
    });
    const req = buildFitRequest(input(spec)) as Record<string, any>;
    const tr = req.transitions[0];
    assert.equal(tr.lambda_rest_a, 1031.9);
    assert.equal(tr.f_osc, 0.13);
    assert.ok(Math.abs(tr.flux_err[0] - 0.05) < 1e-6);
    assert.equal(tr.flux.length, 301);
    assert.equal(tr.resolving_power, 18000);
    assert.equal(req.null_test, true);
    assert.deepEqual(req.line_ids, []);
    assert.equal(req.v_window_kms, 600);
    assert.equal(req.lsf, undefined);
    const cos = buildFitRequest(input(spec, { lsf: 'cos_g130m_lp4', resolvingPower: 0 })) as Record<string, any>;
    assert.equal(cos.lsf, 'cos_g130m_lp4');
    assert.equal(cos.transitions[0].resolving_power, null);
  });

  it('falls back to the app atomic table and the constant continuum sigma', () => {
    const req = buildFitRequest(input()) as Record<string, any>;
    assert.ok(Math.abs(req.transitions[0].f_osc - 0.1325) < 1e-6);
    // S/N 15 per resel at R 18000 on 4 km/s pixels: sigma = 1 / (15 sqrt(4 * 18000 / c))
    const sigma = fitSigma(input());
    assert.ok(Math.abs(sigma[10] - 1 / (15 * Math.sqrt((4 * 18000) / 299792.458))) < 1e-6);
  });

  it('keys the cache on the data, so a new ray, R or S/N never reuses a fit', () => {
    const a = fitCacheKey(input());
    assert.equal(fitCacheKey(input()), a);
    const noisy = new Float32Array(301).fill(1);
    noisy[150] = 0.5;
    assert.notEqual(fitCacheKey(input(spectrum({ noisy }))), a);
    assert.notEqual(fitCacheKey(input(undefined, { resolvingPower: 30000 })), a);
    assert.notEqual(fitCacheKey(input(undefined, { snr: 30 })), a);
  });
});

describe('sightline fit flags and readout', () => {
  it('reports a clean component with errors and matches profiles by centre', () => {
    const fit = parseFitResult(
      reply([
        [40, 1.2, 13.6, 0.05, 15, 2],
        [-50, 0.9, 13.9, 0.04, 20, 1.5],
      ]) as any,
      input(),
    );
    assert.equal(fit.nComp, 2);
    assert.deepEqual(fit.components.map((c) => c.v), [-50, 40]);
    // profile 0 belongs to the -50 km/s component even though the server listed it second
    const iMin = fit.profiles[0].indexOf(Math.min(...fit.profiles[0]));
    assert.ok(Math.abs(-600 + 4 * iMin + 50) <= 2);
    assert.ok(fit.components.every((c) => fitQuality(c) === 'ok'));
    assert.equal(formatFitComponent(fit.components[1]), 'v = +40.0 ± 1.2, log N = 13.60 ± 0.05, b = 15.0 ± 2.0');
  });

  it('reports a saturated component as a lower limit at or below the true column', () => {
    // Truth: O VI log N = 15.0, b = 10 km/s, black core. The fit lands on the flat part of the curve of growth
    // (log N 16.5, as the H I fit on the QA ray did), so the fitted value is not a limit; the AOD share is.
    const truth = 15.0;
    const tau0 = (1.4975e-15 * 10 ** truth * 0.1325 * 1031.9261) / 10;
    const noisy = Float32Array.from({ length: 301 }, (_, i) => Math.exp(-tau0 * Math.exp(-(((-600 + 4 * i) / 10) ** 2))));
    const fit = parseFitResult(reply([[0, 0.5, 16.5, 0.6, 6, 1]], 0.99) as any, input(spectrum({ noisy })));
    const c = fit.components[0];
    assert.ok(c.flags & FIT_FLAGS.SAT);
    assert.ok(c.flags & FIT_FLAGS.NOERR);
    assert.equal(c.dlogN, null);
    assert.equal(fitQuality(c), 'sat');
    assert.ok(c.limit);
    assert.ok(c.logNLo !== null && c.logNLo <= truth && c.logNLo > truth - 1.5, `limit ${c.logNLo}`);
    assert.ok(formatFitComponent(c).includes(`log N > ${c.logNLo.toFixed(2)} sat`));
  });

  it('never reports a limit above the fitted column, and gives no number without data', () => {
    const tau0 = 3;
    const noisy = Float32Array.from({ length: 301 }, (_, i) => Math.exp(-tau0 * Math.exp(-(((-600 + 4 * i) / 30) ** 2))));
    const c = parseFitResult(reply([[0, 0.5, 13.2, 0.6, 6, 1]], 0.99) as any, input(spectrum({ noisy }))).components[0];
    assert.ok(c.limit && c.logNLo !== null && c.logNLo <= 13.2);
    const flat = parseFitResult(reply([[0, 0.5, 15.8, 0.6, 6, 1]], 0.99) as any, input()).components[0];
    assert.equal(flat.logNLo, null);
    assert.ok(formatFitComponent(flat).includes('log N: lower limit sat'));
  });

  it('flags bound, unconstrained, poor and capped fits', () => {
    const bound = parseFitResult(reply([[0, 1, 12.5, 0.1, 0.5, 0.5]], 0.1) as any, input()).components[0];
    assert.equal(fitQuality(bound), 'bound');
    const loose = parseFitResult(reply([[0, 1, 12.5, 1.4, 20, 5]], 0.05) as any, input()).components[0];
    assert.equal(fitQuality(loose), 'unconstrained');
    const poor = parseFitResult(reply([[0, 1, 12.5, 0.1, 20, 5]], 0.1, 3.1) as any, input()).components[0];
    assert.ok(poor.flags & FIT_FLAGS.POORFIT);
    const six = Array.from({ length: 6 }, (_, i) => [-300 + 100 * i, 1, 12.8, 0.1, 15, 2] as [number, number, number, number, number, number]);
    const capped = parseFitResult(reply(six, 0.2) as any, input());
    assert.ok(capped.components.every((c) => c.flags & FIT_FLAGS.CAP));
  });

  it('reads a no-absorption result as zero components', () => {
    const raw = reply([], 0);
    raw.optimal_n_comp = 0;
    const fit = parseFitResult(raw as any, input());
    assert.equal(fit.nComp, 0);
    assert.equal(fit.bicNull, 900);
  });

  it('writes a CSV with provenance header, empty error cells for lower limits', () => {
    const ok = parseFitResult(reply([[10, 1, 13.6, 0.05, 15, 2]]) as any, input());
    const satFlux = Float32Array.from({ length: 301 }, (_, i) => Math.exp(-40 * Math.exp(-(((-600 + 4 * i) / 8) ** 2))));
    const sat = parseFitResult(
      reply([[0, 0.5, 15.8, 0.6, 6, 1]], 0.99) as any,
      input(spectrum({ ionId: 'CIV_1548', label: 'CIV 1548', noisy: satFlux })),
    );
    const csv = fitsToCsv([ok, sat], ['object: test', 'ray: s1']).trim().split('\n');
    assert.equal(csv[0], '# object: test');
    const head = csv.findIndex((l) => l.startsWith('ion,component,v_kms'));
    assert.ok(csv.slice(0, head).every((l) => l.startsWith('#')));
    assert.equal(csv[head + 1], 'OVI 1032,1,10.00,1.00,13.600,0.050,,15.00,2.00,ok,0,1,1.020,301,18000,,,,,,,,');
    const row = csv[head + 2].split(',');
    // lower limit: no fitted log N, no errors, logN_lower filled and below the fitted 15.8
    assert.deepEqual([row[0], row[3], row[4], row[5], row[9]], ['CIV 1548', '', '', '', 'sat']);
    assert.ok(Number(row[6]) > 12 && Number(row[6]) < 15.8, row[6]);
  });

  it('shows a lower limit, the gas column, their distance and the warning text, and exports them', () => {
    const raw = {
      ...reply([[0, 0.5, 13.9, 0.02, 17.9, 1]]),
      warnings: ['Mg II 2803 is stronger than this fit predicts: hidden saturation.'],
      column: { status: 'lower_limit', log10_n_fit: 13.9, log10_n_limit: 14.02, weaker_line: 'MgII_2803', reasons: [] },
    } as any;
    const fit = parseFitResult(raw, input(spectrum({ ionId: 'MgII_2796', label: 'MgII 2796', gasLogN: 16.6 })));
    assert.deepEqual(formatFitColumn(fit), {
      total: 'Total log N > 14.02',
      gas: 'Gas 16.60',
      apart: 'Fit 2.70 dex below the gas',
      notes: raw.warnings[0],
    });
    // no component is quoted as a value when the total is only a limit
    assert.match(formatFitComponent(fit.components[0]), /log N > 13\.90/);
    const lines = fitsToCsv([fit], []).trim().split('\n');
    assert.ok(lines[lines.length - 1].endsWith(`,lower_limit,13.900,14.020,16.600,-2.700,1,${raw.warnings[0]}`), lines[lines.length - 1]);
    // agreement within 0.3 dex is not flagged, and an observed spectrum has no gas column to compare with
    const good = { ...raw, warnings: [], column: { status: 'measured', log10_n_fit: 13.9 } };
    const near = formatFitColumn(parseFitResult(good, input(spectrum({ gasLogN: 14.1 }))));
    assert.deepEqual([near.total, near.gas, near.apart], ['Total log N 13.90', 'Gas 14.10', '']);
    const observed = formatFitColumn(parseFitResult(good, input(spectrum())));
    assert.deepEqual([observed.gas, observed.apart], ['', '']);
  });

  it('component limits add up to the limit of the total', () => {
    const two = reply([[-40, 0.5, 15.2, 0.6, 6, 1], [40, 0.5, 15.8, 0.6, 6, 1]], 0.99);
    const column = { status: 'lower_limit', log10_n_fit: 15.9, log10_n_limit: 14.3, reasons: [] };
    const fit = parseFitResult({ ...two, column } as any, input());
    const sum = Math.log10(fit.components.reduce((n, c) => n + 10 ** (c.logNLo ?? NaN), 0));
    assert.ok(Math.abs(sum - 14.3) < 1e-6, `${sum}`);
  });

  it('sends the weaker lines of the same ion that are shown, weakest first', () => {
    const line = (ionId: string, f: number, lam0_A: number) => spectrum({ ionId, atom: { lam0_A, f, gamma_s: 1e8 } });
    const strong = line('FeII_2600', 0.2394, 2600.17);
    const all = [strong, line('FeII_2586', 0.0691, 2586.65), line('FeII_2374', 0.0313, 2374.46), line('FeII_2382', 0.32, 2382.76), line('MgII_2803', 0.3058, 2803.53)];
    const weaker = weakerLinesOf(strong, all);
    assert.deepEqual(weaker.map((s) => s.ionId), ['FeII_2374', 'FeII_2586']);
    const req = buildFitRequest(input(strong, { weaker })) as Record<string, any>;
    assert.deepEqual(req.weaker_lines.map((t: any) => t.f_osc), [0.0313, 0.0691]);
    assert.equal('weaker_lines' in buildFitRequest(input(strong)), false);
    assert.notEqual(fitCacheKey(input(strong, { weaker })), fitCacheKey(input(strong)));
    // a library ray holds the strong line of one ion model and generated lines of another
    const generated = { ...all[1], line: { ionModel: 'c23-fg20', atomicSource: '', abundanceSource: '', notes: [] } };
    assert.deepEqual(weakerLinesOf(strong, [strong, generated], true), []);
    assert.deepEqual(weakerLinesOf(strong, [strong, generated]), [generated]);
  });

  it('buildFitRequest forwards observed redshift for COS LSF table gating', () => {
    const req = buildFitRequest(
      input(spectrum(), { lsf: 'cos_g160m_lp4', resolvingPower: 18000, redshift: 0.5 }),
    ) as Record<string, any>;
    assert.equal(req.lsf, 'cos_g160m_lp4');
    assert.equal(req.redshift, 0.5);
  });

  it('continuumPixelSnr and caliper errors under uvLsf match spec.fluxErr regardless of rUV', () => {
    const snrPixBackend = 11.47;
    const n = 121;
    const velocity = Float32Array.from({ length: n }, (_, i) => -300 + i * 5);
    const voigtFit = Float32Array.from(velocity, (v) => Math.exp(-1.5 * Math.exp(-((v / 25) ** 2))));
    const fluxErr = Float32Array.from(voigtFit, (f) => photonSigma(f, snrPixBackend));
    const spec = spectrum({ velocity, intrinsic: voigtFit, voigtFit, noisy: voigtFit, fluxErr });

    const snrAt18k = continuumPixelSnr(spec, 25, 18000);
    const snrAt150k = continuumPixelSnr(spec, 25, 150000);
    assert.ok(Math.abs(snrAt18k - snrPixBackend) < 1e-4, `rUV=18k: got ${snrAt18k}`);
    assert.ok(Math.abs(snrAt150k - snrPixBackend) < 1e-4, `rUV=150k: got ${snrAt150k}`);

    const kin18k = computeKinematics(Array.from(velocity), Array.from(voigtFit), 1031.9261, 0.1325, snrAt18k);
    const kin150k = computeKinematics(Array.from(velocity), Array.from(voigtFit), 1031.9261, 0.1325, snrAt150k);
    const kinRef = computeKinematics(Array.from(velocity), Array.from(voigtFit), 1031.9261, 0.1325, snrPixBackend);
    assert.ok(Math.abs(kin18k.ewErrMa - kinRef.ewErrMa) < 1e-4);
    assert.ok(Math.abs(kin150k.ewErrMa - kinRef.ewErrMa) < 1e-4);
  });
});
