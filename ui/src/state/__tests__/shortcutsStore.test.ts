import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { LABS_HUB_CATALOG } from '../../components/LabsHubModal';
import {
  DEFAULT_SHORTCUT_IDS,
  SHORTCUTS_STORAGE_KEY,
  createShortcutsStore,
  loadPinnedShortcutIds,
  sanitizeShortcutIds,
  type ShortcutsStorageLike,
} from '../shortcutsStore';

class MemoryStorage implements ShortcutsStorageLike {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

describe('shortcutsStore', () => {
  it('loads default shortcuts when storage is empty or corrupted', () => {
    const emptyStorage = new MemoryStorage();
    assert.deepEqual(loadPinnedShortcutIds(emptyStorage), [...DEFAULT_SHORTCUT_IDS]);

    const corruptStorage = new MemoryStorage();
    corruptStorage.setItem(SHORTCUTS_STORAGE_KEY, '{not-valid-json');
    assert.deepEqual(loadPinnedShortcutIds(corruptStorage), [...DEFAULT_SHORTCUT_IDS]);

    const nonArrayStorage = new MemoryStorage();
    nonArrayStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify({ ids: ['voigt-lab'] }));
    assert.deepEqual(loadPinnedShortcutIds(nonArrayStorage), [...DEFAULT_SHORTCUT_IDS]);
  });

  it('sanitizes unknown IDs, duplicates, and non-string entries while preserving order', () => {
    const cleaned = sanitizeShortcutIds([
      'xrism-sz',
      'nonexistent-lab',
      'voigt-lab',
      'xrism-sz',
      42,
      '',
      'outflows-lab',
    ]);
    assert.deepEqual(cleaned, ['xrism-sz', 'voigt-lab', 'outflows-lab']);
  });

  it('pins, unpins, toggles, persists to storage, and resets to defaults', () => {
    const storage = new MemoryStorage();
    const s = createShortcutsStore(storage);
    let notifications = 0;
    const unsub = s.subscribe(() => {
      notifications += 1;
    });

    assert.equal(s.isDefault(), true);
    assert.equal(s.isPinned('voigt-lab'), true);
    assert.equal(s.isPinned('xrism-sz'), false);

    // Pin a new lab from LABS_HUB_CATALOG
    assert.equal(s.pin('xrism-sz'), true);
    assert.equal(s.isPinned('xrism-sz'), true);
    assert.equal(s.isDefault(), false);
    assert.equal(notifications, 1);

    // Duplicate pin is a no-op
    assert.equal(s.pin('xrism-sz'), false);
    assert.equal(notifications, 1);

    // Unknown lab cannot be pinned
    assert.equal(s.pin('does-not-exist'), false);

    // Toggle unpins an existing lab
    assert.equal(s.toggle('voigt-lab'), false);
    assert.equal(s.isPinned('voigt-lab'), false);

    // Persistence across fresh store instance
    const reloaded = createShortcutsStore(storage);
    assert.equal(reloaded.isPinned('xrism-sz'), true);
    assert.equal(reloaded.isPinned('voigt-lab'), false);

    // Reset restores defaults and persists
    s.resetDefaults();
    assert.equal(s.isDefault(), true);
    assert.deepEqual([...s.getIds()], [...DEFAULT_SHORTCUT_IDS]);

    const afterReset = createShortcutsStore(storage);
    assert.deepEqual([...afterReset.getIds()], [...DEFAULT_SHORTCUT_IDS]);

    unsub();
  });

  it('preserves an explicit empty shortcut list instead of reverting to defaults', () => {
    const storage = new MemoryStorage();
    const s = createShortcutsStore(storage);
    s.setIds([]);
    assert.deepEqual([...s.getIds()], []);
    assert.deepEqual(s.getEntries(), []);

    const reloaded = createShortcutsStore(storage);
    assert.deepEqual([...reloaded.getIds()], []);
  });

  it('can pin any of the registered labs in LABS_HUB_CATALOG', () => {
    const storage = new MemoryStorage();
    const s = createShortcutsStore(storage);
    const allIds = LABS_HUB_CATALOG.map((entry) => entry.id);
    assert.ok(allIds.length >= 60, `Expected >=60 registered labs, got ${allIds.length}`);
    s.setIds(allIds);
    assert.equal(s.getEntries().length, allIds.length);
  });
});
