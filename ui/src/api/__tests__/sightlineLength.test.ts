import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { defaultRayLengthKpc, sightlineLengthKpc } from '../client';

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
  it('unified3d draws the per-scale default, not 1.1 x box', () => {
    const html = readFileSync(resolve(process.cwd(), '..', 'portals/unified3d/index.html'), 'utf8');
    const fn = html.slice(html.indexOf('function rayEndpoints('), html.indexOf('class UnifiedStudioApp'));
    assert.match(fn, /\(scale === "CGM" \|\| scale === "ICM"\) && r200 > 0 \? Math\.min\(r200, halfKpc\) : halfKpc/);
    assert.doesNotMatch(fn, /halfKpc \* 1\.1/);
  });
});
