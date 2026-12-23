import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { store } from '../../state/store';
import { BayesianAbsorberModal } from '../BayesianAbsorberModal';
import { SpectraPane } from '../SpectraPane';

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

// Mounted: tooltip bodies are off by default, so the footer line itself must name the ion model.
it('SpectraPane footer names the ion model of a library ray and of a new ray', async () => {
  await withDom(async ({ document }) => {
    const pane = new SpectraPane({ deferInitialCast: true });
    document.body.appendChild(pane.el);
    const p = pane as unknown as Record<string, unknown> & {
      syncProvenance: (s: ReturnType<typeof store.get>) => void;
      setSelectedCloudyModel: (m: string) => boolean;
    };
    const shown = () => {
      p.syncProvenance(store.get());
      return pane.el.querySelector('[data-slot="ion-model"]')?.textContent;
    };
    try {
      p.spectra = [{ ionId: 'HI_1216', label: 'H I 1216', band: 'UV', wavelengthA: 1215.67, velocities: [], fluxTrue: [], fluxLsf: [], fluxObserved: [], tau: [], log10N: 14, ewA: 0.1 }];
      p.lastSource = 'hf-cloud';
      const ray = { sid: 'r1', bKpc: 50, azimuthDeg: 0, inclinationDeg: 0, orientation: 'random', vSys: 0, totalComponents: 3, catalogSize: 1, sightlineIndex: 0, entryIds: ['r1'], provenanceLabel: '', cacheStatus: 'HIT', componentsByIonId: {} };
      p.activeHosted = { ...ray, ionModel: 'Trident HM2012' };
      assert.equal(shown(), 'Trident HM2012');
      p.activeHosted = { ...ray, ionModel: 'CLOUDY FG11 + Rahmati13 (THOR)' };
      assert.equal(shown(), 'CLOUDY FG11');
      p.activeHosted = null;
      p.lastSource = 'rust-local';
      assert.equal(shown(), 'CLOUDY c23.01 / FG20');
      p.setSelectedCloudyModel('c17-fg11');
      assert.equal(shown(), 'CLOUDY c17.03 / FG11');
      p.lastSource = 'synthetic';
      assert.equal(shown(), undefined, 'an offline preview has no ion table');
    } finally {
      p.setSelectedCloudyModel('c23-fg20');
      pane.destroy();
    }
  });
});
