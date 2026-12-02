import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { parseRecentProjectsPayload, writeRecentProjects } from '../../components/ProjectBundleModal';
import { normalizeDeepLinkLabId, parseDeepLinkParams } from '../../lib/deepLinks';
import { sanitizeProjectBundle } from '../../lib/projectBundle';
import { EXTENDED_TOOLKIT_SPECS, FLAGSHIP_TOOLKIT_SPECS } from '../../lib/toolkitRegistry';
import {
  buildDemoCgmSteps,
  describeMacroStep,
  MacroStore,
  validateMacroStepKind,
} from '../macroStore';
import {
  SETTINGS_SCHEMA_ID,
  SETTINGS_SCHEMA_VERSION,
  SETTINGS_STORAGE_KEY,
  SettingsStore,
} from '../settingsStore';
import { store } from '../store';
import { isPopoutSearch, parseWorkspaceFromSearch } from '../workspaceRouter';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  public setItemCalls = 0;
  public throwQuotaOnSet = false;

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.setItemCalls += 1;
    if (this.throwQuotaOnSet) {
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.map.set(key, String(value));
  }
}

describe('Finding 1: ProjectBundleModal recent projects sanitization, quota reporting & import validation', () => {
  it('sanitizes partial/corrupt localStorage recent project entries and drops invalid records', () => {
    const raw = JSON.stringify([
      null,
      'bad-entry',
      { bundle: null },
      { bundle: { title: '' } },
      {
        // Partial bundle missing savedAtUtc, dataset, viewport, sightline
        bundle: {
          title: 'Recovered Partial Project',
          sightline: { impact_kpc: Number.NaN },
        },
      },
    ]);

    const parsed = parseRecentProjectsPayload(raw);
    assert.equal(parsed.length, 1);
    const rec = parsed[0];
    assert.equal(rec.bundle.title, 'Recovered Partial Project');
    assert.equal(typeof rec.savedAtUtc, 'string');
    assert.ok(rec.savedAtUtc.length >= 19);
    assert.equal(typeof rec.bundle.dataset.halo_id, 'string');
    assert.equal(typeof rec.bundle.viewport.layer, 'string');
    assert.equal(Number.isFinite(rec.bundle.sightline.impact_kpc), true);
  });

  it('returns false from writeRecentProjects when localStorage throws QuotaExceededError', () => {
    const prevLocal = globalThis.localStorage;
    const mem = new MemoryStorage();
    mem.throwQuotaOnSet = true;
    Object.defineProperty(globalThis, 'localStorage', { value: mem, configurable: true });
    try {
      const ok = writeRecentProjects([]);
      assert.equal(ok, false);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { value: prevLocal, configurable: true });
    }
  });

  it('guards handleImportFile() against report.valid === false and checks writeRecentProjects() return', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/components/ProjectBundleModal.ts'),
      'utf8',
    );
    assert.match(src, /report\.valid === false/);
    assert.match(src, /const persisted = writeRecentProjects\(this\.recentProjects\)/);
  });
});

