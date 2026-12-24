import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';

import {
  formatDeepLinkQuery,
  normalizeDeepLinkCam,
  normalizeDeepLinkLabId,
  normalizeDeepLinkLayer,
  normalizeDeepLinkPivot,
  parseDeepLinkParams,
} from '../deepLinks';
import {
  buildLocalFallbackQuery,
  buildProjectSlug,
  CGS_PROJECT_SCHEMA_VERSION,
  isSupportedProjectSchemaVersion,
  MAX_PROJECT_BUNDLE_BYTES,
  parseProjectBundleJson,
  sanitizeProjectBundle,
  serializeProjectBundle,
} from '../projectBundle';
import { createProjectBundleHandlers, handleImportSessionAction } from '../sessionBundleDispatcher';
import {
  applyWorkspaceSession,
  canonicalizeWorkspaceSession,
  captureWorkspaceSession,
  computeWorkspaceSessionDigest,
  isWorkspaceSessionCandidate,
  parseWorkspaceSessionJson,
  serializeWorkspaceSession,
  validateWorkspaceSessionObject,
  type WorkspaceSessionBundleV1,
  type WorkspaceSessionCaptureInput,
} from '../workspaceSession';
import { store } from '../../state/store';

function withHappyDom<T>(fn: () => Promise<T> | T): Promise<T> {
  const globals = globalThis as Record<string, unknown>;
  const prev = {
    window: globals.window,
    document: globals.document,
    localStorage: globals.localStorage,
    sessionStorage: globals.sessionStorage,
    requestAnimationFrame: globals.requestAnimationFrame,
  };
  const win = new Window({ url: 'http://localhost:5173/' });
  globals.window = win;
  globals.document = win.document;
  globals.localStorage = win.localStorage;
  globals.sessionStorage = win.sessionStorage;
  globals.requestAnimationFrame = (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  };
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      Object.assign(globals, prev);
      win.close();
    });
}

function makeSampleSessionInput(
  overrides: Partial<WorkspaceSessionCaptureInput> = {},
): WorkspaceSessionCaptureInput {
  return {
    appVersion: '0.9.4',
    capturedUtc: '2026-12-21T00:00:00.000Z',
    activeObject: {
      id: 'tng50_halo_472',
      scale: 'CGM',
      name: 'TNG50 Halo 472',
      suite: 'IllustrisTNG-50',
      redshift: 0.25,
    },
    workspaceTab: 'spectra',
    layoutMode: 'split',
    swapPanes: false,
    theme: 'dark',
    themePreference: 'dark',
    accentTheme: 'sapphire',
    iconStyle: 'obsidian-titanium',
    brandLogo: 'liquid_crystal',
    sightlineEnabled: true,
    ray: {
      impactB: 0.35,
      azimuthDeg: 120,
      inclinationDeg: 65,
    },
    colormap: 'inferno',
    activeField: 'OVI',
    camera: {
      position: [10, 20, 30],
      target: [0, 0, 0],
      up: [0, 0, 1],
      fov: 32,
      projection: 'persp',
      autoOrbit: false,
    },
    tfs: { OVI: 'v1:abc123' },
    backendModeByToolkit: { cloudy: 'preview' },
    ...overrides,
  };
}

function makeDeepObject(depth: number, leaf: Record<string, unknown>): Record<string, unknown> {
  let cur: Record<string, unknown> = leaf;
  for (let i = 0; i < depth; i += 1) {
    cur = { nested: cur };
  }
  return cur;
}

