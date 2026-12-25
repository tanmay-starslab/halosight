import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  readShowExplanationsOverride,
  writeShowExplanationsPreference,
} from '../../lib/scienceExplainer';
import * as settingsBarrel from '../settings';
import {
  AI_PROVIDER_DEFAULTS,
  COSMOLOGY_PRESET_SPECS,
  EXPERIENCE_MODE_STORAGE_KEY,
  INSTRUMENT_PRESET_SPECS,
  SETTINGS_SCHEMA_ID,
  SETTINGS_SCHEMA_VERSION,
  SETTINGS_STORAGE_KEY,
  SettingsStore,
  clampAiTemperature,
  clearAiProviderApiKey,
  getAiKeyStorageMode,
  getAiModelCapabilities,
  getAiProviderApiKey,
  getCosmologyPresetSpec,
  getDefaultAiToolAllowlist,
  getDefaultSettings,
  getEffectiveAiKeyStorageMode,
  getInstrumentPresetSpec,
  getWorkspaceLayoutPresetSpec,
  isAiToolAllowed,
  migratePersistedSettings,
  ION_MODEL_MOVED_KEY,
  sanitizeAiProviderProfile,
  sanitizeAiToolAllowlist,
  sanitizeBackendModeByToolkit,
  sanitizeSettingsPatch,
  setAiKeyStorageMode,
  setAiProviderApiKey,
  settingsStore,
} from '../settingsStore';
import { store } from '../store';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  public setItemCalls = 0;
  public throwOnGet = false;
  public throwOnSet = false;

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.throwOnGet) {
      throw new Error('SecurityError: storage denied');
    }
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
    if (this.throwOnSet) {
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.map.set(key, String(value));
  }
}

interface FakeEnvOptions {
  withBody?: boolean;
}

function installFakeEnv(opts: FakeEnvOptions = {}) {
  const prevLocal = globalThis.localStorage;
  const prevSession = globalThis.sessionStorage;
  const prevWindow = globalThis.window;
  const prevDoc = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;

  const local = new MemoryStorage();
  const session = new MemoryStorage();
  const windowListeners = new Map<string, Set<(ev: unknown) => void>>();
  const mediaListeners = new Set<() => void>();
  const dispatchedEvents: Array<{ type: string; detail?: unknown }> = [];
  const styleProps = new Map<string, string>();
  const attrs = new Map<string, string>();
  const classSet = new Set<string>();

  const fakeEl = {
    dataset: {} as Record<string, string>,
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    removeAttribute: (k: string) => attrs.delete(k),
    classList: {
      add: (...cls: string[]) => cls.forEach((c) => classSet.add(c)),
      remove: (...cls: string[]) => cls.forEach((c) => classSet.delete(c)),
      toggle: (c: string, force?: boolean) => {
        const next = force !== undefined ? force : !classSet.has(c);
        if (next) classSet.add(c);
        else classSet.delete(c);
        return next;
      },
      contains: (c: string) => classSet.has(c),
    },
    style: {
      setProperty: (k: string, v: string) => styleProps.set(k, v),
      getPropertyValue: (k: string) => styleProps.get(k) ?? '',
      removeProperty: (k: string) => {
        const prev = styleProps.get(k) ?? '';
        styleProps.delete(k);
        return prev;
      },
    },
  };

  const fakeWindow = {
    location: { search: '', hash: '', pathname: '/', origin: 'http://localhost' },
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: (_type: string, fn: () => void) => {
        mediaListeners.add(fn);
      },
      removeEventListener: (_type: string, fn: () => void) => {
        mediaListeners.delete(fn);
      },
    }),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
    dispatchEvent: (ev: Event) => {
      dispatchedEvents.push({
        type: ev.type,
        detail: (ev as CustomEvent).detail,
      });
      return true;
    },
  };

  const fakeDoc: Record<string, unknown> = {
    documentElement: fakeEl,
    body: opts.withBody === false ? null : fakeEl,
    querySelector: () => null,
    querySelectorAll: () => [],
  };

  Object.defineProperty(globalThis, 'localStorage', { value: local, configurable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: session, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    value: (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    },
    configurable: true,
  });

  return {
    local,
    session,
    fakeEl,
    fakeDoc,
    styleProps,
    windowListeners,
    mediaListeners,
    dispatchedEvents,
    fireStorageEvent(key: string, newValue: string | null) {
      for (const fn of Array.from(windowListeners.get('storage') ?? [])) {
        fn({ key, newValue });
      }
    },
    restore() {
      Object.defineProperty(globalThis, 'localStorage', { value: prevLocal, configurable: true });
      Object.defineProperty(globalThis, 'sessionStorage', { value: prevSession, configurable: true });
      Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true });
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
      Object.defineProperty(globalThis, 'requestAnimationFrame', {
        value: prevRaf,
        configurable: true,
      });
    },
  };
}

