import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildWorkspaceHash, parseWorkspaceHash } from '../../state/store';
import {
  escapeMathHtml,
  formatCatalogMassHtml,
  formatInlineLatexHtml,
  formatMathHtml,
  parseMathRuns,
} from '../../utils/mathFormat';
import {
  formatDeepLinkQuery,
  normalizeDeepLinkLabId,
  normalizeDeepLinkLayer,
  parseDeepLinkParams,
} from '../deepLinks';
import {
  computeKinematics,
  getIonAtomicLine,
  restWavelengthToVelocity,
  velocityToRestWavelength,
} from '../kinematics';
import {
  getObservatoryPreset,
  matchingObservatories,
  observedWavelengthA,
} from '../observatories';

describe('mathFormat typography & XSS safety', () => {
  it('escapes HTML injection payloads and emits zero middle dots or bullets', () => {
    const raw = '<script>alert("xss")</script> $M_\\odot \\cdot 10^{12}$';
    const html = formatInlineLatexHtml(raw);
    assert.equal(html.includes('<script>'), false);
    assert.ok(html.includes('&lt;script&gt;'));
    assert.equal(html.includes('\u00b7'), false);
    assert.equal(html.includes('\u2022'), false);
    assert.ok(html.includes('\u2299')); // solar symbol

    const escaped = escapeMathHtml(`a < b & "c" 'd'`);
    assert.equal(escaped, 'a &lt; b &amp; &quot;c&quot; &#39;d&#39;');
  });

  it('normalizes catalog mass labels without emitting forbidden middle dots', () => {
    const withDot = `M\u2082\u2080\u2080 10\u00b9\u2074\u00b7\u2078 M\u2609`;
    const html = formatCatalogMassHtml(withDot);
    assert.equal(html.includes('\u00b7'), false);
    assert.equal(html.includes('\u2022'), false);
    assert.ok(html.includes('cgs-math'));

    const formula = formatMathHtml('log10(N_HI / cm^-2)');
    assert.ok(formula.includes('cgs-math'));
    assert.equal(formula.includes('\u00b7'), false);
  });

  it('parses structured Canvas 2D MathRun tokens including stacked chi^2_nu', () => {
    const runs = parseMathRuns('chi^2_nu = 1.04, log10(M_sun)');
    assert.ok(runs.length >= 3);
    const stacked = runs.find((r) => r.stacked !== undefined);
    assert.ok(stacked !== undefined);
    assert.equal(stacked.stacked?.sup, '2');
    assert.equal(stacked.stacked?.sub, '\u03bd');
  });
});

describe('kinematics & observatory band calculations', () => {
  it('round-trips Doppler velocity and rest wavelength and resolves atomic lines', () => {
    const ovi = getIonAtomicLine('OVI 1032');
    assert.equal(ovi.id, 'OVI_1032');
    assert.ok(Math.abs(ovi.lambda0A - 1031.9261) < 1e-6);

    const shifted = velocityToRestWavelength(150.0, ovi.lambda0A);
    const recovered = restWavelengthToVelocity(shifted, ovi.lambda0A);
    assert.ok(Math.abs(recovered - 150.0) < 1e-6);
  });

  it('computes finite EW, dv90, centroid, logN_AOD, and saturation for synthetic Gaussian profiles', () => {
    const n = 201;
    const v = new Float64Array(n);
    const unsaturatedFlux = new Float64Array(n);
    const saturatedFlux = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const vel = -200 + i * 2;
      v[i] = vel;
      const g = Math.exp(-0.5 * ((vel - 20) / 30) ** 2);
      unsaturatedFlux[i] = Math.exp(-0.8 * g);
      saturatedFlux[i] = Math.exp(-5.0 * g);
    }

    const line = getIonAtomicLine('OVI_1032');
    const unsat = computeKinematics(v, unsaturatedFlux, line.lambda0A, line.fOsc, 30);
    assert.equal(unsat.saturated, false);
    assert.ok(unsat.ewErrMa > 0 && Number.isFinite(unsat.ewErrMa));
    // Closed form for tau(v) = 0.8 exp(-(v-20)^2 / 2 sigma^2), sigma = 30 km/s:
    // integral tau dv = 0.8 sigma sqrt(2 pi); N_AOD = m_e c / (pi e^2) / (f lambda) * that,
    // with m_e c / (pi e^2) = 3.768e14 cm^-2 (km/s)^-1 A^-1 (Savage & Sembach 1991, ApJ 379, 245).
    const sigma = 30;
    const logNExpected = Math.log10((3.768e14 / (line.fOsc * line.lambda0A)) * 0.8 * sigma * Math.sqrt(2 * Math.PI));
    assert.ok(Math.abs(unsat.logNAod - logNExpected) < 0.005, `logN_AOD ${unsat.logNAod} vs ${logNExpected}`);
    // dv90 of a Gaussian spans the 5th to 95th percentile: 2 * 1.644854 sigma.
    assert.ok(Math.abs(unsat.dv90Kms - 2 * 1.644854 * sigma) < 1, `dv90 ${unsat.dv90Kms}`);
    assert.ok(Math.abs(unsat.vCentroidKms - 20) < 0.1);

    // Reversing the grid must give identical observables.
    const rev = computeKinematics(
      Array.from(v).reverse(),
      Array.from(unsaturatedFlux).reverse(),
      line.lambda0A,
      line.fOsc,
      30,
    );
    for (const key of ['ewMa', 'dv90Kms', 'vCentroidKms', 'logNAod'] as const) {
      assert.ok(Math.abs(rev[key] - unsat[key]) < 1e-9, `${key} differs on a descending grid`);
    }

    // Optically thin line: W_r = (lambda0 / c) integral tau dv; second-order correction is ~0.35%.
    const thinFlux = Float64Array.from(v, (vel) => Math.exp(-0.01 * Math.exp(-0.5 * ((vel - 20) / sigma) ** 2)));
    const thin = computeKinematics(v, thinFlux, line.lambda0A, line.fOsc, 30);
    const ewThinMa = 1000 * (line.lambda0A / 299792.458) * 0.01 * sigma * Math.sqrt(2 * Math.PI);
    assert.ok(Math.abs(thin.ewMa / ewThinMa - 1) < 0.01, `thin EW ${thin.ewMa} vs ${ewThinMa}`);

    const sat = computeKinematics(v, saturatedFlux, line.lambda0A, line.fOsc, 30);
    assert.equal(sat.saturated, true);
    assert.ok(sat.ewMa > unsat.ewMa);
  });

  it('maps redshifted wavelengths to matching UV/Optical/NIR/X-ray observatories', () => {
    const lyaAtZ0 = observedWavelengthA(1215.67, 0.0);
    const uvMatches = matchingObservatories(lyaAtZ0).map((p) => p.id);
    assert.ok(uvMatches.includes('hst-cos'));

    const lyaAtZ2 = observedWavelengthA(1215.67, 2.0);
    const optMatches = matchingObservatories(lyaAtZ2).map((p) => p.id);
    assert.ok(optMatches.includes('keck-hires'));
    assert.ok(optMatches.includes('vlt-uves'));

    const xrayMatches = matchingObservatories(21.602).map((p) => p.id);
    assert.ok(xrayMatches.includes('athena-xifu'));
    assert.equal(getObservatoryPreset('unknown-id').id, 'hst-cos');
  });
});

