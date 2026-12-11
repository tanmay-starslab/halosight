// Source-level on purpose: tests 2 to 4 lint every component source for raw math in canvas fillText and tooltip text, a whole-tree invariant that cannot be mounted in happy-dom (no-op 2D context); real behaviour covered by the e2e_smoke_qa.py and tooltip_sweep.py Playwright jobs. Test 1 runs the real formatters.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { formatMathHtml, parseMathRuns } from '../../utils/mathFormat';

const COMPONENTS_DIR = resolve(process.cwd(), 'src', 'components');

const RAW_UI_MATH_RE =
  /(?<![A-Za-z0-9_])(?:log_10|M_sun|cm\^-2|cm\^-3|Mpc\^-3|km\s+s\^-1|erg\s+s\^-1|(?<!\w)s\^-1|yr\^-1)(?![A-Za-z0-9_])/;
const RAW_FILLTEXT_POW10_RE = /10\^[+-]?(\d|\$\{)/;

function listComponentFiles(): Array<{ name: string; fullPath: string }> {
  return readdirSync(COMPONENTS_DIR)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .sort()
    .map((name) => ({ name, fullPath: resolve(COMPONENTS_DIR, name) }));
}

function extractFillTextCalls(source: string): Array<{ line: number; call: string }> {
  const results: Array<{ line: number; call: string }> = [];
  const callRe = /\bfillText\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = callRe.exec(source)) !== null) {
    const startIdx = match.index;
    const openParenIdx = source.indexOf('(', startIdx);
    let pos = openParenIdx + 1;
    let depth = 1;
    let quote: string | null = null;
    let escaped = false;
    while (pos < source.length && depth > 0) {
      const ch = source[pos];
      if (quote !== null) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === quote) {
          quote = null;
        }
      } else {
        if (ch === "'" || ch === '"' || ch === '`') {
          quote = ch;
        } else if (ch === '(') {
          depth += 1;
        } else if (ch === ')') {
          depth -= 1;
        }
      }
      pos += 1;
    }
    const line = source.slice(0, startIdx).split(/\r?\n/).length;
    results.push({ line, call: source.slice(startIdx, pos) });
  }
  return results;
}

