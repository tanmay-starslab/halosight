import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import type { CosmicObject } from '../../types';
import {
  applyWorkspaceSession,
  buildWorkspaceSessionFilename,
  captureWorkspaceSession,
  computeWorkspaceSessionDigest,
  isWorkspaceSessionCandidate,
  MAX_BACKEND_MODE_OVERRIDES,
  MAX_WORKSPACE_SESSION_BYTES,
  parseWorkspaceSessionJson,
  serializeWorkspaceSession,
  validateWorkspaceSessionObject,
  WORKSPACE_SESSION_SCHEMA,
  WORKSPACE_SESSION_VERSION,
  type WorkspaceSessionBundleV1,
  type WorkspaceSessionCaptureInput,
} from '../workspaceSession';

function makeSampleCaptureInput(
  overrides: Partial<WorkspaceSessionCaptureInput> = {},
): WorkspaceSessionCaptureInput {
  return {
    appVersion: '0.6.0',
    capturedUtc: '2026-12-02T18:00:00.000Z',
    activeObject: {
      id: 'tng50_halo_412',
      scale: 'CGM',
      name: 'TNG50 Halo 412',
      suite: 'IllustrisTNG-50',
      redshift: 0.251234,
    },
    workspaceTab: 'spectra',
    layoutMode: 'split',
    swapPanes: true,
    theme: 'light',
    themePreference: 'light',
    accentTheme: 'sapphire',
    iconStyle: 'obsidian-titanium',
    brandLogo: 'liquid_crystal',
    sightlineEnabled: true,
    ray: {
      impactB: 0.423456,
      azimuthDeg: 137.456,
      inclinationDeg: 62.789,
    },
    colormap: 'cividis',
    activeField: 'OVI',
    backendModeByToolkit: {
      trident_yt: 'upstream',
      cloudy: 'preview',
      agama: 'auto',
    },
    ...overrides,
  };
}

describe('workspaceSession: deterministic capture, digest, and serialization', () => {
  it('round-trips a full v1 bundle deterministically with sorted backend override keys', () => {
    const a = captureWorkspaceSession(
      makeSampleCaptureInput({
        backendModeByToolkit: {
          trident_yt: 'upstream',
          cloudy: 'preview',
          bagpipes: 'upstream',
        },
      }),
    );
    const b = captureWorkspaceSession(
      makeSampleCaptureInput({
        backendModeByToolkit: {
          bagpipes: 'upstream',
          cloudy: 'preview',
          trident_yt: 'upstream',
        },
      }),
    );

    const jsonA = serializeWorkspaceSession(a);
    const jsonB = serializeWorkspaceSession(b);
    assert.equal(jsonA, jsonB);
    assert.ok(jsonA.endsWith('\n'));
    assert.deepEqual(Object.keys(a.backendModeByToolkit), ['bagpipes', 'cloudy', 'trident_yt']);
    assert.equal(computeWorkspaceSessionDigest(a), computeWorkspaceSessionDigest(b));

    const parsed = parseWorkspaceSessionJson(jsonA);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.deepEqual(parsed.session, a);
      assert.equal(parsed.digest, computeWorkspaceSessionDigest(a));
      assert.equal(parsed.session.schema, WORKSPACE_SESSION_SCHEMA);
      assert.equal(parsed.session.schemaVersion, WORKSPACE_SESSION_VERSION);
      assert.equal(parsed.session.sightline.impactB, 0.4235);
      assert.equal(parsed.session.sightline.azimuthDeg, 137.46);
      assert.equal(parsed.session.sightline.inclinationDeg, 62.79);
      assert.equal(parsed.session.object.redshift, 0.2512);
    }
  });

  it('produces identical state digest regardless of capturedUtc timestamp', () => {
    const early = captureWorkspaceSession(
      makeSampleCaptureInput({ capturedUtc: '2026-01-01T00:00:00.000Z' }),
    );
    const late = captureWorkspaceSession(
      makeSampleCaptureInput({ capturedUtc: '2026-12-02T23:59:59.000Z' }),
    );
    assert.equal(computeWorkspaceSessionDigest(early), computeWorkspaceSessionDigest(late));
  });

  it('builds safe ASCII .halosight.json filenames and detects session candidates', () => {
    const bundle = captureWorkspaceSession(makeSampleCaptureInput());
    assert.equal(buildWorkspaceSessionFilename(bundle), 'tng50-halo-412.halosight.json');

    const serialized = serializeWorkspaceSession(bundle);
    assert.equal(isWorkspaceSessionCandidate('session.halosight.json', '{}'), true);
    assert.equal(isWorkspaceSessionCandidate('renamed.json', serialized), true);
    assert.equal(
      isWorkspaceSessionCandidate('legacy.cgsproj.json', '{"schema_version":"1.0"}'),
      false,
    );
  });
});

