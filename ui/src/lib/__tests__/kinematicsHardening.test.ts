import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeKinematics,
  computeRadialEnsembleStats,
  decomposeThermalTurbulent,
  formatLatexTable,
  formatRadialEnsembleCsv,
  formatRadialEnsembleLatex,
  formatThermalDecompLatex,
  getIonAtomicLine,
  getIonAtomicMassAmu,
  matchAndDecomposeComponents,
  restWavelengthToVelocity,
  snrPerPixel,
  velocityToRestWavelength,
  wilsonCi68,
} from '../kinematics';

describe('kinematics edge-case hardening', () => {
  it('guards snrPerPixel against NaN, Infinity, zero, and negative S/N', () => {
    assert.equal(snrPerPixel(Number.NaN, 5, 20000), 0);
    assert.equal(snrPerPixel(Number.POSITIVE_INFINITY, 5, 20000), 0);
    assert.equal(snrPerPixel(0, 5, 20000), 0);
    assert.equal(snrPerPixel(-10, 5, 20000), 0);
    assert.equal(snrPerPixel(25, Number.NaN, 20000), 25);
    assert.equal(snrPerPixel(25, 5, Number.NaN), 25);
    assert.equal(snrPerPixel(25, -5, 20000), 25);
    assert.equal(snrPerPixel(25, 5, Number.POSITIVE_INFINITY), 25);
    assert.equal(snrPerPixel(25, Number.POSITIVE_INFINITY, 20000), 25);
  });

  it('guards Doppler wavelength/velocity conversions and atomic lookup against invalid inputs', () => {
    assert.equal(velocityToRestWavelength(Number.NaN, 1031.9261), 0);
    assert.equal(velocityToRestWavelength(Number.POSITIVE_INFINITY, 1031.9261), 0);
    assert.equal(velocityToRestWavelength(50, 0), 0);
    assert.equal(velocityToRestWavelength(50, -1031.9261), 0);
    assert.equal(velocityToRestWavelength(50, Number.POSITIVE_INFINITY), 0);

    assert.equal(restWavelengthToVelocity(Number.NaN, 1031.9261), 0);
    assert.equal(restWavelengthToVelocity(Number.POSITIVE_INFINITY, 1031.9261), 0);
    assert.equal(restWavelengthToVelocity(1032, Number.POSITIVE_INFINITY), 0);
    assert.equal(restWavelengthToVelocity(1032, 0), 0);
    assert.equal(restWavelengthToVelocity(1032, -1031.9261), 0);

    const unknown = getIonAtomicLine('   ');
    assert.equal(unknown.id, 'UNKNOWN');
    assert.equal(getIonAtomicLine('OVI_1032', Number.NaN).lambda0A, 1031.9261);
    assert.equal(getIonAtomicLine('OVI_1032', -10).lambda0A, 1031.9261);
    assert.equal(getIonAtomicLine('OVI_1032', Number.POSITIVE_INFINITY).lambda0A, 1031.9261);
    assert.equal(getIonAtomicMassAmu(''), null);
    assert.equal(getIonAtomicMassAmu('UNKNOWN_999'), null);
  });

  it('handles empty arrays, mismatched lengths, degenerate grids, non-finite inputs, and extreme overflow in computeKinematics', () => {
    const empty = computeKinematics([], [], 1031.9261, 0.1325, 25);
    assert.deepEqual(empty, {
      ewMa: 0,
      ewErrMa: 0,
      dv90Kms: 0,
      v05Kms: 0,
      v95Kms: 0,
      vCentroidKms: 0,
      logNAod: 0,
      saturated: false,
    });

    // Invalid atomic parameters or single pixel
    assert.equal(computeKinematics([-10, 0, 10], [0.5, 0.5, 0.5], 0, 0.1325, 25).ewMa, 0);
    assert.equal(computeKinematics([-10, 0, 10], [0.5, 0.5, 0.5], 1031.9261, Number.NaN, 25).ewMa, 0);
    assert.equal(computeKinematics([-10, 0, 10], [0.5, 0.5, 0.5], Number.POSITIVE_INFINITY, 0.1325, 25).ewMa, 0);
    assert.equal(computeKinematics([0], [0.5], 1031.9261, 0.1325, 25).ewMa, 0);

    // Mismatched lengths use the shared prefix
    const pref = computeKinematics([-20, 0, 20, 40, 60], [1, 0.5, 1], 1031.9261, 0.1325, 25);
    const exact = computeKinematics([-20, 0, 20], [1, 0.5, 1], 1031.9261, 0.1325, 25);
    assert.deepEqual(pref, exact);

    // Zero-length velocity range (all duplicate velocities) produces zero without NaN/Inf
    const dup = computeKinematics([10, 10, 10], [0.5, 0.02, 0.5], 1031.9261, 0.1325, 25);
    assert.equal(dup.ewMa, 0);
    assert.equal(dup.ewErrMa, 0);
    assert.equal(dup.dv90Kms, 0);
    assert.equal(dup.logNAod, 0);
    assert.equal(dup.saturated, true);

    // Non-finite flux pixels are treated as continuum 1.0
    const nfFlux = computeKinematics(
      [-20, -10, 0, 10, 20],
      [1, Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, 1],
      1031.9261,
      0.1325,
      Number.NaN,
    );
    assert.equal(nfFlux.ewMa, 0);
    assert.equal(nfFlux.saturated, false);
    assert.ok(Number.isFinite(nfFlux.ewErrMa) && nfFlux.ewErrMa > 0);

    // Extreme finite velocities that overflow span return finite zeros
    const overflow = computeKinematics([-1e308, 1e308], [0.2, 0.8], 1031.9261, 0.1325, 25);
    for (const val of Object.values(overflow)) {
      if (typeof val === 'number') assert.ok(Number.isFinite(val));
    }
    assert.equal(overflow.ewMa, 0);
    assert.equal(overflow.vCentroidKms, 0);
    assert.equal(overflow.logNAod, 0);

    // Tiny S/N causing sigmaF = 1 / snr to overflow to Infinity yields finite ewErrMa = 0
    const tinySnr = computeKinematics([-20, 0, 20], [1, 0.5, 1], 1031.9261, 0.1325, 1e-320);
    assert.equal(tinySnr.ewErrMa, 0);
    assert.ok(Number.isFinite(tinySnr.ewMa));

    // Tiny fOsc * lambda0A underflow does not produce Infinity logNAod
    const tinyAtomic = computeKinematics([-20, 0, 20], [1, 0.5, 1], 1e-200, 1e-200, 25);
    assert.equal(tinyAtomic.logNAod, 0);
    assert.ok(Number.isFinite(tinyAtomic.ewMa));

    // Non-monotonic velocity grid with duplicate interior velocity matches sorted input
    const unsorted = computeKinematics([20, 0, -20, 0], [1, 0.5, 1, 0.5], 1031.9261, 0.1325, 25);
    const sorted = computeKinematics([-20, 0, 0, 20], [1, 0.5, 0.5, 1], 1031.9261, 0.1325, 25);
    assert.deepEqual(unsorted, sorted);
  });

  it('guards wilsonCi68 and computeRadialEnsembleStats against invalid k, n, edges, and empty samples', () => {
    assert.deepEqual(wilsonCi68(Number.NaN, 10), [0, 0]);
    assert.deepEqual(wilsonCi68(Number.POSITIVE_INFINITY, 10), [0, 0]);
    assert.deepEqual(wilsonCi68(5, Number.POSITIVE_INFINITY), [0, 0]);
    assert.deepEqual(wilsonCi68(5, Number.NaN), [0, 0]);
    assert.deepEqual(wilsonCi68(5, 0), [0, 0]);
    assert.deepEqual(wilsonCi68(5, -3), [0, 0]);
    // Out-of-range k is clamped to [0, n]
    const [loHi, hiHi] = wilsonCi68(99, 10);
    assert.deepEqual([loHi, hiHi], wilsonCi68(10, 10));
    const [loLo, hiLo] = wilsonCi68(-5, 10);
    assert.deepEqual([loLo, hiLo], wilsonCi68(0, 10));

    // Empty samples + degenerate/inverted/negative/non-finite bin edges auto-bin cleanly
    const emptyStats = computeRadialEnsembleStats(
      'Empty',
      'OVI',
      [],
      [Number.NaN, -10, 50, 50, Number.POSITIVE_INFINITY],
      13.5,
    );
    assert.equal(emptyStats.totalRays, 0);
    assert.equal(emptyStats.bins.length, 5);
    assert.equal(emptyStats.overallMedianLogN, null);

    // Inverted bin edges are sorted, negative bKpc and NaN/+Inf logN are dropped
    const inverted = computeRadialEnsembleStats(
      'Halo',
      'OVI',
      [
        { bKpc: -5, logN: 15.0 },
        { bKpc: Number.NaN, logN: 15.0 },
        { bKpc: Number.POSITIVE_INFINITY, logN: 15.0 },
        { bKpc: 25, logN: Number.NaN },
        { bKpc: 25, logN: Number.POSITIVE_INFINITY },
        { bKpc: 25, logN: 14.0 },
        { bKpc: 75, logN: 15.0 },
      ],
      [100, 50, 0],
      13.5,
    );
    assert.equal(inverted.totalRays, 2);
    assert.equal(inverted.bins[0].bMinKpc, 0);
    assert.equal(inverted.bins[0].bMaxKpc, 50);
    assert.equal(inverted.bins[1].bMinKpc, 50);
    assert.equal(inverted.bins[1].bMaxKpc, 100);

    // Huge finite bKpc does not overflow auto bin edges to Infinity
    const huge = computeRadialEnsembleStats('Huge', 'OVI', [{ bKpc: 1e308, logN: 14 }], [], 13.5);
    assert.equal(huge.totalRays, 1);
    for (const bin of huge.bins) {
      assert.ok(Number.isFinite(bin.bMinKpc) && Number.isFinite(bin.bMaxKpc));
    }

    // Extreme finite logN values do not yield NaN quantiles
    const extremeLogN = computeRadialEnsembleStats(
      'Extreme',
      'OVI',
      [
        { bKpc: 10, logN: -1e308 },
        { bKpc: 20, logN: 1e308 },
      ],
      [0, 50],
      0,
    );
    assert.ok(
      extremeLogN.overallMedianLogN !== null && Number.isFinite(extremeLogN.overallMedianLogN),
    );
  });

  it('guards decomposeThermalTurbulent and matchAndDecomposeComponents against negative/zero/non-finite/overflow inputs', () => {
    const negMass = decomposeThermalTurbulent(20, 1, -1, 10, 1, 12);
    assert.equal(negMass.regime, 'multiphase_unresolved');
    assert.equal(negMass.massLightAmu, 0);
    assert.equal(negMass.temperatureK, null);

    const equalMass = decomposeThermalTurbulent(20, 1, 12, 10, 1, 12);
    assert.equal(equalMass.regime, 'multiphase_unresolved');

    const heavyWider = decomposeThermalTurbulent(10, 1, 1, 20, 1, 16);
    assert.equal(heavyWider.regime, 'multiphase_unresolved');

    const nanInput = decomposeThermalTurbulent(Number.NaN, 1, 1, 10, 1, 16);
    assert.equal(nanInput.regime, 'multiphase_unresolved');

    const overflowB = decomposeThermalTurbulent(1e200, 1, 1, 1e199, 1, 16);
    assert.equal(overflowB.regime, 'multiphase_unresolved');
    assert.equal(overflowB.temperatureK, null);

    // Inverted mass arguments swap automatically and preserve finite exact decomposition
    const normal = decomposeThermalTurbulent(30, 2, 1.00794, 15, 1, 15.999);
    const swapped = decomposeThermalTurbulent(15, 1, 15.999, 30, 2, 1.00794);
    assert.deepEqual(swapped, normal);

    // Upper-limit thermal branch stays finite even with extreme error; huge finite error overflows errLogT -> null
    const upperLim = decomposeThermalTurbulent(20, Number.POSITIVE_INFINITY, 1, 1, 1, 16);
    assert.equal(upperLim.regime, 'upper_limit_thermal');
    assert.equal(upperLim.isUpperLimitT, true);
    assert.equal(upperLim.errLogT, 0);

    const upperLimOverflow = decomposeThermalTurbulent(1e-1, 1e308, 1, 1e-2, 1, 16);
    assert.equal(upperLimOverflow.regime, 'upper_limit_thermal');
    assert.equal(upperLimOverflow.errLogT, null);

    // Normal decomposition branch exercises errLogT and errBNt overflow guards (-> null)
    const normalErrOverflow = decomposeThermalTurbulent(10, 1e308, 1, 9, 1e308, 16);
    assert.equal(normalErrOverflow.regime, 'turbulence_dominated');
    assert.equal(normalErrOverflow.errLogT, null);
    assert.equal(normalErrOverflow.errBNtKms, null);

    // matchAndDecomposeComponents guards empty lists, non-finite/equal/negative masses, invalid maxDvKms, and NaN/Inf vCenter
    assert.deepEqual(matchAndDecomposeComponents([], 1, [], 16), []);
    assert.deepEqual(
      matchAndDecomposeComponents(
        [{ index: 0, vCenter: 0, bDoppler: 20, db: 1 }],
        Number.POSITIVE_INFINITY,
        [{ index: 0, vCenter: 0, bDoppler: 10, db: 1 }],
        16,
      ),
      [],
    );
    assert.deepEqual(
      matchAndDecomposeComponents(
        [{ index: 0, vCenter: 0, bDoppler: 20, db: 1 }],
        1,
        [{ index: 0, vCenter: 0, bDoppler: 10, db: 1 }],
        16,
        -5,
      ),
      [],
    );
    assert.deepEqual(
      matchAndDecomposeComponents(
        [{ index: 0, vCenter: 0, bDoppler: 20, db: 1 }],
        1,
        [{ index: 0, vCenter: 0, bDoppler: 10, db: 1 }],
        16,
        Number.POSITIVE_INFINITY,
      ),
      [],
    );
    const matched = matchAndDecomposeComponents(
      [
        { index: 0, vCenter: Number.NaN, bDoppler: 20, db: 1 },
        { index: 1, vCenter: Number.POSITIVE_INFINITY, bDoppler: 20, db: 1 },
        { index: 2, vCenter: 10, bDoppler: 25, db: 2 },
      ],
      1.00794,
      [
        { index: 0, vCenter: Number.POSITIVE_INFINITY, bDoppler: 10, db: 1 },
        { index: 1, vCenter: 12, bDoppler: 12, db: -1 },
      ],
      15.999,
      20,
    );
    assert.equal(matched.length, 1);
    assert.equal(matched[0].activeCompIndex, 2);
    assert.equal(matched[0].partnerCompIndex, 1);
    assert.equal(matched[0].hasErrHeavy, false);
    assert.equal(matched[0].errBHeavyKms, 0);
  });

  it('never emits NaN or Infinity from LaTeX or CSV exporters', () => {
    const tex = formatLatexTable(
      { haloLabel: 'Test', suite: 'Sim', bKpc: -12 },
      [
        {
          ion: 'OVI',
          lambda0A: Number.NaN,
          logN: Number.POSITIVE_INFINITY,
          ewMa: 10,
          ewErrMa: -5,
          dv90Kms: Number.NaN,
          vCentroidKms: Number.POSITIVE_INFINITY,
          logNAod: Number.POSITIVE_INFINITY,
          saturated: true,
        },
      ],
    );
    assert.doesNotMatch(tex, /NaN|Infinity|-12\.0|-5\.0/);
    assert.ok(tex.includes('$b = 0.0\\,\\mathrm{kpc}$'));
    assert.ok(tex.includes('$10.0 \\pm 0.0$'));

    const badStats = {
      haloName: 'Bad',
      ion: 'OVI',
      logNThreshold: Number.NaN,
      totalRays: 1,
      totalDetected: 1,
      overallMedianLogN: Number.POSITIVE_INFINITY,
      overallP25LogN: Number.NaN,
      overallP75LogN: 14,
      overallCoveringFraction: Number.NaN,
      overallFcCi68Lo: Number.NEGATIVE_INFINITY,
      overallFcCi68Hi: Number.POSITIVE_INFINITY,
      bins: [
        {
          bMinKpc: Number.NaN,
          bMaxKpc: Number.POSITIVE_INFINITY,
          nRays: Number.NaN,
          nDetected: Number.POSITIVE_INFINITY,
          medianLogN: Number.POSITIVE_INFINITY,
          p25LogN: Number.NaN,
          p75LogN: 14,
          iqrLogN: Number.NaN,
          coveringFraction: Number.NaN,
          fcCi68Lo: Number.NaN,
          fcCi68Hi: Number.POSITIVE_INFINITY,
        },
      ],
    };
    const radialBadTex = formatRadialEnsembleLatex(badStats);
    assert.doesNotMatch(radialBadTex, /NaN|Infinity/);
    assert.ok(radialBadTex.includes('All & 1 & \\nodata & \\nodata & \\nodata \\\\'));
    assert.doesNotMatch(formatRadialEnsembleCsv(badStats), /NaN|Infinity/);

    // Preserves actual positive nRays / totalRays when quantiles are null (e.g. censored)
    const censoredRadialTex = formatRadialEnsembleLatex({
      haloName: 'Censored',
      ion: 'OVI',
      logNThreshold: 14.0,
      totalRays: 7,
      totalDetected: 1,
      overallMedianLogN: null,
      overallP25LogN: null,
      overallP75LogN: null,
      overallCoveringFraction: 1 / 7,
      overallFcCi68Lo: 0.05,
      overallFcCi68Hi: 0.3,
      bins: [
        {
          bMinKpc: 0,
          bMaxKpc: 50,
          nRays: 7,
          nDetected: 1,
          medianLogN: null,
          p25LogN: null,
          p75LogN: null,
          iqrLogN: null,
          coveringFraction: 1 / 7,
          fcCi68Lo: 0.05,
          fcCi68Hi: 0.3,
        },
      ],
    });
    assert.ok(censoredRadialTex.includes('$0\\text{--}50$ & 7 & \\nodata & \\nodata & \\nodata \\\\'));
    assert.ok(censoredRadialTex.includes('All & 7 & \\nodata & \\nodata & \\nodata \\\\'));

    const thermalTex = formatThermalDecompLatex(
      { haloLabel: 'Bad', suite: 'Sim', bKpc: -4 },
      'HI',
      'OVI',
      [
        {
          index: 1,
          activeCompIndex: 0,
          partnerCompIndex: 0,
          vCenKms: Number.NaN,
          dvKms: Number.POSITIVE_INFINITY,
          bLightKms: Number.NaN,
          errBLightKms: Number.POSITIVE_INFINITY,
          bHeavyKms: 10,
          errBHeavyKms: -2,
          hasErrLight: true,
          hasErrHeavy: true,
          decomp: {
            temperatureK: Number.POSITIVE_INFINITY,
            logTK: 5.2,
            errLogT: Number.POSITIVE_INFINITY,
            bThLightKms: 10,
            bThHeavyKms: 2.5,
            bNtKms: 5,
            errBNtKms: Number.NaN,
            fThermal: 0.5,
            regime: 'mixed',
            isUpperLimitT: false,
            massLightAmu: 1,
            massHeavyAmu: 16,
          },
        },
      ],
    );
    assert.doesNotMatch(thermalTex, /NaN|Infinity|-4\.0|-2\.0/);
    assert.ok(thermalTex.includes('$b = 0.0\\,\\mathrm{kpc}$'));
  });
});
