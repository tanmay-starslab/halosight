import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CosmicObject, ScaleId } from '../../types';
import {
  SAVED_SUITE_FILTER,
  effectiveSort,
  filterCatalogObjects,
  getMassBandOptions,
  matchesMassBand,
  objectMassMetric,
  pickerControlRules,
  resolvePickerView,
  scaleHasMass,
} from '../objectFilter';
import { store } from '../../state/store';

function obj(id: string, scale: ScaleId, extra: Partial<CosmicObject> = {}): CosmicObject {
  return {
    id,
    name: id,
    scale,
    suite: 'S',
    redshift: 0,
    massLabel: '',
    boxSize: 100,
    unit: 'kpc',
    cells: 64,
    ...extra,
  };
}

const CGM_DWARF = obj('cgm-dwarf', 'CGM', { mstar: 1e9, m200c: 1e11 });
const CGM_MW = obj('cgm-mw', 'CGM', { mstar: 5e10, m200c: 1e12 });
// log M200c = 12.74: a group that the CGM 'low' band (log M* < 9.5) must never claim in Saved mode.
const ICM_GROUP = obj('icm-group', 'ICM', { mstar: 3e11, m200c: 5.5e12 });
const IGM_BOX = obj('igm-box', 'IGM', { mstar: 5e12, m200c: 2e13, massLabel: 'L = 25 Mpc' });
const ISM_BOX = obj('ism-box', 'ISM', { mstar: 1e4, m200c: 1e4, massLabel: 'L = 20 pc' });
const LOCAL = obj('native-snap', 'CGM', { boxSize: 320, massLabel: 'Local Simulation' });
const ALL = [CGM_DWARF, CGM_MW, ICM_GROUP, IGM_BOX, ISM_BOX, LOCAL];

const base = { suiteFilter: 'ALL', searchQuery: '', massBand: 'ALL' as const, sortBy: 'default' as const };

describe('picker control rule table', () => {
  it('mass filter and mass sort apply to CGM and ICM only, never in Saved', () => {
    for (const scale of ['CGM', 'ICM', 'IGM', 'ISM'] as const) {
      for (const isSavedMode of [false, true]) {
        const r = pickerControlRules({ scale, isSavedMode, savedCount: 2, distinctRedshifts: 2 });
        const expected = scaleHasMass(scale) && !isSavedMode;
        assert.equal(r.massFilter.enabled, expected, `${scale} saved=${isSavedMode}`);
        assert.equal(r.massSort.enabled, expected);
        assert.equal(r.massFilter.reason === '', expected, 'reason present exactly when disabled');
        assert.equal(r.suiteFilter.enabled, !isSavedMode);
      }
    }
    assert.equal(
      pickerControlRules({ scale: 'IGM', isSavedMode: false, savedCount: 0, distinctRedshifts: 1 }).massFilter.reason,
      'Simulation boxes have no halo mass',
    );
    assert.equal(
      pickerControlRules({ scale: 'CGM', isSavedMode: true, savedCount: 1, distinctRedshifts: 1 }).massFilter.reason,
      'Mass bands differ per scale',
    );
  });

  it('redshift sort needs two distinct redshifts; Saved toggle needs a saved object unless already in Saved', () => {
    const r1 = pickerControlRules({ scale: 'CGM', isSavedMode: false, savedCount: 0, distinctRedshifts: 1 });
    assert.equal(r1.redshiftSort.enabled, false);
    assert.equal(r1.savedToggle.enabled, false);
    assert.equal(r1.savedToggle.reason, 'Star an object to save it');
    const r2 = pickerControlRules({ scale: 'CGM', isSavedMode: true, savedCount: 0, distinctRedshifts: 2 });
    assert.equal(r2.redshiftSort.enabled, true);
    assert.equal(r2.savedToggle.enabled, true, 'user can always leave Saved');
    assert.equal(effectiveSort('redshift-desc', r1), 'default');
    assert.equal(effectiveSort('mass-desc', r2), 'default');
    assert.equal(effectiveSort('name-asc', r1), 'name-asc');
  });

  it('IGM/ISM expose only All Masses and their boxes never match a band', () => {
    assert.equal(getMassBandOptions('IGM').length, 1);
    assert.equal(getMassBandOptions('ISM').length, 1);
    for (const band of ['low', 'mid', 'high'] as const) {
      assert.equal(matchesMassBand(IGM_BOX, band), false);
      assert.equal(matchesMassBand(ISM_BOX, band), false);
    }
    const igm = filterCatalogObjects(ALL, { ...base, scale: 'IGM', massBand: 'low' });
    assert.deepEqual(igm.map((o) => o.id), ['igm-box'], 'band is dropped, not applied, on IGM');
  });

  it('Saved mode ignores the active scale mass band and mass sorts', () => {
    const favorites = new Set(['cgm-mw', 'icm-group']);
    const view = resolvePickerView(ALL, {
      ...base,
      scale: 'CGM',
      suiteFilter: SAVED_SUITE_FILTER,
      massBand: 'low',
      sortBy: 'mass-desc',
      favorites,
    });
    assert.equal(view.massBand, 'ALL');
    assert.equal(view.sortBy, 'default');
    assert.deepEqual(view.objects.map((o) => o.id), ['cgm-mw', 'icm-group']);
    assert.equal(view.savedCount, 2);
  });

  it('a local snapshot without mass is never read as a mass and sorts last', () => {
    assert.ok(Number.isNaN(objectMassMetric(LOCAL)));
    for (const band of ['low', 'mid', 'high'] as const) assert.equal(matchesMassBand(LOCAL, band), false);
    const desc = filterCatalogObjects(ALL, { ...base, scale: 'CGM', sortBy: 'mass-desc' });
    const asc = filterCatalogObjects(ALL, { ...base, scale: 'CGM', sortBy: 'mass-asc' });
    assert.deepEqual(desc.map((o) => o.id), ['cgm-mw', 'cgm-dwarf', 'native-snap']);
    assert.deepEqual(asc.map((o) => o.id), ['cgm-dwarf', 'cgm-mw', 'native-snap']);
  });

  it('name sort is natural (Au2 before Au10)', () => {
    const au = ['Au10', 'Au2', 'Au1'].map((n) => obj(n, 'CGM', { name: `Auriga ${n}`, redshift: 0 }));
    const sorted = filterCatalogObjects(au, { ...base, scale: 'CGM', sortBy: 'name-asc' });
    assert.deepEqual(sorted.map((o) => o.id), ['Au1', 'Au2', 'Au10']);
  });
});

describe('store.selectObject scale changes and Saved', () => {
  it('keeps Saved and the search when a saved object of another scale is picked', () => {
    store.selectObject(CGM_MW);
    store.patch({ suiteFilter: SAVED_SUITE_FILTER, searchQuery: 'g' });
    store.selectObject(ICM_GROUP);
    assert.equal(store.get().activeScale, 'ICM');
    assert.equal(store.get().suiteFilter, SAVED_SUITE_FILTER);
    assert.equal(store.get().searchQuery, 'g');
  });

  it('resets suite and search on a scale change outside Saved', () => {
    store.selectObject(CGM_MW);
    store.patch({ suiteFilter: 'S', searchQuery: 'Subhalo' });
    store.selectObject(IGM_BOX);
    assert.equal(store.get().suiteFilter, 'ALL');
    assert.equal(store.get().searchQuery, '');
  });
});