describe('math typography audit & regression guard', () => {
  it('formats all canonical astrophysics subscripts and unit exponents in HTML and Canvas runs', () => {
    const htmlCases: Array<[string, string]> = [
      ['M_sun', '<sub>⊙</sub>'],
      ['M_halo', '<sub>halo</sub>'],
      ['M_*', '<sub>★</sub>'],
      ['R_vir', '<sub>vir</sub>'],
      ['T_vir', '<sub>vir</sub>'],
      ['log_10 N_HI', 'log<sub>10</sub>'],
      ['n_H [cm^-3]', '<sup>−3</sup>'],
      ['N_HI [cm^-2]', '<sup>−2</sup>'],
      ['v_rot [km s^-1]', '<sup>−1</sup>'],
      ['f_esc', '<sub>esc</sub>'],
      ['tau_V', '<sub>V</sub>'],
      ['sigma_8', '<sub>8</sub>'],
      ['Omega_m', 'Ω<sub>m</sub>'],
      ['L_bol [erg s^-1]', '<sub>bol</sub>'],
      ['E_th', '<sub>th</sub>'],
      ['Mpc^-3', 'Mpc<sup>−3</sup>'],
      ['chi^2', '<sup>2</sup>'],
      ['F_CR', '<sub>CR</sub>'],
      ['x_HI', '<sub>HI</sub>'],
      ['W_r', '<sub>r</sub>'],
      ['N_AOD', '<sub>AOD</sub>'],
      ['M_Z,prod', '<sub>Z,prod</sub>'],
      ['Msun/Gyr', 'Gyr<sup>−1</sup>'],
      ['T_sl', '<sub>sl</sub>'],
    ];

    for (const [input, expectedFragment] of htmlCases) {
      const html = formatMathHtml(input);
      assert.ok(
        html.includes(expectedFragment),
        `formatMathHtml("${input}") expected "${expectedFragment}", got "${html}"`,
      );
      assert.equal(html.includes('\u00b7'), false, `forbidden U+00B7 in "${html}"`);
      assert.equal(html.includes('\u2022'), false, `forbidden U+2022 in "${html}"`);
    }

    // Regression checks for STARFORGE readout typography
    const sfgReadout = formatMathHtml('Mean $\\log_{10} N_{\\rm H₂}$ = 21.50 cm^-2');
    assert.ok(sfgReadout.includes('<sub>H₂</sub>'), `expected <sub>H₂</sub> in "${sfgReadout}"`);
    assert.ok(sfgReadout.includes('<sup>−2</sup>'), `expected <sup>−2</sup> in "${sfgReadout}"`);
    assert.equal(sfgReadout.includes('_'), false, `literal underscore leaked in "${sfgReadout}"`);
    assert.equal(sfgReadout.includes('&lt;sup&gt;'), false, `escaped <sup> leaked in "${sfgReadout}"`);

    const sfgTime = formatMathHtml('$t = 0.42\\,t_{\\rm ff}$');
    assert.equal(sfgTime.includes(','), false, `literal comma leaked in "${sfgTime}"`);
    assert.ok(sfgTime.includes('<sub>ff</sub>'), `expected <sub>ff</sub> in "${sfgTime}"`);

    const canvasRuns = parseMathRuns('log_10(n_H / cm^-3) M_halo R_vir f_esc tau_V sigma_8 Omega_m L_bol');
    assert.ok(canvasRuns.some((r) => r.kind === 'sub' && r.text === '10'));
    assert.ok(canvasRuns.some((r) => r.kind === 'sub' && r.text === 'halo'));
    assert.ok(canvasRuns.some((r) => r.kind === 'sub' && r.text === 'vir'));
    assert.ok(canvasRuns.some((r) => r.kind === 'sub' && r.text === 'esc'));
    assert.ok(canvasRuns.some((r) => r.kind === 'sub' && r.text === '8'));
    assert.ok(canvasRuns.some((r) => r.kind === 'sup' && r.text.includes('3')));
  });

  it('contains zero raw log_10, M_sun, cm^-2, cm^-3, s^-1, or 10^ strings inside single- or multi-line canvas fillText() calls', () => {
    const violations: string[] = [];
    for (const { name, fullPath } of listComponentFiles()) {
      const source = readFileSync(fullPath, 'utf8');
      for (const { line, call } of extractFillTextCalls(source)) {
        // Allow explicit `.replace('10^', '')` or `supDigits[...] ??` fallbacks
        if (call.includes(".replace('10^'") || call.includes('supDigits[')) continue;
        if (RAW_UI_MATH_RE.test(call) || RAW_FILLTEXT_POW10_RE.test(call)) {
          const preview = call.replace(/\s+/g, ' ').trim().slice(0, 110);
          violations.push(`components/${name}:${line}: ${preview}`);
        }
      }
    }
    assert.deepEqual(violations, [], `Raw math found in canvas fillText():\n${violations.join('\n')}`);
  });

  it('contains zero raw log_10, M_sun, cm^-2, cm^-3, s^-1 in data-tip* attributes or textContent readouts', () => {
    const violations: string[] = [];
    for (const { name, fullPath } of listComponentFiles()) {
      const lines = readFileSync(fullPath, 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
        if (!line.includes('data-tip') && !line.includes('.textContent =')) continue;
        if (RAW_UI_MATH_RE.test(line)) {
          violations.push(`components/${name}:${i + 1}: ${trimmed.slice(0, 110)}`);
        }
      }
    }
    assert.deepEqual(
      violations,
      [],
      `Raw math found in tooltip attributes or textContent:\n${violations.join('\n')}`,
    );
  });

  it('uses drawMathText / formatMathHtml in AnalysisView, ChemEvoModal, and TridentYtToolkitModal', () => {
    const analysis = readFileSync(resolve(COMPONENTS_DIR, 'AnalysisView.ts'), 'utf8');
    assert.equal(analysis.includes('ctx.fillText(chosenTitle, plot.x, card.y + 20)'), false);
    assert.equal(analysis.includes('ctx.fillText(nhLeg, rightEdge - wTLeg - 12, card.y + 18.5)'), false);

    const chem = readFileSync(resolve(COMPONENTS_DIR, 'ChemEvoModal.ts'), 'utf8');
    assert.equal(chem.includes('10^(${sign}'), false, 'fmtSci must not emit raw 10^(...)');
    assert.equal(chem.includes('this.budgetMetaEl.textContent ='), false);
    assert.equal(chem.includes('this.yieldReadoutEl.textContent ='), false);

    const trident = readFileSync(resolve(COMPONENTS_DIR, 'TridentYtToolkitModal.ts'), 'utf8');
    assert.equal(trident.includes("ctx.fillText('n_H'"), false);
    assert.ok(trident.includes("drawMathText(ctx, 'n_H'"));
  });
});
