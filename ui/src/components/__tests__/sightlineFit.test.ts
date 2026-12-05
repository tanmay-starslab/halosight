import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  FIT_FLAGS,
  buildFitRequest,
  fitCacheKey,
  fitQuality,
  fitSigma,
  fitsToCsv,
  formatFitComponent,
  parseFitResult,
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

  it('marks a saturated component as a lower limit without errors', () => {
    const fit = parseFitResult(reply([[0, 0.5, 15.8, 0.6, 6, 1]], 0.99) as any, input());
    const c = fit.components[0];
    assert.ok(c.flags & FIT_FLAGS.SAT);
    assert.ok(c.flags & FIT_FLAGS.NOERR);
    assert.equal(c.dlogN, null);
    assert.equal(fitQuality(c), 'sat');
    assert.ok(formatFitComponent(c).includes('log N > 15.80 sat'));
  });

  it('flags bound, unconstrained, poor and capped fits', () => {
    const bound = parseFitResult(reply([[0, 1, 12.5, 0.1, 1.0, 0.5]], 0.1) as any, input()).components[0];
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
    const sat = parseFitResult(reply([[0, 0.5, 15.8, 0.6, 6, 1]], 0.99) as any, input(spectrum({ ionId: 'CIV_1548', label: 'CIV 1548' })));
    const csv = fitsToCsv([ok, sat], ['object: test', 'ray: s1']).trim().split('\n');
    assert.equal(csv[0], '# object: test');
    assert.match(csv[3], /^ion,component,v_kms/);
    assert.equal(csv[4], 'OVI 1032,1,10.00,1.00,13.600,0.050,15.00,2.00,ok,0,1,1.020,301,18000,');
    assert.deepEqual(csv[5].split(',').slice(0, 9), ['CIV 1548', '1', '0.00', '0.50', '15.800', '', '6.00', '', 'sat']);
  });
});
