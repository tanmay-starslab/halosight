import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { moveRay, rayAngles, rayFromAngles, type RayAngles, type Vec3 } from '../movedRay';

const read = (p: string) => JSON.parse(readFileSync(`../portals/cgm/data/${p}`, 'utf8'));
const rows: number[][] = read('viz/manifest_v2.json').frame.rows;
const toDisk = (p: number[]): Vec3 => rows.map((r) => r[0] * p[0] + r[1] * p[1] + r[2] * p[2]) as Vec3;
interface Entry { id: string; orientation: string; b_kpc: number; azimuth_deg: number; p0: number[]; p1: number[] }
const entries: Entry[] = read('catalog.json').entries.filter((e: Entry) => e.p0 && e.p1);
const apart = (a: number, b: number): number => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('moved rays, on every stored ray of the default galaxy', () => {
  it('reads b and azimuth from the end points as the library states them', () => {
    assert.ok(entries.length > 600);
    assert.deepEqual(new Set(entries.map((e) => e.orientation)), new Set(['face-on', 'edge-on', 'random']));
    for (const e of entries) {
      const a = rayAngles(toDisk(e.p0), toDisk(e.p1));
      assert.ok(Math.abs(a.bKpc - e.b_kpc) < 0.02, e.id);
      if (e.b_kpc > 1) assert.ok(apart(a.azimuthDeg, e.azimuth_deg) < 0.1, `${e.id}: ${a.azimuthDeg}`);
      if (e.orientation === 'face-on') assert.ok(a.inclinationDeg < 0.1, e.id);
      if (e.orientation === 'edge-on') assert.ok(Math.abs(a.inclinationDeg - 90) < 0.1, e.id);
    }
  });

  it('one step of a slider is a small move of that value alone, and back is the stored line', () => {
    for (const e of entries.filter((x) => x.b_kpc > 1)) {
      const p0 = toDisk(e.p0);
      const p1 = toDisk(e.p1);
      const at = rayAngles(p0, p1);
      const steps: Array<[keyof RayAngles, number]> = [['bKpc', 2], ['azimuthDeg', 1], ['inclinationDeg', at.inclinationDeg < 45 ? 1 : -1]];
      for (const [key, step] of steps) {
        const to = { ...at, [key]: at[key] + step };
        const m = moveRay(p0, p1, at, to);
        const now = rayAngles(m.p0, m.p1);
        assert.ok(Math.abs(now.bKpc - to.bKpc) < 1e-6, `${e.id} ${key}`);
        assert.ok(Math.abs(now.inclinationDeg - to.inclinationDeg) < 2e-3, `${e.id} ${key}`);
        if (at.inclinationDeg > 1) assert.ok(apart(now.azimuthDeg, to.azimuthDeg) < 1e-3, `${e.id} ${key} ${now.azimuthDeg}`);
        const half = dist(p0, p1) / 2;
        assert.ok(dist(m.p0, p0) < (half + e.b_kpc) * 0.02 + 2.01, `${e.id} ${key}: end moved ${dist(m.p0, p0)} kpc`);
        assert.ok(Math.abs(dist(m.p0, m.p1) - 2 * half) < 1e-6, 'same length');
      }
      const same = moveRay(p0, p1, at, { ...at });
      assert.deepEqual([same.p0, same.p1], [p0, p1]);
    }
  });

  it('names a line from angles alone in the same convention', () => {
    const want = { bKpc: 50, azimuthDeg: 84, inclinationDeg: 33 };
    const got = rayAngles(...(Object.values(rayFromAngles(want, 300)) as [Vec3, Vec3]));
    for (const k of ['bKpc', 'azimuthDeg', 'inclinationDeg'] as const) assert.ok(Math.abs(got[k] - want[k]) < 1e-9, k);
  });
});
