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
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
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
});
