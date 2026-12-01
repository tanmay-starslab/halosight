import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  cleanTngApiKey,
  clearTngApiKey,
  getTngSessionApiKey,
  isTngRememberSessionEnabled,
  isTngSessionOnlyMode,
  resetTngKeyStateForTests,
  setTngSessionApiKey,
  setTngSessionOnlyMode,
} from '../tngKey';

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

describe('tngKey persistent localStorage + session-only toggle', () => {
  let ls: MemoryStorage;
  let ss: MemoryStorage;

  beforeEach(() => {
    ls = new MemoryStorage();
    ss = new MemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: ls,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: ss,
      configurable: true,
      writable: true,
    });
    resetTngKeyStateForTests();
  });

  it('persists TNG API key in localStorage by default across reloads', () => {
    assert.equal(isTngSessionOnlyMode(), false);
    assert.equal(isTngRememberSessionEnabled(), true);

    const saved = setTngSessionApiKey('  api-key: "abc123def456"  ');
    assert.equal(saved, 'abc123def456');
    assert.equal(ls.getItem('cgs_tng_api_key'), 'abc123def456');
    assert.equal(ss.getItem('cgs_tng_session_api_key'), null);

    // Simulate a fresh browser session / page reload (sessionStorage cleared, memory reset)
    ss.clear();
    resetTngKeyStateForTests();

    assert.equal(getTngSessionApiKey(), 'abc123def456');
    assert.equal(isTngSessionOnlyMode(), false);
  });

  it('supports explicit Session only opt-in toggle and Forget key clear', () => {
    setTngSessionApiKey('tng-secret-key-99');
    assert.equal(ls.getItem('cgs_tng_api_key'), 'tng-secret-key-99');

    // Toggle to Session only -> moves key to sessionStorage and removes from localStorage
    setTngSessionOnlyMode(true);
    assert.equal(isTngSessionOnlyMode(), true);
    assert.equal(ls.getItem('cgs_tng_api_key'), null);
    assert.equal(ss.getItem('cgs_tng_session_api_key'), 'tng-secret-key-99');

    // Reloading in a new browser session (sessionStorage empty) should NOT restore key
    ss.clear();
    resetTngKeyStateForTests();
    assert.equal(getTngSessionApiKey(), undefined);
    assert.equal(isTngSessionOnlyMode(), true);

    // Switch back to persistent mode and forget key
    setTngSessionOnlyMode(false);
    setTngSessionApiKey('another-key-42');
    assert.equal(ls.getItem('cgs_tng_api_key'), 'another-key-42');

    clearTngApiKey();
    assert.equal(getTngSessionApiKey(), undefined);
    assert.equal(ls.getItem('cgs_tng_api_key'), null);
    assert.equal(ss.getItem('cgs_tng_session_api_key'), null);
  });

  it('migrates legacy sessionStorage key into localStorage on first hydrate', () => {
    ss.setItem('cgs_tng_session_api_key', 'legacy-session-key-77');
    assert.equal(getTngSessionApiKey(), 'legacy-session-key-77');
    assert.equal(ls.getItem('cgs_tng_api_key'), 'legacy-session-key-77');
    assert.equal(ss.getItem('cgs_tng_session_api_key'), null);
  });

  it('sanitizes pasted header prefixes and quotes cleanly', () => {
    assert.equal(cleanTngApiKey('Bearer "myKey_01"'), 'myKey_01');
    assert.equal(cleanTngApiKey('x-tng-api-key: key99'), 'key99');
    assert.equal(cleanTngApiKey('\u0000bad'), '');
  });
});