describe('settingsStore recovery audit: corrupt, malformed, and partial localStorage', () => {
  it('recovers cleanly to defaults across corrupt JSON, non-object roots, and throwing storage', () => {
    const env = installFakeEnv();
    const defaults = getDefaultSettings();
    const corruptPayloads = [
      '{corrupt json',
      '{"fontScale": 120',
      '',
      'null',
      '42',
      'true',
      '"hello"',
      '[1, 2, 3]',
      '{"schema":"cgs.settings.v2","settings":"not-an-object"}',
      '{"schema":"cgs.settings.v2","settings":[1,2,3]}',
      '{"schema":123,"schemaVersion":"bad","settings":null}',
    ];

    try {
      for (const raw of corruptPayloads) {
        env.local.clear();
        env.local.setItem(SETTINGS_STORAGE_KEY, raw);
        const s = new SettingsStore();
        assert.equal(s.get().fontScale, defaults.fontScale, `payload=${raw}`);
        assert.equal(s.get().themePreference, defaults.themePreference, `payload=${raw}`);
        assert.equal(s.get().aiProvider, defaults.aiProvider, `payload=${raw}`);
        assert.equal(s.get().defaultInstrument, defaults.defaultInstrument, `payload=${raw}`);
        assert.equal(s.get().fpsCap, defaults.fpsCap, `payload=${raw}`);
        s.dispose();
      }

      // Throwing localStorage.getItem during startup does not throw uncaught
      env.local.throwOnGet = true;
      const throwingStore = new SettingsStore();
      assert.equal(throwingStore.get().accentTheme, defaults.accentTheme);
      assert.equal(throwingStore.get().cacheQuotaMb, defaults.cacheQuotaMb);
      throwingStore.dispose();
      env.local.throwOnGet = false;
    } finally {
      env.restore();
    }
  });

  it('recovers valid fields from partial localStorage, expands layout presets, and preserves cross-tab profiles', () => {
    const env = installFakeEnv();
    try {
      // Partial preset-only storage expands split pct & density consistently with update()/importJson()
      env.local.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 1,
          theme: 'light',
          workspaceLayoutPreset: 'spectra_focus',
          experienceMode: 'not-valid',
          showBeginnerExplanations: true,
          ionizationTable: 'hm12',
          aiToolPolicy: 'read_only_auto',
        }),
      );
      env.local.setItem(ION_MODEL_MOVED_KEY, '1');
      const s = new SettingsStore();
      assert.equal(s.get().themePreference, 'light');
      assert.equal(s.get().theme, 'light');
      assert.equal(s.get().workspaceLayoutPreset, 'spectra_focus');
      assert.equal(
        s.get().defaultSpectraSplitPct,
        getWorkspaceLayoutPresetSpec('spectra_focus').spectraSplitPct,
      );
      assert.equal(s.get().uiDensity, 'standard');
      assert.equal(s.get().experienceMode, 'guided');
      assert.equal(s.get().showBeginnerExplanations, true);
      assert.equal(s.get().ionizationTable, 'fg11');
      assert.equal(s.get().aiToolPolicy, 'auto_readonly');

      // Explicit split override in partial storage wins over preset default
      env.local.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({
          workspaceLayoutPreset: 'compact',
          defaultSpectraSplitPct: 51,
        }),
      );
      const overrideStore = new SettingsStore('cgs-tab-new');
      assert.equal(overrideStore.get().workspaceLayoutPreset, 'compact');
      assert.equal(overrideStore.get().defaultSpectraSplitPct, 51);
      assert.equal(overrideStore.get().uiDensity, 'compact');
      overrideStore.dispose();

      // Cross-tab partial update preserves omitted aiProfiles and aiToolAllowlist entries without re-persisting
      s.updateAiProviderProfile('anthropic', {
        baseUrl: 'https://anthropic.custom.example/v1',
        modelId: 'claude-opus-4-20250514',
      });
      s.setAiToolAllowed('slurm', true);
      const writesBefore = env.local.setItemCalls;

      env.fireStorageEvent(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 2,
          aiProfiles: { openai: { modelId: 'gpt-4.1-mini' } },
          aiToolAllowlist: { export: false },
        }),
      );
      assert.equal(s.get().aiProfiles.anthropic.baseUrl, 'https://anthropic.custom.example/v1');
      assert.equal(s.get().aiProfiles.anthropic.modelId, 'claude-opus-4-20250514');
      assert.equal(s.get().aiProfiles.openai.modelId, 'gpt-4.1-mini');
      assert.equal(s.get().aiToolAllowlist.slurm, true);
      assert.equal(s.get().aiToolAllowlist.export, false);
      assert.equal(env.local.setItemCalls, writesBefore);

      // Corrupt cross-tab storage event is ignored safely
      env.fireStorageEvent(SETTINGS_STORAGE_KEY, '{invalid-json');
      assert.equal(s.get().aiProfiles.openai.modelId, 'gpt-4.1-mini');
      assert.equal(env.local.setItemCalls, writesBefore);

      // Invalid cross-tab EXPERIENCE_MODE_STORAGE_KEY update is ignored without writing
      env.fireStorageEvent(EXPERIENCE_MODE_STORAGE_KEY, 'expert');
      assert.equal(s.get().experienceMode, 'guided');
      assert.equal(env.local.setItemCalls, writesBefore);

      // Valid cross-tab EXPERIENCE_MODE_STORAGE_KEY update syncs to StudioStore.
      // (setItemCalls is not asserted here because the module singleton SettingsStore also
      // subscribes to the shared StudioStore and persists when experienceMode changes.)
      env.fireStorageEvent(EXPERIENCE_MODE_STORAGE_KEY, 'advanced');
      assert.equal(s.get().experienceMode, 'advanced');
      assert.equal(s.get().showBeginnerExplanations, false);
      assert.equal(store.get().experienceMode, 'advanced');

      // importJson handles non-string input and schema objects with non-callable toString
      const nonStr = s.importJson(null as unknown as string);
      assert.equal(nonStr.ok, false);
      const badSchemaObj = s.importJson('{"schema":{"toString":1},"settings":{"fontScale":110}}');
      assert.equal(badSchemaObj.ok, false);
      assert.match(badSchemaObj.error ?? '', /Unsupported settings schema/);
      const badVerObj = s.importJson('{"schemaVersion":{"toString":1},"settings":{"fontScale":110}}');
      assert.equal(badVerObj.ok, false);
      assert.match(badVerObj.error ?? '', /Unsupported settings schemaVersion/);

      s.dispose();
    } finally {
      settingsStore.reset();
      env.restore();
    }
  });
});