describe('Finding 2: MacroStore deep validation, sessionStorage hardening & prototype pollution guard', () => {
  it('rejects partial steps with missing or non-finite required fields in importBundle()', () => {
    const ms = new MacroStore();

    const missingImpact = ms.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        steps: [
          {
            id: 's1',
            label: 'Bad sightline',
            kind: { type: 'cast_sightline', ion: 'OVI' },
          },
        ],
      }),
    );
    assert.equal(missingImpact.ok, false);
    assert.match(missingImpact.error ?? '', /impact_kpc/);

    const missingOutflow = ms.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        steps: [
          {
            id: 's1',
            label: 'Bad outflow',
            kind: { type: 'run_outflow_analysis' },
          },
        ],
      }),
    );
    assert.equal(missingOutflow.ok, false);
    assert.match(missingOutflow.error ?? '', /r_shell_kpc/);

    const badRedshift = validateMacroStepKind({
      type: 'run_igm_p1d',
      redshift: Number.NaN,
      n_skewers: 10,
      k_min_s_km: 0.001,
      k_max_s_km: 0.1,
    });
    assert.equal(badRedshift.ok, false);
  });

  it('blocks __proto__, constructor, and prototype keys in params and setParamOverride()', () => {
    const ms = new MacroStore();
    const res = ms.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        steps: [],
        params: [
          { name: '__proto__', label: 'evil', kind: 'string', value: 'polluted', description: '' },
          { name: 'constructor', label: 'evil', kind: 'string', value: 'polluted', description: '' },
          { name: 'prototype', label: 'evil', kind: 'string', value: 'polluted', description: '' },
          { name: 'impact_kpc', label: 'Impact', kind: 'float', value: 45, description: '' },
        ],
      }),
    );
    assert.equal(res.ok, true);
    const overrides = ms.get().paramOverrides;
    assert.equal(Object.prototype.hasOwnProperty.call(overrides, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(overrides, 'constructor'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(overrides, 'prototype'), false);
    assert.equal(overrides.impact_kpc?.value, 45);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    ms.setParamOverride({
      name: '__proto__',
      label: 'evil',
      kind: 'string',
      value: 'x',
      description: '',
    });
    assert.equal(Object.prototype.hasOwnProperty.call(ms.get().paramOverrides, '__proto__'), false);
  });

  it('drops corrupt steps from sessionStorage on restore so describeMacroStep() never throws', () => {
    const prevSession = globalThis.sessionStorage;
    const mem = new MemoryStorage();
    mem.setItem(
      'cgs_macro_recorder_v1',
      JSON.stringify({
        title: 'Corrupt Session',
        steps: [
          { id: 'bad-1', label: 'Partial sightline', enabled: true, kind: { type: 'cast_sightline' } },
          { id: 'bad-2', label: 'Partial outflow', enabled: true, kind: { type: 'run_outflow_analysis' } },
          buildDemoCgmSteps()[1],
        ],
        paramOverrides: {
          __proto__: { name: '__proto__', kind: 'string', value: 'x' },
          ion: { name: 'ion', label: 'Ion', kind: 'string', value: 'OVI', description: '' },
        },
      }),
    );
    Object.defineProperty(globalThis, 'sessionStorage', { value: mem, configurable: true });
    try {
      const restored = new MacroStore();
      assert.equal(restored.get().steps.length, 1);
      assert.equal(restored.get().steps[0].kind.type, 'set_camera');
      assert.ok(describeMacroStep(restored.get().steps[0]).length > 0);
      assert.equal(Object.prototype.hasOwnProperty.call(restored.get().paramOverrides, '__proto__'), false);
      assert.equal(restored.get().paramOverrides.ion?.value, 'OVI');
    } finally {
      Object.defineProperty(globalThis, 'sessionStorage', { value: prevSession, configurable: true });
    }
  });
});

describe('Finding 3: StudioStore finite guards in updateSpectraControls() and updateTransfer()', () => {
  it('prevents NaN and Infinity poisoning in updateSpectraControls() and updateTransfer()', () => {
    const beforeSpec = { ...store.get().spectraControls };
    const beforeTransfer = { ...store.get().transfer };

    store.updateSpectraControls({
      rUV: Number.NaN,
      rEUV: Number.POSITIVE_INFINITY,
      rXray: undefined as unknown as number,
      snr: Number.NaN,
      velWindow: Number.NEGATIVE_INFINITY,
    });

    const afterSpec = store.get().spectraControls;
    assert.equal(Number.isFinite(afterSpec.rUV), true);
    assert.equal(Number.isFinite(afterSpec.rEUV), true);
    assert.equal(Number.isFinite(afterSpec.rXray), true);
    assert.equal(Number.isFinite(afterSpec.snr), true);
    assert.equal(Number.isFinite(afterSpec.velWindow), true);
    assert.equal(afterSpec.rUV, beforeSpec.rUV);

    store.updateTransfer({
      densityGain: Number.NaN,
      floor: Number.POSITIVE_INFINITY,
      gamma: Number.NaN,
      shade: Number.NEGATIVE_INFINITY,
      gmax: Number.NaN,
      slicePos: Number.NaN,
    });

    const afterTransfer = store.get().transfer;
    assert.equal(Number.isFinite(afterTransfer.densityGain), true);
    assert.equal(Number.isFinite(afterTransfer.floor), true);
    assert.equal(Number.isFinite(afterTransfer.gamma), true);
    assert.equal(Number.isFinite(afterTransfer.shade), true);
    assert.equal(Number.isFinite(afterTransfer.gmax), true);
    assert.equal(Number.isFinite(afterTransfer.slicePos), true);
    assert.equal(afterTransfer.densityGain, beforeTransfer.densityGain);
  });
});

