import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');
const repoFile = (rel: string) => readFileSync(resolve(process.cwd(), '..', rel), 'utf8');

it('user-facing UI copy never claims c23-fg20 is a CLOUDY c23.01 grid', () => {
  const uiFiles = [
    'components/AnalysisView.ts',
    'components/BayesianAbsorberModal.ts',
    'components/CommandPalette.ts',
    'components/ScaleLadderModal.ts',
    'components/SpectraPane.ts',
    'main.ts',
    'state/macroStore.ts',
    'state/workflowEngine.ts',
  ];

  for (const rel of uiFiles) {
    // Strip single-line comments, alias matcher, and palette search keywords so
    // backwards-compatible input aliases stay allowed while user-facing labels are audited.
    const visible = uiSrc(rel)
      .replace(/\/\/.*$/gm, '')
      .replace(/if\s*\(v === 'c23-fg20'[^)]*\)/g, '')
      .replace(/'cloudy c23 c23\.01 fg20[^']*'/g, '');

    assert.ok(
      !/c23\.01|CLOUDY\s+c23|CHIANTI\s+v10/i.test(visible),
      `${rel} still presents c23-fg20 as a CLOUDY c23.01 / CHIANTI v10 grid`,
    );
  }
});

it('README copy does not claim a CLOUDY c23.01 grid', () => {
  const readme = repoFile('README.md');
  assert.ok(!/c23\.01/i.test(readme), 'README.md still claims CLOUDY c23.01');
});

it('UI keeps backwards-compatible c23-fg20 ID while labeling it FG20 approx.', () => {
  const analysis = uiSrc('components/AnalysisView.ts');
  assert.match(analysis, /<option value="c23-fg20"[^>]*>FG20 approx\.<\/option>/);
  assert.match(analysis, /badgeLong:\s*'FG20 approx\. \(c17\.03 \+ offsets\)'/);
  assert.match(analysis, /badgeShort:\s*'FG20 approx\.'/);
  assert.match(analysis, /v === 'c23-fg20'.*v === 'c23\.01'/);

  const bayesian = uiSrc('components/BayesianAbsorberModal.ts');
  assert.match(bayesian, /<option value="c23-fg20">FG20 approx\. \(c17\.03 \+ offsets\)<\/option>/);
  assert.match(bayesian, /data-slot="status-pill">Ready \(FG20 approx\.\)<\/span>/);
});