describe('settings and other tabs', () => {
  const saved = (env: ReturnType<typeof installFakeEnv>) =>
    JSON.parse(env.local.getItem(SETTINGS_STORAGE_KEY) ?? '{}') as Record<string, unknown>;

  it('a view setting of another tab is not taken over, a shared preference is', () => {
    const env = installFakeEnv();
    try {
      const s = new SettingsStore();
      env.fireStorageEvent(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({
          ...getDefaultSettings(),
          ionizationTable: 'fg11',
          velocityFrame: 'observed',
          uiDensity: 'compact',
          workspaceLayoutPreset: 'compact',
          fontScale: 110,
        }),
      );
      assert.equal(s.get().ionizationTable, 'fg20');
      assert.equal(s.get().velocityFrame, 'rest');
      assert.equal(s.get().uiDensity, getDefaultSettings().uiDensity);
      assert.equal(s.get().workspaceLayoutPreset, getDefaultSettings().workspaceLayoutPreset);
      assert.equal(s.get().fontScale, 110);

      s.dispose();
    } finally {
      env.restore();
    }
  });

  it('keeps the view settings of each window through a reload and in its pop-outs', () => {
    const env = installFakeEnv();
    // Like a browser: an event only for a key whose value changed.
    const last = new Map<string, string>();
    const tell = () => {
      for (const key of ['cgs.window-views', SETTINGS_STORAGE_KEY]) {
        const value = env.local.getItem(key) ?? '';
        if (last.get(key) !== value) env.fireStorageEvent(key, value);
        last.set(key, value);
      }
    };
    try {
      const a = new SettingsStore('cgs-tab-a');
      const b = new SettingsStore('cgs-tab-b');
      b.update({ ionizationTable: 'fg11' });
      tell();
      assert.equal(a.get().ionizationTable, 'fg20');

      // Saving something else in one tab does not undo what another chose last.
      a.update({ fontScale: 110 });
      assert.equal(saved(env).ionizationTable, 'fg11');
      assert.equal(saved(env).fontScale, 110);

      const reloaded = new SettingsStore('cgs-tab-b');
      const popOut = new SettingsStore('cgs-tab-a');
      const fresh = new SettingsStore('cgs-tab-c');
      assert.deepEqual([popOut, reloaded, fresh].map((s) => s.get().ionizationTable), ['fg20', 'fg11', 'fg11']);
      assert.equal(saved(env).ionizationTable, 'fg11', 'starting changes nothing for later tabs');

      a.update({ velocityFrame: 'observed' });
      tell();
      assert.deepEqual([popOut, reloaded, fresh].map((s) => s.get().velocityFrame), ['observed', 'rest', 'rest']);

      a.update({ ionizationTable: 'fg11', velocityFrame: 'rest' });
      b.update({ ionizationTable: 'fg20', velocityFrame: 'rest' });
      tell();
      a.update({ ionizationTable: 'fg20' });
      tell();
      assert.equal(popOut.get().ionizationTable, 'fg20', 'also when another tab had saved that value before');

      a.reset();
      assert.equal(saved(env).ionizationTable, 'fg20', 'a reset covers every setting');
      for (const s of [a, b, popOut, reloaded, fresh]) s.dispose();
    } finally {
      env.restore();
    }
  });
});