describe('Findings 4 & 5: Exhaustive macro replay and cancellation guards', () => {
  it('implements all 16 MacroStepKind variants in main.ts replayMacroStep() and awaits viewport readiness', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const requiredCases = [
      'load_snapshot',
      'fetch_tng_subhalo',
      'set_camera',
      'set_rendering',
      'cast_sightline',
      'fit_voigt_multiplet',
      'compute_radial_profiles',
      'compute_galaxy_props',
      'run_bayesian_absorber',
      'run_outflow_analysis',
      'run_dm_halo_fit',
      'run_igm_p1d',
      'run_mhd_topology',
      'export_fits',
      'export_votable',
      'generate_bibtex',
    ];
    for (const stepType of requiredCases) {
      assert.match(mainSrc, new RegExp(`case '${stepType}':`));
    }
    assert.match(mainSrc, /viewport\.waitForReady\(/);
  });

  it('provides cancellable replay and AbortController compilation in MacroRecorderModal', () => {
    const modalSrc = readFileSync(
      resolve(process.cwd(), 'src/components/MacroRecorderModal.ts'),
      'utf8',
    );
    assert.match(modalSrc, /cancelReplay\(/);
    assert.match(modalSrc, /Stop Replay/);
    assert.match(modalSrc, /this\.replayAbortCtrl = ctrl/);
    assert.match(modalSrc, /this\.compileAbortCtrl = ctrl/);
    assert.match(modalSrc, /if \(wasRecording && !wasAborted && this\.openState\)/);
  });
});

describe('Findings 6 & 7: URL deep-links (?tab=, ?object=, popout) and all 30 toolkits + 5 labs', () => {
  it('parses ?tab= workspaces without forcing popout mode and supports ?object= / ?objectId=', () => {
    assert.equal(parseWorkspaceFromSearch('?tab=3d-view'), 'cgm');
    assert.equal(parseWorkspaceFromSearch('?tab=2d-maps'), 'fits');
    assert.equal(parseWorkspaceFromSearch('?tab=spectra'), 'spectra');
    assert.equal(parseWorkspaceFromSearch('?tab=studio'), 'studio');

    assert.equal(isPopoutSearch('?workspace=fits'), false);
    assert.equal(isPopoutSearch('?ws=spectra'), false);
    assert.equal(isPopoutSearch('?tab=studio'), false);
    assert.equal(isPopoutSearch('?workspace=fits&popout=1'), true);

    assert.equal(parseDeepLinkParams('?object=native-tng50-472').dataset, 'native-tng50-472');
    assert.equal(parseDeepLinkParams('?objectId=cgm-mw-1').dataset, 'cgm-mw-1');
    assert.equal(parseDeepLinkParams('?lab=neutronstar').lab, 'neutron-star');
    assert.equal(parseDeepLinkParams('?lab=stellarevo').lab, 'stellar-evo');
    assert.equal(parseDeepLinkParams('?lab=isochrone').lab, 'stellar-evo');
  });

  it('accepts all 38 Dual-Engine Toolkits and 5 science labs in deepLinks and preserves active_lab in project bundles', () => {
    const allToolkits = [...FLAGSHIP_TOOLKIT_SPECS, ...EXTENDED_TOOLKIT_SPECS];
    assert.equal(allToolkits.length, 39);
    for (const spec of allToolkits) {
      const normalized = normalizeDeepLinkLabId(spec.id);
      assert.equal(normalized, spec.id, `Toolkit "${spec.id}" must be accepted by normalizeDeepLinkLabId`);
      if (spec.deepLinkLabId) {
        assert.equal(
          normalizeDeepLinkLabId(spec.deepLinkLabId),
          spec.id,
          `Toolkit alias "${spec.deepLinkLabId}" must map to "${spec.id}"`,
        );
      }
      const { bundle } = sanitizeProjectBundle({
        title: `Bundle for ${spec.name}`,
        active_lab: { lab_id: spec.id, preset_id: 'default' },
      });
      assert.equal(bundle.active_lab?.lab_id, spec.id);
    }

    const extraLabs = [
      'cmb-spectra',
      'jwst-nebular',
      'xray-binary',
      'cosmo-evo',
      'galactic-dynamics',
    ];
    for (const labId of extraLabs) {
      assert.equal(normalizeDeepLinkLabId(labId), labId);
      const { bundle } = sanitizeProjectBundle({
        title: `Bundle for ${labId}`,
        active_lab: { lab_id: labId, preset_id: null },
      });
      assert.equal(bundle.active_lab?.lab_id, labId);
    }
  });
});

describe('Finding 8: SettingsStore schema versioning, migration, QuotaExceededError, and storage listener cleanup', () => {
  it('persists schemaVersion, validates schema on importJson, cleans up storage listener on dispose(), and avoids re-persisting cross-tab updates', () => {
    const prevLocal = globalThis.localStorage;
    const prevWindow = globalThis.window;
    const prevDoc = globalThis.document;
    const prevRaf = globalThis.requestAnimationFrame;
    const mem = new MemoryStorage();
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    const fakeEl = {
      dataset: {} as Record<string, string>,
      setAttribute: () => {},
      getAttribute: () => null,
      removeAttribute: () => {},
      classList: { add: () => {}, remove: () => {}, toggle: () => false, contains: () => false },
      style: { setProperty: () => {}, getPropertyValue: () => '', removeProperty: () => '' },
    };
    const fakeWindow = {
      location: { search: '', hash: '', pathname: '/', origin: 'http://localhost' },
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent: () => true,
    };

    Object.defineProperty(globalThis, 'localStorage', { value: mem, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true });
    Object.defineProperty(globalThis, 'document', {
      value: {
        documentElement: fakeEl,
        body: fakeEl,
        querySelector: () => null,
        querySelectorAll: () => [],
      },
      configurable: true,
    });
    Object.defineProperty(globalThis, 'requestAnimationFrame', {
      value: (cb: FrameRequestCallback) => {
        cb(0);
        return 0;
      },
      configurable: true,
    });

    try {
      const s = new SettingsStore();
      const persisted = JSON.parse(mem.getItem(SETTINGS_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
      assert.equal(persisted.schemaVersion, SETTINGS_SCHEMA_VERSION);
      assert.equal(persisted.schema, SETTINGS_SCHEMA_ID);

      // Reject unknown/unsupported schema
      const badSchema = s.importJson(JSON.stringify({ schema: 'cgs.settings.v99', settings: { fontScale: 110 } }));
      assert.equal(badSchema.ok, false);
      assert.match(badSchema.error ?? '', /Unsupported settings schema/);

      // Accept and migrate v1 schema
      const v1Res = s.importJson(JSON.stringify({ schema: 'cgs.settings.v1', settings: { theme: 'light', fontScale: 110 } }));
      assert.equal(v1Res.ok, true);
      assert.equal(s.get().themePreference, 'light');
      assert.equal(s.get().fontScale, 110);

      // Cross-tab storage event updates state WITHOUT re-persisting back to localStorage
      const writesBefore = mem.setItemCalls;
      mem.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({ schemaVersion: 2, fontScale: 120 }),
      );
      const writesAfterSetup = mem.setItemCalls;
      assert.equal(writesAfterSetup, writesBefore + 1);
      for (const fn of listeners.get('storage') ?? []) {
        fn({ key: SETTINGS_STORAGE_KEY, newValue: mem.getItem(SETTINGS_STORAGE_KEY) });
      }
      assert.equal(s.get().fontScale, 120);
      assert.equal(mem.setItemCalls, writesAfterSetup, 'Cross-tab storage event must not re-persist');

      // QuotaExceededError is recorded instead of silently lost
      mem.throwQuotaOnSet = true;
      s.update({ fontScale: 90 });
      assert.ok(s.getLastPersistError()?.includes('QuotaExceededError'));
      mem.throwQuotaOnSet = false;

      // dispose() removes window storage listener
      assert.equal(listeners.get('storage')?.size, 1);
      s.dispose();
      assert.equal(listeners.get('storage')?.size, 0);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { value: prevLocal, configurable: true });
      Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true });
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
      Object.defineProperty(globalThis, 'requestAnimationFrame', { value: prevRaf, configurable: true });
    }
  });
});
