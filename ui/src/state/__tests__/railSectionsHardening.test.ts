import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Window } from 'happy-dom';
import {
  pushRecent,
  RAIL_RECENT_KEY,
  RAIL_SECTIONS_KEY,
  readOpen,
  readRecent,
  RECENT_MAX,
  writeOpen,
  writeRecent,
  type RecentEntry,
  type SectionId,
} from '../railSections';

let win: Window;
let prevStorage: unknown;

beforeEach(() => {
  prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
  win = new Window();
  Object.assign(globalThis, { localStorage: win.localStorage });
});

afterEach(() => {
  if (prevStorage === undefined) {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  } else {
    Object.assign(globalThis, { localStorage: prevStorage });
  }
});

describe('state/railSections hardening', () => {
  it('readOpen falls back cleanly on corrupt JSON, non-objects, non-booleans, and unknown keys', () => {
    const defaults = { recent: true, activity: true, session: true };
    const corruptPayloads = [
      '{not-json',
      'null',
      'false',
      '42',
      '"recent"',
      '[false, false, false]',
      JSON.stringify({ recent: 'false', activity: 0, session: null, unknown: false }),
    ];

    for (const payload of corruptPayloads) {
      localStorage.setItem(RAIL_SECTIONS_KEY, payload);
      assert.deepEqual(readOpen(), defaults, `failed for payload ${payload}`);
    }

    localStorage.setItem(
      RAIL_SECTIONS_KEY,
      JSON.stringify({ recent: false, extraSection: false, __proto__: { activity: false } }),
    );
    const parsed = readOpen();
    assert.deepEqual(parsed, { recent: false, activity: true, session: true });
    assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'extraSection'), false);
  });

  it('readOpen ignores inherited Object.prototype section flags', () => {
    const proto = Object.prototype as Record<string, unknown>;
    proto.recent = false;
    try {
      localStorage.setItem(RAIL_SECTIONS_KEY, JSON.stringify({ activity: false }));
      assert.deepEqual(readOpen(), { recent: true, activity: false, session: true });
    } finally {
      delete proto.recent;
    }
  });

  it('writeOpen strips unknown keys and defaults missing/non-boolean fields', () => {
    const dirty = {
      recent: false,
      activity: 'no',
      unknownKey: false,
    } as unknown as Record<SectionId, boolean>;
    writeOpen(dirty);
    const raw = JSON.parse(localStorage.getItem(RAIL_SECTIONS_KEY) ?? 'null');
    assert.deepEqual(raw, { recent: false, activity: true, session: true });
  });

  it('survives missing or throwing localStorage without throwing', () => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
    assert.deepEqual(readOpen(), { recent: true, activity: true, session: true });
    assert.deepEqual(readRecent(), []);
    assert.doesNotThrow(() => writeOpen({ recent: false, activity: true, session: true }));
    assert.doesNotThrow(() => writeRecent([{ id: 'a', name: 'A', suite: 'S', scale: 'cgm' }]));

    Object.assign(globalThis, {
      localStorage: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('quota');
        },
      },
    });
    assert.deepEqual(readOpen(), { recent: true, activity: true, session: true });
    assert.deepEqual(readRecent(), []);
    assert.doesNotThrow(() => writeOpen({ recent: false, activity: false, session: false }));
    assert.doesNotThrow(() => writeRecent([{ id: 'a', name: 'A', suite: 'S', scale: 'cgm' }]));

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        const err = new Error('The operation is insecure.');
        err.name = 'SecurityError';
        throw err;
      },
    });
    try {
      assert.deepEqual(readOpen(), { recent: true, activity: true, session: true });
      assert.deepEqual(readRecent(), []);
      assert.doesNotThrow(() => writeOpen({ recent: false, activity: false, session: false }));
      assert.doesNotThrow(() => writeRecent([{ id: 'a', name: 'A', suite: 'S', scale: 'cgm' }]));
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        writable: true,
        enumerable: true,
        value: win.localStorage,
      });
    }
  });

  it('readRecent rejects corrupt entries, empty IDs, strips extra keys, and dedupes before capping', () => {
    const entries: unknown[] = [
      null,
      'bad',
      ['array'],
      { id: '', name: 'Empty', suite: 'S', scale: 'cgm' },
      { id: '   ', name: 'Blank', suite: 'S', scale: 'cgm' },
      { id: 'dup', name: 'First', suite: 'S', scale: 'cgm', junk: 123 },
      { id: 'dup', name: 'Second', suite: 'S', scale: 'cgm' },
    ];
    for (let i = 0; i < RECENT_MAX + 2; i++) {
      entries.push({ id: `obj-${i}`, name: `O${i}`, suite: 'TNG', scale: 'cgm' });
    }
    localStorage.setItem(RAIL_RECENT_KEY, JSON.stringify(entries));
    const list = readRecent();
    assert.equal(list.length, RECENT_MAX);
    assert.deepEqual(list[0], { id: 'dup', name: 'First', suite: 'S', scale: 'cgm' });
    assert.equal(Object.prototype.hasOwnProperty.call(list[0], 'junk'), false);
    assert.equal(list[RECENT_MAX - 1].id, `obj-${RECENT_MAX - 2}`);
  });

  it('pushRecent and writeRecent sanitize corrupt lists, reject blank IDs, and isolate mutations', () => {
    const bad = { id: '   ', name: 'Bad', suite: 'S', scale: 'cgm' };
    const messy = [
      { id: 'a', name: 'A1', suite: 'S', scale: 'cgm' },
      { id: 'a', name: 'A2', suite: 'S', scale: 'cgm' },
      { id: '', name: 'Empty', suite: 'S', scale: 'cgm' },
      { id: 'b', name: 'B', suite: 'S', scale: 'cgm' },
    ] as RecentEntry[];

    const afterBad = pushRecent(messy, bad);
    assert.deepEqual(afterBad.map((x) => x.id), ['a', 'b']);

    const fresh = { id: 'c', name: 'C', suite: 'S', scale: 'cgm' };
    const next = pushRecent(messy, fresh);
    fresh.name = 'mutated';
    assert.equal(next[0].name, 'C');
    assert.deepEqual(next.map((x) => x.id), ['c', 'a', 'b']);

    writeRecent([...next, bad, next[0]]);
    const stored = JSON.parse(localStorage.getItem(RAIL_RECENT_KEY) ?? '[]');
    assert.deepEqual(stored.map((x: RecentEntry) => x.id), ['c', 'a', 'b']);
  });
});