describe('move to CLOUDY c23.01 / FG20', () => {
  // What 0.9.4 saved on every start, whether or not the user had touched the model ('hm12' before 0.9.0).
  const old = (table: string) =>
    JSON.stringify({ schemaVersion: 2, schema: 'cgs.settings.v2', ...getDefaultSettings(), ionizationTable: table });

  for (const table of ['fg11', 'hm12']) {
    it(`moves a saved ${table} once, and never after the user went back`, () => {
      const env = installFakeEnv();
      try {
        env.local.setItem(SETTINGS_STORAGE_KEY, old(table));
        const first = new SettingsStore();
        assert.equal(first.get().ionizationTable, 'fg20');
        assert.equal(first.takeIonModelMoved(), true);
        assert.equal(first.takeIonModelMoved(), false, 'the notice is shown once');
        const second = new SettingsStore('cgs-tab-second');
        assert.equal(second.get().ionizationTable, 'fg20', 'the next tab starts on the new model too');
        second.dispose();
        first.update({ ionizationTable: 'fg11' });
        first.dispose();
        const next = new SettingsStore('cgs-tab-new');
        assert.equal(next.get().ionizationTable, 'fg11');
        assert.equal(next.takeIonModelMoved(), false);
        next.dispose();
      } finally {
        env.restore();
      }
    });
  }

  it('leaves new users, CIE users and imported settings alone', () => {
    const env = installFakeEnv();
    try {
      const fresh = new SettingsStore();
      assert.equal(fresh.takeIonModelMoved(), false);
      const res = fresh.importJson(old('fg11'));
      assert.equal(res.ok, true);
      assert.equal(fresh.get().ionizationTable, 'fg11', 'a file that names a model keeps it');
      fresh.dispose();
      const again = new SettingsStore('cgs-tab-new');
      assert.equal(again.get().ionizationTable, 'fg11', 'a choice made on the new version stays');
      again.dispose();
      env.local.clear();
      env.local.setItem(SETTINGS_STORAGE_KEY, old('cie'));
      const cie = new SettingsStore();
      assert.equal(cie.get().ionizationTable, 'cie');
      assert.equal(cie.takeIonModelMoved(), false);
      cie.dispose();
    } finally {
      env.restore();
    }
  });
});

