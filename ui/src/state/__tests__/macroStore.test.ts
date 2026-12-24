import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_MACRO_BUNDLE_BYTES,
  MAX_MACRO_PARAMS,
  MAX_MACRO_STEPS,
  MacroStore,
  validateMacroStepKind,
  type MacroParam,
  type MacroStepKind,
} from '../macroStore';

const STORAGE_KEY = 'cgs_macro_recorder_v1';

class MockSessionStorage implements Storage {
  private map = new Map<string, string>();
  public setItemCalls = 0;
  public removeItemCalls = 0;
  public throwOnSet: Error | null = null;
  public throwOnGet: Error | null = null;
  public throwOnRemove: Error | null = null;

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.throwOnGet) throw this.throwOnGet;
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.removeItemCalls += 1;
    if (this.throwOnRemove) throw this.throwOnRemove;
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.setItemCalls += 1;
    if (this.throwOnSet) throw this.throwOnSet;
    this.map.set(key, String(value));
  }
}

function withSessionStorage<T>(storage: Storage | undefined, fn: () => T): T {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  try {
    return fn();
  } finally {
    if (prevDescriptor) {
      Object.defineProperty(globalThis, 'sessionStorage', prevDescriptor);
    } else {
      delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    }
  }
}

function withMutedWarn<T>(fn: (warnings: unknown[][]) => T): T {
  const warnings: unknown[][] = [];
  const prevWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  try {
    return fn(warnings);
  } finally {
    console.warn = prevWarn;
  }
}

function withMockedNow<T>(getNow: () => number, fn: () => T): T {
  const prevNow = Date.now;
  Date.now = getNow;
  try {
    return fn();
  } finally {
    Date.now = prevNow;
  }
}

