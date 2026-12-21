import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  applyStandaloneTooltipSettings,
  standaloneTooltipSettings,
  type StandaloneTooltipSettings,
} from '../standaloneTooltipSettings';

const STORAGE_KEY = 'cgs_studio_settings_v1';
const SETTINGS_SRC = resolve(process.cwd(), 'src', 'lib', 'standaloneTooltipSettings.ts');

const DEFAULTS: StandaloneTooltipSettings = {
  tooltipsEnabled: true,
  tooltipDelayMs: 350,
  tooltipShowShortcuts: true,
  tooltipShowPhysics: false,
  tooltipShowDetails: false,
  reducedMotion: false,
  mathTypography: 'latex',
};

/**
 * Spawn a fresh Node subprocess that bundles `standaloneTooltipSettings.ts` via esbuild and
 * imports it under the exact global `localStorage`/`location` setup supplied by `setupJs`.
 */
function loadFreshModuleInSubprocess(setupJs: string): StandaloneTooltipSettings {
  const runner = `
    import { build } from 'esbuild';
    const out = await build({
      entryPoints: [${JSON.stringify(SETTINGS_SRC)}],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'node',
      target: 'node22',
    });
    const code = out.outputFiles[0].text;
    ${setupJs}
    const mod = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
    console.log(JSON.stringify(mod.standaloneTooltipSettings.get()));
  `;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', runner], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(res.status, 0, `subprocess failed: ${res.stderr}`);
  return JSON.parse(res.stdout.trim()) as StandaloneTooltipSettings;
}

describe('standaloneTooltipSettings cold initialization', () => {
  it('falls back to safe defaults when localStorage is missing', () => {
    const got = loadFreshModuleInSubprocess(`
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => undefined });
      Object.defineProperty(globalThis, 'location', { configurable: true, get: () => undefined });
    `);
    assert.deepEqual(got, DEFAULTS);
  });

  it('falls back to safe defaults when localStorage or location getters throw SecurityError', () => {
    const got = loadFreshModuleInSubprocess(`
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() { throw new Error('SecurityError: localStorage denied'); },
      });
      Object.defineProperty(globalThis, 'location', {
        configurable: true,
        get() { throw new Error('SecurityError: location denied'); },
      });
    `);
    assert.deepEqual(got, DEFAULTS);
  });

  it('ignores throwing getItem, invalid JSON, arrays, primitives, and oversized payloads', () => {
    const cases = [
      `getItem() { throw new Error('QuotaExceededError'); }`,
      `getItem() { return '{not valid json'; }`,
      `getItem() { return 'null'; }`,
      `getItem() { return '[]'; }`,
      `getItem() { return '42'; }`,
      `getItem() { return 12345; }`,
      `getItem() { return '{"tooltipsEnabled":false}' + ' '.repeat(1_048_577); }`,
    ];
    for (const getItemBody of cases) {
      const got = loadFreshModuleInSubprocess(`
        Object.defineProperty(globalThis, 'localStorage', {
          configurable: true,
          value: { ${getItemBody} },
        });
        Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '' } });
      `);
      assert.deepEqual(got, DEFAULTS, `expected defaults for ${getItemBody}`);
    }
  });

  it('keeps valid persisted fields while rejecting corrupt fields and prototype properties', () => {
    const got = loadFreshModuleInSubprocess(`
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
          getItem(key) {
            if (key !== ${JSON.stringify(STORAGE_KEY)}) return null;
            return JSON.stringify({
              tooltipsEnabled: false,
              tooltipDelayMs: -10,
              tooltipShowShortcuts: 'false',
              tooltipShowPhysics: true,
              tooltipShowDetails: 1,
              reducedMotion: true,
              mathTypography: 'mathjax',
            });
          },
        },
      });
      Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '' } });
    `);
    assert.deepEqual(got, {
      tooltipsEnabled: false,
      tooltipDelayMs: 350,
      tooltipShowShortcuts: true,
      tooltipShowPhysics: true,
      tooltipShowDetails: false,
      reducedMotion: true,
      mathTypography: 'latex',
    });
  });

  it('rejects absurdly large tooltipDelayMs and still applies ?tooltips= query overrides when storage throws', () => {
    const hugeDelay = loadFreshModuleInSubprocess(`
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: { getItem: () => JSON.stringify({ tooltipDelayMs: 999999, mathTypography: 'plain' }) },
      });
      Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '?tooltips=0' } });
    `);
    assert.equal(hugeDelay.tooltipDelayMs, 350);
    assert.equal(hugeDelay.mathTypography, 'plain');
    assert.equal(hugeDelay.tooltipsEnabled, false);

    const enabledByQuery = loadFreshModuleInSubprocess(`
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() { throw new Error('blocked'); },
      });
      Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '?tooltips=true' } });
    `);
    assert.equal(enabledByQuery.tooltipsEnabled, true);
  });
});

