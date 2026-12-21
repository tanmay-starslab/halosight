import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { StudioStore } from '../state/store';
// @ts-expect-error -- plain JS portal modules
import * as cgm from '../../../portals/cgm/js/vizdata.js';
// @ts-expect-error -- plain JS portal modules
import * as ism from '../../../portals/ism/js/vizdata.js';

/* A real hosted manifest of the #1496 cube uploads: next to the 15 fields + vx/vy/vz it lists rho, OVIII, Pth, K, sigvx, sigvy, sigvz. */
const FIXTURE = resolve(process.cwd(), 'src/__tests__/fixtures/hosted_manifest_v2_1496.json');
const fresh = () => JSON.parse(readFileSync(FIXTURE, 'utf8'));
const EXTRA = ['rho', 'OVIII', 'Pth', 'K', 'sigvx', 'sigvy', 'sigvz'];
/* the icm/igm/learn copies import a wasm glue file that only exists after the portal sync: load them without it */
async function loadWithoutWasm(rel: string): Promise<any> {
  const src = readFileSync(resolve(process.cwd(), '..', rel), 'utf8')
    .replace(/^import \{[^}]*\} from "\.\/fast_viz_wasm[^"]*";$/m, '')
    .replace(/^export \{initFastVizWasm[^}]*\};$/m, '');
  assert.ok(!/fast_viz_wasm/.test(src), `${rel}: wasm import stripped`);
  return import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
}
const VIEWERS: Record<string, any> = {
  cgm,
  ism,
  icm: await loadWithoutWasm('portals/icm/js/vizdata.js'),
  igm: await loadWithoutWasm('portals/igm/js/vizdata.js'),
  learn: await loadWithoutWasm('portals/learn/shared/js/vizdata.js'),
};

describe('hosted manifests with gas fields the viewer cannot draw (v0.9.1 "3D data not available")', () => {
  for (const [name, mod] of Object.entries(VIEWERS)) {
    it(`${name}: validateManifestV2 passes, skips the extra fields, keeps the known ones`, () => {
      const m = fresh();
      for (const k of EXTRA) assert.ok(k in m.gas.fields, `fixture lists ${k}`);
      mod.validateManifestV2(m);
      for (const k of EXTRA) assert.ok(!(k in m.gas.fields), `${k} skipped`);
      for (const k of ['nH', 'T', 'Z', 'OVI']) assert.ok(k in m.gas.fields, `${k} kept`);
      assert.equal(mod.cubeRef(m, 'gas', 'nH', 'L1').vmin, m.gas.fields.nH.vmin);
    });

    it(`${name}: a malformed KNOWN field still fails`, () => {
      const m = fresh();
      m.gas.fields.nH.vmax = m.gas.fields.nH.vmin;   // vmax <= vmin
      assert.throws(() => mod.validateManifestV2(m), /gas\.fields\.nH/);
      const m2 = fresh();
      delete m2.gas.fields.OVI.cubes.L0;
      assert.throws(() => mod.validateManifestV2(m2), /gas\.fields\.OVI/);
    });
  }

  it('cgm: loadManifestV2 returns the normalised manifest', async () => {
    const txt = readFileSync(FIXTURE, 'utf8');
    const m = await cgm.loadManifestV2('http://x/manifest_v2.json', { fetchText: async () => txt });
    assert.deepEqual(Object.keys(m.gas.fields).filter((k) => EXTRA.includes(k)), []);
    assert.ok(m.gas.fields.nH && m.gas.fields.vx);
  });
});

describe('the 3D view opens on nH (v0.8.2), not on the store default O VI', () => {
  it('a fresh StudioStore has activeField nH', () => {
    assert.equal(new StudioStore().get().activeField, 'nH');
  });
});