describe('deep-link URL parameter validation & workspace hash formatting', () => {
  it('parses valid ?mode=, ?theme=, ?layer=, ?palette=, ?dataset=, ?lab=, and ?preset= queries', () => {
    const parsed = parseDeepLinkParams(
      '?mode=Research&theme=LIGHT&layer=ovi&palette=Viridis&dataset=tng50_488530&lab=tov&preset=sly4',
    );
    assert.deepEqual(parsed, {
      mode: 'research',
      theme: 'light',
      layer: 'OVI',
      palette: 'viridis',
      dataset: 'tng50_488530',
      lab: 'neutron-star',
      preset: 'sly4',
    });

    assert.equal(normalizeDeepLinkLayer('temperature'), 'temperature');
    assert.equal(normalizeDeepLinkLayer('neviii'), 'NeVIII');
    assert.equal(normalizeDeepLinkLayer('invalid-field'), null);
    assert.equal(normalizeDeepLinkLabId('cosmic-dawn'), 'reionization');
    assert.equal(normalizeDeepLinkLabId('isochrone'), 'stellar-evo');
    assert.equal(normalizeDeepLinkLabId('nonexistent-lab'), null);
  });

  it('sanitizes invalid enum values and round-trips canonical deep-link queries', () => {
    const dirty = parseDeepLinkParams(
      '?mode=admin&theme=neon&layer=foo&palette=rainbow&dataset=bad<script>&lab=unknown&preset=sly4',
    );
    assert.deepEqual(dirty, {});

    const query = formatDeepLinkQuery({
      mode: 'explorer',
      theme: 'dark',
      layer: 'starlight',
      palette: 'inferno',
      dataset: 'fire2_m12f',
      lab: 'scale-ladder',
      preset: 'cgm',
    });
    assert.equal(
      query,
      '?mode=explorer&theme=dark&layer=starlight&palette=inferno&dataset=fire2_m12f&lab=scale-ladder&preset=cgm',
    );
    assert.deepEqual(parseDeepLinkParams(query), {
      mode: 'explorer',
      theme: 'dark',
      layer: 'starlight',
      palette: 'inferno',
      dataset: 'fire2_m12f',
      lab: 'scale-ladder',
      preset: 'cgm',
    });
  });

  it('round-trips workspace URL hashes via buildWorkspaceHash and parseWorkspaceHash', () => {
    const hash = buildWorkspaceHash({
      scale: 'CGM',
      objectId: 'tng50_subhalo_488530',
      layoutMode: 'split',
      theme: 'light',
    });
    assert.equal(hash, '#scale=CGM&obj=tng50_subhalo_488530&layout=split&theme=light');

    const parsed = parseWorkspaceHash(`${hash}&mode=explorer&sound=off`);
    assert.deepEqual(parsed, {
      scale: 'CGM',
      objectId: 'tng50_subhalo_488530',
      layoutMode: 'split',
      theme: 'light',
      uiMode: 'explorer',
      soundMuted: true,
    });

    // Invalid hash values are ignored gracefully
    assert.deepEqual(parseWorkspaceHash('#scale=INVALID&layout=bogus&theme=sepia'), {});
  });
});
