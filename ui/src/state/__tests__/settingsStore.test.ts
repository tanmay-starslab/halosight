import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  ACCENT_THEME_OPTIONS,
  AI_MODEL_CAPABILITIES,
  AI_PROVIDER_DEFAULTS,
  AI_PROVIDER_ORDER,
  AI_TOOL_ORDER,
  BRAND_LOGO_OPTIONS,
  SETTINGS_STORAGE_KEY,
  SettingsStore,
  WORKSPACE_LAYOUT_PRESETS,
  clampTerminalFontSize,
  clampTerminalHeightPx,
  clearAiProviderApiKey,
  clearAiSessionApiKey,
  clearAllAiProviderApiKeys,
  filterAllowedAiTools,
  findBlockedAiTools,
  getAccentThemeOption,
  getAiKeyStorageMode,
  getAiModelCapabilities,
  getAiProviderApiKey,
  getAiSessionApiKey,
  getBrandLogoOption,
  getDefaultSettings,
  getWorkspaceLayoutPresetSpec,
  isAiSessionStorageOptIn,
  isAiToolAllowed,
  resolveAiFallbackChain,
  sanitizeAiApiKey,
  sanitizeBaseUrl,
  sanitizeSettingsPatch,
  setAiKeyStorageMode,
  setAiProviderApiKey,
  setAiSessionApiKey,
  setAiSessionStorageOptIn,
  settingsStore,
} from '../settingsStore';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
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
    this.map.set(key, String(value));
  }
}

