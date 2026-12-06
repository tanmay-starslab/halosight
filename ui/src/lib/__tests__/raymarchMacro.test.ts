import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error -- plain JS portal module without type declarations
import { FRAG, macroMax, packMacro } from '../../../../portals/shared/js/raymarch.js';

const B = 8;

// The raymarcher skips a macrocell only if every texel a sample inside it can read (its 8 trilinear corners, clamped to the
// cube) is at or below the cell's value, so check exactly that for random sample positions.
for (const B of [4, 8, 16]) test(`macroMax bounds every trilinear corner of samples inside each macrocell (B = ${B})`, () => {
  const n = 40; // not a multiple of B: the last cell is partial
  const d = new Uint8Array(n * n * n);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  for (let i = 0; i < 60; i++) d[Math.floor(rnd() * d.length)] = 1 + Math.floor(rnd() * 254);
  const M = Math.ceil(n / B);
  const mac: Uint8Array = macroMax(d, n, 1, B);
  assert.equal(mac.length, M * M * M);
  for (let s = 0; s < 20000; s++) {
    const u = [rnd() * n, rnd() * n, rnd() * n]; // texel coordinates, as (p / 2h + 0.5) * uN in the shader
    const c = u.map((x) => Math.min(M - 1, Math.floor(x / B)));
    const b = u.map((x) => Math.floor(x - 0.5));
    let corner = 0;
    for (let k = 0; k < 8; k++) {
      const ix = Math.min(n - 1, Math.max(0, b[0] + (k & 1)));
      const iy = Math.min(n - 1, Math.max(0, b[1] + ((k >> 1) & 1)));
      const iz = Math.min(n - 1, Math.max(0, b[2] + ((k >> 2) & 1)));
      corner = Math.max(corner, d[(iz * n + iy) * n + ix]);
    }
    assert.ok(mac[(c[2] * M + c[1]) * M + c[0]] >= corner, `sample ${u} reads ${corner} above its cell`);
  }
});

test('macroMax keeps empty space empty and the max code exact', () => {
  const n = 32;
  const d = new Uint8Array(n * n * n);
  d[(2 * n + 3) * n + 4] = 77; // cell (0, 0, 0)
  const mac: Uint8Array = macroMax(d, n, 1, B);
  assert.equal(mac[0], 77);
  assert.equal(mac[1], 77); // dilated into the neighbours
  assert.equal(mac[2], 0); // two cells away: empty, so skippable
  assert.equal(mac[(3 * 4 + 3) * 4 + 3], 0);
});

test('macroMax star occupancy: colour or real dust, not the a = 255 sentinel', () => {
  const n = 32;
  const at = (x: number, y: number, z: number) => 4 * ((z * n + y) * n + x);
  const d = new Uint8Array(4 * n * n * n);
  for (let i = 3; i < d.length; i += 4) d[i] = 255; // no-dust sentinel everywhere
  d[at(1, 1, 1) + 3] = 100; // real dust in cell (0, 0, 0)
  d[at(31, 31, 31) + 1] = 5; // starlight in cell (3, 3, 3)
  const mac: Uint8Array = macroMax(d, n, 4, B);
  assert.equal(mac[0], 255);
  assert.equal(mac[63], 255);
  assert.equal(mac[(0 * 4 + 3) * 4 + 0], 0);
});

test('packMacro interleaves gas and star slots and marks missing slots as non-empty', () => {
  const M = 2;
  const g0 = new Uint8Array(8).fill(3);
  const s2 = new Uint8Array(8).fill(9);
  const out: Uint8Array = packMacro([g0, null, null], [null, null, s2], M);
  assert.equal(out.length, 2 * 3 * 8);
  assert.deepEqual([out[0], out[1]], [3, 255]); // slot 0: gas 3, stars unknown
  assert.deepEqual([out[16], out[17]], [255, 255]); // slot 1: both unknown
  assert.deepEqual([out[32], out[33]], [255, 9]); // slot 2
});

test('macroMax rejects a block size that is not a power of two', () => {
  assert.throws(() => macroMax(new Uint8Array(27), 3, 1, 6), /power of two/);
});

// viewer3d.js patches this line for the analytic dust disk and throws at runtime if it is missing
test('raymarch FRAG still holds the dust slab patch target', () => {
  assert.ok(FRAG.includes('bool starEmpty = !starsOn || m.g < 0.5;'));
});