describe('R6 T5 PR B: deepLinks hardening & round-trips', () => {
  it('round-trips full valid deep-link queries including camera, pivot, projection, fov, oz, ot', () => {
    const input = {
      mode: 'research' as const,
      theme: 'light' as const,
      layer: 'OVI' as const,
      palette: 'viridis' as const,
      dataset: 'tng50/subhalo:472-a',
      lab: 'neutron-star',
      preset: 'sly4_v1',
      cam: '10,20,30,0,0,2',
      pv: '1.25,-2.55,0',
      proj: 'ortho' as const,
      fov: 35,
      oz: 1.5,
      ot: 95.25,
    };
    const query = formatDeepLinkQuery(input);
    const parsed = parseDeepLinkParams(query);
    assert.deepEqual(parsed, {
      ...input,
      cam: '10,20,30,0,0,1',
      pv: '1.3,-2.5,0',
    });
    assert.equal(formatDeepLinkQuery(parsed), query);
  });

  it('recovers cleanly from corrupt/malformed query strings and extreme numeric inputs', () => {
    assert.deepEqual(parseDeepLinkParams(null as unknown as string), {});
    assert.deepEqual(parseDeepLinkParams(undefined as unknown as string), {});
    assert.deepEqual(parseDeepLinkParams(42 as unknown as string), {});
    assert.deepEqual(parseDeepLinkParams(''), {});
    assert.deepEqual(parseDeepLinkParams('?' + 'a=1&'.repeat(5000)), {});

    assert.deepEqual(parseDeepLinkParams('??mode=explorer&theme=dark#ignored-fragment'), {
      mode: 'explorer',
      theme: 'dark',
    });
    assert.deepEqual(parseDeepLinkParams('?bad=%E0%A4%A&pct=%ZZ&mode=research&dataset=%E0%A4%A'), {
      mode: 'research',
    });
    assert.deepEqual(parseDeepLinkParams('?fov=0x20&oz=0x2&ot=1e-6'), {});

    const nullProto = Object.create(null);
    assert.equal(normalizeDeepLinkCam(nullProto), null);
    assert.equal(normalizeDeepLinkPivot(nullProto), null);
    assert.equal(normalizeDeepLinkLabId(nullProto), null);
    assert.equal(normalizeDeepLinkLayer(nullProto), null);
    assert.equal(normalizeDeepLinkCam('1e308,0,0,0,0,1'), null);
    assert.equal(normalizeDeepLinkPivot('1e308,0,0'), null);
    assert.equal(normalizeDeepLinkCam('0,0,0,0,0,0'), null);

    assert.equal(formatDeepLinkQuery(null as unknown as Parameters<typeof formatDeepLinkQuery>[0]), '');
    assert.equal(
      formatDeepLinkQuery({
        dataset: nullProto,
        lab: 'scale-ladder',
        preset: nullProto,
        ot: 1e-6,
      } as unknown as Parameters<typeof formatDeepLinkQuery>[0]),
      '?lab=scale-ladder',
    );
  });

  it('blocks prototype-pollution and inherited Object.prototype keys in lab, dataset, preset, and query keys', () => {
    for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']) {
      assert.equal(normalizeDeepLinkLabId(key), null, `lab must reject "${key}"`);
      assert.deepEqual(
        parseDeepLinkParams(`?lab=${encodeURIComponent(key)}&__proto__[polluted]=1&mode=research`),
        { mode: 'research' },
      );
      assert.equal(formatDeepLinkQuery({ lab: key }), '');
    }
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const parsed = parseDeepLinkParams(
        `?lab=${encodeURIComponent(key)}&dataset=${encodeURIComponent(key)}&preset=${encodeURIComponent(key)}&__proto__[polluted]=1&mode=research`,
      );
      assert.deepEqual(parsed, { mode: 'research' });
      assert.equal(formatDeepLinkQuery({ lab: key, dataset: key, preset: key }), '');
    }
    const presetCheck = parseDeepLinkParams('?lab=scale-ladder&preset=constructor');
    assert.deepEqual(presetCheck, { lab: 'scale-ladder' });
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });
});

