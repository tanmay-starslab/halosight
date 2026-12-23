import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { PALETTE_ITEM_CONTEXT } from '../components/CommandPalette';
import {
  PHYSICAL_INTUITION_SURFACES,
  SHOW_EXPLANATIONS_STORAGE_KEY,
  readShowExplanationsOverride,
  shouldDisplayPhysicalIntuition,
  toggleShowExplanationsPreference,
  writeShowExplanationsPreference,
} from '../lib/scienceExplainer';

import {
  EXPERIENCE_MODE_STORAGE_KEY,
  SETTINGS_STORAGE_KEY,
  SettingsStore,
  getDefaultSettings,
  isValidExperienceMode,
  sanitizeSettingsPatch,
  settingsStore,
} from '../state/settingsStore';
import { StudioStore, readPersistedExperienceMode, store } from '../state/store';

function installFakeDomAndStorage() {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;

  const storageMap = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
    setItem: (k: string, v: string) => {
      storageMap.set(k, String(v));
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
    clear: () => {
      storageMap.clear();
    },
    get length() {
      return storageMap.size;
    },
    key: (i: number) => Array.from(storageMap.keys())[i] ?? null,
  };

  const styleProps = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const attrs = new Map<string, string>();
  const fakeEl = {
    dataset,
    style: {
      setProperty: (k: string, v: string) => styleProps.set(k, v),
      removeProperty: (k: string) => styleProps.delete(k),
    },
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    classList: {
      add: () => {},
      remove: () => {},
      toggle: () => {},
    },
    offsetWidth: 0,
  };

  const fakeDoc = {
    documentElement: fakeEl,
    body: fakeEl,
    head: { appendChild: () => {} },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ ...fakeEl }),
  };

  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const fakeWin = {
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent: () => true,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    location: { search: '', hash: '', pathname: '/', origin: 'http://localhost', href: 'http://localhost/' },
    history: { replaceState: () => {} },
  };

  (globalThis as Record<string, unknown>).localStorage = fakeStorage;
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
    cb();
    return 0;
  };

  return {
    storageMap,
    fakeEl,
    fireStorage: (key: string, newValue: string | null) => {
      for (const fn of listeners.get('storage') ?? []) fn({ key, newValue });
    },
    restore: () => {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
      if (prevStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage;
      else (globalThis as Record<string, unknown>).localStorage = prevStorage;
    },
  };
}

