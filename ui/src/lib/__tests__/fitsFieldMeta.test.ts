import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FieldId } from '../../types';
import {
  MAP_2D_FIELDS,
  MAP_2D_FIELD_BY_ID,
  mapStoreFieldTo2DField,
} from '../fitsFieldMeta';

describe('fitsFieldMeta', () => {
  it('exposes frozen metadata and a null-prototype lookup map free of inherited keys', () => {
    assert.equal(Object.isFrozen(MAP_2D_FIELDS), true);
    assert.equal(Object.isFrozen(MAP_2D_FIELD_BY_ID), true);
    assert.equal(Object.getPrototypeOf(MAP_2D_FIELD_BY_ID), null);

    assert.equal('__proto__' in MAP_2D_FIELD_BY_ID, false);
    assert.equal('constructor' in MAP_2D_FIELD_BY_ID, false);
    assert.equal('toString' in MAP_2D_FIELD_BY_ID, false);
    assert.equal(MAP_2D_FIELD_BY_ID['toString' as keyof typeof MAP_2D_FIELD_BY_ID], undefined);

    assert.equal(MAP_2D_FIELDS.length, 15);
    for (const meta of MAP_2D_FIELDS) {
      assert.equal(Object.isFrozen(meta), true);
      assert.equal(MAP_2D_FIELD_BY_ID[meta.id], meta);
      assert.ok(meta.label.length > 0);
      assert.ok(meta.unit.length > 0);
    }
    assert.equal(MAP_2D_FIELD_BY_ID.K.unit, 'log₁₀(keV cm²)');
    assert.equal(MAP_2D_FIELD_BY_ID.vel_los.signed, true);
  });

  it('maps overlapping 3D FieldIds identically and returns null for unmapped or invalid inputs', () => {
    const mapped: FieldId[] = [
      'nH',
      'HI',
      'OVI',
      'MgII',
      'CIV',
      'OVII',
      'OVIII',
      'T',
      'Z',
      'Pth',
      'K',
    ];
    for (const f of mapped) {
      assert.equal(mapStoreFieldTo2DField(f), f);
    }

    const unmapped: FieldId[] = ['EM', 'tcool', 'Mach', 'NeVIII'];
    for (const f of unmapped) {
      assert.equal(mapStoreFieldTo2DField(f), null);
    }

    for (const bad of [null, undefined, '', '__proto__', 'constructor', 'toString']) {
      assert.equal(mapStoreFieldTo2DField(bad as unknown as FieldId), null);
    }
  });
});
