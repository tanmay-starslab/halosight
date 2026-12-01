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

    const canvasRuns = parseMathRuns('log_10(n_H / cm^-3) M_halo R_vir f_esc tau_V sigma_8 Omega_m L_bol');
    assert.ok(canvasRuns.some((r) => r.kind === 'sub' && r.text === '10'));
    assert.ok(canvasRuns.some((r) => r.kind === 'sub' && r.text === 'halo'));
    assert.ok(canvasRuns.some((r) => r.kind === 'sub' && r.text === 'vir'));
    assert.ok(canvasRuns.some((r) => r.kind === 'sub' && r.text === 'esc'));
    assert.ok(canvasRuns.some((r) => r.kind === 'sub' && r.text === '8'));
    assert.ok(canvasRuns.some((r) => r.kind === 'sup' && r.text.includes('3')));
  });

  it('contains zero raw log_10, M_sun, cm^-2, cm^-3, s^-1, or 10^ strings inside canvas fillText() calls', () => {
    const violations: string[] = [];
    for (const { name, fullPath } of listComponentFiles()) {
      const lines = readFileSync(fullPath, 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.includes('fillText(')) continue;
        // Allow explicit `.replace('10^', '')` or `supDigits[...] ??` fallbacks
        if (line.includes(".replace('10^'") || line.includes('supDigits[')) continue;
        if (RAW_UI_MATH_RE.test(line) || RAW_FILLTEXT_POW10_RE.test(line)) {
          violations.push(`components/${name}:${i + 1}: ${line.trim().slice(0, 110)}`);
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
});
