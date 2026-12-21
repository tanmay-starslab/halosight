import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  BUILTIN_WORKSPACE_PRESETS,
  getActiveWorkspacePresetId,
  getWorkspacePresetById,
  listWorkspacePresets,
  loadCustomWorkspacePresets,
  saveCustomWorkspacePreset,
  setActiveWorkspacePresetId,
} from '../workspacePresets';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  public throwOnGet = false;
  public throwOnSet = false;
  public throwOnRemove = false;

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.throwOnGet) throw new Error('SecurityError: storage read denied');
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    if (this.throwOnRemove) throw new Error('SecurityError: storage remove denied');
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.throwOnSet) throw new Error('QuotaExceededError');
    this.map.set(key, String(value));
  }
}

describe('state/workspacePresets', () => {
  const origStorage = globalThis.localStorage;
  let mem: MemoryStorage;

  beforeEach(() => {
    mem = new MemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: mem,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: origStorage,
      configurable: true,
      writable: true,
    });
  });

  it('lists built-in presets and looks them up by id', () => {
    const all = listWorkspacePresets();
    assert.equal(all.length, BUILTIN_WORKSPACE_PRESETS.length);
    assert.ok(getWorkspacePresetById('spectroscopy-lab')?.builtIn);
    assert.equal(getWorkspacePresetById('does-not-exist'), null);
  });

  it('saves, deduplicates by case-insensitive name, clamps splitRatio, and caps custom presets at 8', () => {
    const saved = saveCustomWorkspacePreset({
      name: '  My Lab  ',
      description: 'Custom split view',
      layoutMode: 'split',
      splitRatio: 0.99,
      rightTab: 'analysis',
      theme: 'light',
      cameraPreset: 'face-on',
      railCollapsed: true,
      autoOrbit: false,
    });

    assert.equal(saved.name, 'My Lab');
    assert.equal(saved.builtIn, false);
    assert.equal(saved.splitRatio, 0.75);
    assert.equal(getActiveWorkspacePresetId(), saved.id);
    assert.equal(getWorkspacePresetById(saved.id)?.theme, 'light');

    // Re-saving with same name (different case) replaces prior entry
    const replaced = saveCustomWorkspacePreset({
      name: 'my lab',
      description: 'Updated',
      layoutMode: '3d',
      splitRatio: 0.1,
      rightTab: 'detectability',
      theme: 'dark',
      cameraPreset: 'edge-on',
      railCollapsed: false,
    });
    assert.equal(replaced.splitRatio, 0.25);
    assert.equal(loadCustomWorkspacePresets().length, 1);

    // Cap at 8 custom presets (existing.slice(-7) + 1)
    for (let i = 0; i < 10; i++) {
      saveCustomWorkspacePreset({
        name: `Preset ${i}`,
        description: `Desc ${i}`,
        layoutMode: 'split',
        splitRatio: 0.5,
        rightTab: 'spectra',
        theme: 'dark',
        cameraPreset: 'iso',
        railCollapsed: false,
      });
    }
    const custom = loadCustomWorkspacePresets();
    assert.equal(custom.length, 8);
    assert.equal(custom[custom.length - 1].name, 'Preset 9');
  });

  it('sanitizes malformed stored JSON and invalid enum fields cleanly', () => {
    mem.setItem('cgs_workspace_presets_v1', '{not valid json');
    assert.deepEqual(loadCustomWorkspacePresets(), []);

    mem.setItem(
      'cgs_workspace_presets_v1',
      JSON.stringify([
        null,
        { id: '', name: 'Missing id' },
        {
          id: 'custom-sanitized',
          name: 'Sanitized',
          layoutMode: 'bogus',
          splitRatio: Number.NaN,
          rightTab: 'bogus',
          theme: 'sepia',
          cameraPreset: 'bogus',
          railCollapsed: 1,
        },
      ]),
    );

    const loaded = loadCustomWorkspacePresets();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].layoutMode, 'split');
    assert.equal(loaded[0].splitRatio, 0.48);
    assert.equal(loaded[0].rightTab, 'spectra');
    assert.equal(loaded[0].theme, 'dark');
    assert.equal(loaded[0].cameraPreset, 'iso');
    assert.equal(loaded[0].railCollapsed, true);
  });

  it('gets and sets active workspace preset id', () => {
    assert.equal(getActiveWorkspacePresetId(), null);
    setActiveWorkspacePresetId('cluster-icm-xray');
    assert.equal(getActiveWorkspacePresetId(), 'cluster-icm-xray');
    setActiveWorkspacePresetId(null);
    assert.equal(getActiveWorkspacePresetId(), null);
  });

  it('round-trips valid optional preferredScale, activeField, and autoOrbit while dropping invalid values', () => {
    const saved = saveCustomWorkspacePreset({
      name: 'ICM\nThermal\x00Lab',
      description: '  Temperature\tprofile  ',
      layoutMode: 'spectra',
      splitRatio: 0.62,
      rightTab: 'analysis',
      theme: 'light',
      cameraPreset: 'edge-on',
      railCollapsed: true,
      autoOrbit: true,
      preferredScale: 'ICM',
      activeField: 'T',
    });

    assert.equal(saved.name, 'ICMThermalLab');
    assert.equal(saved.description, 'Temperatureprofile');
    assert.equal(saved.preferredScale, 'ICM');
    assert.equal(saved.activeField, 'T');
    assert.equal(saved.autoOrbit, true);

    const reloaded = getWorkspacePresetById(saved.id);
    assert.deepEqual(reloaded, saved);

    mem.setItem(
      'cgs_workspace_presets_v1',
      JSON.stringify([
        {
          id: 'custom-opt-sanitized',
          name: 'Opt Sanitized',
          layoutMode: '3d',
          splitRatio: '0.5',
          rightTab: 'detectability',
          theme: 'dark',
          cameraPreset: 'reset',
          railCollapsed: false,
          autoOrbit: 'yes',
          preferredScale: 'BOGUS',
          activeField: 'NON_EXISTENT',
        },
      ]),
    );
    const loaded = loadCustomWorkspacePresets();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].splitRatio, 0.48);
    assert.equal(loaded[0].autoOrbit, undefined);
    assert.equal(loaded[0].preferredScale, undefined);
    assert.equal(loaded[0].activeField, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(loaded[0], 'preferredScale'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(loaded[0], 'activeField'), false);
  });

  it('rejects prototype-pollution keys and preserves valid sibling presets', () => {
    const hostileJson =
      '[' +
      '{"id":"__proto__","name":"Proto ID"},' +
      '{"id":"constructor","name":"Ctor ID"},' +
      '{"id":"prototype","name":"Prototype ID"},' +
      '{"id":"CONSTRUCTOR","name":"Upper Ctor ID"},' +
      '{"id":"poisoned-1","name":"Poisoned","__proto__":{"polluted":true}},' +
      '{"id":"poisoned-2","name":"Poisoned","constructor":{"prototype":{"polluted2":true}}},' +
      '{"id":"poisoned-3","name":"Poisoned","prototype":{"polluted3":true}},' +
      '{"id":"spectroscopy-lab","name":"Shadows Builtin"},' +
      '["not-an-object"],' +
      '{"id":"valid-sibling","name":"Valid Sibling","layoutMode":"split","splitRatio":0.5,"rightTab":"spectra","theme":"dark","cameraPreset":"iso","railCollapsed":false}' +
      ']';

    mem.setItem('cgs_workspace_presets_v1', hostileJson);
    const loaded = loadCustomWorkspacePresets();
    const probe = {} as Record<string, unknown>;

    assert.equal(probe.polluted, undefined);
    assert.equal(probe.polluted2, undefined);
    assert.equal(probe.polluted3, undefined);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].id, 'valid-sibling');
    assert.equal(getWorkspacePresetById('__proto__'), null);
    assert.equal(getWorkspacePresetById('constructor'), null);
    assert.equal(getWorkspacePresetById('prototype'), null);
    assert.equal(getWorkspacePresetById(null as unknown as string), null);
    assert.equal(getWorkspacePresetById('   '), null);
    assert.equal(getWorkspacePresetById('spectroscopy-lab')?.builtIn, true);
    assert.equal(getWorkspacePresetById('spectroscopy-lab')?.name, 'Spectroscopy Lab');

    // saveCustomWorkspacePreset must not copy extra or forbidden own keys
    const hostileInput = JSON.parse(
      '{"name":"Safe Save","description":"ok","layoutMode":"bad","splitRatio":null,"rightTab":"bad","theme":"sepia","cameraPreset":"bad","railCollapsed":false,"__proto__":{"pollutedSave":true},"extra":"drop-me"}',
    );
    const saved = saveCustomWorkspacePreset(hostileInput);
    assert.equal(probe.pollutedSave, undefined);
    assert.equal(saved.layoutMode, 'split');
    assert.equal(saved.splitRatio, 0.48);
    assert.equal(saved.rightTab, 'spectra');
    assert.equal(saved.theme, 'dark');
    assert.equal(saved.cameraPreset, 'iso');
    assert.equal(Object.prototype.hasOwnProperty.call(saved, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(saved, 'extra'), false);

    // Non-object runtime input to saveCustomWorkspacePreset does not throw
    const fallback = saveCustomWorkspacePreset(null as unknown as Parameters<typeof saveCustomWorkspacePreset>[0]);
    assert.equal(fallback.name, 'Custom Workspace');
    assert.equal(fallback.layoutMode, 'split');
    assert.equal(fallback.builtIn, false);
  });

  it('recovers from non-array roots, oversize payloads, duplicate IDs, >8 stored items, stale active ids, and throwing storage', () => {
    for (const raw of ['null', '42', '"str"', 'true', '{}', '[]', '{"__proto__":{"x":1}}']) {
      mem.setItem('cgs_workspace_presets_v1', raw);
      assert.deepEqual(loadCustomWorkspacePresets(), [], `raw=${raw}`);
    }

    // Oversize storage payload rejected cleanly
    mem.setItem('cgs_workspace_presets_v1', 'x'.repeat(300 * 1024));
    assert.deepEqual(loadCustomWorkspacePresets(), []);

    // Control chars in ID rejected; duplicate IDs keep latest; load capped at 8
    const many = Array.from({ length: 12 }, (_, i) => ({
      id: `custom-id-${i}`,
      name: `Preset ${i}`,
      layoutMode: 'split',
      splitRatio: 0.5,
      rightTab: 'spectra',
      theme: 'dark',
      cameraPreset: 'iso',
      railCollapsed: false,
    }));
    many.push(
      {
        id: 'custom-id-11',
        name: 'Preset 11 Updated',
        layoutMode: '3d',
        splitRatio: 0.5,
        rightTab: 'spectra',
        theme: 'light',
        cameraPreset: 'iso',
        railCollapsed: false,
      },
      {
        id: 'bad\x00id',
        name: 'Control Char ID',
        layoutMode: 'split',
        splitRatio: 0.5,
        rightTab: 'spectra',
        theme: 'dark',
        cameraPreset: 'iso',
        railCollapsed: false,
      },
    );
    mem.setItem('cgs_workspace_presets_v1', JSON.stringify(many));
    const loaded = loadCustomWorkspacePresets();
    assert.equal(loaded.length, 8);
    assert.equal(loaded[0].id, 'custom-id-4');
    assert.equal(loaded[7].id, 'custom-id-11');
    assert.equal(loaded[7].name, 'Preset 11 Updated');
    assert.equal(loaded[7].theme, 'light');

    // Active preset ID rejects forbidden/blank/control-char/stale ids
    for (const badId of ['', '   ', '__proto__', 'constructor', 'prototype', 'bad\x00id', 'deleted-or-evicted']) {
      mem.setItem('cgs_active_workspace_preset_v1', badId);
      assert.equal(getActiveWorkspacePresetId(), null, `active=${JSON.stringify(badId)}`);
    }

    // Valid custom active preset becomes null cleanly if storage is wiped/corrupted
    mem.setItem('cgs_active_workspace_preset_v1', 'custom-id-11');
    assert.equal(getActiveWorkspacePresetId(), 'custom-id-11');
    mem.setItem('cgs_workspace_presets_v1', '{corrupt');
    assert.equal(getActiveWorkspacePresetId(), null);

    // setActiveWorkspacePresetId clears storage on invalid/forbidden/unknown ids
    setActiveWorkspacePresetId('cluster-icm-xray');
    assert.equal(mem.getItem('cgs_active_workspace_preset_v1'), 'cluster-icm-xray');
    setActiveWorkspacePresetId('__proto__');
    assert.equal(mem.getItem('cgs_active_workspace_preset_v1'), null);
    setActiveWorkspacePresetId('constructor');
    assert.equal(mem.getItem('cgs_active_workspace_preset_v1'), null);
    setActiveWorkspacePresetId('cluster-icm-xray');
    setActiveWorkspacePresetId('toString');
    assert.equal(mem.getItem('cgs_active_workspace_preset_v1'), null);
    setActiveWorkspacePresetId('cluster-icm-xray');
    setActiveWorkspacePresetId('does-not-exist');
    assert.equal(mem.getItem('cgs_active_workspace_preset_v1'), null);

    // Throwing localStorage does not crash any API
    mem.throwOnGet = true;
    mem.throwOnSet = true;
    mem.throwOnRemove = true;
    assert.deepEqual(loadCustomWorkspacePresets(), []);
    assert.equal(getActiveWorkspacePresetId(), null);
    assert.doesNotThrow(() => setActiveWorkspacePresetId('cluster-icm-xray'));
    assert.doesNotThrow(() => setActiveWorkspacePresetId(null));
    const quotaSaved = saveCustomWorkspacePreset({
      name: 'Quota Test',
      description: 'desc',
      layoutMode: 'split',
      splitRatio: 0.5,
      rightTab: 'spectra',
      theme: 'dark',
      cameraPreset: 'iso',
      railCollapsed: false,
    });
    assert.equal(quotaSaved.name, 'Quota Test');
  });
});