function makeLoadStep(id: string, objectId = 'cgm-472') {
  return {
    id,
    label: `Load ${id}`,
    enabled: true,
    kind: { type: 'load_snapshot' as const, object_id: objectId },
  };
}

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

  it('a sightline step keeps its turbulence and estimator, and a bad value is refused', () => {
    const store = new MacroStore();
    const cast = {
      type: 'cast_sightline' as const, impact_kpc: 45, azimuth_deg: 0, inclination_deg: 60, ion: 'OVI', resolving_power: 18000, snr: 20,
    };
    const step = store.recordStep('Cast', { ...cast, b_turb_kms: 5, estimator: 'nearest_cell' }, { force: true });
    assert.ok(step?.kind.type === 'cast_sightline');
    assert.deepEqual([step.kind.b_turb_kms, step.kind.estimator], [5, 'nearest_cell']);
    assert.equal(validateMacroStepKind({ ...cast, b_turb_kms: 'fast' }).ok, false);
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

describe('MacroStore sessionStorage persistence corruption recovery', () => {
  it('removes unparseable, blank, non-plain-object, and oversize payloads from sessionStorage', () => {
    const corruptPayloads = [
      '',
      '   \n\t ',
      '{not-json',
      'null',
      '[]',
      '42',
      '"hello"',
      'true',
      'x'.repeat(MAX_MACRO_BUNDLE_BYTES + 1),
      '\u{1F600}'.repeat(Math.floor(MAX_MACRO_BUNDLE_BYTES / 4) + 1), // multibyte UTF-8 > 2 MiB
    ];

    for (const payload of corruptPayloads) {
      const mem = new MockSessionStorage();
      mem.setItem(STORAGE_KEY, payload);
      withSessionStorage(mem, () => {
        const store = new MacroStore();
        assert.equal(mem.removeItemCalls, 1, `expected removal for corrupt payload len=${payload.length}`);
        assert.equal(mem.getItem(STORAGE_KEY), null);
        assert.equal(store.get().steps.length, 0);
        assert.equal(store.get().title, 'HaloSight Analysis Pipeline');
        assert.equal(Object.getPrototypeOf(store.get().paramOverrides), null);
      });
    }
  });

  it('heals corrupt fields, oversized strings, bad steps, and forbidden param keys without rewriting clean sessions', () => {
    const mem = new MockSessionStorage();
    const valid = makeLoadStep('step-1');
    mem.setItem(
      STORAGE_KEY,
      JSON.stringify({
        title: `  ${'T'.repeat(700)}  `,
        description: 'D'.repeat(20_000),
        activeObjectSummary: `  ${'S'.repeat(700)}  `,
        steps: [
          null,
          { id: '__proto__', label: 'Evil', kind: { type: 'load_snapshot', object_id: 'x' } },
          valid,
        ],
        paramOverrides: JSON.parse(
          '{"__proto__":{"name":"__proto__","kind":"string","value":"evil"},"constructor":{"name":"constructor","kind":"string","value":"evil"},"ion":{"name":"ion","label":"Ion","kind":"string","value":"OVI","description":""}}',
        ),
      }),
    );

    withSessionStorage(mem, () => {
      const writesBefore = mem.setItemCalls;
      const store = new MacroStore();
      assert.equal(store.get().title.length, 512);
      assert.equal(store.get().description.length, 16_384);
      assert.equal(store.get().activeObjectSummary.length, 512);
      assert.equal(store.get().steps.length, 1);
      assert.equal(store.get().steps[0].id, 'step-1');
      assert.equal(Object.getPrototypeOf(store.get().paramOverrides), null);
      assert.equal(Object.prototype.hasOwnProperty.call(store.get().paramOverrides, '__proto__'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(store.get().paramOverrides, 'constructor'), false);
      assert.equal(store.get().paramOverrides.ion?.value, 'OVI');
      assert.equal(mem.setItemCalls, writesBefore + 1, 'repaired session should be healed back to storage');

      // Re-reading the healed session must NOT trigger another write
      const healedWritesBefore = mem.setItemCalls;
      const reloaded = new MacroStore();
      assert.equal(reloaded.get().steps.length, 1);
      assert.equal(mem.setItemCalls, healedWritesBefore, 'clean restore must not rewrite sessionStorage');
    });

    // Clamping param label/unit/description during restore must also heal sessionStorage
    const memParamClamp = new MockSessionStorage();
    memParamClamp.setItem(
      STORAGE_KEY,
      JSON.stringify({
        paramOverrides: {
          ion: {
            name: 'ion',
            label: 'L'.repeat(700),
            kind: 'string',
            value: 'OVI',
            unit: 'U'.repeat(400),
            description: 'D'.repeat(20_000),
          },
        },
      }),
    );
    withSessionStorage(memParamClamp, () => {
      const writesBefore = memParamClamp.setItemCalls;
      const store = new MacroStore();
      assert.equal(store.get().paramOverrides.ion.label.length, 512);
      assert.equal(store.get().paramOverrides.ion.unit?.length, 256);
      assert.equal(store.get().paramOverrides.ion.description.length, 16_384);
      assert.equal(memParamClamp.setItemCalls, writesBefore + 1);

      const writesAfterHeal = memParamClamp.setItemCalls;
      new MacroStore();
      assert.equal(memParamClamp.setItemCalls, writesAfterHeal);
    });
  });

  it('repairs non-array steps and non-object paramOverrides and tolerates throwing sessionStorage', () => {
    const mem = new MockSessionStorage();
    mem.setItem(
      STORAGE_KEY,
      JSON.stringify({
        title: 'Bad shapes',
        steps: 'not-an-array',
        paramOverrides: 'not-an-object',
      }),
    );
    withSessionStorage(mem, () => {
      const store = new MacroStore();
      assert.deepEqual(store.get().steps, []);
      assert.equal(Object.keys(store.get().paramOverrides).length, 0);
      assert.equal(Object.getPrototypeOf(store.get().paramOverrides), null);
      assert.equal(mem.setItemCalls, 2);
    });

    const throwing = new MockSessionStorage();
    throwing.throwOnGet = new Error('SecurityError');
    throwing.throwOnRemove = new Error('SecurityError');
    throwing.throwOnSet = new Error('QuotaExceededError');
    withSessionStorage(throwing, () => {
      withMutedWarn((warnings) => {
        const store = new MacroStore();
        store.recordStep('Safe', { type: 'set_camera', preset: 'edge-on' }, { force: true });
        assert.equal(store.get().steps.length, 1);
        assert.ok(warnings.length >= 1);
      });
    });

    // Getter itself throwing SecurityError
    const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError: storage denied');
      },
    });
    try {
      withMutedWarn(() => {
        const store = new MacroStore();
        store.start('TNG50');
        assert.equal(store.get().isRecording, true);
      });
    } finally {
      if (prevDesc) {
        Object.defineProperty(globalThis, 'sessionStorage', prevDesc);
      } else {
        delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
      }
    }
  });

  it('keeps up to 500 valid steps even when corrupt steps precede them, and refuses persisting oversize payloads', () => {
    const mem = new MockSessionStorage();
    const stepsWithLeadingBad = [
      { id: 'bad', kind: { type: 'unknown' } },
      ...Array.from({ length: MAX_MACRO_STEPS }, (_, i) => makeLoadStep(`step-${i + 1}`)),
    ];
    mem.setItem(STORAGE_KEY, JSON.stringify({ title: 'Recover 500', steps: stepsWithLeadingBad }));

    withSessionStorage(mem, () => {
      const store = new MacroStore();
      assert.equal(store.get().steps.length, MAX_MACRO_STEPS);
      assert.equal(store.get().steps[0].id, 'step-1');
      assert.equal(store.get().steps[MAX_MACRO_STEPS - 1].id, `step-${MAX_MACRO_STEPS}`);
    });

    // Oversize session must be skipped during persist so reload cannot lose the entire session silently
    const mem2 = new MockSessionStorage();
    withSessionStorage(mem2, () => {
      withMutedWarn((warnings) => {
        const store = new MacroStore();
        for (let i = 0; i < 140; i++) {
          store.setParamOverride({
            name: `p_${i}`,
            label: `P${i}`,
            kind: 'string',
            value: 'v'.repeat(16_000),
            description: '',
          });
        }
        const persisted = mem2.getItem(STORAGE_KEY);
        assert.ok(persisted === null || persisted.length <= MAX_MACRO_BUNDLE_BYTES);
        assert.ok(warnings.length >= 1);
      });
    });
  });

  it('handles missing removeItem on minimal sessionStorage mocks during corruption recovery', () => {
    const minimalStorage = {
      length: 1,
      clear: () => {},
      key: () => STORAGE_KEY,
      getItem: () => '{broken',
      setItem: () => {},
    } as unknown as Storage;
    withSessionStorage(minimalStorage, () => {
      const store = new MacroStore();
      assert.equal(store.get().steps.length, 0);
    });
  });
});