describe('R6 T5 PR B: workspaceSession hardening & round-trips', () => {
  it('round-trips camera, tfs, and backend overrides with stable digest', () => {
    const captured = captureWorkspaceSession(makeSampleSessionInput());
    const raw = serializeWorkspaceSession(captured);
    const parsed = parseWorkspaceSessionJson(raw);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.deepEqual(parsed.session, captured);
      assert.equal(parsed.digest, computeWorkspaceSessionDigest(captured));
    }
  });

  it('handles malformed JSON, invalid maxBytes, cyclic objects, excessive depth, camera overflow, and tfs limits', () => {
    assert.equal(parseWorkspaceSessionJson(null as unknown as string).ok, false);
    assert.equal(parseWorkspaceSessionJson('{broken').ok, false);

    const validJson = serializeWorkspaceSession(captureWorkspaceSession(makeSampleSessionInput()));
    const badMax = parseWorkspaceSessionJson(validJson, { maxBytes: Number.NaN });
    assert.equal(badMax.ok, true);
    const negMax = parseWorkspaceSessionJson(validJson, { maxBytes: -10 });
    assert.equal(negMax.ok, true);

    const base = captureWorkspaceSession(makeSampleSessionInput()) as unknown as Record<string, unknown>;
    const cyclic: Record<string, unknown> = { ...base };
    cyclic.self = cyclic;
    const cyclicRes = validateWorkspaceSessionObject(cyclic);
    assert.equal(cyclicRes.ok, true);

    const deepRes = validateWorkspaceSessionObject({
      ...base,
      extra: makeDeepObject(34, { ok: true }),
    });
    assert.equal(deepRes.ok, false);
    if (!deepRes.ok) assert.equal(deepRes.code, 'INVALID_FIELD');

    const overflowCam = validateWorkspaceSessionObject({
      ...base,
      camera: {
        position: [1e308, 0, 0],
        target: [-1e308, 0, 0],
        up: [0, 0, 1],
        fov: 32,
        projection: 'persp',
      },
    });
    assert.equal(overflowCam.ok, false);
    if (!overflowCam.ok) assert.equal(overflowCam.code, 'INVALID_FIELD');

    const tooManyTfs: Record<string, string> = {};
    for (let i = 0; i < 65; i += 1) {
      tooManyTfs[`F${i}`] = 'v1:x';
    }
    const tfRes = validateWorkspaceSessionObject({ ...base, tfs: tooManyTfs });
    assert.equal(tfRes.ok, false);
    if (!tfRes.ok) assert.equal(tfRes.code, 'INVALID_FIELD');

    assert.equal(isWorkspaceSessionCandidate(null as unknown as string, '{}'), false);
    assert.equal(isWorkspaceSessionCandidate('a.json', null as unknown as string), false);
    assert.equal(isWorkspaceSessionCandidate('a.json', '{"schema":"halosight.workspace-session","x":1}'), true);
    assert.equal(
      isWorkspaceSessionCandidate('a.json', '{"notes":"\\"halosight.workspace-session\\""}'),
      false,
    );
  });

  it('rejects schema/version mismatches and deep or non-enumerable prototype-pollution keys', () => {
    const base = captureWorkspaceSession(makeSampleSessionInput());
    for (const badVersion of ['1', 0, 2, 1.5, null, undefined]) {
      const res = validateWorkspaceSessionObject({ ...base, schemaVersion: badVersion });
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.code, 'UNSUPPORTED_VERSION');
    }

    const deepProto = validateWorkspaceSessionObject({
      ...base,
      extra: makeDeepObject(12, { ['__proto__']: { polluted: true } }),
    });
    assert.equal(deepProto.ok, false);
    if (!deepProto.ok) assert.equal(deepProto.code, 'FORBIDDEN_KEY');

    const nonEnum = { ...base } as Record<string, unknown>;
    Object.defineProperty(nonEnum, 'constructor', { value: { polluted: true }, enumerable: false });
    const nonEnumRes = validateWorkspaceSessionObject(nonEnum);
    assert.equal(nonEnumRes.ok, false);
    if (!nonEnumRes.ok) assert.equal(nonEnumRes.code, 'FORBIDDEN_KEY');

    const capturedBadKeys = captureWorkspaceSession(
      makeSampleSessionInput({
        tfs: { constructor: 'bad', prototype: 'bad', OVI: 'v1:ok' },
        backendModeByToolkit: { prototype: 'preview', cloudy: 'upstream' },
      }),
    );
    assert.deepEqual(Object.keys(capturedBadKeys.tfs ?? {}), ['OVI']);
    assert.deepEqual(Object.keys(capturedBadKeys.backendModeByToolkit), ['cloudy']);

    const canon = canonicalizeWorkspaceSession({
      ...base,
      tfs: { constructor: 'bad', OVI: 'v1:ok' },
      backendModeByToolkit: { prototype: 'preview', cloudy: 'upstream' } as WorkspaceSessionBundleV1['backendModeByToolkit'],
    });
    assert.deepEqual(Object.keys(canon.tfs ?? {}), ['OVI']);
    assert.deepEqual(Object.keys(canon.backendModeByToolkit), ['cloudy']);

    let adapterCalled = false;
    const summary = applyWorkspaceSession(
      { ...base, schemaVersion: 99 } as unknown as WorkspaceSessionBundleV1,
      {
        resolveObject: () => {
          adapterCalled = true;
          return null;
        },
        selectObject: () => { adapterCalled = true; },
        setScale: () => { adapterCalled = true; },
        setWorkspaceTab: () => { adapterCalled = true; },
        setLayoutMode: () => { adapterCalled = true; },
        setTheme: () => { adapterCalled = true; },
        setIconAndLogoStyle: () => { adapterCalled = true; },
        setSightline: () => { adapterCalled = true; },
        setColormap: () => { adapterCalled = true; },
        setBackendModeOverrides: () => { adapterCalled = true; },
      },
    );
    assert.equal(adapterCalled, false);
    assert.ok(summary.warnings.length > 0);
    assert.match(summary.warnings[0], /schemaVersion/i);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });
});

