import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { defaultRayLengthKpc, rayFromStudioAngles, sightlineLengthKpc } from '../client';
import { rayFromAngles } from '../../lib/movedRay';

// Same cases as `test_scale_sightline_length_defaults` (cgs-core) and
// `default_ray_length_follows_scale_preset` (cgs-server).
describe('sightlineLengthKpc', () => {
  it('matches the Rust ScaleLinePreset defaults', () => {
    assert.equal(sightlineLengthKpc('CGM', 250, 1000), 500);
    assert.equal(sightlineLengthKpc('ICM', 1877.1, 8000), 3754.2);
    assert.equal(sightlineLengthKpc('CGM', 800, 1000), 1000);
    assert.equal(sightlineLengthKpc('IGM', 250, 35000), 35000);
    assert.equal(sightlineLengthKpc('ISM', 0.025, 0.05), 0.05);
    assert.equal(sightlineLengthKpc('CGM', 0, 1000), 1000);
    assert.equal(sightlineLengthKpc('CGM', NaN, NaN), 0);
  });

  it('uses catalog r200c in kpc for Mpc-unit cluster objects', () => {
    // ICM catalog: r200c = 1877.1 kpc on an 8 Mpc box.
    const len = defaultRayLengthKpc({ scale: 'ICM', boxSize: 8, unit: 'Mpc', r200c: 1877.1 });
    assert.equal(len, 3754.2);
  });

  it('falls back to one box crossing without r200c', () => {
    assert.equal(defaultRayLengthKpc({ scale: 'CGM', boxSize: 320, unit: 'kpc' }), 320);
    assert.equal(defaultRayLengthKpc({ scale: 'IGM', boxSize: 35, unit: 'Mpc' }), 35000);
  });
});

describe('3D overlay ray length', () => {
  // The page script is inline in the portal HTML: run its real rayEndpoints with the page globals supplied.
  const html = readFileSync(resolve(process.cwd(), '..', 'portals/unified3d/index.html'), 'utf8');
  const fnSrc = html.slice(html.indexOf('function rayEndpoints('), html.indexOf('class UnifiedStudioApp'));
  const turnSrc = html.slice(html.indexOf('function twoPointRows('), html.indexOf('function attachTwoPointPicker('));
  type Rays = (half: number, b: number, az: number, inc: number) => { p0: number[]; p1: number[] };
  const rays = (scale: string, r200c: string, halfBox = '', frame: Record<string, number[]> = {}, catalog = ''): Rays =>
    new Function('qs', 'scale', 'viewer', 'mode', 'catalogUrlParam', `const app = { config: {} }; ${turnSrc}; ${fnSrc}; return rayEndpoints;`)(
      new URLSearchParams({ ...(r200c ? { r200c } : {}), ...(halfBox ? { half_box_kpc: halfBox } : {}) }), scale, { frame }, 'hosted', catalog) as Rays;
  const length = (r: { p0: number[]; p1: number[] }) => Math.hypot(r.p1[0] - r.p0[0], r.p1[1] - r.p0[1], r.p1[2] - r.p0[2]);

  it('unified3d draws the per-scale default, not 1.1 x box', () => {
    // CGM/ICM: 2 x r200c, clamped to the box; otherwise one box crossing (2 x half).
    assert.ok(Math.abs(length(rays('CGM', '300')(500, 0, 0, 90)) - 600) < 1e-6);
    assert.ok(Math.abs(length(rays('CGM', '900')(500, 0, 0, 90)) - 1000) < 1e-6, 'clamped to the box');
    assert.ok(Math.abs(length(rays('CGM', '')(500, 0, 0, 90)) - 1000) < 1e-6, 'one box crossing without r200c');
    assert.ok(Math.abs(length(rays('IGM', '300')(500, 0, 0, 90)) - 1000) < 1e-6, 'r200c ignored outside CGM and ICM');
    assert.ok(length(rays('IGM', '')(500, 0, 0, 90)) < 1.1 * 1000 - 1, 'never 1.1 x box');
  });

  it('the line the page draws from angles alone is the ray the app casts, turned into the drawn world', () => {
    const obj = { scale: 'CGM', boxSize: 600, unit: 'kpc', r200c: 250 } as Parameters<typeof rayFromStudioAngles>[0];
    const [c, s] = [Math.cos(0.7), Math.sin(0.7)];
    // A galaxy whose disk is tilted in the box: rows xhat, yhat, Lhat.
    const frame = { xhat: [c, s, 0], yhat: [-s * c, c * c, s], Lhat: [s * s, -c * s, c] };
    const toCells = (p: number[]) => [frame.xhat, frame.yhat, frame.Lhat].map((r) => r[0] * p[0] + r[1] * p[1] + r[2] * p[2]);
    for (const [impactB, azimuthDeg, inclinationDeg] of [[0.3, 40, 60], [0.1, 200, 8], [0.8, 310, 130]]) {
      const cast = rayFromStudioAngles(obj, { impactB, azimuthDeg, inclinationDeg });
      // An object with stored sightlines: the first slider step casts in their convention, so the line at rest has it too.
      const moved = rayFromAngles({ bKpc: impactB * 300, azimuthDeg, inclinationDeg }, 250);
      for (const [catalog, want] of [['', cast], ['catalog.json', moved]] as const) {
        const drawn = rays('CGM', '250', '300', frame, catalog)(400, impactB, azimuthDeg, inclinationDeg);
        for (const k of ['p0', 'p1'] as const) {
          toCells(drawn[k]).forEach((v, i) => assert.ok(Math.abs(v - want[k][i]) < 1e-9, `${catalog} ${k}[${i}]: ${v} for ${want[k][i]}`));
        }
      }
    }
  });
});
