import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  AI_PROVIDER_DEFAULTS,
  BRAND_LOGO_OPTIONS,
  SETTINGS_STORAGE_KEY,
  clearAiSessionApiKey,
  getAiSessionApiKey,
  getBrandLogoOption,
  getDefaultSettings,
  isAiSessionStorageOptIn,
  sanitizeAiApiKey,
  sanitizeBaseUrl,
  sanitizeSettingsPatch,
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
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  const styleProps = new Map<string, string>();
  const fakeEl = {
    dataset: {} as Record<string, string>,
    style: {
      setProperty: (k: string, v: string) => styleProps.set(k, v),
      getPropertyValue: (k: string) => styleProps.get(k) ?? '',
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
    alt: 'HaloSight (Solar Sapphire)',
    getAttribute(attr: string) {
      return attr === 'src' ? this.src : null;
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
    assert.equal(d.ionizationTable, 'hm12');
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
        aiToolPolicy: 'read_only_auto',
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
    assert.ok(cssSrc.includes('264px'), 'studio.css must widen settings sidebar rail to at least 264px');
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
      assert.equal(env.fakeLogoImg.alt, 'HaloSight (Chromatic Glass)');

      const persisted = JSON.parse(env.local.getItem(SETTINGS_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
      assert.equal(persisted.brandLogo, 'chromatic_glass');

      settingsStore.reset();
      assert.equal(settingsStore.get().brandLogo, 'solar_sapphire');
      assert.equal(env.fakeEl.dataset.brandLogo, 'solar_sapphire');
      assert.equal(env.fakeFavicon.href, '/brand/halosight-solar-sapphire-64.png');
      assert.equal(env.fakeLogoImg.src, '/brand/halosight-solar-sapphire-64.png');
    } finally {
      env.restore();
    }

    const modalSrc = readFileSync(resolve(process.cwd(), 'src/components/SettingsModal.ts'), 'utf8');
    assert.ok(modalSrc.includes('data-setting-seg="brandLogo"'), 'SettingsModal must render brandLogo picker tiles');
    assert.ok(modalSrc.includes('BRAND_LOGO_OPTIONS'), 'SettingsModal must render all BRAND_LOGO_OPTIONS');
  });
});