describe('MacroStore prototype-pollution guards', () => {
  const forbiddenKeys = [
    '__proto__',
    'constructor',
    'prototype',
    '__defineGetter__',
    '__defineSetter__',
    '__lookupGetter__',
    '__lookupSetter__',
  ];

  it('keeps null-prototype paramOverrides across constructor, clear, loadDemoPipeline, and importBundle', () => {
    const store = new MacroStore();
    assert.equal(Object.getPrototypeOf(store.get().paramOverrides), null);

    store.clear();
    assert.equal(Object.getPrototypeOf(store.get().paramOverrides), null);

    store.loadDemoPipeline();
    assert.equal(Object.getPrototypeOf(store.get().paramOverrides), null);

    const res = store.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        title: 'Null proto test',
        steps: [],
      }),
    );
    assert.equal(res.ok, true);
    assert.equal(Object.getPrototypeOf(store.get().paramOverrides), null);
  });

  it('blocks all forbidden keys in root, params array, params object, and setParamOverride', () => {
    const store = new MacroStore();
    const rawParamsObj = JSON.parse(
      `{${forbiddenKeys
        .map((k) => `"${k}":{"name":"${k}","kind":"string","value":"polluted"}`)
        .join(',')},"safe":{"name":"safe","label":"Safe","kind":"string","value":"ok","description":""}}`,
    );

    const objRes = store.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        title: 'Pollution object',
        steps: [],
        params: rawParamsObj,
      }),
    );
    assert.equal(objRes.ok, true);
    assert.deepEqual(Object.keys(store.get().paramOverrides), ['safe']);

    const arrRes = store.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        title: 'Pollution array',
        steps: [],
        params: [
          ...forbiddenKeys.map((k) => ({ name: k, kind: 'string', value: 'polluted' })),
          { name: 'z', kind: 'float', value: -0 },
        ],
      }),
    );
    assert.equal(arrRes.ok, true);
    assert.deepEqual(Object.keys(store.get().paramOverrides), ['z']);
    assert.equal(Object.is(store.get().paramOverrides.z.value, 0), true);

    for (const key of forbiddenKeys) {
      store.setParamOverride({
        name: key,
        label: key,
        kind: 'string',
        value: 'polluted',
        description: '',
      });
      assert.equal(Object.prototype.hasOwnProperty.call(store.get().paramOverrides, key), false);
    }

    assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });

  it('rejects non-plain objects in validateMacroStepKind while accepting null-prototype objects', () => {
    assert.equal(validateMacroStepKind(new Date()).ok, false);
    assert.equal(validateMacroStepKind(new Map()).ok, false);
    assert.equal(validateMacroStepKind(new Set()).ok, false);
    assert.equal(validateMacroStepKind(/load_snapshot/).ok, false);

    const nullProtoKind = Object.create(null) as Record<string, unknown>;
    nullProtoKind.type = 'load_snapshot';
    nullProtoKind.object_id = 'cgm-472';
    const res = validateMacroStepKind(nullProtoKind);
    assert.equal(res.ok, true);
  });

  it('rejects control characters and non-finite string coercions in params and clamps unit/description', () => {
    const store = new MacroStore();
    const ctrlRes = store.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        steps: [],
        params: [{ name: 'bad\nname', kind: 'string', value: 'x' }],
      }),
    );
    assert.equal(ctrlRes.ok, false);
    assert.match(ctrlRes.error ?? '', /control characters/i);

    store.setParamOverride({
      name: 'nan_str',
      label: 'NaN',
      kind: 'string',
      value: Number.NaN,
      description: '',
    });
    assert.equal(store.get().paramOverrides.nan_str, undefined);

    store.setParamOverride({
      name: 'long_meta',
      label: 'Meta',
      kind: 'string',
      value: 'ok',
      unit: 'u'.repeat(1000),
      description: 'd'.repeat(20_000),
    });
    assert.equal(store.get().paramOverrides.long_meta.unit?.length, 256);
    assert.equal(store.get().paramOverrides.long_meta.description.length, 16_384);
  });
});

