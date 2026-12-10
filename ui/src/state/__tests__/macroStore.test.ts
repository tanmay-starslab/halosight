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

  it('rejects missing/empty/null schema_version, >500 steps, mistyped optional fields, and empty steps', () => {
    const store = new MacroStore();
    const validStep = {
      id: 'step-1',
      label: 'Load',
      enabled: true,
      kind: { type: 'load_snapshot', object_id: 'cgm-472' },
    };

    // Missing schema_version
    const missingSchema = store.importBundle(JSON.stringify({ steps: [validStep] }));
    assert.equal(missingSchema.ok, false);
    assert.match(missingSchema.error ?? '', /schema_version/i);

    // Empty schema_version
    const emptySchema = store.importBundle(
      JSON.stringify({ schema_version: '', steps: [validStep] }),
    );
    assert.equal(emptySchema.ok, false);

    // Null schema_version
    const nullSchema = store.importBundle(
      JSON.stringify({ schema_version: null, steps: [validStep] }),
    );
    assert.equal(nullSchema.ok, false);

    // > 500 steps rejected instead of silently truncated
    const tooManySteps = Array.from({ length: 501 }, (_, i) => ({
      id: `step-${i + 1}`,
      label: `Load ${i + 1}`,
      enabled: true,
      kind: { type: 'load_snapshot', object_id: 'cgm-472' },
    }));
    const overLimit = store.importBundle(
      JSON.stringify({ schema_version: '1.0', steps: tooManySteps }),
    );
    assert.equal(overLimit.ok, false);
    assert.match(overLimit.error ?? '', /500/);

    // Mistyped optional field (`redshift: 'bad'`) rejected instead of stripped
    const badRedshift = store.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        steps: [
          {
            id: 'step-1',
            label: 'Bad redshift',
            enabled: true,
            kind: { type: 'load_snapshot', object_id: 'cgm-472', redshift: 'bad' },
          },
        ],
      }),
    );
    assert.equal(badRedshift.ok, false);
    assert.match(badRedshift.error ?? '', /redshift/i);

    // Mistyped optional field (`fov_deg: 'bad'`) on set_camera rejected
    const badFov = store.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        steps: [
          {
            id: 'step-1',
            label: 'Bad fov',
            enabled: true,
            kind: { type: 'set_camera', preset: 'edge-on', fov_deg: 'bad' },
          },
        ],
      }),
    );
    assert.equal(badFov.ok, false);
    assert.match(badFov.error ?? '', /fov_deg/i);

    // Empty load_snapshot rejected
    const emptyLoad = store.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        steps: [{ id: 'step-1', label: 'Empty load', enabled: true, kind: { type: 'load_snapshot' } }],
      }),
    );
    assert.equal(emptyLoad.ok, false);

    // Empty set_camera rejected
    const emptyCam = store.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        steps: [{ id: 'step-1', label: 'Empty cam', enabled: true, kind: { type: 'set_camera' } }],
      }),
    );
    assert.equal(emptyCam.ok, false);
  });
});