function installFakeDom() {
  const prevLocal = globalThis.localStorage;
  const prevSession = globalThis.sessionStorage;
  const prevDoc = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  const styleProps = new Map<string, string>();
  const classSet = new Set<string>();
  const attrs = new Map<string, string>();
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
  const fakeFavicon = {
    rel: 'icon',
    type: 'image/png',
    href: '/brand/halosight-solar-sapphire-64.png',
  };
  const fakeLogoImg = {
    dataset: {} as Record<string, string>,
    src: '/brand/halosight-solar-sapphire-64.png',
    srcset: '/brand/halosight-solar-sapphire-64.png 1x, /brand/halosight-solar-sapphire.png 2x',
    alt: 'HaloSight (Solar Sapphire)',
    getAttribute(attr: string) {
      return attr === 'src' ? this.src : attr === 'srcset' ? this.srcset : null;
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: local, configurable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: session, configurable: true });
  Object.defineProperty(globalThis, 'document', {
    value: {
      documentElement: fakeEl,
      body: fakeEl,
      querySelector: (sel: string) => (sel === 'link[rel="icon"]' ? fakeFavicon : null),
      querySelectorAll: (sel: string) => (sel === '.brand-logo-img' ? [fakeLogoImg] : []),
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

  return {
    local,
    session,
    fakeEl,
    fakeFavicon,
    fakeLogoImg,
    styleProps,
    restore() {
      Object.defineProperty(globalThis, 'localStorage', { value: prevLocal, configurable: true });
      Object.defineProperty(globalThis, 'sessionStorage', { value: prevSession, configurable: true });
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
      Object.defineProperty(globalThis, 'requestAnimationFrame', { value: prevRaf, configurable: true });
    },
  };
}

describe('settingsStore', () => {
  it('provides safe typed defaults across all 6 categories', () => {
    const d = getDefaultSettings();
    assert.equal(d.theme, 'dark');
    assert.equal(d.themePreference, 'dark');
    assert.equal(d.uiDensity, 'standard');
    assert.equal(d.fontScale, 100);
    assert.equal(d.defaultSpectraSplitPct, 58);
    assert.equal(d.soundEnabled, false);
    assert.equal(d.rendererPreference, 'auto');
    assert.equal(d.svoBrickBudgetMb, 512);
    assert.equal(d.fpsCap, 60);
    assert.equal(d.powerSaveMode, false);
    assert.equal(d.defaultCameraProjection, 'perspective');
    assert.equal(d.defaultInstrument, 'COS_G130M');
    assert.equal(d.lsfMode, 'instrument');
    assert.equal(d.velocityFrame, 'rest');
    assert.equal(d.ionizationTable, 'fg11');
    assert.equal(d.continuumOrder, 2);
    assert.equal(d.cosmologyPreset, 'planck18');
    assert.equal(d.cacheQuotaMb, 1024);
    assert.equal(d.slurmPartition, 'general');
    assert.equal(d.slurmCores, 8);
    assert.equal(d.aiProvider, 'anthropic');
    assert.equal(d.aiBaseUrl, AI_PROVIDER_DEFAULTS.anthropic.baseUrl);
    assert.equal(d.aiModelId, AI_PROVIDER_DEFAULTS.anthropic.modelId);
    assert.equal(d.aiToolPolicy, 'ask');
  });

  it('migrates legacy hm12 ionizationTable setting to fg11', () => {
    const migrated = sanitizeSettingsPatch({ ionizationTable: 'hm12' });
    assert.equal(migrated.ionizationTable, 'fg11');
    const kept = sanitizeSettingsPatch({ ionizationTable: 'fg20' });
    assert.equal(kept.ionizationTable, 'fg20');
  });

  it('validates and clamps out-of-range or unsafe values', () => {
    const sanitized = sanitizeSettingsPatch({
      fontScale: 145,
      defaultSpectraSplitPct: 99,
      slurmCores: 999,
      slurmPartition: 'gpu_a100; rm -rf /',
      continuumOrder: 10,
      svoBrickBudgetMb: 300,
      aiProvider: 'ollama',
      aiBaseUrl: 'javascript:alert(1)',
      rendererPreference: 'invalid-engine',
    });

    assert.equal(sanitized.fontScale, 120);
    assert.equal(sanitized.defaultSpectraSplitPct, 75);
    assert.equal(sanitized.slurmCores, 128);
    assert.equal(sanitized.slurmPartition, 'gpu_a100rm-rf');
    assert.equal(sanitized.continuumOrder, 4);
    assert.equal(sanitized.svoBrickBudgetMb, 256);
    assert.equal(sanitized.aiProvider, 'ollama');
    assert.equal(sanitized.aiBaseUrl, AI_PROVIDER_DEFAULTS.ollama.baseUrl);
    assert.equal(sanitized.rendererPreference, undefined);
    assert.equal(sanitizeBaseUrl('https://api.openai.com/v1/', 'fallback'), 'https://api.openai.com/v1');
    assert.equal(sanitizeBaseUrl('ftp://bad.host', 'fallback'), 'fallback');
  });

  it('persists updates, notifies subscribers, syncs DOM attributes, and exports/imports JSON', () => {
    const env = installFakeDom();
    try {
      settingsStore.reset();
      const observed: string[] = [];
      const unsub = settingsStore.subscribe((_s, changed) => {
        observed.push(...Array.from(changed));
      });

      settingsStore.update({
        fontScale: 110,
        uiDensity: 'compact',
        defaultSpectraSplitPct: 64,
        rendererPreference: 'webgpu',
        powerSaveMode: true,
        aiProvider: 'openai',
        aiBaseUrl: 'https://api.openai.com/v1',
        aiModelId: 'gpt-4.1',
        aiToolPolicy: 'auto_readonly',
      });
      unsub();

      assert.ok(observed.includes('fontScale'));
      assert.ok(observed.includes('rendererPreference'));
      assert.ok(observed.includes('aiProvider'));

      const persisted = JSON.parse(env.local.getItem(SETTINGS_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
      assert.equal(persisted.fontScale, 110);
      assert.equal(persisted.defaultSpectraSplitPct, 64);
      assert.equal(persisted.rendererPreference, 'webgpu');
      assert.equal(persisted.aiProvider, 'openai');

      assert.equal(env.fakeEl.dataset.fontScale, '110');
      assert.equal(env.fakeEl.dataset.density, 'compact');
      assert.equal(env.fakeEl.dataset.rendererPref, 'webgpu');
      assert.equal(env.fakeEl.dataset.powerSave, 'true');
      assert.equal(env.styleProps.get('--cgs-font-scale'), '1.10');

      const iframePayload = settingsStore.getIframeSyncPayload();
      assert.equal(iframePayload.rendererPreference, 'webgpu');
      assert.equal(iframePayload.powerSaveMode, true);

      const exported = settingsStore.exportJson();
      settingsStore.reset();
      assert.equal(settingsStore.get().fontScale, 100);
      assert.equal(settingsStore.get().aiProvider, 'anthropic');

      const imported = settingsStore.importJson(exported);
      assert.equal(imported.ok, true);
      assert.ok(imported.appliedKeys.length > 10);
      assert.equal(settingsStore.get().fontScale, 110);
      assert.equal(settingsStore.get().aiProvider, 'openai');

      const badImport = settingsStore.importJson('{not valid json');
      assert.equal(badImport.ok, false);
      const emptyImport = settingsStore.importJson('{"unknownKey": 123}');
      assert.equal(emptyImport.ok, false);

      settingsStore.reset();
    } finally {
      env.restore();
    }
  });

  it('never writes BYO-AI API keys to localStorage or exported JSON, and requires opt-in for sessionStorage', () => {
    const env = installFakeDom();
    try {
      clearAiSessionApiKey();
      setAiSessionStorageOptIn(false);
      assert.equal(isAiSessionStorageOptIn(), false);

      setAiSessionApiKey('sk-test-secret-value-123', false);
      assert.equal(getAiSessionApiKey(), 'sk-test-secret-value-123');
      assert.equal(env.session.getItem('cgs_ai_session_api_key'), null);
      assert.equal(env.local.getItem('cgs_ai_session_api_key'), null);

      const exported = settingsStore.exportJson();
      assert.ok(!exported.includes('sk-test-secret-value-123'));
      assert.ok(!(env.local.getItem(SETTINGS_STORAGE_KEY) ?? '').includes('sk-test-secret-value-123'));

      setAiSessionStorageOptIn(true);
      assert.equal(env.session.getItem('cgs_ai_session_api_key'), 'sk-test-secret-value-123');

      clearAiSessionApiKey();
      assert.equal(getAiSessionApiKey(), undefined);
      assert.equal(env.session.getItem('cgs_ai_session_api_key'), null);
    } finally {
      clearAiSessionApiKey();
      env.restore();
    }
  });

  it('rejects embedded credentials in sanitizeBaseUrl and control/CRLF chars in setAiSessionApiKey', () => {
    assert.equal(sanitizeBaseUrl('https://user:pass@api.openai.com/v1', 'fallback'), 'fallback');
    assert.equal(sanitizeBaseUrl('https://user@api.openai.com/v1', 'fallback'), 'fallback');
    assert.equal(sanitizeBaseUrl('https://:secret@api.openai.com/v1', 'fallback'), 'fallback');
    assert.equal(sanitizeBaseUrl('http://admin:1234@localhost:11434/v1', 'fallback'), 'fallback');

    const patchWithCreds = sanitizeSettingsPatch({
      aiProvider: 'openai',
      aiBaseUrl: 'https://user:pass@evil.example/v1',
    });
    assert.equal(patchWithCreds.aiBaseUrl, AI_PROVIDER_DEFAULTS.openai.baseUrl);

    const env = installFakeDom();
    try {
      clearAiSessionApiKey();
      assert.equal(sanitizeAiApiKey('  sk-valid-key-123\n'), 'sk-valid-key-123');
      assert.equal(sanitizeAiApiKey('sk-evil\r\nX-Injected: 1'), '');
      assert.equal(sanitizeAiApiKey('sk-evil\nline2'), '');
      assert.equal(sanitizeAiApiKey('sk-evil\x00nul'), '');
      assert.equal(sanitizeAiApiKey('sk-evil\x1b[31m'), '');
      assert.equal(sanitizeAiApiKey('sk-evil\x7fdel'), '');
      assert.equal(sanitizeAiApiKey('sk-has space'), '');

      assert.equal(setAiSessionApiKey('sk-valid-key-123\n', true), true);
      assert.equal(getAiSessionApiKey(), 'sk-valid-key-123');
      assert.equal(env.session.getItem('cgs_ai_session_api_key'), 'sk-valid-key-123');

      assert.equal(setAiSessionApiKey('sk-evil\r\nX-Header: injected', true), false);
      assert.equal(getAiSessionApiKey(), undefined);
      assert.equal(env.session.getItem('cgs_ai_session_api_key'), null);

      assert.equal(setAiSessionApiKey('sk-ctrl\x07bell', true), false);
      assert.equal(getAiSessionApiKey(), undefined);
    } finally {
      clearAiSessionApiKey();
      env.restore();
    }
  });

  it('supports openrouter as a first-class AI provider with https://openrouter.ai/api/v1 default base URL', () => {
    assert.equal(AI_PROVIDER_DEFAULTS.openrouter.label, 'OpenRouter');
    assert.equal(AI_PROVIDER_DEFAULTS.openrouter.baseUrl, 'https://openrouter.ai/api/v1');
    assert.equal(AI_PROVIDER_DEFAULTS.openrouter.requiresKey, true);

    const sanitized = sanitizeSettingsPatch({
      aiProvider: 'openrouter',
      aiBaseUrl: 'javascript:alert(1)',
    });
    assert.equal(sanitized.aiProvider, 'openrouter');
    assert.equal(sanitized.aiBaseUrl, 'https://openrouter.ai/api/v1');

    const env = installFakeDom();
    try {
      settingsStore.reset();
      settingsStore.update({
        aiProvider: 'openrouter',
        aiBaseUrl: AI_PROVIDER_DEFAULTS.openrouter.baseUrl,
        aiModelId: AI_PROVIDER_DEFAULTS.openrouter.modelId,
      });
      const cfg = settingsStore.getAiProviderConfig();
      assert.equal(cfg.provider, 'openrouter');
      assert.equal(cfg.baseUrl, 'https://openrouter.ai/api/v1');
      assert.equal(cfg.modelId, AI_PROVIDER_DEFAULTS.openrouter.modelId);
      settingsStore.reset();
    } finally {
      env.restore();
    }
  });

  it('SettingsModal includes all 6 Orca-style categories, WCAG 2.2 AA ARIA wiring, instant search, and zero dot separators', () => {
    const modalSrc = readFileSync(resolve(process.cwd(), 'src/components/SettingsModal.ts'), 'utf8');
    const cssSrc = readFileSync(resolve(process.cwd(), 'src/styles/studio.css'), 'utf8');
    const settingsCss = readFileSync(resolve(process.cwd(), 'src/styles/settings-modal.css'), 'utf8');

    for (const cat of ['appearance', 'rendering', 'spectra', 'data_hpc', 'ai_providers', 'shortcuts']) {
      assert.ok(modalSrc.includes(`data-settings-nav="${cat}"`), `Missing nav tab ${cat}`);
      assert.ok(modalSrc.includes(`data-settings-pane="${cat}"`), `Missing pane ${cat}`);
      assert.ok(
        modalSrc.includes(`id="cgs-settings-tab-${cat}"`),
        `Missing tab id for ${cat}`,
      );
      assert.ok(
        modalSrc.includes(`aria-controls="cgs-settings-panel-${cat}"`),
        `Missing aria-controls for ${cat}`,
      );
      assert.ok(
        modalSrc.includes(`id="cgs-settings-panel-${cat}"`),
        `Missing panel id for ${cat}`,
      );
      assert.ok(
        modalSrc.includes(`aria-labelledby="cgs-settings-tab-${cat}"`),
        `Missing aria-labelledby for ${cat}`,
      );
    }
    assert.ok(modalSrc.includes("btn.setAttribute('tabindex', isCurrentTab ? '0' : '-1')"), 'Missing roving tabindex update');
    assert.ok(
      modalSrc.includes('data-slot="settings-search-count" role="status" aria-live="polite" aria-atomic="true"'),
      'Missing aria-live polite/atomic on search count',
    );
    assert.ok(
      modalSrc.includes('data-slot="settings-search-empty" role="status" aria-live="polite" aria-atomic="true"'),
      'Missing aria-live polite/atomic on search empty state',
    );
    assert.ok(modalSrc.includes('data-slot="settings-search"'), 'Missing instant settings search');
    assert.ok(!modalSrc.includes('\u00b7'), 'SettingsModal must not contain middle-dot separators');
    assert.ok(!modalSrc.includes('\u2022'), 'SettingsModal must not contain bullet dot separators');

    assert.ok(cssSrc.includes('var(--cgs-font-scale'), 'studio.css must wire var(--cgs-font-scale)');
    assert.ok(settingsCss.includes('264px'), 'settings-modal.css must widen settings sidebar rail to at least 264px');
  });

  it('defaults brandLogo to solar_sapphire, validates variants, persists, and syncs favicon + DOM', () => {
    assert.equal(getDefaultSettings().brandLogo, 'solar_sapphire');
    assert.equal(BRAND_LOGO_OPTIONS.length, 4);
    assert.deepEqual(
      BRAND_LOGO_OPTIONS.map((o) => o.id),
      ['solar_sapphire', 'liquid_crystal', 'obsidian_gloss', 'chromatic_glass'],
    );
    assert.equal(getBrandLogoOption('solar_sapphire').faviconSrc, '/brand/halosight-solar-sapphire-64.png');

    assert.equal(sanitizeSettingsPatch({ brandLogo: 'liquid_crystal' }).brandLogo, 'liquid_crystal');
    assert.equal(sanitizeSettingsPatch({ brandLogo: 'obsidian_gloss' }).brandLogo, 'obsidian_gloss');
    assert.equal(sanitizeSettingsPatch({ brandLogo: 'chromatic_glass' }).brandLogo, 'chromatic_glass');
    assert.equal(sanitizeSettingsPatch({ brandLogo: 'not_a_real_logo' }).brandLogo, undefined);

    const env = installFakeDom();
    try {
      settingsStore.reset();
      assert.equal(settingsStore.get().brandLogo, 'solar_sapphire');

      settingsStore.update({ brandLogo: 'chromatic_glass' });
      assert.equal(settingsStore.get().brandLogo, 'chromatic_glass');
      assert.equal(env.fakeEl.dataset.brandLogo, 'chromatic_glass');
      assert.equal(env.fakeFavicon.href, '/brand/halosight-chromatic-glass-64.png');
      assert.equal(env.fakeFavicon.type, 'image/png');
      assert.equal(env.fakeLogoImg.src, '/brand/halosight-chromatic-glass-64.png');
      assert.equal(
        env.fakeLogoImg.srcset,
        '/brand/halosight-chromatic-glass-64.png 1x, /brand/halosight-chromatic-glass.png 2x',
      );
      assert.equal(env.fakeLogoImg.alt, 'HaloSight (Chromatic Glass)');

      const persisted = JSON.parse(env.local.getItem(SETTINGS_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
      assert.equal(persisted.brandLogo, 'chromatic_glass');

      settingsStore.reset();
      assert.equal(settingsStore.get().brandLogo, 'solar_sapphire');
      assert.equal(env.fakeEl.dataset.brandLogo, 'solar_sapphire');
      assert.equal(env.fakeFavicon.href, '/brand/halosight-solar-sapphire-64.png');
      assert.equal(env.fakeLogoImg.src, '/brand/halosight-solar-sapphire-64.png');
      assert.equal(
        env.fakeLogoImg.srcset,
        '/brand/halosight-solar-sapphire-64.png 1x, /brand/halosight-solar-sapphire.png 2x',
      );

      // uiBrightness must update dataset + CSS token without setting filter on <html>
      settingsStore.update({ uiBrightness: 1.1 });
      assert.equal(env.fakeEl.dataset.uiBrightness, '1.10');
      assert.equal(env.styleProps.get('--cgs-ui-brightness'), '1.10');
      assert.equal(
        (env.fakeEl.style as unknown as { filter?: string }).filter ?? '',
        '',
        'uiBrightness must NOT set filter on <html> (breaks position: fixed containing block)',
      );
      settingsStore.reset();
    } finally {
      env.restore();
    }

    const indexHtml = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    assert.ok(indexHtml.includes('type="image/svg+xml"'), 'index.html must link SVG brand icon');
    assert.ok(indexHtml.includes('sizes="256x256"'), 'index.html must link 256x256 HiDPI brand icon');
    assert.ok(indexHtml.includes('rel="apple-touch-icon"'), 'index.html must link apple-touch-icon');

    const studioCss = readFileSync(resolve(process.cwd(), 'src/styles/studio.css'), 'utf8');
    assert.match(
      studioCss,
      /\[data-ui-brightness\]:not\(\[data-ui-brightness='1\.00'\]\)\s+\.studio-shell\s*\{\s*filter:\s*brightness\(var\(--cgs-ui-brightness,\s*1\)\);/,
      'studio.css must apply uiBrightness filter to .studio-shell wrapper rather than <html>',
    );

    const modalSrc = readFileSync(resolve(process.cwd(), 'src/components/SettingsModal.ts'), 'utf8');
    assert.ok(modalSrc.includes('data-setting-seg="brandLogo"'), 'SettingsModal must render brandLogo picker tiles');
    assert.ok(modalSrc.includes('BRAND_LOGO_OPTIONS'), 'SettingsModal must render all BRAND_LOGO_OPTIONS');
  });

  it('supports independent multi-provider profiles including OpenRouter with tuning clamps', () => {
    const env = installFakeDom();
    try {
      settingsStore.reset();
      assert.deepEqual(AI_PROVIDER_ORDER, ['anthropic', 'openai', 'gemini', 'openrouter', 'ollama']);

      settingsStore.updateAiProviderProfile('openrouter', {
        baseUrl: 'https://openrouter.ai/api/v1/',
        modelId: 'deepseek/deepseek-r1',
        reasoningEffort: 'high',
        temperature: 3.5, // clamped to 2.0
        maxOutputTokens: 999999, // clamped to 32768
      });

      settingsStore.updateAiProviderProfile('ollama', {
        baseUrl: 'http://127.0.0.1:11434/v1',
        modelId: 'qwen2.5:14b',
        reasoningEffort: 'low',
        temperature: -0.5, // clamped to 0
        maxOutputTokens: 100, // clamped to 256
      });

      // Switch active provider to openrouter and verify legacy fields sync from profile
      settingsStore.update({ aiProvider: 'openrouter' });
      let cfg = settingsStore.getAiProviderConfig();
      assert.equal(cfg.provider, 'openrouter');
      assert.equal(cfg.baseUrl, 'https://openrouter.ai/api/v1');
      assert.equal(cfg.modelId, 'deepseek/deepseek-r1');
      assert.equal(cfg.reasoningEffort, 'high');
      assert.equal(cfg.temperature, 2);
      assert.equal(cfg.maxOutputTokens, 32768);

      // Switch to ollama and verify openrouter profile stays preserved
      settingsStore.update({ aiProvider: 'ollama' });
      cfg = settingsStore.getAiProviderConfig();
      assert.equal(cfg.provider, 'ollama');
      assert.equal(cfg.baseUrl, 'http://127.0.0.1:11434/v1');
      assert.equal(cfg.modelId, 'qwen2.5:14b');
      assert.equal(cfg.reasoningEffort, 'low');
      assert.equal(cfg.temperature, 0);
      assert.equal(cfg.maxOutputTokens, 256);
      assert.equal(
        settingsStore.get().aiProfiles.openrouter.modelId,
        'deepseek/deepseek-r1',
      );

      // Reject credentials in profile baseUrl
      settingsStore.updateAiProviderProfile('openai', {
        baseUrl: 'https://user:pass@api.openai.com/v1',
      });
      assert.equal(
        settingsStore.get().aiProfiles.openai.baseUrl,
        AI_PROVIDER_DEFAULTS.openai.baseUrl,
      );

      settingsStore.reset();
    } finally {
      env.restore();
    }
  });

  it('supports per-provider Session Only vs Remember on Device key storage and excludes all keys from JSON exports', () => {
    const env = installFakeDom();
    try {
      clearAllAiProviderApiKeys();
      settingsStore.reset();

      // Default mode is session
      assert.equal(getAiKeyStorageMode('anthropic'), 'session');
      assert.equal(setAiProviderApiKey('anthropic', 'sk-ant-session-secret-999', 'session'), true);
      assert.equal(getAiProviderApiKey('anthropic'), 'sk-ant-session-secret-999');
      assert.equal(env.session.getItem('cgs_ai_session_api_key_anthropic'), 'sk-ant-session-secret-999');
      assert.equal(env.local.getItem('cgs_ai_device_api_key_anthropic'), null);

      // Switch to Remember on Device -> moves key from sessionStorage to localStorage
      setAiKeyStorageMode('anthropic', 'device');
      assert.equal(getAiKeyStorageMode('anthropic'), 'device');
      assert.equal(env.session.getItem('cgs_ai_session_api_key_anthropic'), null);
      assert.equal(env.local.getItem('cgs_ai_device_api_key_anthropic'), 'sk-ant-session-secret-999');

      // Store an OpenRouter key too
      assert.equal(setAiProviderApiKey('openrouter', 'sk-or-v1-secret-abc', 'device'), true);
      assert.equal(getAiProviderApiKey('openrouter'), 'sk-or-v1-secret-abc');

      // Strictly excluded from exported JSON and SETTINGS_STORAGE_KEY
      const exported = settingsStore.exportJson();
      const persistedSettings = env.local.getItem(SETTINGS_STORAGE_KEY) ?? '';
      assert.ok(!exported.includes('sk-ant-session-secret-999'));
      assert.ok(!exported.includes('sk-or-v1-secret-abc'));
      assert.ok(!persistedSettings.includes('sk-ant-session-secret-999'));
      assert.ok(!persistedSettings.includes('sk-or-v1-secret-abc'));

      // Switching back to session removes device key
      setAiKeyStorageMode('anthropic', 'session');
      assert.equal(env.local.getItem('cgs_ai_device_api_key_anthropic'), null);
      assert.equal(env.session.getItem('cgs_ai_session_api_key_anthropic'), 'sk-ant-session-secret-999');

      // Clear removes from everywhere
      clearAiProviderApiKey('anthropic');
      assert.equal(getAiProviderApiKey('anthropic'), undefined);
      assert.equal(env.session.getItem('cgs_ai_session_api_key_anthropic'), null);
      assert.equal(env.local.getItem('cgs_ai_device_api_key_anthropic'), null);
    } finally {
      clearAllAiProviderApiKeys();
      env.restore();
    }
  });

  it('validates per-tool allowlists, fallback chains, and runtime budget caps', () => {
    const env = installFakeDom();
    try {
      settingsStore.reset();
      assert.deepEqual(AI_TOOL_ORDER, [
        'raycast',
        'voigt_fit',
        'tng_spectra',
        'field_map',
        'survey',
        'export',
        'slurm',
      ]);

      // Defaults: scientific tools enabled, slurm opt-in (false)
      assert.equal(settingsStore.get().aiToolAllowlist.raycast, true);
      assert.equal(settingsStore.get().aiToolAllowlist.slurm, false);

      settingsStore.setAiToolAllowed('slurm', true);
      settingsStore.setAiToolAllowed('export', false);
      assert.equal(settingsStore.get().aiToolAllowlist.slurm, true);
      assert.equal(settingsStore.get().aiToolAllowlist.export, false);

      // Fallback chain validation: prevents self-fallback
      assert.deepEqual(resolveAiFallbackChain('anthropic', 'none'), ['anthropic']);
      assert.deepEqual(resolveAiFallbackChain('anthropic', 'anthropic'), ['anthropic']);
      assert.deepEqual(resolveAiFallbackChain('anthropic', 'openrouter'), [
        'anthropic',
        'openrouter',
      ]);

      settingsStore.update({
        aiProvider: 'anthropic',
        aiFallbackProvider: 'openrouter',
        aiMaxToolSteps: 100, // clamped to 5 (MAX_AGENT_STEPS)
        aiTokenBudget: 999999, // clamped to 200000
      });
      let cfg = settingsStore.getAiProviderConfig();
      assert.equal(cfg.fallbackProvider, 'openrouter');
      assert.deepEqual(cfg.fallbackChain, ['anthropic', 'openrouter']);
      assert.equal(cfg.maxToolSteps, 5);
      assert.equal(cfg.tokenBudget, 200000);

      // Switching primary provider to match fallback auto-clears self-fallback to 'none'
      settingsStore.update({ aiProvider: 'openrouter' });
      cfg = settingsStore.getAiProviderConfig();
      assert.equal(cfg.fallbackProvider, 'none');
      assert.deepEqual(cfg.fallbackChain, ['openrouter']);

      settingsStore.reset();
    } finally {
      env.restore();
    }
  });

  it('normalizes AI profile sync and self-fallback consistently across importJson() and constructor()', () => {
    const env = installFakeDom();
    try {
      settingsStore.reset();

      // 1. importJson() switching aiProvider to match aiFallbackProvider clears self-fallback
      //    and syncs legacy aiBaseUrl / aiModelId to the target provider profile.
      settingsStore.updateAiProviderProfile('openrouter', {
        baseUrl: 'https://openrouter.ai/api/v1',
        modelId: 'deepseek/deepseek-r1',
      });
      settingsStore.update({ aiProvider: 'anthropic', aiFallbackProvider: 'openrouter' });
      assert.equal(settingsStore.get().aiFallbackProvider, 'openrouter');

      const switchRes = settingsStore.importJson(JSON.stringify({ aiProvider: 'openrouter' }));
      assert.equal(switchRes.ok, true);
      assert.equal(settingsStore.get().aiProvider, 'openrouter');
      assert.equal(settingsStore.get().aiFallbackProvider, 'none');
      assert.equal(settingsStore.get().aiBaseUrl, 'https://openrouter.ai/api/v1');
      assert.equal(settingsStore.get().aiModelId, 'deepseek/deepseek-r1');

      // 2. importJson() with legacy payload (aiBaseUrl/aiModelId, no aiProfiles) updates aiProfiles[active]
      const legacyImport = settingsStore.importJson(
        JSON.stringify({
          aiProvider: 'openai',
          aiBaseUrl: 'https://proxy.example.org/v1',
          aiModelId: 'gpt-4.1-mini',
        }),
      );
      assert.equal(legacyImport.ok, true);
      const importedCfg = settingsStore.getAiProviderConfig();
      assert.equal(importedCfg.provider, 'openai');
      assert.equal(importedCfg.baseUrl, 'https://proxy.example.org/v1');
      assert.equal(importedCfg.modelId, 'gpt-4.1-mini');
      assert.equal(settingsStore.get().aiProfiles.openai.baseUrl, 'https://proxy.example.org/v1');
      assert.equal(settingsStore.get().aiProfiles.openai.modelId, 'gpt-4.1-mini');

      // 3. constructor() upgrading pre-PR localStorage (aiBaseUrl/aiModelId without aiProfiles)
      env.local.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({
          aiProvider: 'openai',
          aiBaseUrl: 'https://legacy-local.example.org/v1',
          aiModelId: 'gpt-4.1-nano',
        }),
      );
      const upgraded = new SettingsStore();
      const upgradedCfg = upgraded.getAiProviderConfig();
      assert.equal(upgradedCfg.provider, 'openai');
      assert.equal(upgradedCfg.baseUrl, 'https://legacy-local.example.org/v1');
      assert.equal(upgradedCfg.modelId, 'gpt-4.1-nano');
      assert.equal(upgraded.get().aiProfiles.openai.baseUrl, 'https://legacy-local.example.org/v1');
      assert.equal(upgraded.get().aiProfiles.openai.modelId, 'gpt-4.1-nano');
      upgraded.dispose();

      // 4. constructor() with provider-only persisted state syncs aiBaseUrl/aiModelId to that provider
      env.local.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({
          aiProvider: 'openrouter',
          aiFallbackProvider: 'openrouter',
        }),
      );
      const synced = new SettingsStore();
      assert.equal(synced.get().aiProvider, 'openrouter');
      assert.equal(synced.get().aiFallbackProvider, 'none');
      assert.equal(synced.get().aiBaseUrl, AI_PROVIDER_DEFAULTS.openrouter.baseUrl);
      assert.equal(synced.get().aiModelId, AI_PROVIDER_DEFAULTS.openrouter.modelId);
      synced.dispose();

      settingsStore.reset();
    } finally {
      env.restore();
    }
  });

  it('SettingsModal aborts in-flight probes and clears/remasks key input on provider switch, and meets 24px target size on .settings-link-btn', () => {
    const modalSrc = readFileSync(resolve(process.cwd(), 'src/components/SettingsModal.ts'), 'utf8');
    const settingsCss = readFileSync(resolve(process.cwd(), 'src/styles/settings-modal.css'), 'utf8');

    const cardBlockMatch = modalSrc.match(
      /\[data-ai-provider-card\][\s\S]*?settingsStore\.update\(\{\s*aiProvider:\s*nextProvider\s*\}\);/,
    );
    assert.ok(cardBlockMatch, 'Expected [data-ai-provider-card] click handler in SettingsModal.ts');
    assert.ok(
      cardBlockMatch[0].includes('this.abortAiTestProbe()'),
      'Provider card switch must abort in-flight AI test probe',
    );
    assert.ok(
      cardBlockMatch[0].includes('this.resetAiKeyInputState()'),
      'Provider card switch must clear and remask unsaved AI key input',
    );

    const resetHelperMatch = modalSrc.match(/private resetAiKeyInputState\(\): void \{[\s\S]*?\n  \}/);
    assert.ok(resetHelperMatch, 'Expected resetAiKeyInputState helper in SettingsModal.ts');
    assert.ok(resetHelperMatch[0].includes('this.aiKeyVisible = false;'));
    assert.ok(resetHelperMatch[0].includes("aiKeyInput.value = '';"));
    assert.ok(resetHelperMatch[0].includes("aiKeyInput.type = 'password';"));

    const linkBtnMatch = settingsCss.match(/\.settings-link-btn\s*\{[\s\S]*?\}/);
    assert.ok(linkBtnMatch, 'Expected .settings-link-btn rule in settings-modal.css');
    assert.ok(
      linkBtnMatch[0].includes('min-height: 24px'),
      '.settings-link-btn must enforce WCAG 2.2 AA 24px min-height',
    );
    assert.ok(
      /padding:\s*2px\s+4px/.test(linkBtnMatch[0]),
      '.settings-link-btn must provide non-zero padding',
    );
  });

  it('preserves omitted aiProfiles and aiToolAllowlist entries on partial importJson()', () => {
    const env = installFakeDom();
    try {
      settingsStore.reset();

      // Customize multiple provider profiles and allowlist entries
      settingsStore.updateAiProviderProfile('anthropic', {
        baseUrl: 'https://anthropic.custom.example/v1',
        modelId: 'claude-opus-4-20250514',
        temperature: 0.7,
        maxOutputTokens: 8192,
      });
      settingsStore.updateAiProviderProfile('openai', {
        baseUrl: 'https://openai.custom.example/v1',
        modelId: 'gpt-4.1',
        temperature: 0.5,
      });
      settingsStore.updateAiProviderProfile('ollama', {
        baseUrl: 'http://127.0.0.1:11434/v1',
        modelId: 'qwen2.5:14b',
      });
      settingsStore.setAiToolAllowed('slurm', true);

      // Import a partial payload touching only openai.modelId and export allowlist
      const res = settingsStore.importJson(
        JSON.stringify({
          aiProfiles: {
            openai: { modelId: 'gpt-4.1-mini' },
          },
          aiToolAllowlist: {
            export: false,
          },
        }),
      );
      assert.equal(res.ok, true);

      const st = settingsStore.get();
      // Omitted provider profiles must remain intact
      assert.equal(st.aiProfiles.anthropic.baseUrl, 'https://anthropic.custom.example/v1');
      assert.equal(st.aiProfiles.anthropic.modelId, 'claude-opus-4-20250514');
      assert.equal(st.aiProfiles.anthropic.temperature, 0.7);
      assert.equal(st.aiProfiles.anthropic.maxOutputTokens, 8192);
      assert.equal(st.aiProfiles.ollama.baseUrl, 'http://127.0.0.1:11434/v1');
      assert.equal(st.aiProfiles.ollama.modelId, 'qwen2.5:14b');

      // Partially updated provider preserves its omitted fields
      assert.equal(st.aiProfiles.openai.modelId, 'gpt-4.1-mini');
      assert.equal(st.aiProfiles.openai.baseUrl, 'https://openai.custom.example/v1');
      assert.equal(st.aiProfiles.openai.temperature, 0.5);

      // Partial allowlist preserves omitted customized entries
      assert.equal(st.aiToolAllowlist.export, false);
      assert.equal(st.aiToolAllowlist.slurm, true);
      assert.equal(st.aiToolAllowlist.raycast, true);

      // Allowlist enforcement helpers reflect the updated state
      assert.equal(isAiToolAllowed('export'), false);
      assert.equal(isAiToolAllowed('slurm'), true);
      assert.equal(isAiToolAllowed('unknown_tool'), false);
      assert.deepEqual(findBlockedAiTools(['raycast', 'export', 'export']), ['export']);
      assert.deepEqual(
        filterAllowedAiTools([{ name: 'raycast' }, { name: 'export' }]).map((t) => t.name),
        ['raycast'],
      );

      settingsStore.reset();
    } finally {
      env.restore();
    }
  });

  it('supports customizable accentTheme, workspaceLayoutPreset, terminal preferences, and showBeginnerExplanations', () => {
    const d = getDefaultSettings();
    assert.equal(d.accentTheme, 'sapphire');
    assert.equal(d.workspaceLayoutPreset, 'balanced');
    assert.equal(d.terminalFontSize, 12);
    assert.equal(d.terminalHeightPx, 360);
    assert.equal(d.terminalAutoSaveArtifacts, false);
    assert.equal(d.experienceMode, 'advanced');
    assert.equal(d.showBeginnerExplanations, false);

    assert.deepEqual(
      ACCENT_THEME_OPTIONS.map((o) => o.id),
      ['sapphire', 'crimson', 'solar', 'emerald', 'amethyst', 'graphite'],
    );
    assert.deepEqual(
      WORKSPACE_LAYOUT_PRESETS.map((p) => p.id),
      ['balanced', 'spectra_focus', 'canvas_focus', 'compact'],
    );

    assert.equal(clampTerminalFontSize(8), 11);
    assert.equal(clampTerminalFontSize(22), 16);
    assert.equal(clampTerminalFontSize(13.6), 14);
    assert.equal(clampTerminalFontSize('bad'), 12);

    assert.equal(clampTerminalHeightPx(90), 180);
    assert.equal(clampTerminalHeightPx(900), 520);
    assert.equal(clampTerminalHeightPx(415.4), 415);
    assert.equal(clampTerminalHeightPx(Number.NaN), 360);

    const sanitized = sanitizeSettingsPatch({
      accentTheme: 'neon_rainbow',
      workspaceLayoutPreset: 'unknown_layout',
      terminalFontSize: 99,
      terminalHeightPx: 100,
      terminalAutoSaveArtifacts: true,
      showBeginnerExplanations: false,
    });
    assert.equal(sanitized.accentTheme, undefined);
    assert.equal(sanitized.workspaceLayoutPreset, undefined);
    assert.equal(sanitized.terminalFontSize, 16);
    assert.equal(sanitized.terminalHeightPx, 180);
    assert.equal(sanitized.terminalAutoSaveArtifacts, true);
    assert.equal(sanitized.showBeginnerExplanations, false);

    const env = installFakeDom();
    try {
      settingsStore.reset();

      // Switch accentTheme in dark mode and verify CSS custom properties
      settingsStore.update({ accentTheme: 'emerald' });
      assert.equal(env.fakeEl.dataset.accentTheme, 'emerald');
      assert.equal(env.styleProps.get('--accent-text'), getAccentThemeOption('emerald').dark.accentText);

      // Switch theme to light and verify accent tokens swap to light WCAG AA palette
      settingsStore.update({ themePreference: 'light' });
      assert.equal(env.styleProps.get('--accent-text'), getAccentThemeOption('emerald').light.accentText);
      assert.equal(env.styleProps.get('--accent-border'), getAccentThemeOption('emerald').light.accentBorder);

      // Workspace layout presets apply split ratio & density automatically
      settingsStore.update({ workspaceLayoutPreset: 'spectra_focus' });
      assert.equal(settingsStore.get().workspaceLayoutPreset, 'spectra_focus');
      assert.equal(
        settingsStore.get().defaultSpectraSplitPct,
        getWorkspaceLayoutPresetSpec('spectra_focus').spectraSplitPct,
      );
      assert.equal(settingsStore.get().uiDensity, 'standard');
      assert.equal(env.fakeEl.dataset.workspaceLayout, 'spectra_focus');

      settingsStore.update({ workspaceLayoutPreset: 'compact' });
      assert.equal(settingsStore.get().uiDensity, 'compact');
      assert.equal(
        settingsStore.get().defaultSpectraSplitPct,
        getWorkspaceLayoutPresetSpec('compact').spectraSplitPct,
      );

      // Terminal preferences & beginner explanations sync live CSS variables and dataset
      settingsStore.update({
        terminalFontSize: 15,
        terminalHeightPx: 460,
        terminalAutoSaveArtifacts: true,
        showBeginnerExplanations: false,
      });
      assert.equal(env.styleProps.get('--cgs-terminal-font-size'), '15px');
      assert.equal(env.styleProps.get('--cgs-terminal-height'), '460px');
      assert.equal(env.fakeEl.dataset.terminalFontSize, '15');
      assert.equal(env.fakeEl.dataset.terminalHeightPx, '460');
      assert.equal(env.fakeEl.dataset.terminalAutoSave, 'true');
      assert.equal(env.fakeEl.dataset.beginnerExplanations, 'false');

      // JSON export/import round-trip
      const exported = settingsStore.exportJson();
      settingsStore.reset();
      assert.equal(settingsStore.get().accentTheme, 'sapphire');
      assert.equal(settingsStore.get().terminalFontSize, 12);

      const imported = settingsStore.importJson(exported);
      assert.equal(imported.ok, true);
      assert.equal(settingsStore.get().accentTheme, 'emerald');
      assert.equal(settingsStore.get().workspaceLayoutPreset, 'compact');
      assert.equal(settingsStore.get().terminalFontSize, 15);
      assert.equal(settingsStore.get().terminalHeightPx, 460);
      assert.equal(settingsStore.get().terminalAutoSaveArtifacts, true);
      assert.equal(settingsStore.get().showBeginnerExplanations, false);

      // Partial JSON import with only workspaceLayoutPreset expands split ratio & density
      settingsStore.reset();
      const partialPresetImport = settingsStore.importJson(
        JSON.stringify({ workspaceLayoutPreset: 'spectra_focus' }),
      );
      assert.equal(partialPresetImport.ok, true);
      assert.equal(settingsStore.get().workspaceLayoutPreset, 'spectra_focus');
      assert.equal(
        settingsStore.get().defaultSpectraSplitPct,
        getWorkspaceLayoutPresetSpec('spectra_focus').spectraSplitPct,
      );
      assert.equal(settingsStore.get().uiDensity, 'standard');

      // Explicit split/density in partial import takes precedence over preset defaults
      const explicitOverrideImport = settingsStore.importJson(
        JSON.stringify({ workspaceLayoutPreset: 'compact', defaultSpectraSplitPct: 52 }),
      );
      assert.equal(explicitOverrideImport.ok, true);
      assert.equal(settingsStore.get().workspaceLayoutPreset, 'compact');
      assert.equal(settingsStore.get().defaultSpectraSplitPct, 52);
      assert.equal(settingsStore.get().uiDensity, 'compact');

      // Colorblind-Safe Mode clears inline --accent* overrides so [data-cvd='true'] tokens win
      settingsStore.reset();
      settingsStore.update({ accentTheme: 'amethyst', colorblindSafe: false });
      assert.equal(env.styleProps.get('--accent-text'), getAccentThemeOption('amethyst').dark.accentText);

      settingsStore.update({ colorblindSafe: true });
      for (const prop of [
        '--accent',
        '--accent-soft',
        '--accent-border',
        '--accent-text',
        '--focus-ring',
        '--focus-ring-soft',
      ]) {
        assert.equal(env.styleProps.has(prop), false, `CVD mode must clear inline ${prop}`);
      }

      // Switching accentTheme or light/dark theme while CVD mode is active keeps inline --accent* cleared
      settingsStore.update({ accentTheme: 'solar', themePreference: 'light' });
      assert.equal(env.styleProps.has('--accent-text'), false);
      assert.equal(env.styleProps.has('--accent-border'), false);
      assert.equal(env.styleProps.has('--accent-soft'), false);

      // Disabling CVD mode restores the active accentTheme palette
      settingsStore.update({ colorblindSafe: false });
      assert.equal(env.styleProps.get('--accent-text'), getAccentThemeOption('solar').light.accentText);
      assert.equal(env.styleProps.get('--accent-border'), getAccentThemeOption('solar').light.accentBorder);

      settingsStore.reset();
    } finally {
      env.restore();
    }

    // Verify SettingsModal, TerminalDrawer, beginner callouts, and studio.css wiring
    const modalSrc = readFileSync(resolve(process.cwd(), 'src/components/SettingsModal.ts'), 'utf8');
    const termSrc = readFileSync(resolve(process.cwd(), 'src/components/TerminalDrawer.ts'), 'utf8');
    const explorerSrc = readFileSync(resolve(process.cwd(), 'src/components/ExplorerHud.ts'), 'utf8');
    const spectraSrc = readFileSync(resolve(process.cwd(), 'src/components/SpectraPane.ts'), 'utf8');
    const labsSrc = readFileSync(resolve(process.cwd(), 'src/components/LabsHubModal.ts'), 'utf8');
    const cssSrc = readFileSync(resolve(process.cwd(), 'src/styles/studio.css'), 'utf8');

    assert.ok(modalSrc.includes('data-setting-seg="accentTheme"'));
    assert.ok(modalSrc.includes('data-setting-seg="workspaceLayoutPreset"'));
    assert.ok(modalSrc.includes('data-setting-range="terminalFontSize"'));
    assert.ok(modalSrc.includes('data-setting-range="terminalHeightPx"'));
    assert.ok(modalSrc.includes('data-setting="terminalAutoSaveArtifacts"'));
    // showBeginnerExplanations is derived from experienceMode; Settings keeps one control for it.
    assert.ok(!modalSrc.includes('data-setting="showBeginnerExplanations"'));

    assert.ok(termSrc.includes('--cgs-terminal-font-size'));
    assert.ok(termSrc.includes('--cgs-terminal-height'));
    assert.ok(termSrc.includes('terminalAutoSaveArtifacts'));

    // Guided hints live only in the Physical Intuition strip, so no CSS-only callout remains.
    assert.ok(!explorerSrc.includes('data-beginner-callout='));
    assert.ok(!spectraSrc.includes('data-beginner-callout='));
    assert.ok(!labsSrc.includes('data-beginner-callout='));
    assert.ok(spectraSrc.includes('data-slot="physical-intuition-strip"'));
    assert.ok(labsSrc.includes('data-slot="physical-intuition-strip"'));

    const optionalAccentCssSrc = readFileSync(
      resolve(process.cwd(), 'src/styles/accent-themes-optional.css'),
      'utf8',
    );
    const combinedAccentCssSrc = `${cssSrc}\n${optionalAccentCssSrc}`;
    for (const themeId of ['sapphire', 'crimson', 'solar', 'emerald', 'amethyst', 'graphite']) {
      assert.ok(combinedAccentCssSrc.includes(`[data-theme='dark'][data-accent-theme='${themeId}']:not([data-cvd='true'])`));
      assert.ok(combinedAccentCssSrc.includes(`[data-theme='light'][data-accent-theme='${themeId}']:not([data-cvd='true'])`));
    }
    const termCssSrc = readFileSync(resolve(process.cwd(), 'src/styles/terminal-drawer.css'), 'utf8');
    assert.ok(termCssSrc.includes('var(--cgs-terminal-height'));
    assert.ok(termCssSrc.includes('var(--cgs-terminal-font-size'));
    assert.ok(!cssSrc.includes('[data-beginner-callout]'));
  });

  it('defines AI_MODEL_CAPABILITIES for every preset and wires effort/temperature gating in SettingsModal', () => {
    for (const provider of AI_PROVIDER_ORDER) {
      for (const preset of AI_PROVIDER_DEFAULTS[provider].modelPresets) {
        assert.ok(
          preset in AI_MODEL_CAPABILITIES,
          `AI_MODEL_CAPABILITIES must include preset ${provider}:${preset}`,
        );
      }
    }

    assert.deepEqual(getAiModelCapabilities('openai', 'o3'), {
      supportsEffort: true,
      fixedTemperature: 1,
      tokenParam: 'max_completion_tokens',
    });
    assert.deepEqual(getAiModelCapabilities('openai', 'o4-mini'), {
      supportsEffort: true,
      fixedTemperature: 1,
      tokenParam: 'max_completion_tokens',
    });
    assert.deepEqual(getAiModelCapabilities('openai', 'gpt-4.1'), {
      supportsEffort: false,
      fixedTemperature: null,
      tokenParam: 'max_tokens',
    });
    assert.deepEqual(getAiModelCapabilities('anthropic', 'claude-sonnet-4-20250514'), {
      supportsEffort: true,
      fixedTemperature: 1,
      tokenParam: 'max_tokens',
    });
    assert.deepEqual(getAiModelCapabilities('anthropic', 'claude-3-5-haiku-20241022'), {
      supportsEffort: false,
      fixedTemperature: null,
      tokenParam: 'max_tokens',
    });
    assert.deepEqual(getAiModelCapabilities('gemini', 'gemini-2.5-pro'), {
      supportsEffort: true,
      fixedTemperature: null,
      tokenParam: 'maxOutputTokens',
    });
    assert.deepEqual(getAiModelCapabilities('gemini', 'gemini-2.0-flash'), {
      supportsEffort: false,
      fixedTemperature: null,
      tokenParam: 'maxOutputTokens',
    });
    assert.deepEqual(getAiModelCapabilities('openrouter', 'openai/o3-mini'), {
      supportsEffort: true,
      fixedTemperature: 1,
      tokenParam: 'max_tokens',
    });

    const modalSrc = readFileSync(resolve(process.cwd(), 'src/components/SettingsModal.ts'), 'utf8');
    assert.ok(modalSrc.includes('getAiModelCapabilities('));
    assert.ok(modalSrc.includes("btn.setAttribute('aria-disabled', 'true')"));
    assert.ok(modalSrc.includes("tempInput.setAttribute('aria-disabled', 'true')"));
    assert.ok(modalSrc.includes('tempInput.dataset.tooltip ='));
  });
});
