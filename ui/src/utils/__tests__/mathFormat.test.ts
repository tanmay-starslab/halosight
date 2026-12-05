import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  drawMathText,
  escapeMathHtml,
  formatCatalogMassHtml,
  formatInlineLatexHtml,
  formatMathHtml,
  measureMathText,
  parseMathRuns,
  spaceIonLabel,
} from '../mathFormat';

test('XSS safety: escapes dangerous HTML in plain text and inline LaTeX', () => {
  const payload = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const out1 = formatMathHtml(payload);
  assert.ok(!out1.includes('<script>'));
  assert.ok(!out1.includes('<img'));
  assert.ok(out1.includes('&lt;script&gt;'));

  const latexPayload = '$<script>x^2</script>$ and `<b>code</b>`';
  const out2 = formatInlineLatexHtml(latexPayload);
  assert.ok(!out2.includes('<script>'));
  assert.ok(!out2.includes('<b>'));
  assert.ok(out2.includes('&lt;script&gt;'));
  assert.ok(out2.includes('<code>&lt;b&gt;code&lt;/b&gt;</code>'));
  assert.equal(escapeMathHtml(`"a'&<>`), '&quot;a&#39;&amp;&lt;&gt;');
});

test('inline LaTeX $...$ renders astrophysics equations accurately', () => {
  const cases: [string, string[]][] = [
    ['$\\log_{10} N(\\mathrm{O\\,VI}) = 14.39$', ['log<sub>10</sub>', '<var class="cgs-var">N</var>', 'O\u2009VI', '14.39']],
    ['$t_{\\rm cool}/t_{\\rm ff}$', ['<var class="cgs-var">t</var><sub>cool</sub>', '<var class="cgs-var">t</var><sub>ff</sub>']],
    ['$M_\\star = 10^{11}\\,M_\\odot$', ['<var class="cgs-var">M</var><sub>★</sub>', '10<sup>11</sup>', '<sub>⊙</sub>']],
    ['$\\sigma_{\\rm turb}$', ['<var class="cgs-var">σ</var><sub>turb</sub>']],
    ['$\\chi^2_\\nu$', ['<var class="cgs-var">χ</var>', '<sup>2</sup>', 'ν', '</sub>']],
    ['$\\Delta T_{\\rm kSZ}$', ['Δ', '<var class="cgs-var">T</var><sub>kSZ</sub>']],
    ['$\\mathrm{cm}^{-2}$', ['cm<sup>\u22122</sup>']],
    ['$10^{5.5}\\,\\mathrm{K}$', ['10<sup>5.5</sup>', 'K']],
  ];

  for (const [input, expectedFragments] of cases) {
    const html = formatInlineLatexHtml(input);
    assert.ok(!html.includes('$'), `Unstripped $ in: ${html}`);
    assert.ok(!html.includes('\u00b7'), `Forbidden middot emitted in: ${html}`);
    assert.ok(!html.includes('\u2022'), `Forbidden bullet emitted in: ${html}`);
    for (const frag of expectedFragments) {
      assert.ok(html.includes(frag), `Expected "${frag}" in "${html}" (input: ${input})`);
    }
  }
});

