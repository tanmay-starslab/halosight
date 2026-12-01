import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MacroStore } from '../macroStore';

describe('MacroStore.importBundle validation', () => {
  it('accepts a valid bundle with known step kinds', () => {
    const store = new MacroStore();
    const res = store.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        title: 'Valid Pipeline',
        steps: [
          {
            id: 'step-1',
            label: 'Load snapshot',
            enabled: true,
            kind: { type: 'load_snapshot', object_id: 'cgm-472' },
          },
          {
            id: 'step-2',
            label: 'Cast sightline',
            enabled: true,
            kind: {
              type: 'cast_sightline',
              impact_kpc: 45,
              azimuth_deg: 0,
              inclination_deg: 60,
              ion: 'OVI',
              resolving_power: 18000,
              snr: 20,
            },
          },
        ],
      }),
    );

    assert.equal(res.ok, true);
    assert.equal(res.stepCount, 2);
    assert.equal(store.get().steps.length, 2);
    assert.equal(store.get().title, 'Valid Pipeline');
  });

  it('rejects non-object roots and malformed steps without mutating store state', () => {
    const store = new MacroStore();
    const initialSteps = store.get().steps.length;

    // Array root
    const arrRoot = store.importBundle('[1, 2, 3]');
    assert.equal(arrRoot.ok, false);

    // Null step entry
    const nullStep = store.importBundle(JSON.stringify({ schema_version: '1.0', steps: [null] }));
    assert.equal(nullStep.ok, false);
    assert.match(nullStep.error ?? '', /index 0/);

    // Primitive step entry
    const primStep = store.importBundle(JSON.stringify({ schema_version: '1.0', steps: ['bad'] }));
    assert.equal(primStep.ok, false);

    // Array step entry
    const arrStep = store.importBundle(JSON.stringify({ schema_version: '1.0', steps: [[]] }));
    assert.equal(arrStep.ok, false);

    // Missing kind object
    const missingKind = store.importBundle(
      JSON.stringify({ schema_version: '1.0', steps: [{ id: 's1', label: 'No kind' }] }),
    );
    assert.equal(missingKind.ok, false);
    assert.match(missingKind.error ?? '', /kind/);

    // Non-object kind (array or string)
    const arrayKind = store.importBundle(
      JSON.stringify({ schema_version: '1.0', steps: [{ id: 's1', kind: ['load_snapshot'] }] }),
    );
    assert.equal(arrayKind.ok, false);

    // Unknown kind.type
    const unknownKind = store.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        steps: [{ id: 's1', kind: { type: 'arbitrary_exec' } }],
      }),
    );
    assert.equal(unknownKind.ok, false);
    assert.match(unknownKind.error ?? '', /unknown step kind/i);

    // Non-string kind.type
    const numericKind = store.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        steps: [{ id: 's1', kind: { type: 42 } }],
      }),
    );
    assert.equal(numericKind.ok, false);

    // Store state was not corrupted
    assert.equal(store.get().steps.length, initialSteps);
  });
});
