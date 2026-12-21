import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import type { CosmicObject } from '../../types';
import {
  SAVED_SUITE_FILTER,
  canonicalSuiteKey,
  collectSuiteKeys,
  filterCatalogObjects,
  formatObjectOptionLabel,
  getMassBandOptions,
  massBandThresholds,
  matchesMassBand,
  matchesRedshiftBand,
  objectLogMass,
  objectMassMetric,
  resolvePickerView,
  shortSuiteLabel,
  type MassBandId,
  type RedshiftBandId,
} from '../objectFilter';
import type { ScaleId } from '../../types';

const SAMPLE_OBJECTS: CosmicObject[] = [
  {
    id: 'cgm-tng-dwarf',
    name: 'TNG50 Dwarf 101',
    scale: 'CGM',
    suite: 'TNG50-1',
    redshift: 0.0,
    massLabel: 'M* = 10^8.9 Msun',
    mstar: 8e8,
    m200c: 5e10,
    boxSize: 200,
    unit: 'kpc',
    cells: 64,
  },
  {
    id: 'cgm-tng-mw',
    name: 'TNG50 Milky Way 476266',
    scale: 'CGM',
    suite: 'TNG50-1',
    redshift: 0.0,
    massLabel: 'M* = 10^10.6 Msun',
    mstar: 4e10,
    m200c: 1.2e12,
    boxSize: 400,
    unit: 'kpc',
    cells: 128,
  },
  {
    id: 'cgm-fire-massive',
    name: 'FIRE-2 Massive m13',
    scale: 'CGM',
    suite: 'FIRE-2',
    redshift: 0.5,
    massLabel: 'M* = 10^11.3 Msun',
    mstar: 2e11,
    m200c: 8e12,
    boxSize: 500,
    unit: 'kpc',
    cells: 128,
  },
  {
    id: 'cgm-camels-hz',
    name: 'CAMELS High-z Halo',
    scale: 'CGM',
    suite: 'CAMELS-IllustrisTNG',
    redshift: 2.0,
    massLabel: 'M* = 10^10.1 Msun',
    mstar: 1.2e10,
    m200c: 4e11,
    boxSize: 300,
    unit: 'kpc',
    cells: 64,
  },
  {
    id: 'icm-group',
    name: 'TNG-Cluster Group 12',
    scale: 'ICM',
    suite: 'TNG-Cluster',
    redshift: 0.0,
    massLabel: 'M200c = 10^13.8 Msun',
    mstar: 3e11,
    m200c: 6.3e13,
    boxSize: 3,
    unit: 'Mpc',
    cells: 128,
  },
  {
    id: 'icm-rich',
    name: 'TNG-Cluster Coma 0',
    scale: 'ICM',
    suite: 'TNG-Cluster',
    redshift: 0.2,
    massLabel: 'M200c = 10^15.1 Msun',
    mstar: 2e12,
    m200c: 1.3e15,
    boxSize: 5,
    unit: 'Mpc',
    cells: 256,
  },
];