function readUi(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 89A: Global Guided/Advanced Experience Mode', () => {
  it('defaults to advanced mode with showBeginnerExplanations disabled and validates mode values', () => {
    const defaults = getDefaultSettings();
    assert.equal(defaults.experienceMode, 'advanced');
    assert.equal(defaults.showBeginnerExplanations, false);
    assert.equal(EXPERIENCE_MODE_STORAGE_KEY, 'cgs.experienceMode');

    assert.equal(isValidExperienceMode('guided'), true);
    assert.equal(isValidExperienceMode('advanced'), true);
    assert.equal(isValidExperienceMode('expert'), false);
    assert.equal(isValidExperienceMode('beginner'), false);
    assert.equal(isValidExperienceMode(null), false);
  });

  it('synchronizes experienceMode with showBeginnerExplanations in sanitizeSettingsPatch', () => {
    const guidedPatch = sanitizeSettingsPatch({ experienceMode: 'guided' });
    assert.equal(guidedPatch.experienceMode, 'guided');
    assert.equal(guidedPatch.showBeginnerExplanations, true);

    const advancedPatch = sanitizeSettingsPatch({ experienceMode: 'advanced' });
    assert.equal(advancedPatch.experienceMode, 'advanced');
    assert.equal(advancedPatch.showBeginnerExplanations, false);

    const fromBoolTrue = sanitizeSettingsPatch({ showBeginnerExplanations: true });
    assert.equal(fromBoolTrue.showBeginnerExplanations, true);
    assert.equal(fromBoolTrue.experienceMode, 'guided');

    const fromBoolFalse = sanitizeSettingsPatch({ showBeginnerExplanations: false });
    assert.equal(fromBoolFalse.showBeginnerExplanations, false);
    assert.equal(fromBoolFalse.experienceMode, 'advanced');

    const invalid = sanitizeSettingsPatch({ experienceMode: 'unknown_mode' });
    assert.equal(invalid.experienceMode, undefined);
  });

  it('preserves legacy showBeginnerExplanations: true on startup before SettingsStore migrates', () => {
    const env = installFakeDomAndStorage();
    let freshSettings: SettingsStore | null = null;
    try {
      // Simulate an upgrading user who has legacy showBeginnerExplanations: true in settings
      // and has never written cgs.experienceMode or workspace.experienceMode yet.
      env.storageMap.set(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 1,
          showBeginnerExplanations: true,
        }),
      );

      // StudioStore initializes first during app startup and calls persistWorkspace(true).
      // It must NOT eagerly write cgs.experienceMode='advanced' before SettingsStore migrates.
      const freshStudio = new StudioStore();
      assert.equal(freshStudio.get().experienceMode, 'advanced');
      assert.equal(env.storageMap.has(EXPERIENCE_MODE_STORAGE_KEY), false);

      // SettingsStore initializes second and migrates showBeginnerExplanations: true -> guided.
      freshSettings = new SettingsStore();
      assert.equal(freshSettings.get().experienceMode, 'guided');
      assert.equal(freshSettings.get().showBeginnerExplanations, true);
      assert.equal(env.storageMap.get(EXPERIENCE_MODE_STORAGE_KEY), 'guided');
      assert.equal(env.fakeEl.dataset.experienceMode, 'guided');
      assert.equal(env.fakeEl.dataset.beginnerExplanations, 'true');
    } finally {
      freshSettings?.dispose();
      settingsStore.reset();
      env.restore();
    }
  });

  it('persists cgs.experienceMode in localStorage and syncs settingsStore, store, and DOM datasets bidirectionally', () => {
    const env = installFakeDomAndStorage();
    try {
      // Initial default state before any mutation
      settingsStore.reset();
      assert.equal(settingsStore.get().experienceMode, 'advanced');
      assert.equal(settingsStore.get().showBeginnerExplanations, false);
      assert.equal(store.get().experienceMode, 'advanced');

      // Switch to Guided via settingsStore (persists cgs.experienceMode & updates DOM)
      settingsStore.update({ experienceMode: 'guided' });
      assert.equal(settingsStore.get().experienceMode, 'guided');
      assert.equal(settingsStore.get().showBeginnerExplanations, true);
      assert.equal(store.get().experienceMode, 'guided');
      assert.equal(env.storageMap.get('cgs.experienceMode'), 'guided');
      assert.equal(readPersistedExperienceMode(), 'guided');
      assert.equal(env.fakeEl.dataset.experienceMode, 'guided');
      assert.equal(env.fakeEl.dataset.beginnerExplanations, 'true');

      // Reset returns to advanced and persists 'advanced' under cgs.experienceMode
      settingsStore.reset();
      assert.equal(settingsStore.get().experienceMode, 'advanced');
      assert.equal(settingsStore.get().showBeginnerExplanations, false);
      assert.equal(store.get().experienceMode, 'advanced');
      assert.equal(env.storageMap.get('cgs.experienceMode'), 'advanced');
      assert.equal(readPersistedExperienceMode(), 'advanced');
      assert.equal(env.fakeEl.dataset.experienceMode, 'advanced');
      assert.equal(env.fakeEl.dataset.beginnerExplanations, 'false');

      // Switch to Guided again, then back to Advanced via store.setExperienceMode
      settingsStore.update({ experienceMode: 'guided' });
      store.setExperienceMode('advanced');
      assert.equal(store.get().experienceMode, 'advanced');
      assert.equal(settingsStore.get().experienceMode, 'advanced');
      assert.equal(settingsStore.get().showBeginnerExplanations, false);
      assert.equal(env.storageMap.get('cgs.experienceMode'), 'advanced');
      assert.equal(env.fakeEl.dataset.experienceMode, 'advanced');
      assert.equal(env.fakeEl.dataset.beginnerExplanations, 'false');

      // Toggle via showBeginnerExplanations switch keeps experienceMode in lockstep
      settingsStore.update({ showBeginnerExplanations: true });
      assert.equal(settingsStore.get().experienceMode, 'guided');
      assert.equal(store.get().experienceMode, 'guided');
      assert.equal(env.storageMap.get('cgs.experienceMode'), 'guided');

      // Toggle via store.toggleExperienceMode
      const toggled = store.toggleExperienceMode();
      assert.equal(toggled, 'advanced');
      assert.equal(settingsStore.get().experienceMode, 'advanced');
      assert.equal(settingsStore.get().showBeginnerExplanations, false);

      // Export / import JSON round-trip preserves experienceMode
      settingsStore.update({ experienceMode: 'guided' });
      const exported = settingsStore.exportJson();
      settingsStore.reset();
      assert.equal(settingsStore.get().experienceMode, 'advanced');
      const res = settingsStore.importJson(exported);
      assert.equal(res.ok, true);
      assert.equal(settingsStore.get().experienceMode, 'guided');
      assert.equal(settingsStore.get().showBeginnerExplanations, true);

      settingsStore.reset();
    } finally {
      env.restore();
    }
  });

  it('wires the SettingsModal General > Experience toggle and CommandPalette mode switches cleanly', () => {
    const settingsModalSrc = readUi('src/components/SettingsModal.ts');
    const paletteSrc = readUi('src/components/CommandPalette.ts');
    const studioCss = readUi('src/styles/studio.css');

    // SettingsModal -> General > Experience
    assert.match(settingsModalSrc, /data-slot="experience-mode-group"/);
    assert.match(settingsModalSrc, /data-setting-seg="experienceMode" data-value="guided"/);
    assert.match(settingsModalSrc, /data-setting-seg="experienceMode" data-value="advanced"/);
    assert.match(settingsModalSrc, /case 'experienceMode':/);
    assert.match(settingsModalSrc, /syncSeg\('experienceMode', settings\.experienceMode\)/);

    // CommandPalette -> Guided / Advanced actions
    assert.match(paletteSrc, /'Switch to Guided Mode'/);
    assert.match(paletteSrc, /'Switch to Advanced Mode'/);
    assert.match(paletteSrc, /settingsStore\.update\(\{ experienceMode: 'guided' \}\)/);
    assert.match(paletteSrc, /settingsStore\.update\(\{ experienceMode: 'advanced' \}\)/);

    // No CSS-only callout: the Physical Intuition strip is the single explanation surface.
    assert.ok(!studioCss.includes('[data-beginner-callout]'));
    assert.ok(!studioCss.includes('.beginner-callout'));
  });
});

