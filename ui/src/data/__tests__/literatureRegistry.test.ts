import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { ExportModal, type ExportContext } from '../../components/ExportModal';
import {
  ADS_ABSTRACT_BASE_URL,
  ADS_BIBCODE_RE,
  LITERATURE_REGISTRY,
  LODESTONE_BASE_URL,
  buildAdsAbstractUrl,
  buildContextCitationsBibtex,
  buildLodestoneUrl,
  formatBibtexBundle,
  getLiteratureById,
  isValidAdsBibcode,
  resolveCitation,
} from '../literatureRegistry';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function findUnescapedMathCharsOutsideMathMode(bibtex: string): string[] {
  const issues: string[] = [];
  for (const line of bibtex.split('\n')) {
    if (/^\s*(?:adsurl|url|doi)\s*=/i.test(line)) continue;
    let inMath = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '$') {
        inMath = !inMath;
        continue;
      }
      if (!inMath && (ch === '^' || ch === '_')) {
        issues.push(`unescaped '${ch}' outside math mode in: ${line.trim()}`);
      }
    }
    if (inMath) {
      issues.push(`unbalanced '$' math mode delimiter in: ${line.trim()}`);
    }
  }
  return issues;
}

describe('Verified NASA ADS Literature Registry', () => {
  it('validates canonical 19-char ADS bibcodes, unique keys, and well-formed BibTeX entries', () => {
    assert.ok(LITERATURE_REGISTRY.length >= 25, 'registry should cover core CGM/IGM/atomic papers');

    const ids = new Set<string>();
    const bibcodes = new Set<string>();
    const bibtexKeys = new Set<string>();

    for (const entry of LITERATURE_REGISTRY) {
      assert.ok(entry.id.trim().length > 0, 'id must be non-empty');
      assert.ok(!ids.has(entry.id), `duplicate id: ${entry.id}`);
      ids.add(entry.id);

      assert.equal(entry.bibcode.length, 19, `bibcode length must be 19 for ${entry.id}`);
      assert.ok(ADS_BIBCODE_RE.test(entry.bibcode), `invalid ADS bibcode format: ${entry.bibcode}`);
      assert.ok(isValidAdsBibcode(entry.bibcode), `isValidAdsBibcode failed for ${entry.bibcode}`);
      assert.ok(!bibcodes.has(entry.bibcode), `duplicate bibcode: ${entry.bibcode}`);
      bibcodes.add(entry.bibcode);

      assert.ok(entry.bibtexKey.trim().length > 0, `empty bibtexKey for ${entry.id}`);
      assert.ok(!bibtexKeys.has(entry.bibtexKey), `duplicate bibtexKey: ${entry.bibtexKey}`);
      bibtexKeys.add(entry.bibtexKey);

      const trimmedBib = entry.bibtex.trim();
      assert.ok(
        new RegExp(`^@(?:ARTICLE|BOOK|INPROCEEDINGS)\\{${entry.bibtexKey},`).test(trimmedBib),
        `BibTeX header mismatch for ${entry.id}`,
      );
      assert.ok(trimmedBib.endsWith('}'), `BibTeX entry must close with '}' for ${entry.id}`);
      assert.ok(trimmedBib.includes('adsurl = {https://ui.adsabs.harvard.edu/abs/'), `missing adsurl in ${entry.id}`);
      const mathIssues = findUnescapedMathCharsOutsideMathMode(trimmedBib);
      assert.deepEqual(mathIssues, [], `BibTeX LaTeX math escaping issues in ${entry.id}: ${mathIssues.join('; ')}`);
      assert.ok(entry.topics.length > 0, `topics must be non-empty for ${entry.id}`);

      if (entry.lodestoneRef) {
        assert.equal(entry.lodestoneRef.status, 'external-alpha-reference');
        const extUrl = buildLodestoneUrl(entry.lodestoneRef.slug);
        assert.ok(extUrl.startsWith(LODESTONE_BASE_URL));
      }
    }
  });

  it('includes all core CGM, IGM, ionization, atomic-data, and simulation papers', () => {
    const requiredIds = [
      'Morton2003',
      'Tumlinson2017',
      'Ferland2017',
      'Nelson2019',
      'SpringelHernquist2003',
      'SavageSembach1991',
      'FaucherGiguere2020',
      'OppenheimerSchaye2013',
      'Werk2014',
      'Peeples2014',
      'Hummels2017',
      'Hopkins2018',
      'Dave2019',
    ];
    for (const id of requiredIds) {
      assert.ok(getLiteratureById(id), `missing required primary reference: ${id}`);
    }
  });

  it('resolves every citation label referenced in AskChatDrawer.ts including composite labels', () => {
    const sampleLabels = [
      'Nelson et al. (2026) SALSA',
      'Boyd et al. (2020)',
      'Byrohl & Nelson (2026) THOR',
      'Hummels et al. (2017) Trident',
      'Ferland et al. (2017) CLOUDY c17.03',
      'Haardt & Madau (2012)',
      'Faucher-Giguère et al. (2011)',
      'Nelson et al. (2018, 2019)',
      'Tumlinson et al. (2011, 2017)',
      'Savage & Sembach (1991) AOD',
      'Draine (2011) Physics of the ISM and IGM',
      'Lupton et al. (2004)',
      'Cardelli et al. (1989)',
      'Calzetti et al. (2000)',
      'Nelson et al. (2019, 2024)',
      'Wetzel et al. (2023) FIRE-2',
      'Kim & Ostriker (2017) TIGRESS',
      'Grudić et al. (2021) STARFORGE',
    ];

    for (const label of sampleLabels) {
      const resolved = resolveCitation(label);
      assert.ok(resolved.length >= 1, `failed to resolve AskChatDrawer citation: ${label}`);
    }

    assert.deepEqual(
      resolveCitation('Nelson et al. (2018, 2019)').map((e) => e.id),
      ['Nelson2018', 'Nelson2019'],
    );
    assert.deepEqual(
      resolveCitation('Tumlinson et al. (2011, 2017)').map((e) => e.id),
      ['Tumlinson2011', 'Tumlinson2017'],
    );
  });

  it('enforces XSS-safe URL construction and safe link rendering in AskChatDrawer', () => {
    assert.equal(
      buildAdsAbstractUrl('2017ARA&A..55..389T'),
      `${ADS_ABSTRACT_BASE_URL}2017ARA%26A..55..389T/abstract`,
    );
    assert.equal(
      buildAdsAbstractUrl('2003ApJS..149..205M'),
      `${ADS_ABSTRACT_BASE_URL}2003ApJS..149..205M/abstract`,
    );

    for (const badBibcode of [
      'javascript:alert(1)',
      '2003ApJS..149..205"',
      '<script>alert(1)</script>',
      '2003ApJS..149',
      '',
    ]) {
      assert.throws(() => buildAdsAbstractUrl(badBibcode), /Invalid NASA ADS bibcode/);
    }

    for (const badSlug of [
      'javascript:alert(1)',
      '../etc/passwd',
      'ISM--and--Gas/cgm?x=<script>',
      '',
    ]) {
      assert.throws(() => buildLodestoneUrl(badSlug), /Invalid Lodestone reference slug/);
    }

    const askSrc = readSrc('components/AskChatDrawer.ts');
    assert.ok(askSrc.includes("link.target = '_blank';"), 'ADS links must open in new tab');
    assert.ok(askSrc.includes("link.rel = 'noopener noreferrer';"), 'ADS links must set rel=noopener noreferrer');
    assert.ok(askSrc.includes('data-ask-cite-ads'), 'ADS chips must expose data-ask-cite-ads');
    assert.ok(askSrc.includes('data-ask-cite-bibtex'), 'ADS chips must expose 1-click BibTeX copy');
    assert.ok(askSrc.includes('copyTextToClipboard(entry.bibtex).then('), 'BibTeX chip copy must use copyTextToClipboard().then(...)');
    assert.ok(askSrc.includes('External: Lodestone (alpha)'), 'Lodestone link must be explicitly labeled as external alpha');

    assert.equal(findUnescapedMathCharsOutsideMathMode('title = "{The CGM^{2} Survey}"').length, 1);
    assert.equal(findUnescapedMathCharsOutsideMathMode('title = "{foo_bar}"').length, 1);
    assert.equal(findUnescapedMathCharsOutsideMathMode('title = "{The CGM$^{2}$ Survey}"').length, 0);
    assert.equal(findUnescapedMathCharsOutsideMathMode('title = "{foo\\_bar}"').length, 0);
  });

  it('builds deduplicated context BibTeX bundles and exposes Copy Citations in ExportModal and CommandPalette', async () => {
    const tngBib = buildContextCitationsBibtex({ suite: 'TNG50-1', scale: 'CGM', ions: ['OVI'] });
    assert.ok(tngBib.includes('@ARTICLE{Morton2003,'));
    assert.ok(tngBib.includes('@ARTICLE{Tumlinson2017,'));
    assert.ok(tngBib.includes('@ARTICLE{Nelson2019,'));

    const fireBib = buildContextCitationsBibtex({ suite: 'FIRE-2', scale: 'CGM' });
    assert.ok(fireBib.includes('@ARTICLE{Hopkins2018,'));

    const simbaBib = buildContextCitationsBibtex({ suite: 'SIMBA', scale: 'CGM' });
    assert.ok(simbaBib.includes('@ARTICLE{Dave2019,'));

    const morton = getLiteratureById('Morton2003')!;
    const dedup = formatBibtexBundle([morton, morton]);
    assert.equal((dedup.match(/@ARTICLE\{Morton2003,/g) ?? []).length, 1);

    await withDom(() => {
      const modal = new ExportModal({ getContext: () => ({}) as ExportContext, onImportSession: () => {} });
      document.body.appendChild(modal.el);
      const labels = Array.from(modal.el.querySelectorAll('button')).map((b) => b.textContent?.trim());
      assert.ok(labels.includes('Copy Citations (BibTeX)'), 'ExportModal must expose Copy Citations (BibTeX)');
      assert.ok(!/[\u00b7\u2022]/.test(modal.el.textContent ?? ''), 'mounted ExportModal has no middle dots or bullets');
    });
    const paletteSrc = readSrc('components/CommandPalette.ts');
    assert.ok(paletteSrc.includes('Copy Citations (BibTeX)'), 'CommandPalette must expose Copy Citations (BibTeX)');
  });

  it('contains zero forbidden middle dots or bullets (U+00B7, U+2022) across literature and citation UI files', () => {
    for (const rel of [
      'data/literatureRegistry.ts',
      'components/AskChatDrawer.ts',
      'components/ExportModal.ts',
      'components/CommandPalette.ts',
    ]) {
      const text = readSrc(rel);
      assert.ok(!/[\u00b7\u2022]/.test(text), `forbidden middle dot or bullet found in ui/src/${rel}`);
    }
  });

  it('guards LITERATURE_REGISTRY and TOOLKIT_REGISTRY against known wrong DOIs and bibcodes', () => {
    const forbiddenTokens = [
      '10.3847/1538-4357/acf4fb',
      '10.1016/j.ascom.2025.100938',
      '10.1051/0004-6361/202348241',
      '10.1051/0004-6361/202348400',
      '10.1093/mnras/stae419',
      '10.1093/mnras/stae372',
      '10.1093/mnras/stad118',
      '10.1086/338699',
      '10.3847/1538-4365/abbc19',
      '10.5281/zenodo.10887574',
      'Boyd2023',
      'Byrohl2025',
      'Byrohl2023THOR',
      '2023ApJ...956..124B',
      '2025A&C....5100938B',
      '2025A%26C....5100938B',
    ];
    for (const rel of ['data/literatureRegistry.ts', 'lib/toolkitRegistry.ts']) {
      const text = readSrc(rel);
      for (const bad of forbiddenTokens) {
        assert.equal(text.includes(bad), false, `stale DOI/bibcode ${bad} found in ui/src/${rel}`);
      }
    }

    assert.equal(getLiteratureById('Boyd2020')?.doi, '10.21105/joss.02581');
    assert.equal(getLiteratureById('Nelson2026salsa')?.doi, '10.33232/001c.175274');
    assert.equal(getLiteratureById('Byrohl2026')?.doi, '10.1051/0004-6361/202556517');
  });
});