describe('workspaceSession: strict validation rejects malformed and oversized inputs cleanly', () => {
  it('rejects empty, invalid JSON, and oversized payloads', () => {
    const emptyRes = parseWorkspaceSessionJson('   ');
    assert.equal(emptyRes.ok, false);
    if (!emptyRes.ok) assert.equal(emptyRes.code, 'INVALID_JSON');

    const syntaxRes = parseWorkspaceSessionJson('{not-valid-json');
    assert.equal(syntaxRes.ok, false);
    if (!syntaxRes.ok) assert.equal(syntaxRes.code, 'INVALID_JSON');

    const huge = ' '.repeat(MAX_WORKSPACE_SESSION_BYTES + 64);
    const hugeRes = parseWorkspaceSessionJson(huge);
    assert.equal(hugeRes.ok, false);
    if (!hugeRes.ok) assert.equal(hugeRes.code, 'OVERSIZED_PAYLOAD');

    const customLimit = parseWorkspaceSessionJson(
      serializeWorkspaceSession(captureWorkspaceSession(makeSampleCaptureInput())),
      { maxBytes: 64 },
    );
    assert.equal(customLimit.ok, false);
    if (!customLimit.ok) assert.equal(customLimit.code, 'OVERSIZED_PAYLOAD');
  });

  it('rejects non-object roots, prototype pollution keys, wrong schema, and unsupported versions', () => {
    for (const badRoot of ['null', '[]', '"hello"', '42']) {
      const res = parseWorkspaceSessionJson(badRoot);
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.code, 'INVALID_ROOT');
    }

    const valid = captureWorkspaceSession(makeSampleCaptureInput());
    const protoPayload = `{"__proto__":{"polluted":true},${serializeWorkspaceSession(valid).slice(1)}`;
    const protoRes = parseWorkspaceSessionJson(protoPayload);
    assert.equal(protoRes.ok, false);
    if (!protoRes.ok) assert.equal(protoRes.code, 'FORBIDDEN_KEY');

    const nestedProto = validateWorkspaceSessionObject({
      ...valid,
      backendModeByToolkit: { constructor: 'preview' },
    });
    assert.equal(nestedProto.ok, false);
    if (!nestedProto.ok) assert.equal(nestedProto.code, 'FORBIDDEN_KEY');

    const wrongSchema = validateWorkspaceSessionObject({
      ...valid,
      schema: 'other.tool.session',
    });
    assert.equal(wrongSchema.ok, false);
    if (!wrongSchema.ok) assert.equal(wrongSchema.code, 'UNSUPPORTED_SCHEMA');

    const wrongVersion = validateWorkspaceSessionObject({
      ...valid,
      schemaVersion: 2,
    });
    assert.equal(wrongVersion.ok, false);
    if (!wrongVersion.ok) assert.equal(wrongVersion.code, 'UNSUPPORTED_VERSION');
  });

  it('rejects invalid enum values, out-of-range sightlines, and excessive/malformed backend overrides', () => {
    const base = captureWorkspaceSession(makeSampleCaptureInput());

    const invalidCases: Array<[string, Record<string, unknown>]> = [
      ['empty object.id', { object: { ...base.object, id: '   ' } }],
      ['control chars in object.id', { object: { ...base.object, id: 'halo\n123' } }],
      ['invalid scale', { object: { ...base.object, scale: 'GALAXY' } }],
      ['negative redshift', { object: { ...base.object, redshift: -0.5 } }],
      ['invalid workspaceTab', { workspaceTab: 'unknown-tab' }],
      ['invalid layoutMode', { layoutMode: 'quad' }],
      ['non-boolean swapPanes', { swapPanes: 'yes' }],
      ['invalid theme', { theme: 'sepia' }],
      ['invalid iconStyle', { iconStyle: 'neon-comic' }],
      ['invalid brandLogo', { brandLogo: 'retro_pixel' }],
      ['sightline impactB > 0.95', { sightline: { ...base.sightline, impactB: 1.25 } }],
      ['sightline azimuthDeg < 0', { sightline: { ...base.sightline, azimuthDeg: -10 } }],
      ['sightline inclinationDeg > 180', { sightline: { ...base.sightline, inclinationDeg: 195 } }],
      ['sightline NaN', { sightline: { ...base.sightline, impactB: Number.NaN } }],
      ['invalid colormap', { colormap: 'rainbow_slop' }],
      ['invalid activeField', { activeField: 'UnknownField' }],
      ['invalid backend toolkit key', { backendModeByToolkit: { 'BAD KEY!': 'upstream' } }],
      ['invalid backend mode', { backendModeByToolkit: { cloudy: 'cloud-magic' } }],
    ];

    for (const [label, patch] of invalidCases) {
      const res = validateWorkspaceSessionObject({ ...base, ...patch });
      assert.equal(res.ok, false, `Expected failure for case: ${label}`);
      if (!res.ok) {
        assert.equal(res.code, 'INVALID_FIELD', `Wrong code for case: ${label}`);
      }
    }

    const tooManyOverrides: Record<string, 'upstream'> = {};
    for (let i = 0; i < MAX_BACKEND_MODE_OVERRIDES + 1; i++) {
      tooManyOverrides[`tk_${i}`] = 'upstream';
    }
    const overflowRes = validateWorkspaceSessionObject({
      ...base,
      backendModeByToolkit: tooManyOverrides,
    });
    assert.equal(overflowRes.ok, false);
    if (!overflowRes.ok) assert.equal(overflowRes.code, 'INVALID_FIELD');
  });
});

