/**
 * R8 Track 8 Wave 3 PR A — offline unit tests hardening catalog & search helpers.
 *
 * Uses HaloSight's built-in `node:test` + `esbuild` runner (`ui/scripts/run-tests.mjs`;
 * this package does not install Vitest).
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  LABS_HUB_CATALOG,
  filterLabsHubEntries,
  type LabHubEntry,
  type LabsHubCategoryId,
} from '../../data/labsHubCatalog';
import {
  LITERATURE_REGISTRY,
  buildAdsAbstractUrl,
  buildContextCitationsBibtex,
  buildLodestoneUrl,
  formatBibtexBundle,
  getCitationsForTopics,
  getLiteratureById,
  isValidAdsBibcode,
  resolveCitation,
  type LiteratureEntry,
} from '../../data/literatureRegistry';
import { store } from '../../state/store';
import type { CosmicObject } from '../../types';
import { createAskAgentHandlers, type AskAgentDispatcherHost } from '../askAgentDispatcher';
import {
  filterCuratedLiteratureTables,
  getCuratedLiteratureTableById,
  getCuratedLiteratureTables,
  type LiteratureRegime,
} from '../literatureTables';
import {
  filterCatalogObjects,
  resolvePickerView,
  type ObjectFilterCriteria,
} from '../objectFilter';
import {
  filterToolkitSpecs,
  getToolkitRegistry,
  registerToolkitSpec,
  resetToolkitRegistry,
  unregisterToolkitSpec,
  type ExternalToolkitSpec,
} from '../toolkitRegistry';

const REGEX_META_QUERIES = [
  '.*',
  '^a',
  'z$',
  '[unclosed',
  '(a+b?c*d)',
  'foo|bar\\baz',
  '10^10.5',
  '(a+)+$',
];

function makeObject(overrides: Partial<CosmicObject> & Record<string, unknown>): CosmicObject {
  return {
    id: 'cgm-test',
    name: 'Test Halo',
    scale: 'CGM',
    suite: 'TNG50-1',
    redshift: 0.2,
    massLabel: 'M* = 10^10.0 Msun',
    mstar: 1e10,
    m200c: 1e12,
    boxSize: 200,
    unit: 'kpc',
    cells: 64,
    ...overrides,
  } as CosmicObject;
}

function makeDispatcherHost(
  catalogEntries: Array<Record<string, unknown>> = [],
): AskAgentDispatcherHost {
  return {
    spectra: {
      el: {} as HTMLElement,
      getActiveSpectra: () => [],
      getActiveAnalysisCatalogEntries: () => catalogEntries,
    },
    viewport: { setCameraPreset: () => {} },
    getActiveRightTab: () => 'spectra',
    setActiveRightTab: () => {},
    jumpToScale: () => {},
    showToast: () => {},
    openSpectrumExplainer: () => {},
    openDiskIsmLab: () => {},
    openMultiMessenger: () => {},
    openMorphEnv: () => {},
    openIfuViewer: () => {},
    openShocksCavities: () => {},
    openRadioObservatory: () => {},
    openTimeSeries: () => {},
    openFigureComposer: () => {},
    openLensingPhaseSpace: () => {},
    openVoigtLab: () => {},
    openJwstAlma: () => {},
    openCosmicRays: () => {},
    openMultiSimCompare: () => {},
    openRemoteCompute: () => {},
    openUniversalImporter: () => {},
    openVoInterop: () => {},
    openSettingsModal: () => {},
    openScalingExplorer: () => {},
    openMergerHistory: () => {},
    toggleNotebookConsole: () => {},
    openStarforgeGmc: () => {},
    openMlPhaseSpace: () => {},
  } as unknown as AskAgentDispatcherHost;
}

describe('R8 catalog & search helpers hardening', () => {
  afterEach(() => {
    resetToolkitRegistry();
  });

  describe('objectFilter', () => {
    it('deduplicates non-empty duplicate IDs (first wins), keeps blank-ID rows distinct, and ignores blank IDs in favorites', () => {
      const first = makeObject({ id: 'dup-1', name: 'First Override', mstar: 5e10 });
      const second = makeObject({ id: 'dup-1', name: 'Second Duplicate', mstar: 1e10 });
      const paddedDup = makeObject({ id: '  dup-1  ', name: 'Whitespace Dup', mstar: 2e10 });
      const blankA = makeObject({ id: '', name: 'Blank A', mstar: 3e10 });
      const blankB = makeObject({ id: undefined as unknown as string, name: 'Blank B', mstar: 4e10 });

      const view = resolvePickerView(
        [null as unknown as CosmicObject, first, second, paddedDup, blankA, blankB],
        {
          scale: 'CGM',
          suiteFilter: 'ALL',
          searchQuery: '',
          massBand: 'ALL',
          sortBy: 'default',
          favorites: new Set(['dup-1', '', '   ']),
        },
      );

      assert.deepEqual(
        view.objects.map((o) => o.name),
        ['First Override', 'Blank A', 'Blank B'],
      );
      assert.equal(view.savedCount, 1);
    });

    it('handles null criteria, non-string scale, and extreme finite mass/redshift sorting without overflow', () => {
      const nullCriteria = resolvePickerView([makeObject({ id: 'a' })], null as unknown as ObjectFilterCriteria);
      assert.deepEqual(nullCriteria.objects, []);

      const maxObj = makeObject({ id: 'max', mstar: Number.MAX_VALUE, redshift: Number.MAX_VALUE });
      const negObj = makeObject({ id: 'neg', mstar: -Number.MAX_VALUE, redshift: -Number.MAX_VALUE });
      const nanObj = makeObject({
        id: 'nan',
        mstar: Number.NaN,
        m200c: Number.NaN,
        redshift: Number.NaN,
      });
      const infObj = makeObject({
        id: 'inf',
        mstar: Number.POSITIVE_INFINITY,
        m200c: Number.POSITIVE_INFINITY,
        redshift: Number.POSITIVE_INFINITY,
      });
      const badScale = makeObject({ id: 'bad-scale', scale: 123 as unknown as CosmicObject['scale'] });

      const massDesc = filterCatalogObjects([badScale, nanObj, negObj, infObj, maxObj], {
        scale: 'CGM',
        suiteFilter: 'ALL',
        searchQuery: '',
        massBand: 'ALL',
        sortBy: 'mass-desc',
      });
      assert.deepEqual(massDesc.slice(0, 2).map((o) => o.id), ['max', 'neg']);
      assert.deepEqual(massDesc.slice(2).map((o) => o.id).sort(), ['inf', 'nan']);

      const massAsc = filterCatalogObjects([nanObj, maxObj, infObj, negObj], {
        scale: 'CGM',
        suiteFilter: 'ALL',
        searchQuery: '',
        massBand: 'ALL',
        sortBy: 'mass-asc',
      });
      assert.deepEqual(massAsc.slice(0, 2).map((o) => o.id), ['neg', 'max']);

      const zDesc = filterCatalogObjects([negObj, nanObj, maxObj, infObj], {
        scale: 'CGM',
        suiteFilter: 'ALL',
        searchQuery: '',
        massBand: 'ALL',
        sortBy: 'redshift-desc',
      });
      assert.equal(zDesc[0].id, 'max');
      assert.equal(zDesc[zDesc.length - 1].id, 'neg');
    });
  });

  describe('toolkitRegistry', () => {
    it('hardens filterToolkitSpecs against duplicate IDs, null/malformed specs, and non-string/regex-metachar queries', () => {
      assert.ok(getToolkitRegistry().length > 0);
      const ids = new Set<string>();
      for (const spec of getToolkitRegistry()) {
        assert.ok(typeof spec.id === 'string' && spec.id.trim().length > 0);
        assert.ok(!ids.has(spec.id), `duplicate toolkit id: ${spec.id}`);
        ids.add(spec.id);
      }

      const customSpecs = [
        null as unknown as ExternalToolkitSpec,
        {
          id: 'Custom-One',
          name: 'Alpha (a+b?c*d)',
          domain: 'spectroscopy',
          domainLabel: null,
          summary: 'Literal [tag] ^10$',
          nativeEngineLabel: undefined,
          externalCodeName: 42,
          canonicalDeckFilename: {},
          keywords: ['voigt', null, 99, 'cos|stis'],
        } as unknown as ExternalToolkitSpec,
        {
          id: 'custom-one',
          name: 'Duplicate Should Drop',
          domain: 'spectroscopy',
          keywords: ['voigt'],
        } as unknown as ExternalToolkitSpec,
        {
          id: undefined,
          name: 'Missing ID Kept',
          domain: 'spectroscopy',
          keywords: 'not-an-array',
        } as unknown as ExternalToolkitSpec,
        {
          id: '',
          name: 'Blank ID Kept',
          domain: 'spectroscopy',
          keywords: ['alpha'],
        } as unknown as ExternalToolkitSpec,
      ];

      assert.equal(filterToolkitSpecs(null as unknown as string, 'all', null as unknown as ExternalToolkitSpec[]).length, 0);
      const allClean = filterToolkitSpecs(undefined as unknown as string, 'all', customSpecs);
      assert.deepEqual(
        allClean.map((s) => s.name),
        ['Alpha (a+b?c*d)', 'Missing ID Kept', 'Blank ID Kept'],
      );

      assert.deepEqual(
        filterToolkitSpecs('[tag] (a+b?c*d) cos|stis ^10$', 'all', customSpecs).map((s) => s.id),
        ['Custom-One'],
      );
      for (const q of REGEX_META_QUERIES) {
        assert.deepEqual(filterToolkitSpecs(q, 'all', getToolkitRegistry()), []);
      }

      assert.throws(() => registerToolkitSpec(null as unknown as ExternalToolkitSpec), /Invalid toolkit spec/);
      assert.throws(() => registerToolkitSpec({ id: 123 } as unknown as ExternalToolkitSpec), /Invalid toolkit spec/);
      assert.equal(unregisterToolkitSpec(null as unknown as string), false);
      assert.equal(unregisterToolkitSpec('   '), false);
    });
  });

  describe('labsHubCatalog', () => {
    it('has unique non-empty IDs and hardens filterLabsHubEntries against malformed entries and regex queries', () => {
      const seen = new Set<string>();
      for (const entry of LABS_HUB_CATALOG) {
        assert.ok(typeof entry.id === 'string' && entry.id.trim().length > 0);
        assert.ok(!seen.has(entry.id), `duplicate labs hub id: ${entry.id}`);
        seen.add(entry.id);
      }

      const customEntries = [
        null as unknown as LabHubEntry,
        {
          id: 'lab-1',
          actionKey: 'onOpenVoigtLab',
          title: 'First (a+b?c*d)',
          description: 'Matches [bracket] & |pipe|',
          category: 'cgm-spectroscopy',
          icon: 'search',
          keywords: ['foo\\bar', null, 123],
        } as unknown as LabHubEntry,
        {
          id: 'lab-1',
          actionKey: 'onOpenVoigtLab',
          title: 'Duplicate Dropped',
          description: 'Should not appear',
          category: 'cgm-spectroscopy',
          icon: 'search',
          keywords: ['foo\\bar'],
        } as unknown as LabHubEntry,
        {
          id: '',
          actionKey: 'onOpenVoigtLab',
          title: null,
          description: undefined,
          category: 'cgm-spectroscopy',
          icon: 'search',
          keywords: 'not-an-array',
        } as unknown as LabHubEntry,
      ];

      assert.deepEqual(filterLabsHubEntries(null as unknown as LabHubEntry[], 'all', ''), []);
      assert.equal(
        filterLabsHubEntries(customEntries, 'all', null as unknown as string).length,
        2,
      );
      assert.equal(
        filterLabsHubEntries(customEntries, 'all', '   \t  ').length,
        2,
      );
      assert.deepEqual(
        filterLabsHubEntries(customEntries, 'cgm-spectroscopy', '[bracket] foo\\bar |pipe|').map((e) => e.id),
        ['lab-1'],
      );
      assert.deepEqual(
        filterLabsHubEntries(customEntries, 'bad-category' as LabsHubCategoryId, ''),
        [],
      );
      for (const q of REGEX_META_QUERIES) {
        assert.deepEqual(filterLabsHubEntries(LABS_HUB_CATALOG, 'all', q), []);
      }
    });
  });

  describe('literatureTables', () => {
    it('hardens curated table lookup/filter against malformed filters, non-string queries, and regex metacharacters', () => {
      const all = getCuratedLiteratureTables();
      assert.ok(all.length > 0);
      assert.equal(getCuratedLiteratureTableById(null as unknown as string), undefined);
      assert.equal(getCuratedLiteratureTableById(''), undefined);

      assert.equal(filterCuratedLiteratureTables(null as unknown as { query?: string }).length, all.length);
      assert.equal(filterCuratedLiteratureTables({ query: 123 as unknown as string }).length, all.length);
      assert.equal(filterCuratedLiteratureTables({ query: '   ' }).length, all.length);
      assert.equal(filterCuratedLiteratureTables({ regime: 'UNKNOWN' as LiteratureRegime }).length, 0);
      for (const q of REGEX_META_QUERIES) {
        assert.equal(filterCuratedLiteratureTables({ query: q }).length, 0);
      }
    });
  });

  describe('literatureRegistry', () => {
    it('hardens lookup, URL builders, prototype keys, and BibTeX bundling against null/malformed inputs', () => {
      assert.ok(LITERATURE_REGISTRY.length > 0);
      assert.equal(isValidAdsBibcode(null as unknown as string), false);
      assert.equal(isValidAdsBibcode(12345 as unknown as string), false);
      assert.throws(() => buildAdsAbstractUrl(null as unknown as string), /Invalid NASA ADS bibcode/);
      assert.throws(() => buildLodestoneUrl(null as unknown as string), /Invalid Lodestone reference slug/);
      assert.equal(getLiteratureById(null as unknown as string), undefined);

      assert.deepEqual(resolveCitation(null as unknown as string), []);
      assert.deepEqual(resolveCitation('   '), []);
      assert.deepEqual(resolveCitation('constructor'), []);
      assert.deepEqual(resolveCitation('toString'), []);
      assert.deepEqual(resolveCitation('__proto__'), []);
      for (const q of REGEX_META_QUERIES) {
        assert.deepEqual(resolveCitation(q), []);
      }

      assert.deepEqual(getCitationsForTopics(null as unknown as string[]), []);
      assert.deepEqual(getCitationsForTopics([null as unknown as string, '', '   ']), []);

      assert.equal(formatBibtexBundle(null as unknown as LiteratureEntry[]), '');
      assert.equal(
        formatBibtexBundle([
          null as unknown as LiteratureEntry,
          { bibtexKey: '', bibtex: '@ARTICLE{x}' } as LiteratureEntry,
          { bibtexKey: 'k', bibtex: '   ' } as LiteratureEntry,
        ]),
        '',
      );

      const bib = buildContextCitationsBibtex({
        suite: 42 as unknown as string,
        scale: null as unknown as string,
        ions: [null as unknown as string, 'OVI'],
      });
      assert.ok(bib.includes('@ARTICLE{Morton2003,'));
    });
  });

  describe('askAgentDispatcher catalog search & numeric sorting', () => {
    it('deduplicates snapshot/catalog IDs, handles null metadata, and sorts NaN/Inf/missing values last in both directions', async () => {
      const prevSnaps = store.get().nativeSnapshots;
      try {
        const overrideSnap = makeObject({
          id: 'cgm-dup-test',
          name: 'Local Override',
          suite: 'LocalSuite',
          mstar: 10.5,
          m200c: Number.NaN,
          sfr: Number.POSITIVE_INFINITY,
        });
        const dupSnap = makeObject({
          id: 'cgm-dup-test',
          name: 'Duplicate Snapshot Dropped',
          suite: 'LocalSuite',
          mstar: 9.0,
        });
        const lowSnap = makeObject({
          id: 'cgm-low-test',
          name: 'LocalSuite Low',
          suite: 'LocalSuite',
          mstar: 8.5,
        });
        const nanSnap = makeObject({
          id: 'cgm-nan-test',
          name: 'LocalSuite NaN',
          suite: 'LocalSuite',
          mstar: Number.NaN,
        });
        const nullMetaSnap = {
          id: null,
          name: null,
          suite: 'LocalSuite',
          scale: 'CGM',
          redshift: 0,
          massLabel: '',
          mstar: undefined,
          boxSize: 100,
          unit: 'kpc',
          cells: 32,
        } as unknown as CosmicObject;

        store.patch({
          nativeSnapshots: [
            null as unknown as CosmicObject,
            overrideSnap,
            dupSnap,
            lowSnap,
            nanSnap,
            nullMetaSnap,
          ],
        });

        const { handleAskToolCall } = createAskAgentHandlers(makeDispatcherHost());
        const ascRes = await handleAskToolCall('list_galaxies', {
          sim: 'LocalSuite',
          sort: 'Mstar',
          order: 'asc',
          limit: 10,
        });
        assert.equal(ascRes.ok, true);
        assert.equal(ascRes.total_matched, 4);
        const ascIds = (ascRes.galaxies as Array<{ id: string | null }>).map((g) => g.id);
        assert.deepEqual(ascIds.slice(0, 2), ['cgm-low-test', 'cgm-dup-test']);
        assert.deepEqual(ascIds.slice(2), ['cgm-nan-test', null]);

        const descRes = await handleAskToolCall('list_galaxies', {
          sim: 'LocalSuite',
          sort: 'Mstar',
          order: 'desc',
          limit: 10,
        });
        const descIds = (descRes.galaxies as Array<{ id: string | null }>).map((g) => g.id);
        assert.deepEqual(descIds.slice(0, 2), ['cgm-dup-test', 'cgm-low-test']);
        assert.deepEqual(descIds.slice(2), ['cgm-nan-test', null]);

        const idSortRes = await handleAskToolCall('list_galaxies', {
          sim: 'LocalSuite',
          sort: 'id',
          order: 'asc',
          limit: 10,
        });
        assert.equal(idSortRes.ok, true);

        const selRes = await handleAskToolCall('select_galaxy', { id: 'cgm-dup-test' });
        assert.equal(selRes.ok, true);
        assert.equal((selRes.galaxy as { name: string }).name, 'Local Override');

        const regexMiss = await handleAskToolCall('list_galaxies', {
          sim: 'LocalSuite',
          query: '.*',
          limit: 10,
        });
        assert.equal(regexMiss.total_matched, 0);
      } finally {
        store.patch({ nativeSnapshots: prevSnaps });
      }
    });

    it('hardens search_sightlines against null rows, non-string orientation, and NaN/Inf/missing sort keys', async () => {
      const host = makeDispatcherHost([
        null as unknown as Record<string, unknown>,
        { id: 's-nan', b_kpc: Number.NaN, orientation: 42, logN: { OVI: Number.NaN }, n_fit: { OVI: Number.NaN } },
        { id: 's-inf', b_kpc: Number.POSITIVE_INFINITY, orientation: 'face-on', logN: { OVI: Number.POSITIVE_INFINITY } },
        { id: 's-miss', b_kpc: 50, orientation: null },
        { id: 's-lo', b_kpc: 20, orientation: 'edge-on', logN: { OVI: 13.5 }, n_fit: { OVI: 1 } },
        { id: 's-hi', b_kpc: 80, orientation: 'face-on', logN: { OVI: 14.8 }, n_fit: { OVI: 3 } },
      ]);
      const { handleAskToolCall } = createAskAgentHandlers(host);

      const byB = await handleAskToolCall('search_sightlines', { query: { ion: 'OVI', sort: 'b_kpc' } });
      assert.equal(byB.ok, true);
      assert.deepEqual(
        (byB.matches as Array<{ id: string }>).map((m) => m.id),
        ['s-lo', 's-miss', 's-hi', 's-nan', 's-inf'],
      );

      const byLogN = await handleAskToolCall('search_sightlines', { query: { ion: 'OVI', sort: 'score' } });
      assert.equal(byLogN.ok, true);
      assert.deepEqual(
        (byLogN.matches as Array<{ id: string }>).map((m) => m.id),
        ['s-hi', 's-lo', 's-nan', 's-inf', 's-miss'],
      );

      const byN = await handleAskToolCall('search_sightlines', { query: { ion: 'OVI', sort: 'n' } });
      assert.equal(byN.ok, true);
      assert.deepEqual(
        (byN.matches as Array<{ id: string }>).map((m) => m.id),
        ['s-hi', 's-lo'],
      );
      assert.equal((byN.matches as Array<{ n_comp: number }>)[0].n_comp, 3);

      const ranged = await handleAskToolCall('search_sightlines', {
        query: { ion: 'OVI', b_kpc: [0, 100], sort: 'b_kpc' },
      });
      assert.deepEqual(
        (ranged.matches as Array<{ id: string }>).map((m) => m.id),
        ['s-lo', 's-miss', 's-hi'],
      );
    });
  });
});