describe('settingsStore recovery audit: invalid enums, non-finite values, and barrel parity', () => {
  it('drops invalid enums and non-finite numbers cleanly while normalizing -0 fpsCap', () => {
    const sanitized = sanitizeSettingsPatch({
      tooltipsEnabled: 'yes',
      tooltipDelayMs: Number.NaN,
      gpuTier: 'ultra',
      tooltipShowShortcuts: 1,
      tooltipShowPhysics: null,
      tooltipShowDetails: {},
      experienceMode: 'wizard',
      showBeginnerExplanations: 'true',
      theme: 'sepia',
      themePreference: 'midnight',
      accentTheme: 'neon',
      workspaceLayoutPreset: 'quad',
      brandLogo: 'retro',
      iconStyle: 'pixel',
      colorblindSafe: 'off',
      mathTypography: 'mathjax',
      uiDensity: 'tiny',
      fontScale: Number.POSITIVE_INFINITY,
      uiBrightness: Number.NaN,
      defaultSpectraSplitPct: Number.NEGATIVE_INFINITY,
      reducedMotion: 0,
      soundEnabled: 'on',
      defaultScale: 'LSS',
      showPerfFooter: 'no',
      terminalFontSize: '14',
      terminalHeightPx: Number.NaN,
      terminalAutoSaveArtifacts: 1,
      rendererPreference: 'vulkan',
      svoBrickBudgetMb: '512',
      fpsCap: 77,
      powerSaveMode: 'auto',
      defaultCameraProjection: 'isometric',
      viewportExposure: Number.POSITIVE_INFINITY,
      defaultInstrument: 'JWST_FAKE',
      lsfMode: 'magic',
      velocityFrame: 'galactic',
      ionizationTable: 'unknown_table',
      continuumOrder: Number.NaN,
      cosmologyPreset: 'desi99',
      cacheQuotaMb: 999,
      slurmPartition: 12345,
      slurmCores: '32',
      backendModeByToolkit: ['not-an-object'],
      aiProvider: 'skynet',
      aiBaseUrl: 42,
      aiModelId: null,
      aiUseServerEnv: 'yes',
      aiProfiles: 'bad',
      aiToolPolicy: 'yolo',
      aiToolAllowlist: [],
      aiFallbackProvider: 'skynet',
      aiMaxToolSteps: Number.NaN,
      aiTokenBudget: Number.POSITIVE_INFINITY,
    });

    assert.deepEqual(sanitized, {});

    // -0 for fpsCap normalizes to +0
    const zeroFps = sanitizeSettingsPatch({ fpsCap: -0 });
    assert.equal(Object.is(zeroFps.fpsCap, 0), true);

    // Invalid themePreference falls back to valid theme
    const fallbackTheme = sanitizeSettingsPatch({ themePreference: 'bogus', theme: 'light' });
    assert.equal(fallbackTheme.theme, 'light');
    assert.equal(fallbackTheme.themePreference, 'light');

    // Invalid experienceMode falls back to valid showBeginnerExplanations
    const fallbackExp = sanitizeSettingsPatch({
      experienceMode: 'bogus',
      showBeginnerExplanations: true,
    });
    assert.equal(fallbackExp.experienceMode, 'guided');
    assert.equal(fallbackExp.showBeginnerExplanations, true);

    // Invalid fields inside aiProfiles fall back cleanly per field
    const profile = sanitizeAiProviderProfile('openai', {
      baseUrl: 'javascript:alert(1)',
      modelId: '   \n\t  ',
      reasoningEffort: 'extreme',
      temperature: Number.NaN,
      maxOutputTokens: 'lots',
    });
    assert.equal(profile.baseUrl, AI_PROVIDER_DEFAULTS.openai.baseUrl);
    assert.equal(profile.modelId, AI_PROVIDER_DEFAULTS.openai.modelId);
    assert.equal(profile.reasoningEffort, AI_PROVIDER_DEFAULTS.openai.defaultReasoningEffort);
    assert.equal(profile.temperature, AI_PROVIDER_DEFAULTS.openai.defaultTemperature);
    assert.equal(profile.maxOutputTokens, AI_PROVIDER_DEFAULTS.openai.defaultMaxOutputTokens);

    // Non-object runtime inputs to update()/profile/backend helpers do not throw
    const env = installFakeEnv();
    try {
      const s = new SettingsStore();
      s.update(null as unknown as Record<string, never>);
      s.update([] as unknown as Record<string, never>);
      s.updateAiProviderProfile('openai', null as unknown as Record<string, never>);
      assert.equal(s.getBackendMode(null as unknown as string), 'auto');
      s.setBackendMode(null as unknown as string, 'preview');
      assert.equal(s.get().fontScale, 100);
      s.dispose();
    } finally {
      env.restore();
    }

    // settings.ts barrel re-exports core API identically
    assert.equal(settingsBarrel.SETTINGS_STORAGE_KEY, SETTINGS_STORAGE_KEY);
    assert.equal(settingsBarrel.SETTINGS_SCHEMA_ID, SETTINGS_SCHEMA_ID);
    assert.equal(settingsBarrel.SETTINGS_SCHEMA_VERSION, SETTINGS_SCHEMA_VERSION);
    assert.equal(settingsBarrel.getDefaultSettings, getDefaultSettings);
    assert.equal(settingsBarrel.sanitizeSettingsPatch, sanitizeSettingsPatch);
  });
});