describe('R6 T5 PR B: projectBundle hardening & round-trips', () => {
  it('round-trips valid bundles for schema versions 1, 1.0, and 1.0.0 with fingerprint intact', () => {
    for (const version of ['1', '1.0', '1.0.0']) {
      assert.equal(isSupportedProjectSchemaVersion(version), true);
      const raw = JSON.stringify({
        schema_version: version,
        app_version: '0.9.4',
        title: 'Roundtrip Bundle',
        author: 'Tanmay Singh',
        notes: 'Valid notes',
        created_utc: '2026-12-21T00:00:00Z',
        ui_mode: 'research',
        theme: 'dark',
        dataset: { id: 'native-tng50-472', simulation_code: 'TNG50-1', halo_id: 'Subhalo 472', redshift: 0.25 },
        viewport: {
          layer: 'OVI',
          palette: 'inferno',
          stretch: 'log',
          azimuth_deg: 35,
          elevation_deg: 22,
          zoom_kpc: 240,
          adaptive_svo_enabled: true,
          camera: { position: [100, 0, 0], target: [0, 0, 0], up: [0, 0, 1], fov: 30, projection: 'persp' },
        },
        sightline: { enabled: true, impact_kpc: 45, angle_deg: 10, ions: ['HI', 'OVI'] },
        active_lab: { lab_id: 'scale-ladder', preset_id: 'cgm' },
        tags: ['cgm'],
        fingerprint: 'a'.repeat(64),
      });
      const parsed = parseProjectBundleJson(raw);
      assert.equal(parsed.ok, true);
      if (parsed.ok) {
        assert.deepEqual(parsed.warnings, []);
        assert.equal(parsed.bundle.schema_version, version);
        assert.equal(parsed.bundle.fingerprint, 'a'.repeat(64));
        const reserialized = parseProjectBundleJson(serializeProjectBundle(parsed.bundle));
        assert.equal(reserialized.ok, true);
        if (reserialized.ok) {
          assert.deepEqual(reserialized.bundle, parsed.bundle);
        }
      }
    }
  });

  it('rejects unsupported schema versions, oversized payloads, and malformed JSON cleanly', () => {
    assert.equal(parseProjectBundleJson('').ok, false);
    assert.equal(parseProjectBundleJson(null as unknown as string).ok, false);
    assert.equal(parseProjectBundleJson('{bad').ok, false);
    assert.equal(parseProjectBundleJson('[]').ok, false);
    assert.equal(parseProjectBundleJson('"str"').ok, false);
    assert.equal(parseProjectBundleJson('x'.repeat(MAX_PROJECT_BUNDLE_BYTES + 16)).ok, false);

    for (const badVer of ['2.0', '99.0', 'v1', 2, true, {}]) {
      assert.equal(isSupportedProjectSchemaVersion(badVer), false);
      const res = parseProjectBundleJson(JSON.stringify({ schema_version: badVer, title: 'Bad' }));
      assert.equal(res.ok, false);
      if (!res.ok) assert.match(res.error, /schema_version/i);
    }

    const sanitizedBadVer = sanitizeProjectBundle({
      schema_version: '2.0',
      title: 'Future',
      fingerprint: 'b'.repeat(64),
    });
    assert.ok(sanitizedBadVer.warnings.some((w) => /schema_version/i.test(w)));
    assert.equal(sanitizedBadVer.bundle.fingerprint, '');

    const sanitizedBadVerType = sanitizeProjectBundle({ schema_version: 2, title: 'BadType' });
    assert.equal(sanitizedBadVerType.bundle.schema_version, CGS_PROJECT_SCHEMA_VERSION);
    assert.ok(sanitizedBadVerType.warnings.some((w) => /schema_version/i.test(w)));
  });

  it('handles Object.create(null), non-numeric coercions, bad camera, and prototype-pollution guards', () => {
    const nullProto = Object.create(null);
    const sanitized = sanitizeProjectBundle({
      title: 'NullProtoSafe',
      dataset: { redshift: nullProto },
      viewport: {
        azimuth_deg: '',
        elevation_deg: true,
        zoom_kpc: false,
        camera: {
          position: [1e308, 0, 0],
          target: [-1e308, 0, 0],
          up: [0, 0, 1],
          fov: 22,
          projection: 'persp',
        },
      },
      sightline: { impact_kpc: nullProto, angle_deg: '0x10', ions: ['OVI'] },
      active_lab: { lab_id: 'constructor', preset_id: '__proto__' },
    });
    assert.equal(sanitized.bundle.dataset.redshift, 0);
    assert.equal(sanitized.bundle.viewport.azimuth_deg, 35);
    assert.equal(sanitized.bundle.viewport.elevation_deg, 22);
    assert.equal(sanitized.bundle.viewport.zoom_kpc, 240);
    assert.equal(sanitized.bundle.viewport.camera, undefined);
    assert.equal(sanitized.bundle.sightline.impact_kpc, 45);
    assert.equal(sanitized.bundle.sightline.angle_deg, 0);
    assert.equal(sanitized.bundle.active_lab, null);

    assert.equal(buildProjectSlug(null as unknown as string), 'halosight-project');
    assert.ok(buildLocalFallbackQuery(null as never).includes('mode=research'));
    assert.ok(
      buildLocalFallbackQuery({
        ...sanitized.bundle,
        viewport: {
          ...sanitized.bundle.viewport,
          camera: { position: 'bad' as never, target: null as never, up: [] as never, fov: Number.NaN, projection: 'persp' },
        },
      }).includes('mode=research'),
    );

    const protoJson = '{"__proto__":{"polluted":true},"title":"Evil"}';
    const protoRes = parseProjectBundleJson(protoJson);
    assert.equal(protoRes.ok, false);
    if (!protoRes.ok) assert.match(protoRes.error, /Forbidden key|forbidden/i);

    const nestedProtoJson = '{"viewport":{"constructor":{"prototype":{"polluted":true}}}}';
    assert.equal(parseProjectBundleJson(nestedProtoJson).ok, false);

    const deepJson = JSON.stringify({
      title: 'Deep',
      extra: makeDeepObject(34, { ok: true }),
    });
    const deepRes = parseProjectBundleJson(deepJson);
    assert.equal(deepRes.ok, false);
    if (!deepRes.ok) assert.match(deepRes.error, /depth/i);

    const directPolluted: Record<string, unknown> = {
      title: 'Direct',
      fingerprint: 'c'.repeat(64),
      extra: makeDeepObject(12, {}),
    };
    Object.defineProperty(
      ((directPolluted.extra as Record<string, unknown>).nested as Record<string, unknown>),
      'prototype',
      { value: { polluted: true }, enumerable: false },
    );
    const directRes = sanitizeProjectBundle(directPolluted);
    assert.ok(directRes.warnings.some((w) => /forbidden/i.test(w)));
    assert.equal(directRes.bundle.fingerprint, '');
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });
});