describe('standaloneTooltipSettings live updates and bridges', () => {
  it('rejects malformed patches, inherited properties, throwing getters, and out-of-range delays', () => {
    applyStandaloneTooltipSettings(DEFAULTS);
    const seen: StandaloneTooltipSettings[] = [];
    const unsubscribe = standaloneTooltipSettings.subscribe((snap) => seen.push(snap));
    try {
      const proto = { tooltipsEnabled: false, mathTypography: 'plain' };
      const inherited = Object.create(proto) as Record<string, unknown>;
      const throwingPatch = {
        get tooltipsEnabled() {
          throw new Error('getter boom');
        },
        reducedMotion: true,
      };
      applyStandaloneTooltipSettings(null);
      applyStandaloneTooltipSettings(undefined);
      applyStandaloneTooltipSettings('bad');
      applyStandaloneTooltipSettings([1, 2, 3]);
      applyStandaloneTooltipSettings(inherited);
      applyStandaloneTooltipSettings({ tooltipDelayMs: Number.NaN });
      applyStandaloneTooltipSettings({ tooltipDelayMs: -1 });
      applyStandaloneTooltipSettings({ tooltipDelayMs: 10_001 });
      applyStandaloneTooltipSettings({ mathTypography: 'html' });
      assert.equal(seen.length, 0, 'invalid patches must not notify subscribers');

      applyStandaloneTooltipSettings(throwingPatch);
      assert.equal(standaloneTooltipSettings.get().tooltipsEnabled, true);
      assert.equal(standaloneTooltipSettings.get().reducedMotion, true);
      assert.equal(seen.length, 1);

      applyStandaloneTooltipSettings(DEFAULTS);
    } finally {
      unsubscribe();
    }
  });

  it('guards storage/message bridge handlers against corrupt payloads, throwing DOM/location, and untrusted origins', () => {
    const runBridge = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
        import assert from 'node:assert/strict';
        import { build } from 'esbuild';
        import { Window } from 'happy-dom';
        const win = new Window({ url: 'http://127.0.0.1:8790/' });
        globalThis.window = win;
        globalThis.document = win.document;
        globalThis.localStorage = win.localStorage;
        globalThis.location = win.location;
        const out = await build({
          entryPoints: [${JSON.stringify(SETTINGS_SRC)}],
          bundle: true,
          write: false,
          format: 'esm',
          platform: 'node',
          target: 'node22',
        });
        const mod = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
        assert.equal(mod.standaloneTooltipSettings.get().tooltipsEnabled, true);

        // Wrong key, null newValue, corrupt JSON, and array payload are ignored
        win.dispatchEvent(new win.StorageEvent('storage', { key: 'other', newValue: '{"tooltipsEnabled":false}' }));
        win.dispatchEvent(new win.StorageEvent('storage', { key: ${JSON.stringify(STORAGE_KEY)}, newValue: null }));
        win.dispatchEvent(new win.StorageEvent('storage', { key: ${JSON.stringify(STORAGE_KEY)}, newValue: '{bad' }));
        win.dispatchEvent(new win.StorageEvent('storage', { key: ${JSON.stringify(STORAGE_KEY)}, newValue: '[]' }));
        assert.equal(mod.standaloneTooltipSettings.get().tooltipsEnabled, true);

        // Valid storage event updates settings and DOM dataset
        win.dispatchEvent(new win.StorageEvent('storage', { key: ${JSON.stringify(STORAGE_KEY)}, newValue: '{"tooltipsEnabled":false,"tooltipDelayMs":120}' }));
        assert.equal(mod.standaloneTooltipSettings.get().tooltipsEnabled, false);
        assert.equal(mod.standaloneTooltipSettings.get().tooltipDelayMs, 120);
        assert.equal(win.document.documentElement.dataset.tooltipsEnabled, 'false');

        // Cross-origin message ignored; loopback Tauri parent accepted; array data ignored
        win.dispatchEvent(new win.MessageEvent('message', { origin: 'https://evil.example', data: { type: 'cgs-settings-sync', mathTypography: 'plain' } }));
        assert.equal(mod.standaloneTooltipSettings.get().mathTypography, 'latex');
        win.dispatchEvent(new win.MessageEvent('message', { origin: 'tauri://localhost', data: { type: 'cgs-settings-sync', mathTypography: 'plain' } }));
        assert.equal(mod.standaloneTooltipSettings.get().mathTypography, 'plain');
        win.dispatchEvent(new win.MessageEvent('message', { origin: 'http://127.0.0.1:8790', data: [] }));
        assert.equal(mod.standaloneTooltipSettings.get().mathTypography, 'plain');

        // Throwing document.documentElement.dataset does not crash update()
        Object.defineProperty(win.document.documentElement, 'dataset', {
          configurable: true,
          get() { throw new Error('dataset denied'); },
        });
        mod.applyStandaloneTooltipSettings({ reducedMotion: true });
        assert.equal(mod.standaloneTooltipSettings.get().reducedMotion, true);
        `,
      ],
      { cwd: process.cwd(), encoding: 'utf8', timeout: 30_000 },
    );
    assert.equal(runBridge.status, 0, `bridge test failed: ${runBridge.stderr}`);
  });
});