describe('MacroStore step-count & param-count caps and coalescing', () => {
  it('enforces MAX_MACRO_STEPS on recordStep while allowing in-place coalescing at the cap', () => {
    let now = 10_000;
    withMockedNow(
      () => now,
      () => {
        const store = new MacroStore();
        for (let i = 0; i < MAX_MACRO_STEPS - 1; i++) {
          now += 2000;
          const step = store.recordStep(
            `Step ${i + 1}`,
            { type: 'load_snapshot', object_id: `obj-${i}` },
            { force: true },
          );
          assert.ok(step !== null);
        }
        now += 2000;
        const lastCam = store.recordStep(
          'Cam 1',
          { type: 'set_camera', preset: 'edge-on' },
          { force: true },
        );
        assert.ok(lastCam !== null);
        assert.equal(store.get().steps.length, MAX_MACRO_STEPS);

        // Non-coalesceable 501st step rejected
        now += 2000;
        const rejected = store.recordStep(
          'Overflow',
          { type: 'load_snapshot', object_id: 'overflow' },
          { force: true },
        );
        assert.equal(rejected, null);
        assert.equal(store.get().steps.length, MAX_MACRO_STEPS);

        // Coalesceable camera step within 1400ms updates step #500 in place
        now -= 1500; // back within 500ms of lastCam
        const coalesced = store.recordStep(
          'Cam 2',
          { type: 'set_camera', preset: 'face-on' },
          { force: true },
        );
        assert.ok(coalesced !== null);
        assert.equal(store.get().steps.length, MAX_MACRO_STEPS);
        assert.equal(store.get().steps[MAX_MACRO_STEPS - 1].id, lastCam.id);
        assert.equal(store.get().steps[MAX_MACRO_STEPS - 1].label, 'Cam 2');
      },
    );
  });

  it('does not coalesce across importBundle, clear, loadDemoPipeline, tail remove/move, or backward clock jump', () => {
    let now = 50_000;
    withMockedNow(
      () => now,
      () => {
        const store = new MacroStore();
        store.recordStep('Initial cam', { type: 'set_camera', preset: 'edge-on' }, { force: true });

        // importBundle resets coalesce timer
        now += 100;
        store.importBundle(
          JSON.stringify({
            schema_version: '1.0',
            steps: [{ id: 'imp-1', label: 'Imported cam', kind: { type: 'set_camera', preset: 'iso' } }],
          }),
        );
        now += 100;
        store.recordStep('After import', { type: 'set_camera', preset: 'face-on' }, { force: true });
        assert.equal(store.get().steps.length, 2);

        // moveStep involving tail resets coalesce timer
        store.moveStep('imp-1', 'down');
        now += 100;
        store.recordStep('After move', { type: 'set_camera', preset: 'edge-on' }, { force: true });
        assert.equal(store.get().steps.length, 3);

        // removeStep of tail resets coalesce timer
        const tailId = store.get().steps[2].id;
        store.removeStep(tailId);
        now += 100;
        store.recordStep('After remove tail', { type: 'set_camera', preset: 'face-on' }, { force: true });
        assert.equal(store.get().steps.length, 3);

        // Backward clock jump must not coalesce
        now -= 500;
        store.recordStep('After clock jump', { type: 'set_camera', preset: 'iso' }, { force: true });
        assert.equal(store.get().steps.length, 4);
      },
    );

    // Synthetic clock near epoch 0 must not coalesce against initial/reset lastRecordAt = 0
    let epochNow = 200;
    withMockedNow(
      () => epochNow,
      () => {
        const store = new MacroStore();
        store.importBundle(
          JSON.stringify({
            schema_version: '1.0',
            steps: [{ id: 'imp-epoch', label: 'Imported cam', kind: { type: 'set_camera', preset: 'iso' } }],
          }),
        );
        store.recordStep('First recorded at t=200', { type: 'set_camera', preset: 'face-on' }, { force: true });
        assert.equal(store.get().steps.length, 2);
        epochNow = 500;
        store.recordStep('Coalesced at t=500', { type: 'set_camera', preset: 'edge-on' }, { force: true });
        assert.equal(store.get().steps.length, 2);
        assert.equal(store.get().steps[1].label, 'Coalesced at t=500');
      },
    );
  });

  it('rejects invalid kind and clamps/defaults label in recordStep', () => {
    withMutedWarn((warnings) => {
      const store = new MacroStore();
      const bad = store.recordStep(
        'Bad sightline',
        {
          type: 'cast_sightline',
          impact_kpc: Number.NaN,
          azimuth_deg: 0,
          inclination_deg: 0,
          ion: 'OVI',
          resolving_power: 18000,
          snr: 20,
        },
        { force: true },
      );
      assert.equal(bad, null);
      assert.equal(store.get().steps.length, 0);
      assert.equal(warnings.length, 1);

      const clamped = store.recordStep(
        `  ${'L'.repeat(700)}  `,
        { type: 'set_camera', preset: 'iso' },
        { force: true },
      );
      assert.equal(clamped?.label.length, 512);

      const emptyLabel = store.recordStep(
        '   ',
        { type: 'load_snapshot', object_id: 'cgm-1' },
        { force: true },
      );
      assert.equal(emptyLabel?.label, 'load_snapshot');
    });
  });

  it('enforces MAX_MACRO_PARAMS in importBundle and setParamOverride while allowing updates at cap', () => {
    const store = new MacroStore();
    const params200: MacroParam[] = Array.from({ length: MAX_MACRO_PARAMS }, (_, i) => ({
      name: `param_${i}`,
      label: `Param ${i}`,
      kind: 'integer',
      value: i,
      description: '',
    }));

    const okRes = store.importBundle(
      JSON.stringify({ schema_version: '1.0', steps: [], params: params200 }),
    );
    assert.equal(okRes.ok, true);
    assert.equal(Object.keys(store.get().paramOverrides).length, MAX_MACRO_PARAMS);

    const overRes = store.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        steps: [],
        params: [
          ...params200,
          { name: 'param_200', label: 'Extra', kind: 'integer', value: 200, description: '' },
        ],
      }),
    );
    assert.equal(overRes.ok, false);
    assert.match(overRes.error ?? '', new RegExp(String(MAX_MACRO_PARAMS)));

    // Updating an existing param at cap succeeds; adding a 201st distinct param is refused
    withMutedWarn((warnings) => {
      store.setParamOverride({
        name: 'param_0',
        label: 'Updated',
        kind: 'integer',
        value: 999,
        description: '',
      });
      assert.equal(store.get().paramOverrides.param_0.value, 999);

      store.setParamOverride({
        name: 'param_overflow',
        label: 'Overflow',
        kind: 'integer',
        value: 1,
        description: '',
      });
      assert.equal(store.get().paramOverrides.param_overflow, undefined);
      assert.equal(Object.keys(store.get().paramOverrides).length, MAX_MACRO_PARAMS);
      assert.equal(warnings.length, 1);
    });
  });

  it('accepts exactly MAX_MACRO_STEPS steps on import and caps restored steps and params', () => {
    const store = new MacroStore();
    const steps500 = Array.from({ length: MAX_MACRO_STEPS }, (_, i) => makeLoadStep(`step-${i + 1}`));
    const res = store.importBundle(JSON.stringify({ schema_version: '1.0', steps: steps500 }));
    assert.equal(res.ok, true);
    assert.equal(store.get().steps.length, MAX_MACRO_STEPS);

    const mem = new MockSessionStorage();
    mem.setItem(
      STORAGE_KEY,
      JSON.stringify({
        steps: [...steps500, makeLoadStep('step-501')],
        paramOverrides: Array.from({ length: MAX_MACRO_PARAMS + 10 }, (_, i) => ({
          name: `p_${i}`,
          kind: 'integer',
          value: i,
        })),
      }),
    );
    withSessionStorage(mem, () => {
      const restored = new MacroStore();
      assert.equal(restored.get().steps.length, MAX_MACRO_STEPS);
      assert.equal(Object.keys(restored.get().paramOverrides).length, MAX_MACRO_PARAMS);
    });
  });
});

