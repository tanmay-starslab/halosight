import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  formatGrizliSpectrumCsv,
  GRIZLI_GRISM_RANGE_UM,
  grismCentreRedshift,
  GRIZLI_PRESET_IDS,
  GRIZLI_PRESET_REQUESTS,
  type GrizliToolkitResponse,
} from '../GrizliToolkitModal';
import { getToolkitGlassIcon, hasToolkitGlassIcon, resolveToolkitGlassIconId } from '../../icons/toolkitGlassIcons';
import { LABS_HUB_CATALOG } from '../../data/labsHubCatalog';
import { normalizeDeepLinkLabId } from '../../lib/deepLinks';
import { normalizeToolkitId } from '../../lib/toolkitIds';
import { generateCanonicalDeckPreview, getToolkitRegistry } from '../../lib/toolkitRegistry';
import { assertModalShell } from '../../test/modalShell';
import { GrizliToolkitModal } from '../GrizliToolkitModal';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('grizli Toolkit UI & wiring', () => {
  it('registers grizli across toolkitRegistry, toolkitIds, deepLinks, LabsHub, and glass icons', () => {
    const reg = getToolkitRegistry();
    const spec = reg.find((s) => s.id === 'grizli');
    assert.ok(spec, 'Expected grizli in toolkitRegistry');
    assert.equal(spec.canonicalDeckFilename, 'run_grizli.py');
    assert.equal(spec.deepLinkLabId, 'grizli');

    assert.equal(normalizeToolkitId('grizli'), 'grizli');
    assert.equal(normalizeToolkitId('grizli-toolkit'), 'grizli');
    assert.equal(normalizeToolkitId('wfss-grizli'), 'grizli');
    assert.equal(normalizeDeepLinkLabId('grizli'), 'grizli');
    assert.equal(normalizeDeepLinkLabId('grizli-grism'), 'grizli');

    assert.equal(hasToolkitGlassIcon('grizli'), true);
    assert.equal(resolveToolkitGlassIconId('grizli-toolkit'), 'grizli');
    const svg1 = getToolkitGlassIcon('grizli', 32);
    const svg2 = getToolkitGlassIcon('grizli', 32);
    assert.ok(svg1.includes('width="32"'));
    assert.ok(svg1.includes('hstk-grizli-'));
    assert.notEqual(svg1, svg2, 'Each glass icon call must scope unique <defs> instance IDs');

    const hubEntry = LABS_HUB_CATALOG.find((item) => item.id === 'grizli');
    assert.ok(hubEntry, 'Expected grizli in LABS_HUB_CATALOG');
    assert.equal(hubEntry.actionKey, 'onOpenGrizliToolkit');

    const mainSrc = readSrc('main.ts');
    assert.match(mainSrc, /onOpenGrizliToolkit:/);
    assert.match(mainSrc, /GrizliToolkitModal/);

    const deck = generateCanonicalDeckPreview(spec, {
      objectName: 'GLASS-z185',
      scale: 'CGM',
      redshift: 1.85,
    });
    assert.ok(deck.includes('grizli'));
    assert.ok(deck.includes('MultiBeam'));
    // grizli 1.14.3: fit_redshift takes templates= (no t0=) and returns (fit_data, fig).
    assert.ok(deck.includes('fit, fig = mb.fit_redshift(') && deck.includes('templates=t0'));
    assert.equal(deck.includes('t0=t0'), false);
  });

  it('provides 4 curated JWST/HST grism presets and valid CSV export', () => {
    assert.equal(GRIZLI_PRESET_IDS.length, 4);
    for (const id of GRIZLI_PRESET_IDS) {
      const req = GRIZLI_PRESET_REQUESTS[id];
      assert.equal(req.preset_id, id);
      assert.ok(req.position_angles_deg.length >= 1);
      assert.ok(req.z_max > req.z_min);
    }

    const mockRes = {
      preset_id: 'niriss_glass_z185',
      spectrum_1d: [
        {
          wave_um: 1.25,
          flux_flam_1e19: 3.45,
          err_flam_1e19: 0.21,
          model_flam_1e19: 3.4,
          contam_flam_1e19: 0.42,
          sensitivity: 0.92,
        },
      ],
    } as unknown as GrizliToolkitResponse;

    const csv = formatGrizliSpectrumCsv(mockRes);
    assert.ok(csv.startsWith('wave_um,flux_flam_1e19,'));
    assert.ok(csv.includes('1.250000,3.450000,0.210000,3.400000,0.420000,0.92000'));
  });

  it('opens as an accessible dialog with four selectable tabs, with no dot separators, native titles, and ships light-theme and reduced-motion rules', async () => {
    await assertModalShell({ name: 'GrizliToolkitModal', create: () => new GrizliToolkitModal(), tabs: 4, panels: 1, themeRules: true });
  });

  // Residual source check: font tokens, the WCAG colour and the stale-response guard are not observable without a full solver run.
  it('keeps font tokens, WCAG primary contrast and the stale-response guard in GrizliToolkitModal.ts', () => {
    const src = readSrc('components/GrizliToolkitModal.ts');
    assert.equal(src.includes('ui-monospace'), false, 'Use var(--font-mono) instead of ui-monospace');
    assert.ok(src.includes('#0369a1'), 'Must use WCAG AA #0369a1 primary button/tab contrast');
    assert.ok(src.includes('AbortController') && src.includes('this.runSeq'), 'Must guard against stale async solver responses');
    assert.ok(src.includes('[data-input="pa"]') && src.includes('position_angles_deg.map'), 'Must synchronize PA selector when presets change');
  });

  it('recentres the target redshift on the grism line coverage', () => {
    for (const [grism, [lo, hi]] of Object.entries(GRIZLI_GRISM_RANGE_UM)) {
      const z = grismCentreRedshift(grism as keyof typeof GRIZLI_GRISM_RANGE_UM);
      const haObs = 0.6564697 * (1 + z);
      assert.ok(haObs > lo && haObs < hi, `${grism}: H-alpha at ${haObs} um outside ${lo}-${hi}`);
      assert.ok(z >= 0.4 && z <= 7, `${grism}: z=${z} outside the slider range`);
    }
  });

  it('shows an empty state instead of z_MAP when no line is detected, and labels the engine honestly', () => {
    const src = readSrc('components/GrizliToolkitModal.ts');
    assert.ok(src.includes('zf.n_lines_detected > 0'), 'z_MAP KPI must be gated on a detected line');
    assert.ok(src.includes("'No line detected'"));
    // The lazy-modal host attaches `el` before open(); the shell must still render.
    assert.equal(src.includes('if (this.backdrop.parentElement) return;'), false);
    assert.ok(src.includes("backdrop.querySelector('.hs-grizli-window')"));
    assert.ok(src.includes('Synthetic forward model'));
    assert.equal(src.includes('Rust Native Grism Engine'), false);
    assert.ok(src.includes("this.result.engine_mode === 'upstream'"), 'Upstream grizli z_MAP must display even for continuum-break galaxies');
    assert.ok(src.includes('this.result.spectral_r > 0'), 'Avoid rendering (R ~ 0) for upstream MultiBeam disperser KPI');
  });
});