describe('settingsStore recovery audit: prototype-pollution hardening', () => {
  it('blocks __proto__, constructor, and prototype keys across storage, importJson, backend modes, allowlists, and lookups', () => {
    const env = installFakeEnv();
    try {
      const hostileJson =
        '{"__proto__":{"polluted":true,"fontScale":120},"constructor":{"prototype":{"polluted2":true}},"prototype":{"polluted3":true},"backendModeByToolkit":{"__proto__":"upstream","constructor":"preview","prototype":"upstream","cloudy":"upstream"},"aiProfiles":{"__proto__":{"modelId":"evil"},"constructor":{"modelId":"evil"},"openai":{"modelId":"gpt-4.1-mini"}},"aiToolAllowlist":{"__proto__":true,"constructor":true,"slurm":true}}';

      env.local.setItem(SETTINGS_STORAGE_KEY, hostileJson);
      const s = new SettingsStore();

      const probe = {} as Record<string, unknown>;
      assert.equal(probe.polluted, undefined);
      assert.equal(probe.polluted2, undefined);
      assert.equal(probe.polluted3, undefined);
      assert.equal(s.get().fontScale, 100);
      assert.equal(s.get().aiProfiles.openai.modelId, 'gpt-4.1-mini');
      assert.equal(s.get().aiToolAllowlist.slurm, true);
      assert.equal(Object.prototype.hasOwnProperty.call(s.get().backendModeByToolkit, '__proto__'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(s.get().backendModeByToolkit, 'constructor'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(s.get().backendModeByToolkit, 'prototype'), false);
      assert.equal(s.getBackendMode('cloudy'), 'upstream');
      assert.equal(s.getBackendMode('constructor'), 'auto');
      assert.equal(s.getBackendMode('prototype'), 'auto');
      assert.equal(s.getBackendMode('__proto__'), 'auto');

      // importJson with only prototype-pollution keys fails cleanly with no recognized settings
      const pollutedImport = s.importJson(
        '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted2":true}}}',
      );
      assert.equal(pollutedImport.ok, false);
      assert.equal(probe.polluted, undefined);
      assert.equal(probe.polluted2, undefined);

      // setBackendMode, setAiToolAllowed, updateAiProviderProfile ignore unsafe keys
      s.setBackendMode('constructor', 'preview');
      s.setBackendMode('prototype', 'upstream');
      s.setBackendMode('__proto__', 'preview');
      assert.equal(Object.prototype.hasOwnProperty.call(s.get().backendModeByToolkit, 'constructor'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(s.get().backendModeByToolkit, 'prototype'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(s.get().backendModeByToolkit, '__proto__'), false);

      s.setAiToolAllowed('__proto__' as never, true);
      s.setAiToolAllowed('constructor' as never, true);
      assert.equal(Object.prototype.hasOwnProperty.call(s.get().aiToolAllowlist, '__proto__'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(s.get().aiToolAllowlist, 'constructor'), false);

      s.updateAiProviderProfile('__proto__' as never, { modelId: 'evil' });
      s.updateAiProviderProfile('constructor' as never, { modelId: 'evil' });
      assert.equal(Object.prototype.hasOwnProperty.call(s.get().aiProfiles, '__proto__'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(s.get().aiProfiles, 'constructor'), false);

      // Key helpers ignore invalid provider IDs
      assert.equal(getAiKeyStorageMode('__proto__' as never), 'session');
      assert.equal(getEffectiveAiKeyStorageMode('__proto__' as never), 'none');
      assert.equal(setAiProviderApiKey('__proto__' as never, 'sk-evil', 'device'), false);
      assert.equal(getAiProviderApiKey('__proto__' as never), undefined);
      setAiKeyStorageMode('constructor' as never, 'device');
      clearAiProviderApiKey('prototype' as never);

      // migratePersistedSettings strips unsafe keys
      const migrated = migratePersistedSettings(
        JSON.parse('{"__proto__":{"x":1},"constructor":{"y":2},"prototype":{"z":3},"theme":"light"}'),
      );
      assert.equal(Object.prototype.hasOwnProperty.call(migrated, '__proto__'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(migrated, 'constructor'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(migrated, 'prototype'), false);
      assert.equal(migrated.themePreference, 'light');

      // Inherited prototype properties are ignored by sanitizeSettingsPatch, sanitizeAiToolAllowlist, isAiToolAllowed
      const inheritedRaw = Object.create({ fontScale: 120, theme: 'light' }) as Record<string, unknown>;
      inheritedRaw.uiDensity = 'compact';
      assert.deepEqual(sanitizeSettingsPatch(inheritedRaw), { uiDensity: 'compact' });

      const inheritedAllowlist = Object.create({ raycast: false }) as Record<string, boolean>;
      assert.equal(sanitizeAiToolAllowlist(inheritedAllowlist).raycast, getDefaultAiToolAllowlist().raycast);
      assert.equal(isAiToolAllowed('raycast', inheritedAllowlist), false);
      assert.equal(isAiToolAllowed('__proto__', JSON.parse('{"__proto__":true}')), false);
      assert.equal(isAiToolAllowed('constructor', JSON.parse('{"constructor":true}')), false);

      // sanitizeBackendModeByToolkit drops constructor/prototype/whitespace variants
      const cleanedBackends = sanitizeBackendModeByToolkit({
        '  constructor  ': 'upstream',
        prototype: 'preview',
        __proto__: 'upstream',
        pyneb: 'preview',
      });
      assert.deepEqual(cleanedBackends, { pyneb: 'preview' });

      // Spec & capability lookups ignore prototype keys and non-strings
      assert.equal(getInstrumentPresetSpec('toString' as never), INSTRUMENT_PRESET_SPECS.COS_G130M);
      assert.equal(getInstrumentPresetSpec('constructor' as never), INSTRUMENT_PRESET_SPECS.COS_G130M);
      assert.equal(getCosmologyPresetSpec('toString' as never), COSMOLOGY_PRESET_SPECS.planck18);
      assert.equal(getCosmologyPresetSpec('__proto__' as never), COSMOLOGY_PRESET_SPECS.planck18);
      assert.deepEqual(getAiModelCapabilities('openai', 'toString'), {
        supportsEffort: false,
        fixedTemperature: null,
        tokenParam: 'max_tokens',
      });
      assert.deepEqual(getAiModelCapabilities('gemini', 'constructor'), {
        supportsEffort: false,
        fixedTemperature: null,
        tokenParam: 'maxOutputTokens',
      });
      assert.deepEqual(getAiModelCapabilities(null as unknown as string, undefined as unknown as string), {
        supportsEffort: false,
        fixedTemperature: null,
        tokenParam: 'max_tokens',
      });

      s.dispose();
    } finally {
      env.restore();
    }
  });
});

describe('settingsStore recovery audit: subscriber cleanup, re-entrancy, and reset consistency', () => {
  it('isolates throwing subscribers, cloned changed sets, mid-notify subscribe/unsubscribe, and double unsubscribe', () => {
    const env = installFakeEnv();
    try {
      const s = new SettingsStore();
      const events: string[] = [];
      let lateCalls = 0;

      const unsubA = s.subscribe((st, changed) => {
        events.push(`A:${st.fontScale}`);
        changed.clear(); // must not affect B
        if (st.fontScale === 110) {
          unsubB();
          s.subscribe(() => {
            lateCalls += 1;
          });
        }
        throw new Error('boom from A');
      });

      const unsubB = s.subscribe((st, changed) => {
        events.push(`B:${st.fontScale}:${changed.has('fontScale')}`);
      });

      const unsubC = s.subscribe((st, changed) => {
        events.push(`C:${st.fontScale}:${changed.has('fontScale')}`);
      });

      s.update({ fontScale: 110 });
      assert.deepEqual(events, ['A:110', 'C:110:true']);
      assert.equal(lateCalls, 0, 'subscriber added during notification must not fire for in-flight update');

      // Double unsubscribe is safe and idempotent
      unsubA();
      unsubA();
      unsubB();
      unsubC();

      s.update({ fontScale: 120 });
      assert.equal(lateCalls, 1);
      s.dispose();
    } finally {
      env.restore();
    }
  });

  it('delivers re-entrant updates in strict causal FIFO order with matching AI event details and aborts infinite loops', () => {
    const env = installFakeEnv();
    try {
      const s = new SettingsStore();
      const logA: Array<{ scale: number; provider: string }> = [];
      const logB: Array<{ scale: number; provider: string }> = [];

      s.subscribe((st) => {
        logA.push({ scale: st.fontScale, provider: st.aiProvider });
        if (st.fontScale === 110) {
          s.update({ fontScale: 120, aiProvider: 'openai' });
          assert.equal(s.get().fontScale, 120, 'state updates synchronously even during re-entrancy');
          assert.equal(s.get().aiProvider, 'openai');
        }
      });

      s.subscribe((st) => {
        logB.push({ scale: st.fontScale, provider: st.aiProvider });
      });

      s.update({ fontScale: 110, aiProvider: 'gemini' });

      assert.deepEqual(logA, [
        { scale: 110, provider: 'gemini' },
        { scale: 120, provider: 'openai' },
      ]);
      assert.deepEqual(logB, [
        { scale: 110, provider: 'gemini' },
        { scale: 120, provider: 'openai' },
      ]);

      const aiEvents = env.dispatchedEvents.filter((e) => e.type === 'cgs:ai-config-changed');
      assert.equal(aiEvents.length, 2);
      assert.equal((aiEvents[0].detail as { provider: string }).provider, 'gemini');
      assert.equal((aiEvents[1].detail as { provider: string }).provider, 'openai');
      s.dispose();

      // Infinite ping-pong loop is capped cleanly
      const loopStore = new SettingsStore();
      let seen = 0;
      const origWarn = console.warn;
      const warns: unknown[][] = [];
      console.warn = (...args: unknown[]) => {
        warns.push(args);
      };
      try {
        loopStore.subscribe((st) => {
          seen += 1;
          loopStore.update({ fontScale: st.fontScale === 110 ? 120 : 110 });
        });
        loopStore.update({ fontScale: 110 });
      } finally {
        console.warn = origWarn;
      }
      assert.ok(seen > 1 && seen <= 65, `expected bounded re-entrant count, got ${seen}`);
      assert.ok(warns.some((w) => String(w[0]).includes('Aborted re-entrant subscriber notification loop')));
      loopStore.dispose();
    } finally {
      env.restore();
    }
  });

  it('cleans up storage, matchMedia, DOMContentLoaded listeners, and halts notifications when dispose() runs mid-notify', () => {
    const env = installFakeEnv({ withBody: false });
    try {
      const s = new SettingsStore();
      assert.equal(env.windowListeners.get('storage')?.size, 1);
      assert.equal(env.mediaListeners.size, 1);
      assert.equal(env.windowListeners.get('DOMContentLoaded')?.size, 1);

      // dispose() invoked inside a subscriber stops remaining subscribers and AI event dispatch
      let afterDisposeCalled = false;
      s.subscribe(() => {
        s.dispose();
      });
      s.subscribe(() => {
        afterDisposeCalled = true;
      });

      s.update({ aiProvider: 'ollama' });
      assert.equal(afterDisposeCalled, false);
      assert.equal(env.dispatchedEvents.length, 0);
      assert.equal(env.windowListeners.get('storage')?.size, 0);
      assert.equal(env.mediaListeners.size, 0);
      assert.equal(env.windowListeners.get('DOMContentLoaded')?.size, 0);

      // Double dispose is safe
      s.dispose();
      assert.equal(env.windowListeners.get('storage')?.size, 0);
    } finally {
      env.restore();
    }
  });

  it('does not clobber fields with undefined, clears explanation override before reset listeners, and heals corrupt storage on reset()', () => {
    const env = installFakeEnv();
    try {
      const s = new SettingsStore();
      s.update({ fontScale: 110, uiDensity: 'compact' });

      // Explicit undefined in partial patch must not overwrite existing state
      s.update({
        fontScale: undefined as unknown as 100,
        uiDensity: 'standard',
      });
      assert.equal(s.get().fontScale, 110);
      assert.equal(s.get().uiDensity, 'standard');

      // Reset clears Show/Hide Explanations override BEFORE notifying listeners even when experienceMode is already 'advanced'
      writeShowExplanationsPreference(true);
      assert.equal(readShowExplanationsOverride(), true);
      let overrideSeenInListener: boolean | null = true;
      s.subscribe(() => {
        overrideSeenInListener = readShowExplanationsOverride();
      });
      s.reset();
      assert.equal(overrideSeenInListener, null);
      assert.equal(readShowExplanationsOverride(), null);
      assert.equal(s.get().fontScale, getDefaultSettings().fontScale);

      // When in-memory state already matches defaults, reset() heals corrupt/wiped localStorage silently
      let notifiedOnNoopReset = false;
      s.subscribe(() => {
        notifiedOnNoopReset = true;
      });
      env.local.setItem(SETTINGS_STORAGE_KEY, '{corrupt');
      env.fakeEl.dataset.fontScale = '999';
      s.reset();
      assert.equal(notifiedOnNoopReset, false);
      assert.equal(env.fakeEl.dataset.fontScale, '100');
      const healed = JSON.parse(env.local.getItem(SETTINGS_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
      assert.equal(healed.fontScale, 100);
      assert.equal(healed.schemaVersion, SETTINGS_SCHEMA_VERSION);
      assert.equal(healed.schema, SETTINGS_SCHEMA_ID);

      s.dispose();
    } finally {
      writeShowExplanationsPreference(null);
      env.restore();
    }
  });

  it('applies latest state (not initial snapshot) to document.body on DOMContentLoaded and normalizes clampAiTemperature(-0)', () => {
    assert.ok(Object.is(clampAiTemperature(-0), 0), 'clampAiTemperature(-0) must return +0');
    assert.ok(Object.is(clampAiTemperature(-0.001), 0), 'clampAiTemperature(-0.001) must return +0');
    assert.ok(Object.is(clampAiTemperature(Number.NaN, -0), 0), 'clampAiTemperature(NaN, -0) must return +0');

    const env = installFakeEnv({ withBody: false });
    try {
      const s = new SettingsStore();
      const domListeners = env.windowListeners.get('DOMContentLoaded');
      assert.equal(domListeners?.size, 1);

      // Mutate settings while document.body is still null
      s.update({ fontScale: 120, uiDensity: 'compact', accentTheme: 'crimson' });
      assert.equal(env.fakeEl.dataset.fontScale, '120');
      assert.equal(env.fakeEl.dataset.density, 'compact');
      assert.equal(env.fakeEl.dataset.accentTheme, 'crimson');
      assert.equal(domListeners?.size, 1, 'should not stack duplicate DOMContentLoaded listeners');

      // Attach a distinct body element and fire DOMContentLoaded
      const fakeBody = {
        dataset: {} as Record<string, string>,
      };
      env.fakeDoc.body = fakeBody;
      for (const fn of Array.from(domListeners ?? [])) {
        domListeners?.delete(fn); // simulate { once: true }
        fn({ type: 'DOMContentLoaded' });
      }
      assert.equal(fakeBody.dataset.fontScale, '120');
      assert.equal(fakeBody.dataset.density, 'compact');
      assert.equal(fakeBody.dataset.accentTheme, 'crimson');
      assert.equal(domListeners?.size, 0);

      // Synthetic DOMContentLoaded when document.body is still null must not re-register
      env.fakeDoc.body = null;
      const s2 = new SettingsStore();
      assert.equal(domListeners?.size, 1);
      for (const fn of Array.from(domListeners ?? [])) {
        domListeners?.delete(fn);
        fn({ type: 'DOMContentLoaded' });
      }
      assert.equal(domListeners?.size, 0, 'synthetic DOMContentLoaded with null body must not re-register');

      s.dispose();
      s2.dispose();
    } finally {
      env.restore();
    }
  });
});