describe('workspaceSession: deterministic restore via applyWorkspaceSession', () => {
  it('restores all 8 workspace domains cleanly when the target object exists', () => {
    const bundle: WorkspaceSessionBundleV1 = captureWorkspaceSession(makeSampleCaptureInput());
    const fakeObj: CosmicObject = {
      id: 'tng50_halo_412',
      name: 'TNG50 Halo 412',
      scale: 'CGM',
      suite: 'IllustrisTNG-50',
      redshift: 0.2512,
      massLabel: '12.1',
      boxSize: 600,
      unit: 'kpc',
      cells: 256,
    };

    const calls: string[] = [];
    let appliedOverrides: Record<string, string> = {};

    const summary = applyWorkspaceSession(bundle, {
      resolveObject: (id) => (id === fakeObj.id ? fakeObj : null),
      selectObject: (obj) => calls.push(`selectObject:${obj.id}`),
      setScale: (scale) => calls.push(`setScale:${scale}`),
      setWorkspaceTab: (tab) => calls.push(`tab:${tab}`),
      setLayoutMode: (layout, swap) => calls.push(`layout:${layout}:${String(swap)}`),
      setTheme: (theme, pref, accent) => calls.push(`theme:${theme}:${pref}:${accent}`),
      setIconAndLogoStyle: (icon, logo) => calls.push(`style:${icon}:${logo}`),
      setSightline: (sl) =>
        calls.push(`sightline:${sl.enabled}:${sl.impactB}:${sl.azimuthDeg}:${sl.inclinationDeg}`),
      setColormap: (cm, field) => calls.push(`colormap:${cm}:${field}`),
      setBackendModeOverrides: (overrides) => {
        appliedOverrides = overrides;
        calls.push(`backends:${Object.keys(overrides).join(',')}`);
      },
    });

    assert.equal(summary.objectMatched, true);
    assert.equal(summary.appliedObjectId, 'tng50_halo_412');
    assert.equal(summary.warnings.length, 0);
    assert.equal(summary.backendOverrideCount, 2);
    assert.deepEqual(appliedOverrides, { cloudy: 'preview', trident_yt: 'upstream' });
    assert.deepEqual(calls, [
      'selectObject:tng50_halo_412',
      'theme:light:light:sapphire',
      'style:obsidian-titanium:liquid_crystal',
      'layout:split:true',
      'tab:spectra',
      'colormap:cividis:OVI',
      'sightline:true:0.4235:137.46:62.79',
      'backends:cloudy,trident_yt',
    ]);
  });

  it('falls back to restoring scale and records a warning when the target object is missing', () => {
    const bundle = captureWorkspaceSession(makeSampleCaptureInput());
    let fallbackScale = '';

    const summary = applyWorkspaceSession(bundle, {
      resolveObject: () => null,
      selectObject: () => {
        throw new Error('selectObject should not be called when object is missing');
      },
      setScale: (scale) => {
        fallbackScale = scale;
      },
      setWorkspaceTab: () => {},
      setLayoutMode: () => {},
      setTheme: () => {},
      setIconAndLogoStyle: () => {},
      setSightline: () => {},
      setColormap: () => {},
      setBackendModeOverrides: () => {},
    });

    assert.equal(summary.objectMatched, false);
    assert.equal(summary.appliedObjectId, null);
    assert.equal(fallbackScale, 'CGM');
    assert.equal(summary.warnings.length, 1);
    assert.match(summary.warnings[0], /tng50_halo_412/);
  });
});

describe('ProjectBundleModal workspace session UI invariants', () => {
  it('wires Export/Import .halosight.json controls with single unified data-tooltip and zero forbidden dots', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/components/ProjectBundleModal.ts'),
      'utf8',
    );
    assert.match(src, /data-action="export-workspace-session"/);
    assert.match(src, /data-action="import-workspace-session"/);
    assert.match(src, /data-action="export-workspace-session"[\s\S]*?data-tooltip="/);
    assert.match(src, /data-action="import-workspace-session"[\s\S]*?data-tooltip="/);
    assert.ok(!src.includes('\u00b7'), 'ProjectBundleModal must not contain middle dot U+00B7');
    assert.ok(!src.includes('\u2022'), 'ProjectBundleModal must not contain bullet U+2022');
  });
});
