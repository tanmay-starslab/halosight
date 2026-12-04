import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import type { CosmicObject } from '../../types';
import {
  SAVED_SUITE_FILTER,
  collectSuiteKeys,
  filterCatalogObjects,
  formatObjectOptionLabel,
  getMassBandOptions,
  matchesMassBand,
  matchesRedshiftBand,
  objectMassMetric,
  shortSuiteLabel,
} from '../objectFilter';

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
});