describe('MacroStore duplicate/invalid macro IDs and state mutation guards', () => {
  it('rejects empty, whitespace, oversize, reserved, and control-char step IDs in importBundle', () => {
    const store = new MacroStore();
    const baseline = store.recordStep('Baseline', { type: 'set_camera', preset: 'iso' }, { force: true });
    assert.ok(baseline !== null);

    const invalidIds = [
      '',
      '   ',
      'a'.repeat(257),
      '__proto__',
      'constructor',
      'prototype',
      '__defineGetter__',
      'step\n1',
      'step\x00id',
      'step\x7fid',
    ];
    for (const id of invalidIds) {
      const res = store.importBundle(
        JSON.stringify({ schema_version: '1.0', steps: [makeLoadStep(id)] }),
      );
      assert.equal(res.ok, false, `expected invalid step id ${JSON.stringify(id)} to fail`);
    }
    assert.equal(store.get().steps.length, 1);
    assert.equal(store.get().steps[0].id, baseline.id);
  });

  it('advances step seq past imported step-N IDs and guards against huge numeric IDs', () => {
    const store = new MacroStore();
    store.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        steps: [makeLoadStep('step-50')],
      }),
    );
    const next = store.recordStep('Next', { type: 'set_camera', preset: 'iso' }, { force: true });
    assert.ok(next?.id.startsWith('step-51-'), `expected step-51-*, got ${next?.id}`);

    store.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        steps: [makeLoadStep('step-99999999999999999999')],
      }),
    );
    const afterHuge = store.recordStep('After', { type: 'set_camera', preset: 'edge-on' }, { force: true });
    assert.ok(afterHuge?.id.startsWith('step-2-'), `expected bounded seq step-2-*, got ${afterHuge?.id}`);
  });

  it('treats toggleStep, removeStep, moveStep, and setReplayingStepId with invalid IDs as strict no-ops', () => {
    const mem = new MockSessionStorage();
    withSessionStorage(mem, () => {
      const store = new MacroStore();
      const s1 = store.recordStep('One', { type: 'load_snapshot', object_id: 'a' }, { force: true })!;
      const s2 = store.recordStep('Two', { type: 'load_snapshot', object_id: 'b' }, { force: true })!;

      let emits = 0;
      store.subscribe(() => {
        emits += 1;
      });
      const writesBefore = mem.setItemCalls;

      store.toggleStep('missing');
      store.toggleStep('');
      store.toggleStep(null as unknown as string);
      store.removeStep('missing');
      store.removeStep('');
      store.moveStep('missing', 'up');
      store.moveStep(s1.id, 'sideways' as 'up');
      store.setReplayingStepId('missing');

      assert.equal(emits, 0);
      assert.equal(mem.setItemCalls, writesBefore);

      // Valid setReplayingStepId emits WITHOUT persisting ephemeral state
      store.setReplayingStepId(s2.id);
      assert.equal(emits, 1);
      assert.equal(mem.setItemCalls, writesBefore);
      assert.equal(store.get().replayingStepId, s2.id);

      // Deleting active replaying step clears replayingStepId
      store.removeStep(s2.id);
      assert.equal(store.get().replayingStepId, null);
      assert.equal(store.get().steps.length, 1);
      assert.equal(store.get().steps[0].id, s1.id);
    });
  });

  it('validates setTitle, setActiveObjectSummary, setLastSha256 and clones steps in buildPipelinePayload', () => {
    const store = new MacroStore();
    store.recordStep('One', { type: 'load_snapshot', object_id: 'a' }, { force: true });

    let emits = 0;
    store.subscribe(() => {
      emits += 1;
    });

    store.setTitle(123 as unknown as string);
    store.setTitle('X'.repeat(700));
    assert.equal(store.get().title.length, 512);
    const emitsAfterTitle = emits;
    store.setTitle('X'.repeat(700)); // no-op after clamp
    assert.equal(emits, emitsAfterTitle);

    store.setActiveObjectSummary('   ');
    store.setActiveObjectSummary(null as unknown as string);
    store.setActiveObjectSummary(`  ${store.get().activeObjectSummary}  `);
    assert.equal(emits, emitsAfterTitle);
    store.setActiveObjectSummary('Y'.repeat(700));
    assert.equal(store.get().activeObjectSummary.length, 512);

    store.start(123 as unknown as string);
    assert.equal(store.get().activeObjectSummary.length, 512);
    store.start(`  ${'Z'.repeat(700)}  `);
    assert.equal(store.get().activeObjectSummary.length, 512);
    assert.equal(store.get().activeObjectSummary, 'Z'.repeat(512));

    store.setLastSha256('a'.repeat(300));
    assert.equal(store.get().lastSha256, null);
    store.setLastSha256('deadbeef');
    assert.equal(store.get().lastSha256, 'deadbeef');

    const payload = store.buildPipelinePayload();
    payload.steps.pop();
    assert.equal(store.get().steps.length, 1, 'external mutation of payload.steps must not mutate store');
  });
});

