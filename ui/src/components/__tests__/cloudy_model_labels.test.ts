import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { BayesianAbsorberModal } from '../BayesianAbsorberModal';

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

// c23-fg20 is the embedded CLOUDY c23.01 / FG20 table (scripts/cloudy_c23_fg20_grid.py), so no
// user-facing copy may still describe it as an approximation or offset c17.03 table.
it('user-facing UI copy no longer calls c23-fg20 an approximate or offset c17.03 table', () => {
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
    const src = uiSrc(rel);
    assert.ok(
      !/FG20 approx|c17\.03 \+ offsets|hand-set offsets/i.test(src),
      `${rel} still presents c23-fg20 as an approximation of the c17.03 table`,
    );
  }
});

it('UI keeps the c23-fg20 ID and labels it CLOUDY c23.01 / FG20', () => {
  const analysis = uiSrc('components/AnalysisView.ts');
  assert.match(analysis, /<option value="c23-fg20"[^>]*>c23\.01 FG20<\/option>/);
  assert.match(analysis, /badgeLong:\s*'CLOUDY c23\.01 FG20'/);
  assert.match(analysis, /badgeShort:\s*'CLOUDY c23\.01'/);
  assert.match(analysis, /v === 'c23-fg20'.*v === 'c23\.01'/);

});

// Mounted: the Bayesian modal renders the c23-fg20 option and a polite status pill.
it('BayesianAbsorberModal renders the c23-fg20 option and the Ready status pill', async () => {
  await withDom(async ({ document }) => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
    try {
      const modal = new BayesianAbsorberModal();
      document.body.appendChild(modal.el);
      modal.open();
      const opt = modal.el.querySelector<HTMLOptionElement>('option[value="c23-fg20"]');
      assert.ok(opt, 'no c23-fg20 option');
      assert.equal(opt.textContent, 'c23.01 / FG20');
      const pill = modal.el.querySelector('[data-slot="status-pill"]');
      assert.equal(pill?.textContent, 'Ready (c23.01 / FG20)');
      assert.equal(pill?.getAttribute('aria-live'), 'polite');
      modal.destroy();
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
