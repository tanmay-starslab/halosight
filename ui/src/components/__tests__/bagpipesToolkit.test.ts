import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  BAGPIPES_PRESET_DEFAULTS,
  formatBagpipesParamLabelHtml,
  formatBagpipesUnitHtml,
} from '../BagpipesToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { generateCanonicalDeckPreview, getToolkitById } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('BagpipesToolkitModal presets, formatting, and WCAG/registration invariants', () => {
  it('defines physically valid finite defaults for all 4 galaxy presets', () => {
    const ids = Object.keys(BAGPIPES_PRESET_DEFAULTS) as Array<keyof typeof BAGPIPES_PRESET_DEFAULTS>;
    assert.deepEqual(ids.sort(), [
      'jwst_highz_z6',
      'post_starburst_z07',
      'quiescent_z1',
      'star_forming_z2',
    ]);

    for (const id of ids) {
      const p = BAGPIPES_PRESET_DEFAULTS[id];
      assert.ok(Number.isFinite(p.redshift) && p.redshift > 0 && p.redshift < 12);
      assert.ok(Number.isFinite(p.log10MassFormed) && p.log10MassFormed >= 7 && p.log10MassFormed <= 12.5);
      assert.ok(Number.isFinite(p.metallicityZsun) && p.metallicityZsun > 0 && p.metallicityZsun <= 2.5);
      assert.ok(Number.isFinite(p.avMag) && p.avMag >= 0 && p.avMag <= 4.0);
      assert.ok(Number.isFinite(p.logU) && p.logU >= -4.0 && p.logU <= -1.0);
      assert.ok(Number.isFinite(p.veldispKms) && p.veldispKms >= 30 && p.veldispKms <= 500);
      assert.ok(Number.isFinite(p.specSnr) && p.specSnr >= 3 && p.specSnr <= 200);
      assert.ok(Number.isFinite(p.photSnr) && p.photSnr >= 5 && p.photSnr <= 200);
    }

    assert.equal(BAGPIPES_PRESET_DEFAULTS.quiescent_z1.specSnr, 22);
    assert.equal(BAGPIPES_PRESET_DEFAULTS.quiescent_z1.photSnr, 30);
    assert.equal(BAGPIPES_PRESET_DEFAULTS.star_forming_z2.specSnr, 18);
    assert.equal(BAGPIPES_PRESET_DEFAULTS.star_forming_z2.photSnr, 25);
    assert.equal(BAGPIPES_PRESET_DEFAULTS.post_starburst_z07.specSnr, 24);
    assert.equal(BAGPIPES_PRESET_DEFAULTS.post_starburst_z07.photSnr, 30);
    assert.equal(BAGPIPES_PRESET_DEFAULTS.jwst_highz_z6.specSnr, 14);
    assert.equal(BAGPIPES_PRESET_DEFAULTS.jwst_highz_z6.photSnr, 20);
  });

  it('formats astrophysics units and parameter labels cleanly and escapes unknown inputs', () => {
    assert.ok(formatBagpipesUnitHtml('log10(M*/Msun)').includes('sub'));
    assert.ok(formatBagpipesUnitHtml('km/s').includes('sup'));
    assert.ok(formatBagpipesUnitHtml('<script>alert(1)</script>').includes('&lt;script&gt;'));

    assert.ok(formatBagpipesParamLabelHtml('mass_weighted_age', 'Age').includes('mw'));
    assert.ok(formatBagpipesParamLabelHtml('veldisp', 'Veldisp').includes('σ'));
    assert.ok(formatBagpipesParamLabelHtml('unknown', '<img onerror=1>').includes('&lt;img'));
  });

  it('satisfies WCAG 2.2 AA ARIA roles, zero dot separators, and zero raw LaTeX in canvas fillText', () => {
    const modalSrc = src('components/BagpipesToolkitModal.ts');
    assert.ok(modalSrc.includes('role="dialog"'), 'Missing role="dialog"');
    assert.ok(modalSrc.includes('aria-modal="true"'), 'Missing aria-modal="true"');
    assert.ok(modalSrc.includes('role="tablist"'), 'Missing role="tablist"');
    assert.ok(modalSrc.includes('role="tab"'), 'Missing role="tab"');
    assert.ok(modalSrc.includes('role="tabpanel"'), 'Missing role="tabpanel"');
    assert.ok(modalSrc.includes('aria-live="polite"'), 'Missing aria-live="polite"');
    assert.ok(!modalSrc.includes('\u00b7'), 'Forbidden middle dot U+00B7 found');
    assert.ok(!modalSrc.includes('\u2022'), 'Forbidden bullet U+2022 found');

    const fillTextCalls = Array.from(modalSrc.matchAll(/fillText\(([^)]+)\)/g), (m) => m[1]);
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText calls');
    for (const call of fillTextCalls) {
      assert.ok(!/\$[^${]+\$/.test(call), `Raw LaTeX $...$ found in canvas fillText: ${call}`);
    }
  });

  it('is registered in LABS_HUB_CATALOG, toolkitRegistry (?toolkit=bagpipes), and wired in main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'bagpipes-toolkit');
    assert.ok(entry, 'bagpipes-toolkit missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenBagpipesToolkit');

    const spec = getToolkitById('bagpipes');
    assert.ok(spec, 'bagpipes missing from toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'bagpipes-toolkit');
    assert.equal(spec.supportsPopout, true);
    assert.equal(spec.canonicalDeckFilename, 'run_bagpipes.py');
    assert.equal(parseToolkitFromSearch('?toolkit=bagpipes'), 'bagpipes');
    const preview = generateCanonicalDeckPreview(spec, { objectName: 'VANDELS-123', redshift: 1.15 });
    assert.ok(preview.includes('pipes.galaxy('));
    assert.ok(preview.includes('pipes.fit('));

    const modalSrc = src('components/BagpipesToolkitModal.ts');
    assert.ok(modalSrc.includes('new AbortController()'), 'BagpipesToolkitModal must use AbortController');
    assert.ok(modalSrc.includes('spec_snr: this.params.specSnr'), 'BagpipesToolkitModal must send preset spec_snr');
    assert.ok(modalSrc.includes('phot_snr: this.params.photSnr'), 'BagpipesToolkitModal must send preset phot_snr');

    const mainSrc = src('main.ts');
    assert.ok(mainSrc.includes("'bagpipesToolkit'"), 'bagpipesToolkit lazy modal missing in main.ts');
    assert.ok(mainSrc.includes('onOpenBagpipesToolkit'), 'onOpenBagpipesToolkit missing in main.ts');
    assert.ok(mainSrc.includes("case 'bagpipes-toolkit':"), 'bagpipes-toolkit deep link missing in main.ts');
  });

  it('labels the built-in preview model honestly and exports the mock data run_bagpipes.py loads', () => {
    const modalSrc = src('components/BagpipesToolkitModal.ts');
    assert.ok(!modalSrc.includes('Posterior Summary'), 'posterior must name its method');
    assert.ok(modalSrc.includes('Posterior (Laplace'), 'posterior card must say Laplace');
    assert.ok(!modalSrc.includes("'Native Rust Engine"), 'engine badge must say preview model');
    assert.ok(modalSrc.includes('not Bagpipes'), 'preview-model tooltip must say it is not Bagpipes');
    assert.ok(!modalSrc.includes('Dual-Engine'), 'Run never executes upstream Bagpipes');
    // load_data(galaxy_id) reads <id>_spectrum.txt and <id>_photometry.txt.
    assert.ok(modalSrc.includes('_spectrum.txt`') && modalSrc.includes('mock_spectrum_txt'));
    assert.ok(modalSrc.includes('_photometry.txt`') && modalSrc.includes('mock_photometry_txt'));
    assert.ok(modalSrc.includes('p.constrained === false'), 'unconstrained rows must be marked');
    assert.ok(modalSrc.includes('res.clamped'), 'clamped inputs must be surfaced');
  });
});