describe('objectFilter parameter-based catalog selection', () => {
  it('preserves all objects in the active scale when no filters are active', () => {
    const cgm = filterCatalogObjects(SAMPLE_OBJECTS, {
      scale: 'CGM',
      suiteFilter: 'ALL',
      searchQuery: '',
      massBand: 'ALL',
      sortBy: 'default',
    });
    assert.equal(cgm.length, 4);
    assert.deepEqual(
      cgm.map((o) => o.id),
      ['cgm-tng-dwarf', 'cgm-tng-mw', 'cgm-fire-massive', 'cgm-camels-hz'],
    );
  });

  it('filters by simulation suite including CAMELS prefix grouping', () => {
    const tng = filterCatalogObjects(SAMPLE_OBJECTS, {
      scale: 'CGM',
      suiteFilter: 'TNG50-1',
      searchQuery: '',
      massBand: 'ALL',
      sortBy: 'default',
    });
    assert.deepEqual(
      tng.map((o) => o.id),
      ['cgm-tng-dwarf', 'cgm-tng-mw'],
    );

    const camels = filterCatalogObjects(SAMPLE_OBJECTS, {
      scale: 'CGM',
      suiteFilter: 'CAMELS',
      searchQuery: '',
      massBand: 'ALL',
      sortBy: 'default',
    });
    assert.deepEqual(
      camels.map((o) => o.id),
      ['cgm-camels-hz'],
    );
  });

  it('applies scale-aware mass bands for CGM (M*) and ICM (M200c)', () => {
    assert.equal(objectMassMetric(SAMPLE_OBJECTS[4]), 6.3e13);
    assert.equal(matchesMassBand(SAMPLE_OBJECTS[0], 'low'), true);
    assert.equal(matchesMassBand(SAMPLE_OBJECTS[1], 'mid'), true);
    assert.equal(matchesMassBand(SAMPLE_OBJECTS[2], 'high'), true);
    assert.equal(matchesMassBand(SAMPLE_OBJECTS[4], 'low'), true);
    assert.equal(matchesMassBand(SAMPLE_OBJECTS[5], 'high'), true);

    const midCgm = filterCatalogObjects(SAMPLE_OBJECTS, {
      scale: 'CGM',
      suiteFilter: 'ALL',
      searchQuery: '',
      massBand: 'mid',
      sortBy: 'default',
    });
    assert.deepEqual(
      midCgm.map((o) => o.id),
      ['cgm-tng-mw', 'cgm-camels-hz'],
    );
  });

  it('supports redshift bands and sorting by mass, redshift, and name', () => {
    assert.equal(matchesRedshiftBand(SAMPLE_OBJECTS[0], 'z0'), true);
    assert.equal(matchesRedshiftBand(SAMPLE_OBJECTS[2], 'mid-z'), true);
    assert.equal(matchesRedshiftBand(SAMPLE_OBJECTS[3], 'high-z'), true);

    const byMassDesc = filterCatalogObjects(SAMPLE_OBJECTS, {
      scale: 'CGM',
      suiteFilter: 'ALL',
      searchQuery: '',
      massBand: 'ALL',
      sortBy: 'mass-desc',
    });
    assert.deepEqual(
      byMassDesc.map((o) => o.id),
      ['cgm-fire-massive', 'cgm-tng-mw', 'cgm-camels-hz', 'cgm-tng-dwarf'],
    );

    const byMassAsc = filterCatalogObjects(SAMPLE_OBJECTS, {
      scale: 'CGM',
      suiteFilter: 'ALL',
      searchQuery: '',
      massBand: 'ALL',
      sortBy: 'mass-asc',
    });
    assert.deepEqual(
      byMassAsc.map((o) => o.id),
      ['cgm-tng-dwarf', 'cgm-camels-hz', 'cgm-tng-mw', 'cgm-fire-massive'],
    );

    const byRedshift = filterCatalogObjects(SAMPLE_OBJECTS, {
      scale: 'CGM',
      suiteFilter: 'ALL',
      searchQuery: '',
      massBand: 'ALL',
      sortBy: 'redshift-desc',
    });
    assert.equal(byRedshift[0].id, 'cgm-camels-hz');
    assert.equal(byRedshift[1].id, 'cgm-fire-massive');

    const byName = filterCatalogObjects(SAMPLE_OBJECTS, {
      scale: 'CGM',
      suiteFilter: 'ALL',
      searchQuery: '',
      massBand: 'ALL',
      sortBy: 'name-asc',
    });
    assert.equal(byName[0].id, 'cgm-camels-hz');
  });

  it('supports cross-scale saved favorites mode and search query filtering', () => {
    const favorites = new Set(['cgm-tng-mw', 'icm-rich']);
    const saved = filterCatalogObjects(SAMPLE_OBJECTS, {
      scale: 'CGM',
      suiteFilter: SAVED_SUITE_FILTER,
      searchQuery: 'icm',
      massBand: 'ALL',
      sortBy: 'default',
      favorites,
    });
    assert.deepEqual(
      saved.map((o) => o.id),
      ['icm-rich'],
    );
  });

  it('collects suite keys sorted by descending count and formats clean option labels', () => {
    const keys = collectSuiteKeys(SAMPLE_OBJECTS.filter((o) => o.scale === 'CGM'));
    assert.deepEqual(keys, ['TNG50-1', 'CAMELS', 'FIRE-2']);
    assert.equal(shortSuiteLabel('CAMELS-IllustrisTNG'), 'CAMELS');

    const label = formatObjectOptionLabel(SAMPLE_OBJECTS[1], false);
    assert.equal(label, 'TNG50 Milky Way 476266 (TNG50-1, z=0.0)');
    assert.ok(!/[\u00b7\u2022]/.test(label), 'option label must not use dot separators');

    for (const scale of ['ISM', 'CGM', 'ICM', 'IGM'] as const) {
      const opts = getMassBandOptions(scale);
      assert.equal(opts.length, scale === 'CGM' || scale === 'ICM' ? 4 : 1);
      for (const opt of opts) {
        assert.ok(!/[\u00b7\u2022]/.test(opt.label), `mass option ${opt.label} must not use dot separators`);
      }
    }
  });

  it('enforces full-scroll 3D controls drawer and zero dot separators in touched UI files', () => {
    const u3d = readFileSync(resolve(process.cwd(), '..', 'portals/unified3d/index.html'), 'utf8');
    assert.ok(u3d.includes('id="v3d-controls-scroll" class="drawer-scroll-body"'));
    assert.ok(u3d.includes('overscroll-behavior: contain;'));
    assert.ok(!/[\u00b7\u2022]/.test(u3d));

    const rail = readFileSync(resolve(process.cwd(), 'src/components/ScaleRail.ts'), 'utf8');
    assert.ok(!/[\u00b7\u2022]/.test(rail));
    assert.ok(rail.includes('data-slot="object-select"'));
    assert.ok(rail.includes('data-slot="active-card"'));
    assert.ok(rail.includes('class="rail-quick-shortcuts"'));
    assert.ok(!rail.includes('data-slot="atlas-title"'));
    assert.ok(!rail.includes('class="rail-explore-panel"'));
  });

  it('hardens empty catalog, whitespace/regex-metachar queries, missing/null fields, and invalid enums', () => {
    // Empty catalog
    const emptyView = resolvePickerView([], {
      scale: 'CGM',
      suiteFilter: 'ALL',
      searchQuery: '',
      massBand: 'ALL',
      sortBy: 'mass-desc',
    });
    assert.deepEqual(emptyView.objects, []);
    assert.equal(emptyView.savedCount, 0);
    assert.equal(emptyView.rules.redshiftSort.enabled, false);
    assert.equal(emptyView.rules.savedToggle.enabled, false);
    assert.equal(emptyView.rules.massSort.enabled, true);
    assert.equal(emptyView.sortBy, 'mass-desc');
    const emptyRedshiftView = resolvePickerView([], {
      scale: 'CGM',
      suiteFilter: 'ALL',
      searchQuery: '',
      massBand: 'ALL',
      sortBy: 'redshift-desc',
    });
    assert.equal(emptyRedshiftView.sortBy, 'default');

    // Empty / whitespace / runtime null searchQuery preserves all objects in scale
    for (const q of ['', '   \t\n  ', null as unknown as string, undefined as unknown as string]) {
      const res = filterCatalogObjects(SAMPLE_OBJECTS, {
        scale: 'CGM',
        suiteFilter: 'ALL',
        searchQuery: q,
        massBand: 'ALL',
        sortBy: 'default',
      });
      assert.equal(res.length, 4);
    }

    // Regex metacharacters match literally without throwing or compiling RegExp
    const metaObj: CosmicObject = {
      id: 'cgm-meta[1]',
      name: 'Halo (a+b?c*d)',
      scale: 'CGM',
      suite: 'Suite|X\\Y',
      redshift: 0.4,
      massLabel: 'M* = 10^10.5 Msun',
      mstar: 3e10,
      boxSize: 200,
      unit: 'kpc',
      cells: 64,
    };
    for (const literalQuery of ['[1]', '(a+b?c*d)', 'Suite|X\\Y', '10^10.5']) {
      const hit = filterCatalogObjects([...SAMPLE_OBJECTS, metaObj], {
        scale: 'CGM',
        suiteFilter: 'ALL',
        searchQuery: literalQuery,
        massBand: 'ALL',
        sortBy: 'default',
      });
      assert.deepEqual(
        hit.map((o) => o.id),
        ['cgm-meta[1]'],
        `literal query ${literalQuery} must match only metaObj`,
      );
    }
    for (const regexQuery of ['.*', '^TNG', 'CGM$', 'TNG(50|100)']) {
      const miss = filterCatalogObjects([...SAMPLE_OBJECTS, metaObj], {
        scale: 'CGM',
        suiteFilter: 'ALL',
        searchQuery: regexQuery,
        massBand: 'ALL',
        sortBy: 'default',
      });
      assert.deepEqual(miss, [], `regex pattern ${regexQuery} must not act as regex`);
    }

    // Missing/null fields and sparse/nullish array entries never throw
    const malformed = {
      id: undefined,
      name: null,
      scale: 'CGM',
      suite: undefined,
      redshift: Number.NaN,
      massLabel: null,
      mstar: Number.NaN,
      m200c: 1e11,
      boxSize: 100,
      unit: 'kpc',
      cells: 32,
    } as unknown as CosmicObject;
    const infMass = {
      id: 'cgm-inf',
      name: 'Infinite Mass',
      scale: 'CGM',
      suite: 'TNG50-1',
      redshift: Number.POSITIVE_INFINITY,
      massLabel: 'bad',
      mstar: Number.POSITIVE_INFINITY,
      m200c: Number.NEGATIVE_INFINITY,
      boxSize: 100,
      unit: 'kpc',
      cells: 32,
    } as CosmicObject;
    const strMass = {
      id: 'cgm-str',
      name: 'String Mass',
      scale: 'CGM',
      suite: 'TNG50-1',
      redshift: -0,
      massLabel: '',
      mstar: '1e10',
      boxSize: 100,
      unit: 'kpc',
      cells: 32,
    } as unknown as CosmicObject;

    assert.equal(objectMassMetric(malformed), 1e11);
    assert.ok(Number.isNaN(objectMassMetric(infMass)));
    assert.ok(Number.isNaN(objectMassMetric(strMass)));
    assert.ok(Number.isNaN(objectMassMetric(null as unknown as CosmicObject)));
    assert.ok(Number.isNaN(objectLogMass({ ...infMass, mstar: 0, m200c: undefined })));
    assert.ok(Number.isNaN(objectLogMass({ ...infMass, mstar: -1e10, m200c: undefined })));
    assert.ok(Number.isFinite(objectLogMass({ ...infMass, mstar: Number.MIN_VALUE, m200c: undefined })));
    assert.ok(Number.isFinite(objectLogMass({ ...infMass, mstar: Number.MAX_VALUE, m200c: undefined })));

    const icmFallback = {
      ...SAMPLE_OBJECTS[4],
      m200c: Number.NaN,
      mstar: 3e11,
    };
    assert.equal(objectMassMetric(icmFallback), 3e11);

    const mixedPool = [null as unknown as CosmicObject, malformed, infMass, strMass, SAMPLE_OBJECTS[0]];
    const desc = resolvePickerView(mixedPool, {
      scale: 'CGM',
      suiteFilter: null as unknown as string,
      searchQuery: '  dwarf  ',
      massBand: undefined as unknown as MassBandId,
      sortBy: 'mass-desc',
    });
    assert.deepEqual(desc.objects.map((o) => o.id), ['cgm-tng-dwarf']);

    const sortedDesc = filterCatalogObjects(mixedPool, {
      scale: 'CGM',
      suiteFilter: 'ALL',
      searchQuery: '',
      massBand: 'ALL',
      sortBy: 'mass-desc',
    });
    assert.equal(sortedDesc[0], malformed);
    assert.equal(sortedDesc[1].id, 'cgm-tng-dwarf');
    // Non-finite masses (Infinity / non-number) must sort last in both directions
    assert.ok(['cgm-inf', 'cgm-str'].includes(sortedDesc[2].id));
    assert.ok(['cgm-inf', 'cgm-str'].includes(sortedDesc[3].id));

    const sortedAsc = filterCatalogObjects(mixedPool, {
      scale: 'CGM',
      suiteFilter: 'ALL',
      searchQuery: '',
      massBand: 'ALL',
      sortBy: 'mass-asc',
    });
    assert.equal(sortedAsc[0].id, 'cgm-tng-dwarf');
    assert.equal(sortedAsc[1], malformed);

    const sortedByName = filterCatalogObjects(mixedPool, {
      scale: 'CGM',
      suiteFilter: 'ALL',
      searchQuery: '',
      massBand: 'ALL',
      sortBy: 'name-asc',
    });
    assert.equal(sortedByName.length, 4);

    // Suite key collection ignores null entries and blank/missing suites
    assert.deepEqual(
      collectSuiteKeys([null as unknown as CosmicObject, malformed, { ...malformed, suite: '   ' }, SAMPLE_OBJECTS[0]]),
      ['TNG50-1'],
    );
    assert.equal(canonicalSuiteKey(undefined as unknown as string), '');
    assert.equal(shortSuiteLabel(null as unknown as string), '');
    assert.equal(shortSuiteLabel('123456789012345678'), '123456789012345678');
    assert.equal(shortSuiteLabel('1234567890123456789'), '12345678901234567…');

    // Unknown runtime bands and scales fail closed instead of falling through to high/high-z
    assert.equal(matchesMassBand(SAMPLE_OBJECTS[2], 'bogus' as MassBandId), false);
    assert.equal(matchesRedshiftBand(SAMPLE_OBJECTS[3], 'bogus' as RedshiftBandId), false);
    assert.equal(matchesMassBand(null as unknown as CosmicObject, 'high'), false);
    assert.equal(matchesRedshiftBand(null as unknown as CosmicObject, 'z0'), false);
    const unknownScaleThresh = massBandThresholds('UNKNOWN' as ScaleId);
    assert.ok(Number.isNaN(unknownScaleThresh.lowMax));
    assert.ok(Number.isNaN(unknownScaleThresh.midMax));
    assert.deepEqual(getMassBandOptions('UNKNOWN' as ScaleId), [{ id: 'ALL', label: 'All Masses' }]);

    // formatObjectOptionLabel handles null, missing fields, -0, and non-finite redshift cleanly
    assert.equal(formatObjectOptionLabel(null as unknown as CosmicObject), '');
    assert.equal(formatObjectOptionLabel(malformed, true), '[CGM] (z=0.0)');
    assert.equal(formatObjectOptionLabel(strMass, false), 'String Mass (TNG50-1, z=0.0)');
    assert.equal(formatObjectOptionLabel(infMass, false), 'Infinite Mass (TNG50-1, z=0.0)');
  });
});