test('ASCII astrophysics tokens format into publication HTML', () => {
  const cases: [string, string[]][] = [
    ['M200c = 10^14.8 M_sun', ['<var class="cgs-var">M</var><sub>200c</sub>', '10<sup>14.8</sup>', 'M<sub>⊙</sub>']],
    ['log10 N(OVI) [cm^-2]', ['log<sub>10</sub> <var class="cgs-var">N</var>(O VI)', 'cm<sup>\u22122</sup>']],
    ['log M* = 10.7 Msun', ['<var class="cgs-var">M</var><sub>★</sub>', 'M<sub>⊙</sub>']],
    ['Z = 0.3 Z_sun', ['Z<sub>⊙</sub>']],
    ['n_H = 10^-4 cm^-3', ['<var class="cgs-var">n</var><sub>H</sub>', '10<sup>\u22124</sup>', 'cm<sup>\u22123</sup>']],
    ['t_cool/t_ff and K0, T_sl, T_mw, L_X, Y_500', ['<var class="cgs-var">t</var><sub>cool</sub>', '<var class="cgs-var">t</var><sub>ff</sub>', '<var class="cgs-var">K</var><sub>0</sub>', '<var class="cgs-var">T</var><sub>sl</sub>', '<var class="cgs-var">T</var><sub>mw</sub>', '<var class="cgs-var">L</var><sub>X</sub>', '<var class="cgs-var">Y</var><sub>500</sub>']],
    ['P_th P_B P_ram P_rest R_strip f_strip', ['<var class="cgs-var">P</var><sub>th</sub>', '<var class="cgs-var">P</var><sub>B</sub>', '<var class="cgs-var">P</var><sub>ram</sub>', '<var class="cgs-var">P</var><sub>rest</sub>', '<var class="cgs-var">R</var><sub>strip</sub>', '<var class="cgs-var">f</var><sub>strip</sub>']],
    ['b_nt b_HSE v_los v_bulk v_rot v_circ v_max v_rel v_r v_phi', ['<var class="cgs-var">b</var><sub>nt</sub>', '<var class="cgs-var">b</var><sub>HSE</sub>', '<var class="cgs-var">v</var><sub>los</sub>', '<var class="cgs-var">v</var><sub>φ</sub>']],
    ['sigma_turb sigma_los sigma_v Sigma_SFR Sigma_H2 Sigma_HI Sigma_gas', ['<var class="cgs-var">σ</var><sub>turb</sub>', '<var class="cgs-var">σ</var><sub>los</sub>', 'Σ<sub>SFR</sub>', 'Σ<sub>H<sub>2</sub></sub>']],
    ['M_HI M_H2 f_H2 f_disk f_bulge f_gas f_ion f_c f_ex-situ kappa_rot j* M_BH', ['<var class="cgs-var">M</var><sub>HI</sub>', '<var class="cgs-var">M</var><sub>H<sub>2</sub></sub>', '<var class="cgs-var">f</var><sub>H<sub>2</sub></sub>', '<var class="cgs-var">f</var><sub>ex-situ</sub>', '<var class="cgs-var">κ</var><sub>rot</sub>', '<var class="cgs-var">j</var><sub>★</sub>', '<var class="cgs-var">M</var><sub>BH</sub>']],
    ['E_kin E_th E_cav P_cav t_lb c_SB alpha_SB tau_dep Delta T_kSZ chi^2_nu', ['<var class="cgs-var">E</var><sub>kin</sub>', '<var class="cgs-var">E</var><sub>cav</sub>', '<var class="cgs-var">c</var><sub>SB</sub>', '<var class="cgs-var">α</var><sub>SB</sub>', '<var class="cgs-var">τ</var><sub>dep</sub>', 'Δ<var class="cgs-var">T</var><sub>kSZ</sub>', '<var class="cgs-var">χ</var>']],
    ['M20 R_e R_p H2 R_1/2,* lambda_1/2/3 delta_5 d_skel d_node R^2 256^3', ['<var class="cgs-var">M</var><sub>20</sub>', '<var class="cgs-var">R</var><sub>e</sub>', '<var class="cgs-var">R</var><sub>P</sub>', 'H<sub>2</sub>', '<var class="cgs-var">R</var><sub>1/2,★</sub>', '<var class="cgs-var">λ</var><sub>1/2/3</sub>', '<var class="cgs-var">δ</var><sub>5</sub>', '<var class="cgs-var">d</var><sub>skel</sub>', '<var class="cgs-var">R</var><sup>2</sup>', '256<sup>3</sup>']],
    ['T_B f_pol p_0 W_50 W_20 V_flat M_bar S_int S_nu Delta_BTFR rad/m^2 km/s erg/s M☉/yr', ['<var class="cgs-var">T</var><sub>B</sub>', '<var class="cgs-var">f</var><sub>pol</sub>', '<var class="cgs-var">p</var><sub>0</sub>', '<var class="cgs-var">W</var><sub>50</sub>', '<var class="cgs-var">V</var><sub>flat</sub>', '<var class="cgs-var">M</var><sub>bar</sub>', '<var class="cgs-var">S</var><sub>int</sub>', '<var class="cgs-var">S</var><sub>ν</sub>', 'Δ<sub>BTFR</sub>', 'rad m<sup>\u22122</sup>', 'km s<sup>\u22121</sup>', 'erg s<sup>\u22121</sup>', 'M<sub>⊙</sub> yr<sup>\u22121</sup>']],
    ['dE_diss R_cav t_cs c_s S_X S_beta H_0 Ω_m M_gas M_disk,gas lambda_1 d_minima d_saddle_1', ['d<var class="cgs-var">E</var><sub>diss</sub>', '<var class="cgs-var">R</var><sub>cav</sub>', '<var class="cgs-var">t</var><sub>cs</sub>', '<var class="cgs-var">c</var><sub>s</sub>', '<var class="cgs-var">S</var><sub>X</sub>', '<var class="cgs-var">S</var><sub>β</sub>', '<var class="cgs-var">H</var><sub>0</sub>', 'Ω<sub>m</sub>', '<var class="cgs-var">M</var><sub>gas</sub>', '<var class="cgs-var">M</var><sub>disk,gas</sub>', '<var class="cgs-var">λ</var><sub>1</sub>', '<var class="cgs-var">d</var><sub>minima</sub>', '<var class="cgs-var">d</var><sub>saddle,1</sub>']],
  ];

  for (const [input, expectedFragments] of cases) {
    const html = formatMathHtml(input);
    assert.ok(!html.includes('\u00b7'), `Forbidden middot emitted in: ${html}`);
    assert.ok(!html.includes('\u2022'), `Forbidden bullet emitted in: ${html}`);
    for (const frag of expectedFragments) {
      assert.ok(html.includes(frag), `Expected "${frag}" in "${html}" (input: ${input})`);
    }
  }
});

