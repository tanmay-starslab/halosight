import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
// @ts-expect-error -- plain JS shared portal module
import * as old from '../../../portals/shared/js/old_cube_rays.js';

/** A stored record: the head of a spectrum file holds the systemic velocity at byte 8. */
const rec = (entry: Record<string, unknown>, vSys = 0) => {
  const bin = new ArrayBuffer(16);
  new DataView(bin).setFloat64(8, vSys, true);
  return { entry: { id: 'edge_b061_a033', ...entry }, bin, galaxy: '414918' };
};
const cast095 = { generated: true, spectra: 'trident' };
const server = { source: 'generated', spectra: 'trident' };

/** As much of IndexedDB as storedRays uses. */
function fakeStore(rows: Map<string, unknown>, writable = true) {
  return {
    all: async () => [...rows.values()],
    rw: async (fn: (st: unknown) => void) => {
      if (!writable) return null;
      const keys = [...rows.keys()];
      const req: { onsuccess?: (ev: unknown) => void } = {};
      fn({ openCursor: () => req });
      const step = (i: number): void =>
        req.onsuccess!({ target: { result: i < keys.length ? { value: rows.get(keys[i]), delete: () => rows.delete(keys[i]), continue: () => step(i + 1) } : null } });
      step(0);
      return true;
    },
  };
}

describe('rays cast through the 3D cubes before 0.9.6', () => {
  it('removes only what the old cube code alone can have written', () => {
    assert.equal(old.oldCubeRay(rec(cast095)), 'remove');
    assert.equal(old.oldCubeRay(rec({ ...cast095, cast_version: old.CUBE_RAY_VERSION, ion_model: 'x' })), '', 'repaired code');
    assert.equal(old.oldCubeRay(rec({ ...cast095, cast_version: old.CUBE_RAY_VERSION })), '', 'repaired code, cubes that name no ion model');
    assert.equal(old.oldCubeRay(rec({ generated: true, ion_model: 'Trident HM2012' })), '', '0.9.6 without the mark');
    assert.equal(old.oldCubeRay(rec(server, -72.6)), '', 'server ray');
    assert.equal(old.oldCubeRay(rec(server)), '', 'server ray, no systemic velocity');
    assert.equal(old.oldCubeRay(rec({ ...cast095, ...server }, -72.6)), '', 'server spectrum stored over a cube ray');
    assert.equal(old.oldCubeRay(rec({ spectra: 'trident' })), '', 'no sign of a cube');
    for (const junk of [null, {}, { entry: null }]) assert.equal(old.oldCubeRay(junk), '');
  });

  it('keeps what cannot be told apart', () => {
    assert.equal(old.oldCubeRay(rec({ ...cast095, ...server })), 'unsure', 'row of a server and of a cast');
    assert.equal(old.oldCubeRay(rec(cast095, -72.6)), 'unsure', 'cube row, server file');
    assert.equal(old.oldCubeRay({ entry: cast095 }), 'unsure', 'no file');
  });

  it('deletes those rays from the storage once, of every object, and marks the unsure ones', async () => {
    const rows = new Map<string, unknown>([['a', rec(cast095)], ['g2:a', rec(cast095)], ['b', rec(server, 5)], ['c', rec({ ...cast095, ...server })]]);
    const r = await old.storedRays(fakeStore(rows));
    assert.equal(r.removed, 2);
    assert.deepEqual([...rows.keys()], ['b', 'c']);
    assert.deepEqual(r.rays.map((c: { entry: { _old?: boolean } }) => c.entry._old), [undefined, true]);
    assert.equal((await old.storedRays(fakeStore(rows))).removed, 0);
    assert.equal(old.removedNote(1), 'Removed 1 ray with wrong numbers, cast it again');
    assert.equal(old.removedNote(2), 'Removed 2 rays with wrong numbers, cast them again');
  });

  it('says nothing was removed when the browser refuses to write or read', async () => {
    const r = await old.storedRays(fakeStore(new Map([['a', rec(cast095)]]), false));
    assert.deepEqual(r, { rays: [], removed: 0 });
    assert.deepEqual(await old.storedRays({ all: async () => null }), { rays: [], removed: 0 });
    const store = fakeStore(new Map([['a', rec(cast095)]]));
    const broken = { ...store, rw: async (fn: (st: unknown) => void) => { await store.rw(fn); return null; } };
    assert.equal((await old.storedRays(broken)).removed, 0, 'the browser undid the deletes');
  });

  it("a server's ray is stored only for the object it was asked for", async () => {
    for (const p of ['cgm', 'icm', 'igm', 'ism']) {
      const src = readFileSync(resolve(process.cwd(), `../portals/${p}/js/app.js`), 'utf8');
      const run = new Function('switched', `let GAL = '1'; const put = [], CAT = new Map([['a', {id: 'a', generated: true}]]), reg = {}, IDB = {put: k => put.push(k)};
        const gq = u => u, idbKey = id => GAL + ':' + id, strip = e => e, putSight = () => {}, decodeTNGS = () => {};
        const fetchBin = async () => { if (switched) GAL = '2'; };
        ${src.match(/async function keepServerRay[^]*?\n\}/)![0]}
        return keepServerRay('a', '').then(() => put, () => put);`);
      assert.deepEqual(await run(false), ['1:a'], p);
      assert.deepEqual(await run(true), [], `${p}: switched to another object while the file was on its way`);
    }
  });

  it('the four pages mark new cube rays and read the storage only through storedRays', () => {
    for (const p of ['cgm', 'icm', 'igm', 'ism']) {
      const src = readFileSync(resolve(process.cwd(), `../portals/${p}/js/app.js`), 'utf8');
      assert.match(src, /generated: true, ion_model: [^\n]+ cast_version: CUBE_RAY_VERSION/, p);
      assert.equal(src.match(/await storedRays\(IDB\)/g)?.length, 2, p);
      assert.doesNotMatch(src, /IDB\.all\(/, p);
      assert.equal(src.match(/ sayRemoved\(removed\);/g)?.length, 2, `${p} says what was removed`);
      for (const wired of ['extra = [e._old ? OLD_RAY_NOTE : "",', 'if (loc && !loc._old) {', 'SIGHT.has(id) && !CAT.get(id)._old) {']) assert.ok(src.includes(wired), `${p}: ${wired}`);
    }
  });
});
