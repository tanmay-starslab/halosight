// Source-level on purpose: the viewer3d.js shader is a string patch chain inside a 4000 line WebGL closure that needs a real GL context; this test dumps the final fragment shader in node and compares it to the committed CGM Atlas copy. Pixel comparison is scripts/e2e_atlas_parity.py.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

/*
 * Guard: the HaloSight CGM viewer must draw stars and dust like the CGM Atlas. The Atlas side is committed under
 * scripts/tests/fixtures/atlas_parity (cgm-atlas e8f7ccd). Pixel parity is scripts/e2e_atlas_parity.py; this is the fast part.
 */
const ROOT = resolve(process.cwd(), '..');
const FIX = join(ROOT, 'scripts/tests/fixtures/atlas_parity');

function hsShader() {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-parity-'));
  try {
    execFileSync('node', [join(FIX, 'dump_shader.mjs'), ROOT, 'portals/cgm/js/viewer3d.js', 'portals/shared/js/raymarch.js', join(dir, 'f.frag'), join(dir, 'd.json')]);
    return { frag: readFileSync(join(dir, 'f.frag'), 'utf8'), defs: JSON.parse(readFileSync(join(dir, 'd.json'), 'utf8')) as Record<string, unknown> };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('star and dust parity with the CGM Atlas', () => {
  const hs = hsShader();
  const atlasDefs = JSON.parse(readFileSync(join(FIX, 'atlas_defaults.json'), 'utf8')) as Record<string, unknown>;

  it('every Atlas makeMaterial uniform default (stars, dust, composite, LOD) is the same here', () => {
    for (const [k, v] of Object.entries(atlasDefs)) {
      assert.ok(k in hs.defs, `uniform ${k} missing in HaloSight`);
      assert.deepEqual(hs.defs[k], v, `uniform default ${k} differs from the Atlas`);
    }
  });

  it('star / LOD constants of the viewer equal the Atlas lines', () => {
    const viewer = readFileSync(join(ROOT, 'portals/cgm/js/viewer3d.js'), 'utf8').split('\n');
    for (const line of readFileSync(join(FIX, 'atlas_constants.txt'), 'utf8').split('\n').filter(Boolean)) {
      assert.ok(viewer.includes(line), `viewer constant differs from the Atlas: ${line}`);
    }
  });

  it('shader keeps the Atlas star LOD cross-fade and dustT', () => {
    assert.equal(hs.frag.split('mix(0.885, 1.0, ms)').length - 1, 2, 'star LOD cross-fade keeps >= 88.5% of the finer level (star and dust code)');
    assert.ok(!hs.frag.includes('smoothstep(0.03, 0.14'), 'dustT must not be gated by faint starlight');
    assert.ok(/dustT = rawDustT;/.test(hs.frag), 'dustT is the plain transmitted / un-attenuated ratio');
    assert.ok(!/sm0 = uStarFloor > 0\.0/.test(hs.frag), 'occlusion uses the unfloored un-attenuated starlight, as the Atlas');
  });

  it('settled frames are not capped by the shell quality directive (except low-power)', async () => {
    // @ts-expect-error -- plain JS portal module
    const { createAdaptiveQualityController } = await import('../../../portals/shared/js/adaptiveQuality.js');
    const ctl = createAdaptiveQualityController({ baseMaxRung: 4 });
    ctl.applyDirective({ deviceTier: 'webgl2-integrated', backend: 'webgl2', targetFps: 30, dprScale: 1.25, raymarchSteps: 64, interactiveRaymarchSteps: 32 });
    assert.equal(ctl.computeEffectiveSpv({ baseExactSpv: 2, movingSpv: 1 }).exactSpv, 2);
    assert.equal(ctl.getDprCap(), null);
  });

  it('an inexact star decode is loud (console.error and the INEXACT HUD line)', () => {
    const v = readFileSync(join(ROOT, 'portals/shared/js/vizload.js'), 'utf8');
    assert.ok(v.includes('inexact: true') && v.includes('console.error(`vizload:'), 'vizload flags the inexact decode');
    assert.ok(readFileSync(join(ROOT, 'portals/cgm/js/viewer3d.js'), 'utf8').includes('INEXACT decode:'), 'viewer HUD shows it');
  });
});
