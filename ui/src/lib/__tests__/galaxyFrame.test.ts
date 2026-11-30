import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatGalaxyFrame, recenterLocalGalaxy, type GalaxyFrame } from '../galaxyFrame';

const frame: GalaxyFrame = {
  center_kpc: [37.04, -12, 81.26],
  vsys_kms: [150, -80, 40],
  xhat: [1, 0, 0],
  yhat: [0, 1, 0],
  lhat: [0, 0, 1],
  inclination_deg: 54.6,
  tracer: 'cold_gas',
  n_tracer: 20000,
};

describe('galaxy frame', () => {
  it('formats centre and inclination without separators', () => {
    assert.equal(formatGalaxyFrame(frame), '(37.0, -12.0, 81.3) kpc, i = 55°');
    const atOrigin = { ...frame, center_kpc: [-0.01, 0.02, -0.04] as [number, number, number] };
    assert.equal(formatGalaxyFrame(atOrigin), '(0.0, 0.0, 0.0) kpc, i = 55°');
  });

  it('posts to the recenter endpoint and surfaces server errors', async () => {
    let url = '';
    const ok = (async (u: string) => {
      url = u;
      return new Response(JSON.stringify({ frame, meta: {} }), { status: 200 });
    }) as unknown as typeof fetch;
    assert.deepEqual(await recenterLocalGalaxy('http://x', { use: 'all' }, ok), frame);
    assert.equal(url, 'http://x/api/simulation/recenter');

    const bad = (async () =>
      new Response(JSON.stringify({ error: 'No snapshot loaded.' }), {
        status: 412,
      })) as unknown as typeof fetch;
    await assert.rejects(recenterLocalGalaxy('', {}, bad), /No snapshot loaded/);
  });
});
