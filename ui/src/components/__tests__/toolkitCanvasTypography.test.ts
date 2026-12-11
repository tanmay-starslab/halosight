// Source-level on purpose: the canvas fillText strings below are not observable in happy-dom (its 2D context is a no-op) and need per-modal result fixtures to render; real behaviour covered by the e2e_smoke_qa.py Playwright job (draws the canvases, no text check). The HTML labels are also asserted on the mounted DOM in the last test.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { formatTimeSeriesFieldUnits } from '../TimeSeriesStudioModal';
import { formatEmceeCanvasLabel, formatEmceeSymbol } from '../EmceeDynestyToolkitModal';
import { CambClassToolkitModal } from '../CambClassToolkitModal';
import { PynbodyToolkitModal } from '../PynbodyToolkitModal';
import { mounted, type ModalLike } from '../../test/toolkitModalProUx';

const readComponent = (name: string): string =>
  readFileSync(resolve(process.cwd(), 'src', 'components', name), 'utf8');

describe('Toolkit canvas fillText and scientific HTML typography (Audit 23)', () => {
  it('1. TimeSeriesStudioModal formats ASCII field_units and SFR sparkline badge with Unicode', () => {
    assert.equal(formatTimeSeriesFieldUnits('log10(cm^-3)'), 'log\u2081\u2080(cm\u207b\u00b3)');
    assert.equal(formatTimeSeriesFieldUnits('log10(K)'), 'log\u2081\u2080(K)');
    assert.equal(formatTimeSeriesFieldUnits('log10(Zsun)'), 'log\u2081\u2080(Z\u2609)');
    assert.equal(formatTimeSeriesFieldUnits('log10(uG)'), 'log\u2081\u2080(\u03bcG)');

    const src = readComponent('TimeSeriesStudioModal.ts');
    assert.match(src, /ctx\.fillText\(formatTimeSeriesFieldUnits\(frame\.field_units\)/);
    assert.equal(src.includes('Msun/yr'), false, 'Raw ASCII Msun/yr should not remain');
    assert.match(src, /M\\u2609 yr\\u207b\\u00b9/);
  });

  it('2. CambClassToolkitModal uses Unicode in canvas fillText and HTML sub/sup in controls and KPIs', () => {
    const src = readComponent('CambClassToolkitModal.ts');
    assert.equal(src.includes('(uK^2)'), false, 'Raw ASCII (uK^2) found');
    assert.equal(src.includes('10^7 [L(L+1)]^2'), false, 'Raw ASCII 10^7 [L(L+1)]^2 found');
    assert.equal(src.includes('Multipole l (log scale)'), false, 'Raw ASCII Multipole l found');
    assert.equal(src.includes('Massless nu (dashed)'), false, 'Raw ASCII Massless nu found');
    assert.equal(src.includes("'Omega_b h2'"), false, 'Raw ASCII Omega_b h2 found');
    assert.equal(src.includes("'ln(10^10 A_s)'"), false, 'Raw ASCII ln(10^10 A_s) found');
    assert.equal(src.includes("'Sum m_nu (eV)'"), false, 'Raw ASCII Sum m_nu found');
    assert.equal(src.includes('sigma_8 (z = 0)'), false, 'Raw ASCII sigma_8 found');
    assert.equal(src.includes('100 theta_*'), false, 'Raw ASCII 100 theta_* found');

    assert.match(src, /Multipole \\u2113 \(log scale\)/);
    assert.match(src, /D\(\\u2113\) TT \(\\u03bcK\\u00b2\)/);
    assert.match(src, /10\\u2077 \[L\(L\+1\)\]\\u00b2 C_L \/ 2\\u03c0/);
    assert.match(src, /Massless \\u03bd \(dashed\)/);
    assert.match(src, /&Omega;<sub>b<\/sub> h<sup>2<\/sup>/);
    assert.match(src, /ln\(10<sup>10<\/sup> A<sub>s<\/sub>\)/);
    assert.match(src, /&Sigma;m<sub>&nu;<\/sub> \(eV\)/);
    assert.match(src, /&sigma;<sub>8<\/sub> \(z = 0\)/);
  });

  it('3. EmceeDynestyToolkitModal formats backend axis labels, symbols, and KPI cards', () => {
    assert.equal(formatEmceeCanvasLabel('log10 Wavelength (um)'), 'log\u2081\u2080 \u03bb (\u03bcm)');
    assert.equal(
      formatEmceeCanvasLabel('log10 Phi (Mpc^-3 mag^-1)'),
      'log\u2081\u2080 \u03a6 (Mpc\u207b\u00b3 mag\u207b\u00b9)',
    );
    assert.equal(formatEmceeCanvasLabel('log10 nu F_nu (arb)'), 'log\u2081\u2080 \u03bdF_\u03bd (arb)');
    assert.equal(formatEmceeCanvasLabel('Absolute Magnitude M_r (mag)'), 'Absolute Magnitude M\u1d63 (mag)');

    assert.equal(formatEmceeSymbol('phi0'), '\u03c6\u2080');
    assert.equal(formatEmceeSymbol('v_disk'), 'v(disk)');
    assert.equal(formatEmceeSymbol('log phi*'), 'log\u2081\u2080 \u03c6*');
    assert.equal(formatEmceeSymbol('alpha_PL'), '\u03b1(PL)');
    assert.equal(formatEmceeSymbol('T_dust'), 'T(dust)');

    const src = readComponent('EmceeDynestyToolkitModal.ts');
    assert.match(src, /ctx\.fillText\(formatEmceeCanvasLabel\(resp\.x_label\)/);
    assert.match(src, /ctx\.fillText\(formatEmceeCanvasLabel\(resp\.y_label\)/);
    assert.equal(src.includes('Bayes Factor Delta ln(Z)'), false, 'Raw ASCII Delta ln(Z) found');
    assert.equal(src.includes('Mean tau_int'), false, 'Raw ASCII Mean tau_int found');
    assert.equal(src.includes('Reduced chi2'), false, 'Raw ASCII Reduced chi2 found');
    assert.equal(src.includes(' +/- '), false, 'Raw ASCII +/- found');
    assert.match(src, /Bayes Factor &Delta; ln\(Z\)/);
    assert.match(src, /Mean &tau;<sub>int<\/sub>/);
    assert.match(src, /Reduced &chi;<sup>2<\/sup>/);
  });

  it('4. MesaToolkitModal uses Unicode in all three canvas diagrams and HTML in KPI label', () => {
    const src = readComponent('MesaToolkitModal.ts');
    assert.equal(src.includes('log10(Teff / K)'), false);
    assert.equal(src.includes('log10(L / Lsun)'), false);
    assert.equal(src.includes('Mass Coordinate m (Msun)'), false);
    assert.equal(src.includes('log10(rhoc / [g cm-3])'), false);
    assert.equal(src.includes('log10(Tc / K)'), false);
    assert.equal(src.includes('Peak log T_c'), false);

    assert.match(src, /drawMathText\(ctx,\s*'log_\{10\}\(T_\{eff\} \/ K\)/);
    assert.match(src, /log\\u2081\\u2080\(L \/ L\\u2609\)/);
    assert.match(src, /Mass Coordinate m \(M\\u2609\)/);
    assert.match(src, /drawMathText\(ctx,\s*'log_\{10\}\(\\u03c1_\{c\} \/ g cm\^\{-3\}\)'/);
    assert.match(src, /drawMathText\(ctx,\s*'log_\{10\}\(T_\{c\} \/ K\)'/);
    assert.match(src, /Peak log<sub>10<\/sub> T<sub>c<\/sub>/);
  });

  it('5. GizmoFireToolkitModal uses Unicode scientific labels in canvas panels', () => {
    const src = readComponent('GizmoFireToolkitModal.ts');
    assert.equal(src.includes("'log10 SFR'"), false);
    assert.equal(src.includes('(eta_M, eta_E, eta_Z)'), false);
    assert.equal(src.includes("'log10 Loading'"), false);
    assert.equal(src.includes("'Velocity (km/s)'"), false);
    assert.equal(src.includes("'log10 Sigma_gas'"), false);
    assert.equal(src.includes("'log10 Sigma_SFR'"), false);

    assert.match(src, /log\\u2081\\u2080 SFR/);
    assert.match(src, /Feedback Loading Factors \(\\u03b7_M, \\u03b7_E, \\u03b7_Z\)/);
    assert.match(src, /log\\u2081\\u2080 Loading/);
    assert.match(src, /Velocity \(km s\\u207b\\u00b9\)/);
    assert.match(src, /log\\u2081\\u2080 \\u03a3_gas/);
    assert.match(src, /log\\u2081\\u2080 \\u03a3_SFR/);
  });

  it('6. ArepoSublinkToolkitModal removes raw ASCII log10 and underscore identifiers from canvas legends', () => {
    const src = readComponent('ArepoSublinkToolkitModal.ts');
    assert.equal(src.includes('log10(nH / cm'), false);
    assert.equal(src.includes("'E_therm'"), false);
    assert.equal(src.includes("'E_kin (Wind)'"), false);
    assert.equal(src.includes("'E_bind (dashed)'"), false);
    assert.equal(src.includes("'f_gas'"), false);
    assert.equal(src.includes("'M200c'"), false);
    assert.equal(src.includes("'f_exsitu (0 to 1)'"), false);

    assert.match(src, /drawMathText\(ctx,\s*'log_\{10\}\(n_\{H\} \/ cm\^\{-3\}\)'/);
    assert.match(src, /'Thermal E'/);
    assert.match(src, /'Kinetic Wind E'/);
    assert.match(src, /'Binding E \(dashed\)'/);
    assert.match(src, /'Gas Fraction'/);
    assert.match(src, /'M\\u2082\\u2080\\u2080c'/);
    assert.match(src, /'Ex-situ Fraction \(0 to 1\)'/);
    assert.equal(src.includes('pad.left + 272'), false, 'Legend x offset must wrap responsively on narrow canvases');
    assert.match(src, /drawWrappedLegend\(/);
  });

  it('7. PynbodyToolkitModal uses Unicode canvas labels and HTML sub tags in controls/KPIs', () => {
    const src = readComponent('PynbodyToolkitModal.ts');
    assert.equal(src.includes('log10 Mass (solar masses)'), false);
    assert.equal(src.includes('Circularity j_z / j_circ'), false);
    assert.equal(src.includes("'Q_eff'"), false);
    assert.equal(src.includes("'Q_gas'"), false);
    assert.equal(src.includes('Cold Gas Fraction f_gas'), false);
    assert.equal(src.includes('min Q_eff'), false);

    assert.match(src, /log\\u2081\\u2080\(M \/ M\\u2609\)/);
    assert.match(src, /Circularity jz \/ jcirc/);
    assert.match(src, /Cold Gas Fraction f<sub>gas<\/sub>/);
    assert.match(src, /min Q<sub>eff<\/sub>/);
  });

  it('8. Rebound, Galpy, Lenstronomy, and Radex modals use Unicode +/- and Greek/subscript canvas labels', () => {
    const rebound = readComponent('ReboundToolkitModal.ts');
    assert.equal(rebound.includes('log10 |dE/E0|'), false);
    assert.equal(rebound.includes('Energy |dE/E0|'), false);
    assert.equal(rebound.includes('AngMom |dL/L0|'), false);
    assert.equal(rebound.includes('Span +/-'), false);
    assert.match(rebound, /Symplectic Conservation \(log\\u2081\\u2080 \|\\u0394E\/E\\u2080\|, \|\\u0394L\/L\\u2080\|\)/);
    assert.match(rebound, /Span \\u00b1/);

    const galpy = readComponent('GalpyToolkitModal.ts');
    assert.equal(galpy.includes('Range: +/-'), false);
    assert.equal(galpy.includes('z: +/-'), false);
    assert.match(galpy, /Range: \\u00b1/);
    assert.match(galpy, /z: \\u00b1/);

    const lenstronomy = readComponent('LenstronomyToolkitModal.ts');
    assert.equal(lenstronomy.includes('FOV +/-'), false);
    assert.equal(lenstronomy.includes('Delta t vs H0'), false);
    assert.match(lenstronomy, /FOV \\u00b1/);
    assert.match(lenstronomy, /\\u0394t vs H\\u2080/);

    const radex = readComponent('RadexToolkitModal.ts');
    assert.equal(radex.includes('Quantum Number J_up'), false);
    assert.equal(radex.includes('Optical Depth tau vs J_up'), false);
    assert.match(radex, /Optical Depth \\u03c4 vs J\(up\)/);
  });

  it('9. mounted Camb and Pynbody controls render sub/superscript HTML and no raw ASCII symbols', async () => {
    const cases: Array<[string, () => ModalLike, RegExp[], string[]]> = [
      ['camb', () => new CambClassToolkitModal(), [/ln\(10<sup>10<\/sup> A<sub>s<\/sub>\)/], ["ln(10^10 A_s)", 'Sum m_nu', 'sigma_8 (z = 0)']],
      ['pynbody', () => new PynbodyToolkitModal(), [/f<sub>gas<\/sub>/, /Q<sub>eff<\/sub>/], ['f_gas', 'Q_eff']],
    ];
    for (const [name, create, wanted, raw] of cases) {
      await mounted(
        { name, create, runPath: '/api/__none__', skeletonLabels: [], canvases: 0, tabs: 0, pointerSelectors: [] },
        'pending',
        async (body) => {
          await new Promise((r) => setTimeout(r, 20));
          for (const re of wanted) assert.match(body.innerHTML, re, `${name}: ${re}`);
          for (const r of raw) assert.ok(!(body.textContent ?? '').includes(r), `${name}: raw "${r}" leaked into the UI`);
        },
      );
    }
  });
});