test('formatCatalogMassHtml converts ScaleRail mass badges cleanly', () => {
  const cgm = formatCatalogMassHtml('M★ 10¹¹˙⁰ M☉');
  assert.ok(cgm.includes('<var class="cgs-var">M</var><sub>★</sub>'));
  assert.ok(cgm.includes('10<sup>11.0</sup>'));
  assert.ok(cgm.includes('M<sub>⊙</sub>'));

  const icm = formatCatalogMassHtml('M₂₀₀ 10¹⁴˙⁸ M☉');
  assert.ok(icm.includes('<var class="cgs-var">M</var><sub>200c</sub>'));
  assert.ok(icm.includes('10<sup>14.8</sup>'));
});

test('Canvas 2D parseMathRuns, measureMathText, and drawMathText work with mock context', () => {
  const runs = parseMathRuns('log_10 N(O VI) [cm^-2]');
  assert.ok(runs.some((r) => r.kind === 'sub' && r.text === '10'));
  assert.ok(runs.some((r) => r.kind === 'sup' && r.text === '\u22122'));

  const chiRuns = parseMathRuns('chi^2_nu');
  assert.ok(chiRuns.some((r) => r.stacked?.sup === '2' && r.stacked?.sub === 'ν'));

  const drawn: { text: string; x: number; y: number }[] = [];
  const mockCtx = {
    font: '600 11px sans-serif',
    fillStyle: '#fff',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    translate() {},
    scale() {},
    measureText(text: string) {
      return { width: text.length * 6.5 };
    },
    fillText(text: string, x: number, y: number) {
      drawn.push({ text, x, y });
    },
  } as unknown as CanvasRenderingContext2D;

  const m = measureMathText(mockCtx, 'Sigma_{SFR} [M_sun yr^-1 kpc^-2]');
  assert.ok(m.width > 0);
  assert.ok(m.ascent > 0);

  const w = drawMathText(mockCtx, 'log_10 (t_{cool} / t_{ff})', 100, 50, { align: 'center', baseline: 'middle' });
  assert.ok(w > 0);
  assert.ok(drawn.length >= 5);
  assert.ok(drawn.some((d) => d.text === 'cool'));
  assert.ok(drawn.some((d) => d.text === 'ff'));
});

test('canvas toolkit labels typeset sub/superscripts with no literal _ or backslash', () => {
  const labels: Array<[string, string[]]> = [
    ['log_{10}(λ L_{λ} / L_{⊙})', ['10', 'λ', '⊙']],
    ['Solid: Equilibrium T_{dust}(r) [K]', ['dust']],
    ['Dashed: Dust Surface Density Σ_{dust}(r) [log]', ['dust']],
    ['Circular Velocity Decomposition v_{c}(R) [km s^{-1}]', ['c', '−1']],
    ['t_{quench} = 2.1 Gyr', ['quench']],
    ['log_{10}(Power / erg s^{-1})', ['10', '−1']],
    ['m_{AB} = 24.1 | 0.30 mJy', ['AB']],
    ['p(z) | z_{MAP} = 1.2345 | z_{risk} = 0.010', ['MAP', 'risk']],
    ['R_{e,line} = 0.21" (1.10x cont)', ['e,line']],
    ['m_{light} = 1.008 amu   m_{heavy} = 15.999 amu', ['light', 'heavy']],
    ['log_{10}(L / pc) = 3.00', ['10']],
    ['H I 1215  |  W_{r} = 120.0 mÅ  |  χ^{2}_{ν} = 1.02', ['r']],
  ];
  for (const [label, scripts] of labels) {
    const runs = parseMathRuns(label);
    const flat = runs.map((r) => r.text + (r.stacked ? r.stacked.sup + r.stacked.sub : '')).join('');
    assert.ok(!/[_\\{}]/.test(flat), `literal markup survives in "${label}": ${flat}`);
    const scripted = runs.flatMap((r) =>
      r.stacked ? [r.stacked.sup, r.stacked.sub] : r.kind === 'sub' || r.kind === 'sup' ? [r.text] : [],
    );
    for (const s of scripts) {
      assert.ok(scripted.some((t) => t.includes(s)), `"${s}" not typeset as a script in "${label}"`);
    }
  }
});

test('spaceIonLabel uses spectroscopic spelling and is idempotent', () => {
  const cases: Array<[string, string]> = [
    ['HI 1216', 'H I 1216'],
    ['MgII 2796', 'Mg II 2796'],
    ['NeVIII 770', 'Ne VIII 770'],
    ['OVII 21.6', 'O VII 21.6'],
    ['SiIV 1403', 'Si IV 1403'],
    ['FeXVII 15.01', 'Fe XVII 15.01'],
    ['NV', 'N V'],
    ['Si IV 1403', 'Si IV 1403'],
    ['Ion 3', 'Ion 3'],
    ['Custom', 'Custom'],
  ];
  for (const [raw, want] of cases) {
    assert.equal(spaceIonLabel(raw), want);
    assert.equal(spaceIonLabel(spaceIonLabel(raw)), want);
  }
});

test('sightline tag subscript b_{proj} typesets as a script run', () => {
  const runs = parseMathRuns('Sightline b = 14.8 kpc (b_{proj} = 9.1 kpc)');
  assert.ok(runs.some((r) => r.kind === 'sub' && r.text === 'proj'));
  assert.ok(!runs.some((r) => r.text.includes('_')));
});