describe('MacroStore subscriber cleanup and fault isolation', () => {
  it('ignores non-function subscribers, supports idempotent unsubscribe, and clears all on dispose()', () => {
    const store = new MacroStore();
    const unsubNoop = store.subscribe('not-a-fn' as unknown as () => void);
    assert.equal(typeof unsubNoop, 'function');
    unsubNoop();

    let countA = 0;
    let countB = 0;
    const unsubA = store.subscribe(() => {
      countA += 1;
    });
    store.subscribe(() => {
      countB += 1;
    });

    store.start('TNG50');
    assert.equal(countA, 1);
    assert.equal(countB, 1);

    unsubA();
    unsubA(); // idempotent
    store.stop();
    assert.equal(countA, 1);
    assert.equal(countB, 2);

    store.dispose();
    store.start('TNG100');
    assert.equal(countA, 1);
    assert.equal(countB, 2);
  });

  it('isolates throwing subscribers, respects mid-emit unsubscribe, and avoids re-entrant loops on subscribe', () => {
    withMutedWarn((warnings) => {
      const store = new MacroStore();
      const events: string[] = [];
      let unsubC: (() => void) | null = null;
      let lateCount = 0;

      store.subscribe(() => {
        events.push('A-throws');
        throw new Error('boom');
      });
      store.subscribe(() => {
        events.push('B-unsubs-C-and-adds-D');
        unsubC?.();
        store.subscribe(() => {
          lateCount += 1;
        });
      });
      unsubC = store.subscribe(() => {
        events.push('C');
      });
      store.subscribe(() => {
        events.push('D-still-called');
      });

      store.start('TNG50');
      assert.deepEqual(events, ['A-throws', 'B-unsubs-C-and-adds-D', 'D-still-called']);
      assert.equal(lateCount, 0, 'subscriber added during emit must not run in the same emit cycle');
      assert.equal(warnings.length, 1);

      store.stop();
      assert.equal(lateCount, 1);
    });
  });

  it('verifies recordStep returns null when not recording unless force is set', () => {
    const store = new MacroStore();
    const kind: MacroStepKind = { type: 'set_camera', preset: 'iso' };
    assert.equal(store.recordStep('Ignored', kind), null);
    assert.equal(store.get().steps.length, 0);
    assert.ok(store.recordStep('Forced', kind, { force: true }) !== null);
    assert.equal(store.get().steps.length, 1);
  });
});