describe('R6 T5 PR B: sessionBundleDispatcher hardening', () => {
  it('rejects malformed, version-mismatched, and prototype-polluted cgs-session imports without throwing', async () => {
    await withHappyDom(async () => {
      const toasts: Array<{ msg: string; sub?: string }> = [];
      let poseCalls = 0;
      const host = {
        spectra: { el: document.createElement('div'), hydrateAnalysisCatalogForRef: () => {} } as never,
        split: { setRatio: () => {} } as never,
        viewport: { applyCameraPose: () => { poseCalls += 1; } },
        setActiveRightTab: () => {},
        applyAnalysisSessionState: () => {},
        showToast: (msg: string, sub?: string) => {
          toasts.push({ msg, sub });
        },
      };

      const prevTheme = store.get().theme;
      const badPayloads: unknown[] = [
        null,
        [],
        'not-an-object',
        { schema: 'wrong-schema', schemaVersion: 1, theme: prevTheme === 'dark' ? 'light' : 'dark' },
        { schema: 'cgs-session', schemaVersion: 2 },
        { schema: 'cgs-session', schemaVersion: '1' },
        { schema: Object.create(null) },
        { schema: 'cgs-session', schemaVersion: 1, extra: makeDeepObject(12, { ['__proto__']: { polluted: true } }) },
        { schema: 'cgs-session', schemaVersion: 1, extra: makeDeepObject(34, { ok: true }) },
      ];

      for (const bad of badPayloads) {
        await handleImportSessionAction(host, bad as Record<string, unknown>);
      }
      assert.equal(toasts.length, badPayloads.length);
      assert.ok(toasts.every((t) => t.msg === 'Session import rejected'));
      assert.equal(store.get().theme, prevTheme);
      assert.equal(poseCalls, 0);

      // Valid session with malformed nested ray / camera / pinnedReference / analysis does not throw
      const nullProto = Object.create(null);
      await handleImportSessionAction(host, {
        schema: 'cgs-session',
        schemaVersion: 1,
        ray: { impactB: nullProto, azimuthDeg: '', inclinationDeg: true },
        camera: { position: 'not-a-vec3', fov: Number.NaN },
        pinnedReference: [],
        analysis: 'bad-analysis',
      });
      assert.equal(toasts[toasts.length - 1].msg, 'Restored research session');
      assert.equal(({} as Record<string, unknown>).polluted, undefined);

      // A stored turbulence and estimator are kept; a session that stored none opens with the defaults, whatever is set now.
      const open = (spectraControls: Record<string, unknown>) =>
        handleImportSessionAction(host, { schema: 'cgs-session', schemaVersion: 1, spectraControls });
      await open({ snr: 20, bTurbKms: 5, estimator: 'nearest_cell' });
      assert.equal(store.get().spectraControls.bTurbKms, 5);
      assert.equal(store.get().spectraControls.estimator, 'nearest_cell');
      await open({ snr: 20 });
      assert.equal(store.get().spectraControls.bTurbKms, 0);
      assert.equal(store.get().spectraControls.estimator, undefined);
    });
  });

  it('guards applyProjectBundle against forbidden keys, unsupported version, corrupt camera, and constructor lab_id', async () => {
    await withHappyDom(async () => {
      let poseCalls = 0;
      let labCalls = 0;
      const handlers = createProjectBundleHandlers({
        spectra: { getActiveSpectra: () => [] } as never,
        viewport: {
          getCameraPose: () => null,
          applyCameraPose: () => { poseCalls += 1; },
        },
        isAdaptiveLodOpen: () => false,
        setUiMode: () => {},
        applyLayerFromParam: () => {},
        applyPaletteFromParam: () => {},
        openLabByDeepLinkId: () => {
          labCalls += 1;
          return true;
        },
        activateWorkspace: () => {},
      });

      const prevZoom = store.get().zoomHalfExtent;
      const badBundleBase = sanitizeProjectBundle({
        schema_version: '1.0',
        viewport: { zoom_kpc: 12, layer: 'OVI', palette: 'inferno', stretch: 'log', azimuth_deg: 0, elevation_deg: 0, adaptive_svo_enabled: false },
      }).bundle;

      await handlers.applyProjectBundle(null as never);
      await handlers.applyProjectBundle({ ...badBundleBase, schema_version: '2.0' });
      await handlers.applyProjectBundle({
        ...badBundleBase,
        extra: makeDeepObject(10, { ['__proto__']: { polluted: true } }),
      } as never);
      assert.equal(store.get().zoomHalfExtent, prevZoom);
      assert.equal(poseCalls, 0);

      // Corrupt camera pose must not throw "cam.position is not iterable"
      await handlers.applyProjectBundle(
        {
          ...badBundleBase,
          viewport: {
            ...badBundleBase.viewport,
            azimuth_deg: Number.NaN,
            elevation_deg: Number.NaN,
            zoom_kpc: Number.NaN,
            camera: { position: 'not-iterable', target: [0, 0, 0], up: [0, 0, 1], fov: 22, projection: 'persp' },
          },
          active_lab: { lab_id: 'constructor', preset_id: '__proto__' },
        } as never,
        { openLab: true },
      );
      assert.equal(poseCalls, 0);
      assert.equal(labCalls, 0);
      assert.equal(({} as Record<string, unknown>).polluted, undefined);
    });
  });
});