describe('Wave 89A: Dynamic Context-Aware StatusBar in Calm Graphite', () => {
  const statusBarSrc = readUi('src/components/StatusBar.ts');
  const studioCss = readUi('src/styles/studio.css');

  it('adapts contextual indicators cleanly across 3D View, 2D Maps, Spectra, and Studio workspaces', () => {
    assert.match(statusBarSrc, /cgm:\s*'3D View'/);
    assert.match(statusBarSrc, /fits:\s*'2D Maps'/);
    assert.match(statusBarSrc, /spectra:\s*'Spectra'/);
    assert.match(statusBarSrc, /studio:\s*'Studio'/);

    assert.match(statusBarSrc, /data-slot="workspace-ctx"/);
    assert.match(statusBarSrc, /this\.el\.dataset\.workspaceLabel = wsLabel/);
    assert.match(statusBarSrc, /this\.el\.dataset\.experienceMode = settingsStore\.get\(\)\.experienceMode/);

    // Workspace-specific contextual indicators & actions
    assert.match(statusBarSrc, /if \(ws === 'cgm'\)/);
    assert.match(statusBarSrc, /data-slot="gpu-fps"/);
    assert.match(statusBarSrc, /data-sb-cmd="toggle-virial"/);

    assert.match(statusBarSrc, /if \(ws === 'fits'\)/);
    assert.match(statusBarSrc, /data-sb-cmd="cycle-axis"/);
    assert.match(statusBarSrc, /data-slot="map-field"/);

    assert.match(statusBarSrc, /if \(ws === 'spectra'\)/);
    assert.match(statusBarSrc, /data-slot="spectra-ion"/);
    assert.match(statusBarSrc, /data-slot="spectra-lsf"/);
    assert.match(statusBarSrc, /data-sb-cmd="toggle-spectra-frame"/);

    assert.match(statusBarSrc, /data-slot="studio-labs"/);
    assert.match(statusBarSrc, /data-slot="studio-toolkits"/);
    assert.match(statusBarSrc, /data-sb-cmd="open-palette"/);
  });

  it('enforces Calm Graphite styling: quiet hairline top border, zero pill clutter, zero raw title=, zero dot separators, zero emojis', () => {
    // Quiet hairline top border
    assert.match(statusBarSrc, /border-top:\s*1px solid var\(--border-hairline\)/);
    assert.match(studioCss, /\.status-bar\s*\{[\s\S]*?border-top:\s*1px solid var\(--border-hairline\)/);

    // Zero pill clutter (no sb-pill class, no 999px pill radius in StatusBar)
    assert.ok(!statusBarSrc.includes('sb-pill'), 'StatusBar must not use pill clutter classes (sb-pill)');
    assert.ok(!statusBarSrc.includes('border-radius: 999px'), 'StatusBar must not use 999px pill radii');
    assert.match(statusBarSrc, /\.status-bar \.sb-readout/);

    // Zero raw HTML title= attributes
    assert.ok(
      !/(?<![A-Za-z0-9_-])title\s*=/.test(statusBarSrc),
      'StatusBar must never use native title= attributes',
    );

    // Zero middle-dot / bullet separators
    assert.ok(!/[\u00b7\u2022]/.test(statusBarSrc), 'StatusBar must contain zero dot separators');

    // Zero emojis
    assert.ok(
      !/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(statusBarSrc),
      'StatusBar must contain zero emojis',
    );
  });
});

describe('Experience mode map: one explanation surface, one rule', () => {
  it('follows the 2x2 default table, and an explicit override wins in every cell', () => {
    // Rows: experienceMode; columns: uiMode. Mirrors the table on PHYSICAL_INTUITION_SURFACES.
    const table: Array<['guided' | 'advanced', 'research' | 'explorer', boolean]> = [
      ['advanced', 'research', false],
      ['advanced', 'explorer', true],
      ['guided', 'research', true],
      ['guided', 'explorer', true],
    ];
    for (const [exp, ui, shown] of table) {
      assert.equal(shouldDisplayPhysicalIntuition(ui, null, exp), shown, `${exp} x ${ui}`);
      assert.equal(shouldDisplayPhysicalIntuition(ui, true, exp), true, `${exp} x ${ui} forced on`);
      assert.equal(shouldDisplayPhysicalIntuition(ui, false, exp), false, `${exp} x ${ui} forced off`);
    }
  });

  it('renders the Physical Intuition strip only in the mapped surfaces, with the Guided lead inside the collapsible body', () => {
    const componentsDir = resolve(process.cwd(), 'src/components');
    const withStrip = readdirSync(componentsDir)
      .filter((f) => f.endsWith('.ts'))
      .filter((f) => readUi(`src/components/${f}`).includes('data-slot="physical-intuition-strip"'))
      .sort();
    assert.deepEqual(withStrip, PHYSICAL_INTUITION_SURFACES.map((s) => s.component).sort());

    for (const { component } of PHYSICAL_INTUITION_SURFACES) {
      const src = readUi(`src/components/${component}`);
      assert.ok(!src.includes('data-beginner-callout'), `${component} must not keep a second, CSS-only callout`);
      const body = src.slice(src.indexOf('data-slot="intuition-body"'));
      const lead = body.indexOf('data-slot="intuition-lead"');
      assert.ok(lead > 0 && lead < body.indexOf('data-slot="intuition-text"'), `${component} lead sits in the strip body`);
    }
  });

  it('describes Guided by what it changes, without the beginner/research words of the Explorer axis', () => {
    const palette = readUi('src/components/CommandPalette.ts');
    const settings = readUi('src/components/SettingsModal.ts');
    for (const src of [palette, settings]) {
      assert.ok(!/across the workbench/i.test(src));
      assert.ok(src.includes('Physical Intuition cards on by default in Spectra and the Labs Hub'));
    }
    assert.ok(!palette.includes('Guided / Beginner'));
    assert.ok(!palette.includes('Advanced Research Mode'));
    assert.ok(!settings.includes('>Guided / Beginner<'));
    assert.ok(!settings.includes('>Advanced Research<'));
    assert.ok(!palette.includes('explorer mode beginner'), 'Explorer must not answer to "beginner"');
    assert.ok(!palette.includes('onSetExperienceMode'), 'unused palette option stays removed');
  });

  it('shows exactly one Guided/Advanced palette action and one Explorer/Research action per mode', () => {
    const env = installFakeDomAndStorage();
    try {
      // Every context key must match a real pushItem title, or its rules silently never apply.
      const palette = readUi('src/components/CommandPalette.ts');
      for (const title of Object.keys(PALETTE_ITEM_CONTEXT)) {
        const quoted = `'${title.replace(/'/g, "\\'")}'`;
        assert.ok(palette.split(quoted).length - 1 >= 2, `context key without a palette item: ${title}`);
      }
      const visible = (title: string) => PALETTE_ITEM_CONTEXT[title].visible!();
      const cases: Array<['guided' | 'advanced', 'explorer' | 'research']> = [
        ['guided', 'research'],
        ['guided', 'explorer'],
        ['advanced', 'research'],
        ['advanced', 'explorer'],
      ];
      for (const [exp, ui] of cases) {
        settingsStore.update({ experienceMode: exp });
        store.setUiMode(ui);
        assert.equal(visible('Switch to Guided Mode'), exp === 'advanced', `${exp}/${ui}`);
        assert.equal(visible('Switch to Advanced Mode'), exp === 'guided', `${exp}/${ui}`);
        assert.equal(visible('Switch to Explorer Mode (3D Discovery)'), ui === 'research', `${exp}/${ui}`);
        assert.equal(visible('Switch to Research Mode (Full Observatory)'), ui === 'explorer', `${exp}/${ui}`);
      }
    } finally {
      store.setUiMode('research');
      settingsStore.reset();
      env.restore();
    }
  });

  it('applies a cross-tab experienceMode StorageEvent, ignores invalid values and reaches the StudioStore', () => {
    const env = installFakeDomAndStorage();
    let fresh: SettingsStore | null = null;
    try {
      fresh = new SettingsStore();
      assert.equal(fresh.get().experienceMode, 'advanced');

      env.fireStorage(EXPERIENCE_MODE_STORAGE_KEY, 'guided');
      assert.equal(fresh.get().experienceMode, 'guided');
      assert.equal(fresh.get().showBeginnerExplanations, true);
      // No write-back assertion here: this fake env also holds the singleton SettingsStore, which
      // follows the shared StudioStore and persists, so it cannot isolate the skipPersist path.
      assert.equal(store.get().experienceMode, 'guided', 'cross-tab change reaches the StudioStore');

      env.fireStorage(EXPERIENCE_MODE_STORAGE_KEY, 'expert');
      assert.equal(fresh.get().experienceMode, 'guided');
      env.fireStorage(EXPERIENCE_MODE_STORAGE_KEY, null);
      assert.equal(fresh.get().experienceMode, 'guided');

      env.fireStorage(EXPERIENCE_MODE_STORAGE_KEY, 'advanced');
      assert.equal(fresh.get().experienceMode, 'advanced');
      assert.equal(fresh.get().showBeginnerExplanations, false);
    } finally {
      fresh?.dispose();
      settingsStore.reset();
      env.restore();
    }
  });

  it('clears the Show/Hide Explanations override on a Guided/Advanced change and on Settings reset', () => {
    const env = installFakeDomAndStorage();
    try {
      settingsStore.update({ experienceMode: 'guided' });
      // Hide Explanations in Guided: the override hides the strip although Guided defaults to shown.
      assert.equal(toggleShowExplanationsPreference('research', 'guided'), false);
      assert.equal(env.storageMap.get(SHOW_EXPLANATIONS_STORAGE_KEY), '0');

      settingsStore.update({ experienceMode: 'advanced' });
      assert.equal(readShowExplanationsOverride(), null);
      assert.equal(env.storageMap.has(SHOW_EXPLANATIONS_STORAGE_KEY), false);

      writeShowExplanationsPreference(true);
      settingsStore.reset();
      assert.equal(readShowExplanationsOverride(), null);
      assert.equal(env.storageMap.has(SHOW_EXPLANATIONS_STORAGE_KEY), false);
    } finally {
      settingsStore.reset();
      env.restore();
    }
  });
});
